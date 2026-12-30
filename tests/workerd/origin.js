// The stub origin every outbound fetch of the Worker under test reaches. It
// answers `POST` with the status named in the credential (a bearer token, or
// a Basic password: `Bearer status-302` → 302, with a `Location` a follower
// would chase) and counts the requests per credential; `GET /seen?key=…`
// reports the count (`key=pulled`: how many chunks of the huge 502 body were
// pulled). A Web Push request names its status in the endpoint's path instead
// (`/push/push-status-201`).
const seen = {};

const isRedirect = (status) => status >= 300 && status < 400;

/** The status answered with an error body far larger than any send error keeps. */
const HUGE_BODY = 502;
const CHUNK = new TextEncoder().encode("e".repeat(64 * 1024));
const CHUNKS = 160;

/** 10 MiB of `e`, counting each chunk pulled under `pulled`, so a test can tell a bounded read from a buffered one. */
const hugeBody = () =>
  new ReadableStream(
    {
      pull(controller) {
        seen.pulled = (seen.pulled ?? 0) + 1;
        if (seen.pulled > CHUNKS) controller.close();
        else controller.enqueue(CHUNK);
      },
    },
    { highWaterMark: 0 },
  );

/** The answer for `status`. Following a redirect would count a second request under the same credential. */
const answer = (status) =>
  isRedirect(status)
    ? new Response("moved", { status, headers: { location: "https://api.resend.com/emails" } })
    : status === HUGE_BODY
      ? new Response(hugeBody(), { status })
      : Response.json({ id: "email_workerd", sid: "SM_workerd" }, { status });

const TIMEOUT_DELAY = 200;

const delayedAnswer = () =>
  new Promise((resolve) => setTimeout(() => resolve(answer(200)), TIMEOUT_DELAY));

const delayedBody = () =>
  new ReadableStream(
    {
      pull(controller) {
        setTimeout(() => {
          controller.enqueue(new TextEncoder().encode('{"id":"email_workerd","sid":"SM_workerd"}'));
          controller.close();
        }, TIMEOUT_DELAY);
      },
    },
    { highWaterMark: 0 },
  );

/** The credential a request carries: a bearer token, or a Basic password; for Web Push, whose credential is a signed token, the endpoint's last path segment. */
const credential = (authorization, url) =>
  authorization.startsWith("vapid ")
    ? url.pathname.split("/").at(-1)
    : authorization.startsWith("Basic ")
      ? atob(authorization.slice("Basic ".length)).split(":").slice(1).join(":")
      : authorization.replace(/^Bearer /, "");

/** Microsoft Entra's token endpoint: the token is the client secret, so a send names its status there. Counts each request under `token-<secret>`. */
const entraToken = async (request) => {
  const secret = (await request.formData()).get("client_secret");
  seen[`token-${secret}`] = (seen[`token-${secret}`] ?? 0) + 1;
  return Response.json({ token_type: "Bearer", expires_in: 3599, access_token: secret });
};

/** Count one request for the credential, and answer the status it names. */
const record = (request) => {
  const key = credential(request.headers.get("authorization") ?? "", new URL(request.url));
  seen[key] = (seen[key] ?? 0) + 1;
  if (key.endsWith("-request-timeout")) return delayedAnswer();
  if (key.endsWith("-body-timeout")) {
    return new Response(delayedBody(), {
      status: key === "resend-body-timeout" ? 502 : 200,
      headers: { "content-type": "application/json" },
    });
  }
  return answer(Number(key.replace(/^(?:[a-z]+-)?status-/, "")));
};

const CALENDAR = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//origin//EN",
  "BEGIN:VEVENT",
  "UID:1",
  "DTSTAMP:20260101T000000Z",
  "DTSTART;VALUE=DATE:20260310",
  "SUMMARY:Sow beans",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

const CARD = ["BEGIN:VCARD", "VERSION:4.0", "FN:Ada Lovelace", "END:VCARD", ""].join("\r\n");

const reportOf = (url) =>
  url.pathname.startsWith("/dav/card/")
    ? `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav"><D:response><D:href>${url.pathname}1.vcf</D:href><D:propstat><D:prop><D:getetag>"1"</D:getetag><C:address-data>${CARD}</C:address-data></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`
    : `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:response><D:href>${url.pathname}1.ics</D:href><D:propstat><D:prop><D:getetag>"1"</D:getetag><C:calendar-data>${CALENDAR}</C:calendar-data></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`;

const area = (url) =>
  url.pathname.startsWith("/dav/cal/")
    ? "cal-"
    : url.pathname.startsWith("/dav/card/")
      ? "card-"
      : url.pathname.startsWith("/dav/ical/")
        ? "ical-"
        : "";

/** A WebDAV collection at `/dav/`: counts each method under `dav-<METHOD>` (`dav-cal-` under `/dav/cal/`, `dav-card-` under `/dav/card/`, `dav-ical-` under `/dav/ical/`), makes a collection, lists one file in it, and answers a report with one event or one card. */
const dav = (request, url) => {
  const key = `dav-${area(url)}${request.method}`;
  seen[key] = (seen[key] ?? 0) + 1;
  if (request.method === "MKCOL") return new Response(null, { status: 201 });
  if (request.method === "REPORT")
    return new Response(`<?xml version="1.0"?>${reportOf(url)}`, {
      status: 207,
      headers: { "content-type": "application/xml" },
    });
  if (request.method === "PROPFIND") {
    const file = `<D:response><D:href>${url.pathname}a.txt</D:href><D:propstat><D:prop><D:resourcetype/><D:getetag>"1"</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
    return new Response(
      `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${url.pathname}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>${file}</D:multistatus>`,
      { status: 207, headers: { "content-type": "application/xml" } },
    );
  }
  return new Response(null, { status: 405 });
};

/** One JMAP response per method call, enough for a submission: an identity for the sender's domain, Drafts and Sent, the import and the submission. */
const jmapMethod = ([name, , id]) =>
  ({
    "Identity/get": [name, { list: [{ id: "i1", name: "Sender", email: "*@example.com" }] }, id],
    "Mailbox/get": [
      name,
      {
        list: [
          { id: "drafts", role: "drafts" },
          { id: "sent", role: "sent" },
        ],
      },
      id,
    ],
    "Email/import": [name, { created: { draft: { id: "e1" } } }, id],
    "EmailSubmission/set": [name, { created: { submission: { id: "sub_workerd" } } }, id],
  })[name] ?? ["error", { type: "unknownMethod" }, id];

/** An event stream that pushes one state change, split mid-event, and stays open. */
const pushedState = () =>
  new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode('event: state\nid: 1\ndata: {"changed":{"a1":'));
        controller.enqueue(encoder.encode('{"Email":"s2"}}}\n\n'));
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );

/** A JMAP server at `/jmap/`: the session, an upload, pushed events and the API, each counted under `jmap-<kind>`. */
const jmap = async (request, url) => {
  const kind = url.pathname.split("/")[2];
  seen[`jmap-${kind}`] = (seen[`jmap-${kind}`] ?? 0) + 1;
  if (kind === "session")
    return Response.json({
      capabilities: {},
      accounts: { a1: { name: "a", isPersonal: true, isReadOnly: false, accountCapabilities: {} } },
      primaryAccounts: { "urn:ietf:params:jmap:submission": "a1" },
      username: "a",
      apiUrl: `${url.origin}/jmap/api/`,
      downloadUrl: `${url.origin}/jmap/download/{accountId}/{blobId}/{name}`,
      uploadUrl: `${url.origin}/jmap/upload/{accountId}/`,
      eventSourceUrl: `${url.origin}/jmap/events/?types={types}&closeafter={closeafter}&ping={ping}`,
      state: "s",
    });
  if (kind === "events") return pushedState();
  if (kind === "upload") {
    const size = (await request.arrayBuffer()).byteLength;
    return Response.json({ accountId: "a1", blobId: "b1", type: "message/rfc822", size });
  }
  const { methodCalls } = await request.json();
  return Response.json({ sessionState: "s", methodResponses: methodCalls.map(jmapMethod) });
};

export default {
  fetch(request) {
    const url = new URL(request.url);
    return url.pathname === "/seen"
      ? new Response(String(seen[url.searchParams.get("key") ?? ""] ?? 0))
      : url.pathname.startsWith("/jmap/")
        ? jmap(request, url)
        : url.pathname.startsWith("/dav/")
          ? dav(request, url)
          : url.pathname.endsWith("/oauth2/v2.0/token")
            ? entraToken(request)
            : record(request);
  },
};
