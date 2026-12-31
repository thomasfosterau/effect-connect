/**
 * The server with a storage in memory, asked by this package's own clients
 * through a stub `HttpClient`, and by hand where they would never ask.
 */

import * as Context from "effect/Context";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { assert, describe, expect, it } from "vite-plus/test";
import * as CalDav from "../src/CalDav.ts";
import * as CardDav from "../src/CardDav.ts";
import * as DavDiscovery from "../src/DavDiscovery.ts";
import * as DavServer from "../src/DavServer.ts";
import * as DavStorage from "../src/DavStorage.ts";
import * as DavSync from "../src/DavSync.ts";
import * as DavXml from "../src/DavXml.ts";
import type { VCalendar, VEvent } from "../src/Model.ts";
import * as VCard from "../src/VCard.ts";
import * as WebDav from "../src/WebDav.ts";
import { runTest } from "./helpers/effect.ts";

const origin = "https://example.com";
const user = { id: "me@home", displayName: "Me", addresses: ["mailto:me@example.com"] };
const home = `${origin}/dav/me%40home/`;
const work = `${home}calendars/work/`;
const friends = `${home}addressbooks/friends/`;

interface Setup {
  readonly storage?: Partial<DavStorage.Service>;
  readonly maxSize?: number;
}

/** A server, and what a program sends to it. */
const start = async ({ storage: overrides = {}, ...options }: Setup = {}) => {
  const storage = await runTest(
    Effect.scoped(
      Effect.map(Layer.build(DavStorage.layerMemory), Context.get(DavStorage.DavStorage)),
    ),
  );
  const { handler } = HttpRouter.toWebHandler(
    Layer.mergeAll(
      HttpRouter.add("*", "/dav/*", DavServer.respond({ path: "/dav", user, ...options })),
      DavServer.wellKnown("/dav"),
    ).pipe(Layer.provideMerge(Layer.succeed(DavStorage.DavStorage, { ...storage, ...overrides }))),
    { disableLogger: true },
  );
  const client = HttpClient.make((request) =>
    HttpClientRequest.toWeb(request).pipe(
      Effect.flatMap((sent) => Effect.tryPromise({ try: () => handler(sent), catch: String })),
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
      Effect.orDie,
    ),
  );
  return {
    storage,
    /** Runs a program with a client of the server. */
    run: <A, E>(program: Effect.Effect<A, E, WebDav.WebDav>) =>
      runTest(
        program.pipe(
          Effect.provideServiceEffect(WebDav.WebDav, WebDav.make({ baseUrl: origin })),
          Effect.provideService(HttpClient.HttpClient, client),
        ),
      ),
    /** Sends one request, and gives the status, the headers and the body. */
    send: async (
      method: string,
      url: string,
      headers: { readonly [name: string]: string } = {},
      body?: string,
    ) => {
      const response = await handler(
        new Request(new URL(url, origin), {
          method,
          headers: {
            "content-type": url.endsWith(".vcf") ? "text/vcard" : "text/calendar",
            ...headers,
          },
          ...(body !== undefined && { body }),
        }),
      );
      return { status: response.status, headers: response.headers, body: await response.text() };
    },
  };
};

const event = (uid: string, more: Partial<VEvent> = {}): VEvent => ({
  component: "VEVENT",
  uid: { value: uid },
  dtstamp: { value: "20240101T000000Z" },
  dtstart: { value: "20240115T100000Z" },
  summary: { value: uid },
  ...more,
});

const holding = (...events: Array<VEvent>): VCalendar => ({
  component: "VCALENDAR",
  version: "2.0",
  prodid: { value: "-//effect-ical//Test//EN" },
  events,
});

const lines = (...text: ReadonlyArray<string>) => `${text.join("\r\n")}\r\n`;

const eventText = (uid: string, ...more: ReadonlyArray<string>) =>
  lines(
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//effect-ical//Test//EN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "DTSTAMP:20240101T000000Z",
    "DTSTART:20240115T100000Z",
    ...more,
    "END:VEVENT",
    "END:VCALENDAR",
  );

const cardText = (...more: ReadonlyArray<string>) =>
  lines("BEGIN:VCARD", "VERSION:4.0", "FN:Jane", ...more, "END:VCARD");

const zone = (tzid: string, offset: string) =>
  lines(
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//effect-ical//Test//EN",
    "BEGIN:VTIMEZONE",
    `TZID:${tzid}`,
    "BEGIN:STANDARD",
    "DTSTART:19700101T000000",
    `TZOFFSETFROM:${offset}`,
    `TZOFFSETTO:${offset}`,
    "END:STANDARD",
    "END:VTIMEZONE",
    "END:VCALENDAR",
  );

/** A server with a calendar and an address book. */
const startWithBoth = async (setup?: Setup) => {
  const server = await start(setup);
  await server.run(
    Effect.andThen(
      CalDav.makeCalendar(work, { displayName: "Wörk" }),
      CardDav.makeAddressBook(friends, { displayName: "Friends" }),
    ),
  );
  return server;
};

const collect = (
  collection: string,
  state: DavSync.SyncState,
  options: DavSync.Options = { data: "calendar" },
) =>
  DavSync.sync(collection, state, options).pipe(
    Stream.runCollect,
    Effect.map((batches) => ({
      changed: Array.flatMap(batches, (batch) => batch.changed),
      deleted: Array.flatMap(batches, (batch) => batch.deleted),
      failed: Array.flatMap(batches, (batch) => batch.failed),
      isExpired: Array.some(batches, (batch) => batch.hasExpiredToken),
      state: batches.at(-1)?.state ?? state,
    })),
  );

const proppatch = (instructions: string) =>
  `<D:propertyupdate xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:X="urn:x">${instructions}</D:propertyupdate>`;

const statuses = async (body: string) => {
  const { responses } = await runTest(DavXml.parseMultistatus(body));
  return Array.map(responses, ({ href, status, propstats }) => ({
    href,
    ...(status !== undefined && { status }),
    props: Array.flatMap(propstats, (propstat) =>
      Array.map(propstat.props, ({ name }) => `${name.local} ${propstat.status}`),
    ),
  }));
};

const conditionsIn = async ({ body }: { readonly body: string }) =>
  Array.map(await runTest(DavXml.parseError(body)), ({ name }) => name.local);

const mkcol = (type: string) =>
  `<D:mkcol xmlns:D="DAV:" xmlns:R="urn:ietf:params:xml:ns:carddav"><D:set><D:prop><D:resourcetype><D:collection/>${type}</D:resourcetype></D:prop></D:set></D:mkcol>`;

/** Lets another program write just after the server has read an object. */
const startWithRival = async (rival: string) => {
  const waiting = { isLeft: true };
  const server = await startWithBoth();
  const id = { owner: user.id, kind: "calendar" as const, name: "work" };
  const { send } = await start({
    storage: {
      ...server.storage,
      read: (at, names) =>
        Effect.tap(server.storage.read(at, names), (objects) => {
          if (!waiting.isLeft) {
            return Effect.void;
          }
          waiting.isLeft = false;
          return Effect.orDie(
            server.storage.write(
              id,
              { name: "one.ics", uid: "one", text: rival, size: rival.length },
              Option.map(Array.head(objects), ({ version }) => version),
            ),
          );
        }),
    },
  });
  return send;
};

const gone = () => new DavStorage.DavStorageConflict({ message: "gone" });

describe("finding the account", () => {
  it.each(["caldav", "carddav"] as const)("is found for %s from the domain", async (service) => {
    const { run } = await start();
    const account = await run(DavDiscovery.discover(`${origin}/`, { service }));
    expect(account).toMatchObject({
      principal: home,
      homes: [`${home}${service === "caldav" ? "calendars" : "addressbooks"}/`],
      addresses: user.addresses,
    });
  });

  it("lists what is in each resource, from the root down", async () => {
    const { send } = await startWithBoth();
    const members = async (path: string) =>
      Array.map(
        await statuses((await send("PROPFIND", path, { depth: "1" })).body),
        ({ href }) => href,
      );
    const me = "/dav/me%40home/";
    expect(await members("/dav")).toEqual(["/dav/", me]);
    expect(await members(me)).toEqual([me, `${me}calendars/`, `${me}addressbooks/`]);
    expect(await members(`${me}calendars/`)).toEqual([`${me}calendars/`, `${me}calendars/work/`]);
  });

  it("says that nothing is there for other users and other paths", async () => {
    const { send } = await startWithBoth();
    const paths = [
      "/dav/you/",
      "/dav/you/calendars/work/",
      "/dav/me%40home/files/",
      "/dav/me%40home/calendars/none/",
      "/dav/me%40home/calendars/work/none.ics",
      "/dav/me%40home/calendars/work/a/b",
      "/dav/%ff/",
    ];
    const answers = await Promise.all(paths.map((path) => send("PROPFIND", path, { depth: "0" })));
    expect(answers.map(({ status }) => status)).toEqual(paths.map(() => 404));
  });
});

describe("collections", () => {
  it("makes, changes, lists and deletes a calendar", async () => {
    const { run } = await start();
    const { listed, after } = await run(
      Effect.gen(function* () {
        yield* CalDav.makeCalendar(work, {
          displayName: "Wörk & <play>",
          color: "#FF0000FF",
          order: 2,
          components: ["VEVENT"],
        });
        yield* CalDav.updateCalendar(work, { description: "Both", displayName: "Work" });
        const calendars = yield* CalDav.listCalendars(`${home}calendars/`);
        yield* (yield* WebDav.WebDav).delete(work);

        return { listed: calendars, after: yield* CalDav.listCalendars(`${home}calendars/`) };
      }),
    );
    expect(listed).toMatchObject([
      {
        url: work,
        displayName: "Work",
        description: "Both",
        color: "#FF0000FF",
        order: 2,
        components: ["VEVENT"],
        canWrite: true,
      },
    ]);
    expect(after).toEqual([]);
  });

  it("does not make a collection twice, in the wrong place, or of no kind", async () => {
    const { send } = await startWithBoth();
    const cases = [
      await send("MKCALENDAR", work),
      await send("MKCALENDAR", `${home}addressbooks/x/`),
      await send("MKCOL", `${home}calendars/x/`),
      await send("MKCOL", `${home}calendars/x/`, {}, mkcol("<R:addressbook/>")),
      await send("MKCALENDAR", `${home}calendars/a%2Fb/`),
      await send("MKCALENDAR", `${work}nested/`),
    ];
    expect(cases.map(({ status }) => status)).toEqual([403, 403, 403, 403, 403, 403]);
    expect(await Promise.all(cases.slice(0, 4).map(conditionsIn))).toEqual([
      ["resource-must-be-null"],
      ["calendar-collection-location-ok"],
      ["valid-resourcetype"],
      ["valid-resourcetype"],
    ]);
    expect((await send("MKCOL", friends, {}, mkcol("<R:addressbook/>"))).status).toBe(405);
  });

  it("refuses to make a calendar with a property that it cannot have", async () => {
    const { send } = await start();
    const make = (property: string) =>
      send(
        "MKCALENDAR",
        work,
        {},
        `<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:set><D:prop>${property}</D:prop></D:set></C:mkcalendar>`,
      );
    expect(await conditionsIn(await make("<D:getetag>1</D:getetag>"))).toEqual([
      "cannot-modify-protected-property",
    ]);
    expect(
      await conditionsIn(await make("<C:calendar-timezone>Hobart</C:calendar-timezone>")),
    ).toEqual(["valid-calendar-data"]);
  });

  it("sets and removes properties in order, also those it does not know", async () => {
    const { send } = await startWithBoth();
    const changed = await send(
      "PROPPATCH",
      work,
      {},
      proppatch(
        `<D:set><D:prop><X:a>1</X:a><X:b><X:c d="e"/>text</X:b></D:prop></D:set>
         <D:remove><D:prop><X:a/><D:displayname/></D:prop></D:remove>`,
      ),
    );
    expect((await statuses(changed.body))[0]?.props).toEqual([
      "a 200",
      "b 200",
      "a 200",
      "displayname 200",
    ]);
    const { body } = await send(
      "PROPFIND",
      work,
      { depth: "0" },
      `<propfind xmlns="DAV:" xmlns:X="urn:x"><prop><X:a/><X:b/><displayname/></prop></propfind>`,
    );
    expect((await statuses(body))[0]?.props).toEqual(["b 200", "a 404", "displayname 404"]);
    expect(body).toMatch(/<(\w+):c d="e"\/>text/);
  });

  it("changes no property when it refuses one", async () => {
    const { send, run } = await startWithBoth();
    const { status, body } = await send(
      "PROPPATCH",
      work,
      {},
      proppatch(
        `<D:set><D:prop><D:displayname>New</D:displayname><D:getetag>1</D:getetag></D:prop></D:set>
         <D:set><D:prop><C:calendar-timezone>x</C:calendar-timezone></D:prop></D:set>`,
      ),
    );
    expect(status).toBe(207);
    expect((await statuses(body))[0]?.props).toEqual([
      "getetag 403",
      "calendar-timezone 403",
      "displayname 424",
    ]);
    expect((await run(CalDav.listCalendars(`${home}calendars/`)))[0]?.displayName).toBe("Wörk");
  });

  it("answers a request for all properties, or for their names", async () => {
    const { send } = await startWithBoth();
    const all = await send("PROPFIND", work, { depth: "0" });
    expect((await statuses(all.body))[0]?.props).toEqual(["resourcetype 200", "displayname 200"]);
    const included = await send(
      "PROPFIND",
      work,
      { depth: "0" },
      `<propfind xmlns="DAV:"><allprop/><include><sync-token/></include></propfind>`,
    );
    expect((await statuses(included.body))[0]?.props).toContain("sync-token 200");
    const names = await send(
      "PROPFIND",
      work,
      { depth: "0" },
      `<propfind xmlns="DAV:"><propname/></propfind>`,
    );
    expect((await statuses(names.body))[0]?.props).toContain("supported-report-set 200");
    expect(names.body).not.toContain("Wörk");
  });

  it("lists no whole tree", async () => {
    const { send } = await start();
    expect(await conditionsIn(await send("PROPFIND", "/dav/"))).toEqual(["propfind-finite-depth"]);
  });
});

describe("objects", () => {
  it("stores an object as it was written, and replaces it only as it was read", async () => {
    const { run } = await startWithBoth();
    await run(
      Effect.gen(function* () {
        const { url, etag = "" } = yield* CalDav.createObject(work, holding(event("one")));
        expect(etag).toMatch(/^"[^"]+"$/);
        const changed = holding(event("one", { summary: { value: "changed" } }));
        const updated = yield* CalDav.updateObject({ url, etag, calendar: changed });
        expect(updated.etag).not.toBe(etag);
        const read = yield* CalDav.getObject(url);
        expect(read.etag).toBe(updated.etag);
        expect(read.calendar.events?.[0]?.summary?.value).toBe("changed");

        const stale = yield* Effect.flip(CalDav.updateObject({ url, etag, calendar: changed }));
        expect(stale._tag).toBe("DavPreconditionFailed");
        const again = yield* Effect.flip(CalDav.createObject(work, holding(event("one"))));
        expect(again._tag).toBe("DavPreconditionFailed");

        const { objects, failed } = yield* CalDav.getObjects(work, [url, `${work}none.ics`]);
        expect(Array.map(objects, (object) => object.etag)).toEqual([updated.etag]);
        expect(failed).toMatchObject([{ url: `${work}none.ics`, status: 404 }]);
      }),
    );
  });

  it("stores cards", async () => {
    const { run } = await startWithBoth();
    const found = await run(
      Effect.gen(function* () {
        const books = yield* CardDav.listAddressBooks(`${home}addressbooks/`);
        const [book] = books;
        assert(book !== undefined);
        const jane = { ...VCard.make("Zoë"), uid: { value: "urn:uuid:café 1" } };
        const { url } = yield* CardDav.createCard(book, jane);
        return yield* CardDav.getCards(book, [url]);
      }),
    );
    expect(Array.map(found.cards, ({ card }) => card.fn[0].value)).toEqual(["Zoë"]);
  });

  it("gives an object, or says that the program has it already", async () => {
    const { send } = await startWithBoth();
    const text = eventText("one", "SUMMARY:Zoë");
    const type = { "content-type": "text/calendar; charset=UTF-8" };
    const written = await send("PUT", `${work}one.ics`, type, text);
    expect(written.status).toBe(201);
    const etag = written.headers.get("etag") ?? "";
    const got = await send("GET", `${work}one.ics`);
    expect(got).toMatchObject({ status: 200, body: text });
    expect(got.headers.get("etag")).toBe(etag);
    expect(got.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    const known = await send("GET", `${work}one.ics`, { "if-none-match": `"x", W/${etag}` });
    expect(known).toMatchObject({ status: 304, body: "" });
    expect((await send("GET", `${work}one.ics`, { "if-match": `"x"` })).status).toBe(412);
    expect((await send("GET", `${work}none.ics`)).status).toBe(404);
    const { body } = await send("PROPFIND", `${work}one.ics`, { depth: "0" });
    expect(body).toContain(`getcontentlength>${new Blob([text]).size}<`);
    expect((await send("PUT", `${work}one.ics`, type, text)).status).toBe(204);
  });

  it.each([
    ["text that is not a calendar", "hello", "valid-calendar-data"],
    [
      "an event that breaks RFC 5545",
      eventText("one", "DTEND:20240115T110000Z", "DURATION:PT1H"),
      "valid-calendar-data",
    ],
    ["a control character", eventText("one", "SUMMARY:a\u0001b"), "valid-calendar-data"],
    [
      "a message",
      eventText("one").replace("BEGIN:VEVENT", "METHOD:REQUEST\r\nBEGIN:VEVENT"),
      "valid-calendar-object-resource",
    ],
    ["no UID", eventText("one").replace("UID:one\r\n", "UID:\r\n"), "valid-calendar-data"],
    [
      "a component that the calendar does not take",
      eventText("one").replaceAll("VEVENT", "VTODO"),
      "supported-calendar-component",
    ],
  ])("refuses %s", async (_, text, condition) => {
    const { run, send } = await start();
    await run(CalDav.makeCalendar(work, { components: ["VEVENT"] }));
    const answer = await send("PUT", `${work}one.ics`, {}, text);
    expect(answer.status).toBe(403);
    expect(await conditionsIn(answer)).toEqual([condition]);
  });

  it.each([
    ["text that is not a card", "hello"],
    ["a card that breaks off", "BEGIN:VCARD\r\n"],
    ["two cards", `${cardText("UID:1")}${cardText("UID:2")}`],
    ["a card without a UID", cardText()],
    ["a card that breaks RFC 6350", cardText("UID:1", "UID:2")],
  ])("refuses %s in an address book", async (_, text) => {
    const { send } = await startWithBoth();
    const answer = await send("PUT", `${friends}one.vcf`, {}, text);
    expect(await conditionsIn(answer)).toEqual(["valid-address-data"]);
  });

  it("refuses other types, names that look like paths, and objects in nothing", async () => {
    const { send } = await startWithBoth({ maxSize: 1000 });
    const put = async (url: string, type: string, text = eventText("one")) =>
      (await send("PUT", url, { "content-type": type }, text)).status;
    expect(await put(`${work}one.ics`, "text/vcard")).toBe(415);
    expect(await put(`${work}one.ics`, "text/calendar; charset=iso-8859-1")).toBe(415);
    expect(await put(`${work}..%2fone.ics`, "text/calendar")).toBe(403);
    expect(await put(`${home}calendars/none/one.ics`, "text/calendar")).toBe(409);
    expect(await put(work, "text/calendar")).toBe(405);
    const long = eventText("one", `SUMMARY:${"a".repeat(1000)}`);
    expect(await put(`${work}one.ics`, "text/calendar", long)).toBe(413);
  });

  it("gives a UID to one object only, and says which has it", async () => {
    const { send, run } = await startWithBoth();
    await send("PUT", `${work}one.ics`, {}, eventText("two"));
    const conflict = await run(Effect.flip(CalDav.createObject(work, holding(event("two")))));
    expect(conflict).toMatchObject({ _tag: "CalendarUidConflict", existing: `${work}one.ics` });
    const other = await send("PUT", `${work}one.ics`, {}, eventText("one"));
    expect(other.status).toBe(409);
    expect(await conditionsIn(other)).toEqual(["no-uid-conflict"]);
  });

  it("deletes an object only as it was read", async () => {
    const { send } = await startWithBoth();
    await send("PUT", `${work}one.ics`, {}, eventText("one"));
    const remove = async (headers = {}) => (await send("DELETE", `${work}one.ics`, headers)).status;
    expect(await remove({ "if-match": `"x"` })).toBe(412);
    expect(await remove({ if: "(<urn:uuid:1>)" })).toBe(412);
    expect(await remove({ "if-match": "*" })).toBe(204);
    expect(await remove()).toBe(404);
    expect((await send("DELETE", home)).status).toBe(405);
  });
});

describe("writes at the same time", () => {
  it("does not lose the other write when the program set a condition", async () => {
    const send = await startWithRival(eventText("one", "SUMMARY:theirs"));
    const mine = eventText("one", "SUMMARY:mine");
    const { status } = await send("PUT", `${work}one.ics`, { "if-none-match": "*" }, mine);
    expect(status).toBe(412);
    expect((await send("GET", `${work}one.ics`)).body).toContain("theirs");
  });

  it("tries again when it did not", async () => {
    const send = await startWithRival(eventText("one", "SUMMARY:theirs"));
    const { status } = await send("PUT", `${work}one.ics`, {}, eventText("one", "SUMMARY:mine"));
    expect(status).toBe(204);
    expect((await send("GET", `${work}one.ics`)).body).toContain("mine");
  });

  it("gives up when that never ends", async () => {
    const { send } = await startWithBoth({
      storage: { write: () => new DavStorage.DavStorageConflict({ message: "busy" }) },
    });
    expect((await send("PUT", `${work}one.ics`, {}, eventText("one"))).status).toBe(503);
  });
});

describe("sync", () => {
  it("gives the changes since the last time", async () => {
    const { run } = await startWithBoth();
    await run(
      Effect.gen(function* () {
        const one = yield* CalDav.createObject(work, holding(event("one")));
        const two = yield* CalDav.createObject(work, holding(event("two")));
        const first = yield* collect(work, DavSync.empty);
        expect(Array.map(first.changed, ({ url }) => url)).toEqual([one.url, two.url]);
        expect((yield* collect(work, first.state)).changed).toEqual([]);

        const calendar = holding(event("one", { summary: { value: "changed" } }));
        yield* CalDav.updateObject({ url: one.url, etag: one.etag ?? "", calendar });
        yield* (yield* WebDav.WebDav).delete(two.url);
        const second = yield* collect(work, first.state);
        expect(Array.map(second.changed, ({ data }) => data)).toEqual([
          expect.stringContaining("SUMMARY:changed"),
        ]);
        expect(second).toMatchObject({ deleted: [two.url], failed: [], isExpired: false });
      }),
    );
  });

  it("refuses a token of another server, or from before the calendar was made again", async () => {
    const { run } = await startWithBoth();
    await run(
      Effect.gen(function* () {
        yield* CalDav.createObject(work, holding(event("one")));
        const { state } = yield* collect(work, DavSync.empty);
        const syncTokens = ["http://example.com/1", "urn:x-effect-ical:sync:other-1"];
        yield* Effect.forEach(
          syncTokens,
          (syncToken) =>
            Effect.map(collect(work, { ...state, syncToken }), (expired) => {
              expect(expired).toMatchObject({ isExpired: true, changed: [], deleted: [] });
            }),
          { concurrency: 1 },
        );
        yield* (yield* WebDav.WebDav).delete(work);
        yield* CalDav.makeCalendar(work);
        const { isExpired, deleted } = yield* collect(work, state);
        expect({ isExpired, deleted }).toEqual({ isExpired: true, deleted: [`${work}one.ics`] });
      }),
    );
  });

  it("gives a long list in parts", async () => {
    const { run } = await startWithBoth();
    const names = ["a", "b", "c"];
    const parts = await run(
      Effect.gen(function* () {
        yield* Effect.forEach(names, (uid) => CalDav.createObject(work, holding(event(uid))), {
          concurrency: 1,
        });
        const dav = yield* WebDav.WebDav;
        const page = (syncToken: string) =>
          dav.report(
            work,
            DavXml.syncCollection({
              prop: [DavXml.getEtag, DavXml.calendarData],
              syncToken,
              limit: 2,
            }),
          );
        const first = yield* page("");

        return [first, yield* page(first.syncToken ?? "")];
      }),
    );
    const found = Array.map(parts, ({ responses }) =>
      Array.map(responses, ({ url, status = 200 }) => [url, status]),
    );
    expect(found).toEqual([
      [
        [`${work}a.ics`, 200],
        [`${work}b.ics`, 200],
        [work, 507],
      ],
      [[`${work}c.ics`, 200]],
    ]);
  });
});

describe("other requests", () => {
  it("says what it can do", async () => {
    const { send } = await startWithBoth();
    const { status, headers } = await send("OPTIONS", work);
    expect(status).toBe(204);
    expect(headers.get("dav")).toContain("calendar-access");
    const refused = await send("MOVE", work);
    expect(refused.status).toBe(405);
    expect(refused.headers.get("allow")).toBe(headers.get("allow"));
    expect((await send("GET", work)).status).toBe(405);
    expect((await send("PROPPATCH", home)).status).toBe(405);
    expect((await send("REPORT", home)).status).toBe(405);
    expect((await send("MKCOL", home)).status).toBe(405);
  });

  it("refuses bodies that it cannot read, and reports that it does not have", async () => {
    const { send } = await startWithBoth();
    const depth = { depth: "0" };
    expect((await send("PROPFIND", work, depth, "<propfind")).status).toBe(400);
    expect((await send("PROPFIND", work, depth, "<a/>")).status).toBe(400);
    const reports = [
      `<X:other xmlns:X="urn:x"/>`,
      `<R:addressbook-query xmlns:R="urn:ietf:params:xml:ns:carddav"/>`,
      `<R:addressbook-multiget xmlns:R="urn:ietf:params:xml:ns:carddav"/>`,
    ];
    const answers = await Promise.all(reports.map((body) => send("REPORT", work, {}, body)));
    expect(await Promise.all(answers.map(conditionsIn))).toEqual([
      ["supported-report"],
      ["supported-report"],
      ["supported-report"],
    ]);
  });

  it("refuses searches that it does not understand", async () => {
    const { send } = await startWithBoth();
    const search = async (url: string, inner: string, name = "calendar-query") =>
      conditionsIn(
        await send(
          "REPORT",
          url,
          {},
          `<C:${name} xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:${url === work ? "caldav" : "carddav"}">${inner}</C:${name}>`,
        ),
      );
    expect(await search(work, "")).toEqual(["valid-filter"]);
    expect(await search(work, `<C:filter><C:comp-filter/></C:filter>`)).toEqual(["valid-filter"]);
    const all = `<C:filter><C:comp-filter name="VCALENDAR"/></C:filter>`;
    const unknown = all.replace(
      "/>",
      `><C:prop-filter name="X"><C:text-match collation="i;x">a</C:text-match></C:prop-filter></C:comp-filter>`,
    );
    expect(await search(work, unknown)).toEqual(["supported-collation"]);
    const expand = `<D:prop><C:calendar-data><C:expand start="20240101T000000Z"/></C:calendar-data></D:prop>`;
    expect(await search(work, `${expand}${all}`)).toEqual(["valid-filter"]);
    expect(await search(work, "<C:time-range/>", "free-busy-query")).toEqual(["valid-filter"]);
    expect(
      await search(friends, "<C:filter><C:prop-filter/></C:filter>", "addressbook-query"),
    ).toEqual(["supported-filter"]);
  });

  it("reads times without a zone in the zone of the request, then of the calendar", async () => {
    const { run } = await startWithBoth();
    const counts = await run(
      Effect.gen(function* () {
        yield* CalDav.createObject(
          work,
          holding(event("floating", { dtstart: { value: "20240115T100000" } })),
        );
        const find = (hour: string, timezone?: string) =>
          Effect.map(
            CalDav.queryObjects(work, {
              filter: {
                name: "VEVENT",
                timeRange: { start: `20240115T${hour}0000Z`, end: `20240115T${hour}0100Z` },
              },
              ...(timezone !== undefined && { timezone }),
            }),
            ({ objects }) => objects.length,
          );
        const inUtc = yield* find("10");
        yield* CalDav.updateCalendar(work, { timezone: zone("Two", "+0200") });

        return [inUtc, yield* find("10"), yield* find("08"), yield* find("05", zone("X", "+0500"))];
      }),
    );
    expect(counts).toEqual([1, 0, 1, 1]);
  });

  it("gives an object whose dates make no sense whole", async () => {
    const { storage, run } = await startWithBoth();
    const broken = eventText("broken").replace("DTSTART:20240115T100000Z", "DTSTART:soon");
    const id = { owner: user.id, kind: "calendar", name: "work" } as const;
    await runTest(
      storage.write(
        id,
        { name: "broken.ics", text: broken, size: broken.length, uid: "broken" },
        Option.none(),
      ),
    );
    const span = { start: "20240101T000000Z", end: "20240201T000000Z" };
    const { objects } = await run(
      CalDav.queryObjects(work, { filter: { name: "VEVENT", timeRange: span }, expand: span }),
    );
    expect(Array.map(objects, ({ calendar }) => calendar.events?.[0]?.dtstart)).toEqual([
      { value: "soon" },
    ]);
    expect(await run(CalDav.freeBusy(work, span))).toHaveLength(1);
  });

  it("does not count out a rule with too many occurrences", async () => {
    const { run } = await startWithBoth();
    const span = { start: "20240101T000000Z", end: "20250101T000000Z" };
    const errors = await run(
      Effect.gen(function* () {
        yield* CalDav.createObject(
          work,
          holding(event("often", { rrule: { value: "FREQ=SECONDLY" } })),
        );

        return [
          yield* Effect.flip(CalDav.queryObjects(work, { expand: span })),
          yield* Effect.flip(CalDav.freeBusy(work, span)),
        ];
      }),
    );
    expect(errors).toMatchObject([{ status: 403 }, { status: 403 }]);
  });

  it("gives as many cards as were asked, and says that there are more", async () => {
    const { send, run } = await startWithBoth();
    await Promise.all(
      Array.map(["a", "b", "c"], (uid) =>
        send("PUT", `${friends}${uid}.vcf`, {}, cardText(`UID:${uid}`)),
      ),
    );
    const book = { url: friends };
    const [some, all] = await run(
      Effect.forEach([2, 3], (limit) => CardDav.queryCards(book, { limit }), { concurrency: 1 }),
    );
    expect(some).toMatchObject({ isTruncated: true, cards: { length: 2 } });
    expect(all).toMatchObject({ isTruncated: false, cards: { length: 3 } });
  });

  it("gives with a multiget only objects of the calendar that was asked", async () => {
    const { send } = await startWithBoth();
    await send("PUT", `${work}one.ics`, {}, eventText("one"));
    const hrefs = [
      `${work}one.ics`,
      "/dav/me%40home/calendars/other/one.ics",
      "/dav/you/calendars/work/one.ics",
      work,
    ];
    const { body } = await send(
      "REPORT",
      work,
      {},
      `<C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><C:calendar-data/></D:prop>${hrefs
        .map((href) => `<D:href>${href}</D:href>`)
        .join("")}</C:calendar-multiget>`,
    );
    expect(Array.map(await statuses(body), ({ status = 200 }) => status)).toEqual([
      200, 404, 404, 404,
    ]);
    expect(body).toContain("UID:one");
  });

  it("fails when the storage does", async () => {
    const { send } = await start({
      storage: { collection: () => new DavStorage.DavStorageError({ message: "down" }) },
    });
    expect((await send("PROPFIND", work, { depth: "0" })).status).toBe(500);
  });

  it("answers for a collection that goes away in between", async () => {
    const { send } = await start({
      storage: {
        makeCollection: gone,
        updateProperties: gone,
        collection: ({ name }) =>
          Effect.succeedSome({ name, properties: [], revision: "1" }).pipe(
            Effect.map(Option.filter(() => name === "work")),
          ),
      },
    });
    const change = proppatch("<D:remove><D:prop><X:a/></D:prop></D:remove>");
    expect((await send("PROPPATCH", work, {}, change)).status).toBe(404);
    expect((await send("MKCALENDAR", `${home}calendars/new/`)).status).toBe(403);
  });
});
