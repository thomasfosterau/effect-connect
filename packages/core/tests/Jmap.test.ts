// JMAP core and Mail against a scripted server at the `fetch` seam: the session, result references, method and request errors, bodies, and submission.

import { describe, expect, it as test, layer } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { email as emailMessage } from "./support/messages.ts";
import { EmailService } from "../src/EmailService.ts";
import * as Jmap from "../src/Jmap.ts";
import * as JmapMail from "../src/JmapMail.ts";

const ORIGIN = "https://jmap.example";
const ACCOUNT = "u1";

type Call = readonly [string, Schema.JsonObject, string];
type Method = (args: Schema.JsonObject, id: string) => ReadonlyArray<Call>;

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: string;
}

const session = (overrides: Readonly<Record<string, string>> = {}) => ({
  capabilities: { [Jmap.capabilities.core]: {}, [Jmap.capabilities.mail]: {} },
  accounts: {
    [ACCOUNT]: {
      name: "ada@example.com",
      isPersonal: true,
      isReadOnly: false,
      accountCapabilities: {},
    },
  },
  primaryAccounts: {
    [Jmap.capabilities.mail]: ACCOUNT,
    [Jmap.capabilities.submission]: ACCOUNT,
  },
  username: "ada@example.com",
  apiUrl: `${ORIGIN}/jmap/api/`,
  downloadUrl: `${ORIGIN}/jmap/download/{accountId}/{blobId}/{name}?accept={type}`,
  uploadUrl: `${ORIGIN}/jmap/upload/{accountId}/`,
  eventSourceUrl: `${ORIGIN}/jmap/event/`,
  state: "s0",
  ...overrides,
});

interface State {
  session: Schema.Json;
  methods: Readonly<Record<string, Method>>;
  status: number;
  seen: Array<Seen>;
  /** Answers a request before the scripted server does: a broken body, or a dropped connection. */
  intercept: (entry: Seen) => Option.Option<Response>;
}

const state: State = {
  session: session(),
  methods: {},
  status: 200,
  seen: [],
  intercept: () => Option.none(),
};

const json = (body: Schema.Json, status = 200) => Response.json(body, { status });

const JmapRequest = Schema.fromJsonString(
  Schema.Struct({
    using: Schema.Array(Schema.String),
    methodCalls: Schema.Array(
      Schema.Tuple([Schema.String, Schema.Record(Schema.String, Schema.Json), Schema.String]),
    ),
  }),
);

const answer = (entry: Seen): Response => {
  if (entry.method === "GET" && entry.path === "/jmap/session") return json(state.session);
  if (entry.method === "POST" && entry.path === `/jmap/upload/${ACCOUNT}/`) {
    return json({
      accountId: ACCOUNT,
      blobId: "blob1",
      type: entry.headers.get("content-type"),
      size: entry.body.length,
    });
  }
  if (entry.method === "GET" && entry.path === `/jmap/download/${ACCOUNT}/blob1/a.txt`) {
    return new Response("attached", { headers: { "content-type": "text/plain" } });
  }
  if (entry.method === "POST" && entry.path === "/jmap/api/") {
    if (state.status === 401) return new Response("no", { status: 401 });
    if (state.status !== 200) {
      return json({ type: "urn:ietf:params:jmap:error:limit", status: state.status }, state.status);
    }
    const request = Schema.decodeSync(JmapRequest)(entry.body);
    return json({
      sessionState: "s0",
      methodResponses: Array.flatMap(request.methodCalls, ([name, args, id]) =>
        Option.match(Option.fromUndefinedOr(state.methods[name]), {
          onNone: (): ReadonlyArray<Call> => [["error", { type: "unknownMethod" }, id]],
          onSome: (method) => method(args, id),
        }),
      ),
    });
  }
  return new Response(null, { status: 404 });
};

const fetch: typeof globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const entry = {
    method: request.method,
    path: url.pathname,
    headers: request.headers,
    body: await request.text(),
  };
  state.seen.push(entry);
  return Option.getOrElse(state.intercept(entry), () => answer(entry));
};

const http = FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)));

const options: Jmap.Options = {
  sessionUrl: `${ORIGIN}/jmap/session`,
  authorization: Jmap.bearer(Effect.succeed(Redacted.make("token-1"))),
};

/** Script the next requests, which are recorded afresh. */
const harness = (methods: Readonly<Record<string, Method>>, overrides: Partial<State> = {}) => {
  const seen: Array<Seen> = [];
  Object.assign(
    state,
    { session: session(), methods, status: 200, seen, intercept: () => Option.none() },
    overrides,
  );
  return seen;
};

/** An intercept that drops the connection, for every path or for one. */
const dropConnection =
  (path?: string) =>
  (entry: Seen): Option.Option<Response> => {
    if (path === undefined || entry.path === path) throw new TypeError("network down");
    return Option.none();
  };

const failureOf = <A, R>(effect: Effect.Effect<A, Jmap.JmapError, R>) =>
  Effect.match(effect, {
    onFailure: (error) => `${error.reason} ${Option.getOrElse(error.type, () => "-")}`,
    onSuccess: () => "succeeded",
  });

const email = (id: string, subject: string) => ({
  id,
  blobId: `b-${id}`,
  threadId: `t-${id}`,
  mailboxIds: { inbox: true },
  keywords: {},
  size: 100,
  receivedAt: "2026-12-01T00:00:00Z",
  messageId: [`${id}@example.com`],
  from: [{ name: "Grace", email: "grace@example.com" }],
  to: [{ name: null, email: "ada@example.com" }],
  cc: null,
  replyTo: null,
  subject,
  sentAt: null,
  hasAttachment: false,
  preview: subject,
});

const mailSetup = {
  "Identity/get": (_, id) => [
    [
      "Identity/get",
      { accountId: ACCOUNT, list: [{ id: "id-any", name: "Ada", email: "*@example.com" }] },
      id,
    ],
  ],
  "Mailbox/get": (_, id) => [
    [
      "Mailbox/get",
      {
        accountId: ACCOUNT,
        list: [
          { id: "mb-drafts", role: "drafts" },
          { id: "mb-sent", role: "sent" },
        ],
      },
      id,
    ],
  ],
  "Email/import": (_, id) => [["Email/import", { created: { draft: { id: "e1" } } }, id]],
} satisfies Readonly<Record<string, Method>>;

const message = emailMessage({
  from: { email: "ada@example.com", name: "Ada" },
  to: [{ email: "grace@example.com" }],
  bcc: [{ email: "hidden@example.com" }],
  subject: "Hello",
  text: "Hi Grace",
});

const argsOf = (body: string, name: string) =>
  Option.getOrUndefined(
    Option.map(
      Array.findFirst(
        Schema.decodeSync(JmapRequest)(body).methodCalls,
        ([method]) => method === name,
      ),
      ([, args]) => args,
    ),
  );

describe("Jmap", () => {
  layer(http)((it) => {
    it.effect("reads the session and keeps the credential on its origin", () =>
      Effect.gen(function* () {
        const seen = harness({});
        const client = yield* Jmap.makeClient(options);
        expect(client.session.username).toBe("ada@example.com");
        expect(yield* client.accountFor(Jmap.capabilities.mail)).toBe(ACCOUNT);
        expect(seen[0]?.headers.get("authorization")).toBe("Bearer token-1");
        expect(yield* failureOf(client.accountFor("urn:example:none"))).toBe("NotFound -");

        harness({}, { session: session({ apiUrl: "https://elsewhere.example/api/" }) });
        expect(yield* failureOf(Jmap.makeClient(options))).toBe("Protocol -");
      }),
    );

    it.effect("queries and fetches in one request, in the query's order", () =>
      Effect.gen(function* () {
        const seen = harness({
          "Email/query": (args, id) => [
            [
              "Email/query",
              { queryState: "q1", position: 0, ids: ["e2", "e1", "gone"], total: 3 },
              id,
            ],
          ],
          "Email/get": (args, id) => {
            expect(args["#ids"]).toEqual({ resultOf: "q", name: "Email/query", path: "/ids" });
            return [
              [
                "Email/get",
                { state: "s1", list: [email("e1", "First"), email("e2", "Second")] },
                id,
              ],
            ];
          },
        });
        const client = yield* Jmap.makeClient(options);
        const page = yield* JmapMail.query(client, {
          filter: { operator: "AND", conditions: [{ inMailbox: "inbox" }, { from: "grace" }] },
          sort: [{ property: "receivedAt" }],
          limit: 10,
        });
        expect(page.emails.map((entry) => entry.subject)).toEqual(["Second", "First"]);
        expect(page.total).toEqual(Option.some(3));
        expect(page.state).toBe("s1");
        const query = argsOf(seen[1]?.body ?? "", "Email/query");
        expect(query).toEqual({
          accountId: ACCOUNT,
          filter: { operator: "AND", conditions: [{ inMailbox: "inbox" }, { from: "grace" }] },
          sort: [{ property: "receivedAt" }],
          limit: 10,
        });
      }),
    );

    it.effect("turns a method's error and a refused request into typed failures", () =>
      Effect.gen(function* () {
        harness({
          "Email/changes": (_, id) => [["error", { type: "cannotCalculateChanges" }, id]],
        });
        const client = yield* Jmap.makeClient(options);
        expect(yield* failureOf(JmapMail.changes(client, "old"))).toBe(
          "Method cannotCalculateChanges",
        );
        state.status = 429;
        expect(yield* failureOf(JmapMail.mailboxes(client))).toBe(
          "Rejected urn:ietf:params:jmap:error:limit",
        );
      }),
    );

    it.effect("joins an email's body parts", () =>
      Effect.gen(function* () {
        harness({
          "Email/get": (args, id) => {
            expect(args["fetchTextBodyValues"]).toBe(true);
            return [
              [
                "Email/get",
                {
                  list: [
                    {
                      id: "e1",
                      textBody: [{ partId: "1" }, { partId: "2" }],
                      htmlBody: [],
                      bodyValues: { "1": { value: "Hello, " }, "2": { value: "world" } },
                    },
                  ],
                },
                id,
              ],
            ];
          },
        });
        const client = yield* Jmap.makeClient(options);
        expect(yield* JmapMail.getBodies(client, ["e1"])).toEqual([
          { id: "e1", text: Option.some("Hello, world"), html: Option.none() },
        ]);
      }),
    );

    it.effect("reads mailboxes, emails, identities and blobs", () =>
      Effect.gen(function* () {
        harness({
          "Mailbox/get": (_, id) => [
            [
              "Mailbox/get",
              {
                list: [
                  {
                    id: "mb1",
                    name: "Inbox",
                    parentId: null,
                    role: "inbox",
                    sortOrder: 0,
                    totalEmails: 2,
                    unreadEmails: 1,
                  },
                ],
              },
              id,
            ],
          ],
          "Email/get": (_, id) => [
            ["Email/get", { state: "s1", list: [email("e1", "First")] }, id],
          ],
          "Identity/get": (_, id) => [
            ["Identity/get", { list: [{ id: "i1", name: "Ada", email: "ada@example.com" }] }, id],
          ],
        });
        const client = yield* Jmap.makeClient(options);
        expect((yield* JmapMail.mailboxes(client)).map((box) => box.role)).toEqual(["inbox"]);
        expect((yield* JmapMail.getEmails(client, ["e1"])).map((entry) => entry.subject)).toEqual([
          "First",
        ]);
        expect((yield* JmapMail.identities(client)).map((identity) => identity.id)).toEqual(["i1"]);
        const bytes = yield* client.download(ACCOUNT, "blob1", "a.txt", "text/plain");
        expect(new TextDecoder().decode(bytes)).toBe("attached");
        expect(yield* failureOf(client.download(ACCOUNT, "nope", "a.txt", "text/plain"))).toBe(
          "NotFound -",
        );
      }),
    );

    it.effect("fails on a missing, malformed or unreachable answer", () =>
      Effect.gen(function* () {
        harness({
          "Mailbox/get": (_, id) => [["Mailbox/changes", {}, id]],
          "Identity/get": (_, id) => [["Identity/get", { list: "nope" }, id]],
        });
        const client = yield* Jmap.makeClient(options);
        expect(yield* failureOf(JmapMail.mailboxes(client))).toBe("NotFound -");
        expect(yield* failureOf(JmapMail.identities(client))).toBe("Protocol -");

        state.status = 401;
        expect(yield* failureOf(JmapMail.mailboxes(client))).toBe("Unauthorized -");

        state.status = 200;
        state.intercept = () => Option.some(new Response("not json"));
        expect(yield* failureOf(JmapMail.mailboxes(client))).toBe("Protocol -");

        state.intercept = dropConnection();
        expect(yield* failureOf(JmapMail.mailboxes(client))).toBe("Unreachable -");
      }),
    );
  });
});

/** Runs `f` against a JMAP-backed `EmailService`. */
const using = <A, E>(transform: (mailer: EmailService["Service"]) => Effect.Effect<A, E>) =>
  Effect.scoped(
    Effect.flatMap(
      Layer.build(
        JmapMail.layerEmailService().pipe(
          Layer.provide(Layer.orDie(Jmap.JmapClient.layer(options))),
        ),
      ),
      (context) => Effect.provide(EmailService.use(transform), context),
    ),
  );

const service = (methods: Readonly<Record<string, Method>>) => {
  const seen = harness(methods);
  return {
    seen,
    send: using((mailer) => mailer.send(message)),
    sendBatch: using((mailer) => mailer.sendBatch([message, message])),
  };
};

const submitted = {
  ...mailSetup,
  "EmailSubmission/set": (_, id) => [
    ["EmailSubmission/set", { created: { submission: { id: "sub1" } } }, id],
  ],
} satisfies Readonly<Record<string, Method>>;

describe("JmapMail.layerEmailService", () => {
  layer(http)((it) => {
    it.effect("uploads the MIME, imports it as a draft and submits it to every recipient", () =>
      Effect.gen(function* () {
        const { seen, send } = service({
          ...mailSetup,
          "EmailSubmission/set": (_, id) => [
            ["EmailSubmission/set", { created: { submission: { id: "sub1" } } }, id],
            ["Email/set", { updated: { e1: null } }, id],
          ],
        });
        expect(yield* send).toEqual({ id: Option.some("sub1") });
        const upload = Option.getOrUndefined(
          Array.findFirst(seen, (result) => result.path.startsWith("/jmap/upload/")),
        );
        expect(upload?.headers.get("content-type")).toBe("message/rfc822");
        expect(upload?.body).toContain("Subject: Hello");
        expect(upload?.body).not.toContain("hidden@example.com");
        const last = seen[seen.length - 1]?.body ?? "";
        expect(argsOf(last, "Email/import")).toMatchObject({
          emails: { draft: { blobId: "blob1", mailboxIds: { "mb-drafts": true } } },
        });
        expect(argsOf(last, "EmailSubmission/set")).toMatchObject({
          create: {
            submission: {
              identityId: "id-any",
              emailId: "#draft",
              envelope: {
                mailFrom: { email: "ada@example.com" },
                rcptTo: [{ email: "grace@example.com" }, { email: "hidden@example.com" }],
              },
            },
          },
          onSuccessUpdateEmail: {
            "#submission": {
              "mailboxIds/mb-drafts": null,
              "mailboxIds/mb-sent": true,
              "keywords/$draft": null,
            },
          },
        });
      }),
    );

    it.effect("destroys the draft when the submission is refused", () =>
      Effect.gen(function* () {
        const destroyed: Array<unknown> = [];
        const { send } = service({
          ...mailSetup,
          "EmailSubmission/set": (_, id) => [
            ["EmailSubmission/set", { notCreated: { submission: { type: "forbiddenFrom" } } }, id],
          ],
          "Email/set": (args, id) => {
            destroyed.push(args["destroy"]);
            return [["Email/set", { destroyed: ["e1"] }, id]];
          },
        });
        const error = yield* Effect.flip(send);
        expect(error.reason._tag).toBe("Rejected");
        expect(error.message).toContain("forbiddenFrom");
        expect(destroyed).toEqual([["e1"]]);
      }),
    );

    it.effect("refuses a sender no identity covers", () =>
      Effect.gen(function* () {
        const { send } = service({
          ...mailSetup,
          "Identity/get": (_, id) => [
            [
              "Identity/get",
              { list: [{ id: "x", name: "Other", email: "other@elsewhere.example" }] },
              id,
            ],
          ],
        });
        const error = yield* Effect.flip(send);
        expect(error.reason._tag).toBe("Refused");
      }),
    );
  });
});

describe("JmapMail.layerEmailService failures", () => {
  layer(http)((it) => {
    it.effect("sends a batch one message at a time", () =>
      Effect.gen(function* () {
        const { seen, sendBatch } = service(submitted);
        expect(yield* sendBatch).toEqual([
          { id: Option.some("sub1") },
          { id: Option.some("sub1") },
        ]);
        expect(seen.filter((result) => result.path.startsWith("/jmap/upload/"))).toHaveLength(2);
      }),
    );

    it.effect("refuses an account without a Drafts or Sent mailbox", () =>
      Effect.forEach(
        ["drafts", "sent"],
        (role) =>
          Effect.gen(function* () {
            const { send } = service({
              ...submitted,
              "Mailbox/get": (_, id) => [
                ["Mailbox/get", { list: [{ id: `mb-${role}`, role }] }, id],
              ],
            });
            const error = yield* Effect.flip(send);
            expect(error.reason._tag).toBe("Refused");
          }),
        { concurrency: 1, discard: true },
      ),
    );

    it.effect("says why a request failed", () =>
      Effect.gen(function* () {
        const limited = service(submitted);
        state.status = 429;
        const rejected = yield* Effect.flip(limited.send);
        expect(rejected.reason).toMatchObject({ _tag: "Rejected", rateLimited: true });

        const garbled = service(submitted);
        state.intercept = (entry) =>
          entry.path === "/jmap/api/" ? Option.some(new Response("{}")) : Option.none();
        expect((yield* Effect.flip(garbled.send)).reason._tag).toBe("UnexpectedResponse");

        const down = service(submitted);
        state.intercept = dropConnection("/jmap/api/");
        expect((yield* Effect.flip(down.send)).reason._tag).toBe("TransportFailure");
      }),
    );

    it.effect("fails when the server does not import the draft", () =>
      Effect.gen(function* () {
        const { send } = service({
          ...submitted,
          "Email/import": (_, id) => [
            ["Email/import", { notCreated: { draft: { type: "overQuota" } } }, id],
          ],
        });
        const error = yield* Effect.flip(send);
        expect(error.reason._tag).toBe("Rejected");
        expect(error.message).toContain("overQuota");
      }),
    );
  });
});

describe("JmapMail.identityFor", () => {
  test("prefers the exact address, then a wildcard for its domain", () => {
    const identities = [
      { id: "w", name: "Any", email: "*@Example.com" },
      { id: "e", name: "Ada", email: "ada@example.com" },
    ];
    expect(
      JmapMail.identityFor(identities, "ADA@example.com").pipe(Option.map((item) => item.id)),
    ).toEqual(Option.some("e"));
    expect(
      JmapMail.identityFor(identities, "bob@example.com").pipe(Option.map((item) => item.id)),
    ).toEqual(Option.some("w"));
    expect(JmapMail.identityFor(identities, "bob@other.example")).toEqual(Option.none());
  });
});
