// CalDAV against canned answers at the `fetch` seam: discovery, calendar listing, the three reports, MKCALENDAR and object reads and writes.

import { describe, expect, it as test, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as CalDav from "../src/CalDav.ts";
import * as ICalendar from "../src/ICalendar.ts";
import * as WebDavClient from "../src/WebDavClient.ts";

const ORIGIN = "https://caldav.example";
const NS = `xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"`;

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: string;
}

type Answer = (request: Seen) => Response;

const multistatus = (inner: string) =>
  new Response(`<D:multistatus ${NS}>${inner}</D:multistatus>`, { status: 207 });

const ok = (href: string, props: string) =>
  `<D:response><D:href>${href}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;

const event = (uid: string, summary: string) =>
  ICalendar.print(
    ICalendar.calendar("-//Test//EN", [
      ICalendar.event({
        uid,
        stamp: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
        start: { _tag: "Date", date: { year: 2026, month: 3, day: 10 } },
        summary,
      }),
    ]),
  );

const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

const objectResponse = (href: string, data: string) =>
  ok(
    href,
    `<D:getetag>"${href.length}"</D:getetag><C:calendar-data>${escapeXml(data)}</C:calendar-data>`,
  );

interface State {
  answers: Readonly<Record<string, Answer>>;
  seen: Array<Seen>;
}

const state: State = {
  answers: {},
  seen: [],
};

const fetch: typeof globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const entry = {
    method: request.method,
    path: decodeURIComponent(url.pathname),
    headers: request.headers,
    body: await request.text(),
  };
  state.seen.push(entry);
  const answer = state.answers[`${entry.method} ${entry.path}`];
  return answer === undefined ? new Response(null, { status: 404 }) : answer(entry);
};

const http = FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)));

const withClient = <A, E, R>(use: (client: WebDavClient.Client) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(
    WebDavClient.makeClient({
      baseUrl: ORIGIN,
      authorization: WebDavClient.basic("ada", Redacted.make("app-password")),
    }),
    use,
  );

/** Canned answers keyed by `METHOD path` for the next requests, which are recorded afresh. */
const harness = (answers: Readonly<Record<string, Answer>>) => {
  const seen: Array<Seen> = [];
  state.answers = answers;
  state.seen = seen;
  return { seen, run: withClient };
};

const created: Answer = () => new Response(null, { status: 201 });

const reasonOf = <A, R>(effect: Effect.Effect<A, WebDavClient.WebDavError, R>) =>
  Effect.match(effect, { onFailure: (error) => error.reason, onSuccess: () => "succeeded" });

const discovery = {
  "PROPFIND /": () =>
    multistatus(
      ok(
        "/",
        "<D:current-user-principal><D:href>/principals/ada/</D:href></D:current-user-principal>",
      ),
    ),
  "PROPFIND /principals/ada/": () =>
    multistatus(
      ok(
        "/principals/ada/",
        "<C:calendar-home-set><D:href>/calendars/ada/</D:href><D:href>https://elsewhere.example/x/</D:href></C:calendar-home-set>",
      ),
    ),
} satisfies Readonly<Record<string, Answer>>;

const range = {
  start: DateTime.makeUnsafe("2026-03-01T00:00:00Z"),
  end: DateTime.makeUnsafe("2026-04-01T00:00:00Z"),
};

describe("CalDav", () => {
  layer(http)((it) => {
    it.effect("discovers the principal and its calendar homes, on the base URL's origin", () =>
      Effect.gen(function* () {
        const { seen, run } = harness(discovery);
        expect(yield* run((client) => CalDav.discover(client))).toEqual({
          principal: "principals/ada/",
          homes: ["calendars/ada/"],
        });
        expect(seen.map((r) => `${r.method} ${r.path} ${r.headers.get("depth")}`)).toEqual([
          "PROPFIND / 0",
          "PROPFIND /principals/ada/ 0",
        ]);
        expect(seen[1]?.body).toContain("calendar-home-set");
      }),
    );

    it.effect("fails discovery without a principal or a calendar home", () =>
      Effect.gen(function* () {
        const none = harness({ "PROPFIND /": () => multistatus(ok("/", "")) });
        expect(yield* reasonOf(none.run((client) => CalDav.discover(client)))).toBe("Protocol");
        const homeless = harness({
          ...discovery,
          "PROPFIND /principals/ada/": () => multistatus(ok("/principals/ada/", "")),
        });
        expect(yield* reasonOf(homeless.run((client) => CalDav.discover(client)))).toBe("Protocol");
        const empty = harness({ "PROPFIND /": () => multistatus("") });
        expect(yield* reasonOf(empty.run((client) => CalDav.discover(client)))).toBe("Protocol");
      }),
    );

    it.effect("lists a home's calendars and what they say about themselves", () =>
      Effect.gen(function* () {
        const { run } = harness({
          "PROPFIND /calendars/ada/": () =>
            multistatus(
              [
                ok("/calendars/ada/", "<D:resourcetype><D:collection/></D:resourcetype>"),
                ok(
                  "/calendars/ada/garden/",
                  `<D:resourcetype><D:collection/><C:calendar/></D:resourcetype><D:displayname>Garden</D:displayname><C:calendar-description>Sowing and harvest</C:calendar-description><I:calendar-color xmlns:I="http://apple.com/ns/ical/">#3a7d44</I:calendar-color><C:supported-calendar-component-set><C:comp name="VEVENT"/><C:comp name="vtodo"/></C:supported-calendar-component-set><D:sync-token>https://caldav.example/sync/7</D:sync-token><CS:getctag xmlns:CS="http://calendarserver.org/ns/">7</CS:getctag>`,
                ),
                ok("/calendars/ada/plain/", "<D:resourcetype><C:calendar/></D:resourcetype>"),
                ok("/calendars/ada/inbox/", "<D:resourcetype><D:collection/></D:resourcetype>"),
              ].join(""),
            ),
        });
        expect(yield* run((client) => CalDav.calendars(client, "calendars/ada/"))).toEqual([
          {
            path: "calendars/ada/garden/",
            displayName: Option.some("Garden"),
            description: Option.some("Sowing and harvest"),
            color: Option.some("#3a7d44"),
            components: ["VEVENT", "VTODO"],
            syncToken: Option.some("https://caldav.example/sync/7"),
            ctag: Option.some("7"),
          },
          {
            path: "calendars/ada/plain/",
            displayName: Option.none(),
            description: Option.none(),
            color: Option.none(),
            components: [],
            syncToken: Option.none(),
            ctag: Option.none(),
          },
        ]);
      }),
    );

    it.effect("queries a time range, expanded, and keeps one unreadable object to itself", () =>
      Effect.gen(function* () {
        const { seen, run } = harness({
          "REPORT /calendars/ada/garden/": () =>
            multistatus(
              [
                objectResponse("/calendars/ada/garden/a.ics", event("a", "Sow beans")),
                objectResponse("/calendars/ada/garden/b.ics", "not a calendar"),
                ok("/calendars/ada/garden/c.ics", '<D:getetag>"3"</D:getetag>'),
              ].join(""),
            ),
        });
        const objects = yield* run((client) =>
          CalDav.query(client, "calendars/ada/garden/", { timeRange: range, expand: true }),
        );
        expect(
          objects.map((o) => [o.path, Option.getOrNull(o.etag), Result.isSuccess(o.calendar)]),
        ).toEqual([
          ["calendars/ada/garden/a.ics", '"27"', true],
          ["calendars/ada/garden/b.ics", '"27"', false],
        ]);
        const [first] = objects;
        expect(
          first === undefined
            ? Option.none()
            : Result.match(first.calendar, {
                onFailure: () => Option.none(),
                onSuccess: (calendar) =>
                  Option.flatMap(Arr.head(ICalendar.components(calendar, "VEVENT")), (e) =>
                    ICalendar.text(e, "SUMMARY"),
                  ),
              }),
        ).toEqual(Option.some("Sow beans"));
        const request = seen[0];
        expect(request?.headers.get("depth")).toBe("1");
        expect(request?.body).toContain(
          '<C:expand start="20260301T000000Z" end="20260401T000000Z"/>',
        );
        expect(request?.body).toContain(
          '<C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range start="20260301T000000Z" end="20260401T000000Z"/></C:comp-filter></C:comp-filter>',
        );
      }),
    );

    it.effect("gets several objects by path in one multiget", () =>
      Effect.gen(function* () {
        const { seen, run } = harness({
          "REPORT /calendars/ada/garden/": () =>
            multistatus(
              `${objectResponse("/calendars/ada/garden/a%20b.ics", event("ab", "Harvest"))}<D:response><D:href>/calendars/ada/garden/gone.ics</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>`,
            ),
        });
        const objects = yield* run((client) =>
          CalDav.multiget(client, "calendars/ada/garden/", [
            "calendars/ada/garden/a b.ics",
            "calendars/ada/garden/gone.ics",
          ]),
        );
        expect(objects.map((o) => o.path)).toEqual(["calendars/ada/garden/a b.ics"]);
        expect(seen[0]?.body).toContain(
          "<D:href>/calendars/ada/garden/a%20b.ics</D:href><D:href>/calendars/ada/garden/gone.ics</D:href>",
        );
      }),
    );

    it.effect("fails a report whose answer is not a multistatus, or names another origin", () =>
      Effect.gen(function* () {
        const html = harness({
          "REPORT /cal/": () => new Response("<html/>", { status: 207 }),
        });
        expect(yield* reasonOf(html.run((client) => CalDav.query(client, "cal/")))).toBe(
          "Protocol",
        );
        const stray = harness({
          "REPORT /cal/": () =>
            multistatus(objectResponse("https://elsewhere.example/a.ics", event("a", "x"))),
        });
        expect(yield* reasonOf(stray.run((client) => CalDav.query(client, "cal/")))).toBe(
          "Protocol",
        );
        const missing = harness({});
        expect(
          yield* reasonOf(missing.run((client) => CalDav.multiget(client, "cal/", ["../x"]))),
        ).toBe("InvalidPath");
      }),
    );

    it.effect("makes a calendar with an extended MKCOL, or with MKCALENDAR", () =>
      Effect.gen(function* () {
        const { seen, run } = harness({
          "MKCOL /calendars/ada/tea/": created,
          "MKCALENDAR /calendars/ada/cake/": created,
          "MKCALENDAR /calendars/ada/bare/": created,
        });
        const properties = {
          displayName: "Tea & cake",
          description: "Afternoons",
          components: ["vevent"],
        };
        yield* run((client) =>
          Effect.all(
            [
              CalDav.makeCalendar(client, "calendars/ada/tea/", properties),
              CalDav.makeCalendar(client, "calendars/ada/cake/", {
                ...properties,
                method: "MKCALENDAR",
              }),
              CalDav.makeCalendar(client, "calendars/ada/bare/", { method: "MKCALENDAR" }),
            ],
            { concurrency: 1 },
          ),
        );
        const set =
          '<D:displayname>Tea &amp; cake</D:displayname><C:calendar-description>Afternoons</C:calendar-description><C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set></D:prop></D:set>';
        expect(seen[0]?.body).toContain(
          `<D:mkcol xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"`,
        );
        expect(seen[0]?.body).toContain(
          `<D:set><D:prop><D:resourcetype><D:collection/><C:calendar/></D:resourcetype>${set}`,
        );
        expect(seen[0]?.headers.get("content-type")).toBe("application/xml; charset=utf-8");
        expect(seen[1]?.body).toContain(`<C:mkcalendar xmlns:D="DAV:"`);
        expect(seen[1]?.body).toContain(`<D:set><D:prop>${set}`);
        expect(seen[2]?.body).toBe("");
      }),
    );

    it.effect("reads free-busy as a VCALENDAR, and fails on anything else", () =>
      Effect.gen(function* () {
        const freebusy = ICalendar.print({
          name: "VCALENDAR",
          properties: [],
          components: [
            {
              name: "VFREEBUSY",
              properties: [
                { name: "FREEBUSY", parameters: [], value: "20260310T090000Z/20260310T100000Z" },
              ],
              components: [],
            },
          ],
        });
        const { seen, run } = harness({
          "REPORT /cal/": () => new Response(freebusy, { status: 200 }),
        });
        const answer = yield* run((client) => CalDav.freeBusy(client, "cal/", range));
        expect(ICalendar.components(answer, "VFREEBUSY")).toHaveLength(1);
        expect(seen[0]?.body).toContain(
          '<C:free-busy-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:I="http://apple.com/ns/ical/"><C:time-range start="20260301T000000Z" end="20260401T000000Z"/></C:free-busy-query>',
        );
        const broken = harness({ "REPORT /cal/": () => new Response("oops", { status: 200 }) });
        expect(
          yield* reasonOf(broken.run((client) => CalDav.freeBusy(client, "cal/", range))),
        ).toBe("Protocol");
      }),
    );

    it.effect("gets and puts calendar objects as text/calendar", () =>
      Effect.gen(function* () {
        const data = event("g", "Prune");
        const { seen, run } = harness({
          "GET /cal/g.ics": () =>
            new Response(data, {
              status: 200,
              headers: { etag: '"9"', "content-type": "text/calendar" },
            }),
          "PUT /cal/g.ics": () => new Response(null, { status: 204, headers: { etag: '"10"' } }),
        });
        const object = yield* run((client) => CalDav.getObject(client, "cal/g.ics"));
        expect(object.etag).toEqual(Option.some('"9"'));
        expect(object.data).toBe(data);
        const calendar = yield* Effect.fromResult(object.calendar);
        const etag = yield* run((client) =>
          CalDav.putObject(client, "cal/g.ics", calendar, { ifMatch: '"9"' }),
        );
        expect(etag).toEqual(Option.some('"10"'));
        expect(seen[1]?.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
        expect(seen[1]?.headers.get("if-match")).toBe('"9"');
        expect(seen[1]?.body).toBe(data);
      }),
    );
  });
});

describe("CalDav.queryBody", () => {
  test("writes a query body without a range", () => {
    const body = CalDav.queryBody({ component: "vtodo", expand: true });
    expect(body).toContain('<C:comp-filter name="VTODO"/>');
    expect(body).toContain("<C:calendar-data/>");
  });
});
