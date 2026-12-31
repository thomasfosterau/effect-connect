/**
 * `CalDav`: what each operation asks for, how a calendar is split into the
 * objects a server stores, and that a write never replaces or loses an event by
 * accident. Integration tests with a stub `HttpClient`.
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";
import * as CalDav from "../src/CalDav.ts";
import { encodeSync } from "../src/Encoder.ts";
import type { VCalendar, VEvent } from "../src/Model.ts";
import { fail, found, multistatus, origin, refused, succeed } from "./helpers/dav.ts";

const work = `${origin}/cal/work/`;

const span = { start: "20240101T000000Z", end: "20240201T000000Z" };

const event = (uid: string, more: Partial<VEvent> = {}): VEvent => ({
  component: "VEVENT",
  uid: { value: uid },
  dtstamp: { value: "20240101T000000Z" },
  dtstart: { value: "20240115T100000Z" },
  ...more,
});

const calendarOf = (more: Partial<VCalendar>): VCalendar => ({
  component: "VCALENDAR",
  version: "2.0",
  prodid: { value: "-//Test//EN" },
  ...more,
});

const stored = (name: string, calendar: VCalendar) =>
  found(
    `/cal/work/${name}`,
    `<getetag>"${name}"</getetag><C:calendar-data>${encodeSync(calendar)}</C:calendar-data>`,
  );

describe("calendars", () => {
  it("lists them, and says which take new events", async () => {
    const { value, sent } = await succeed(
      multistatus(
        [
          found("/cal/", "<resourcetype><collection/></resourcetype>"),
          found(
            "/cal/work/",
            `<resourcetype><collection/><C:calendar/></resourcetype>
             <displayname>Work</displayname>
             <C:calendar-description>Meetings</C:calendar-description>
             <A:calendar-color>#FF0000FF</A:calendar-color>
             <A:calendar-order>2</A:calendar-order>
             <C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>
             <C:calendar-timezone>BEGIN:VCALENDAR</C:calendar-timezone>
             <current-user-privilege-set><privilege><read/></privilege><privilege><write/></privilege></current-user-privilege-set>
             <S:getctag>c1</S:getctag><sync-token>t1</sync-token>`,
          ),
          found(
            "/cal/holidays/",
            `<resourcetype><collection/><C:calendar/></resourcetype>
             <A:calendar-order>first</A:calendar-order>
             <current-user-privilege-set><privilege><read/></privilege></current-user-privilege-set>`,
          ),
          found("/cal/plain/", "<resourcetype><collection/><C:calendar/></resourcetype>"),
        ].join(""),
      ),
      CalDav.listCalendars("/cal/"),
    );
    expect(value).toEqual([
      {
        url: work,
        components: ["VEVENT"],
        canWrite: true,
        displayName: "Work",
        description: "Meetings",
        color: "#FF0000FF",
        order: 2,
        timezone: "BEGIN:VCALENDAR",
        ctag: "c1",
        syncToken: "t1",
      },
      { url: `${origin}/cal/holidays/`, components: [], canWrite: false },
      { url: `${origin}/cal/plain/`, components: [], canWrite: true },
    ]);
    expect(sent[0]).toMatchObject({ method: "PROPFIND", headers: { depth: "1" } });
  });

  it("makes one, with MKCOL where the server has no MKCALENDAR", async () => {
    const make = CalDav.makeCalendar("/cal/new/", {
      displayName: "New",
      order: 3,
      components: ["VTODO"],
    });
    const direct = await succeed(new Response(null, { status: 201 }), make);
    expect(Array.map(direct.sent, ({ method }) => method)).toEqual(["MKCALENDAR"]);
    expect(direct.sent[0]?.body).toContain('<C:comp name="VTODO"/>');
    expect(direct.sent[0]?.body).toContain("<A:calendar-order>3</A:calendar-order>");
    const { sent } = await succeed(
      [new Response(null, { status: 501 }), new Response(null, { status: 201 })],
      make,
    );
    expect(Array.map(sent, ({ method }) => method)).toEqual(["MKCALENDAR", "MKCOL"]);
    expect(sent[1]?.body).toContain("<C:calendar/>");
    expect(sent[1]?.body).toContain('<C:comp name="VTODO"/>');
  });

  it("makes one with MKCOL where fetch refuses MKCALENDAR, as Cloudflare Workers' does", async () => {
    const { sent } = await succeed(
      [
        new TypeError("Invalid HTTP method string: MKCALENDAR"),
        new Response(null, { status: 201 }),
      ],
      CalDav.makeCalendar("/cal/new/"),
    );
    expect(Array.map(sent, ({ method }) => method)).toEqual(["MKCALENDAR", "MKCOL"]);
  });

  it("does not try MKCOL when the network fails", async () => {
    const { error, sent } = await fail(
      new TypeError("fetch failed"),
      CalDav.makeCalendar("/cal/new/"),
    );
    expect(error).toMatchObject({ _tag: "HttpClientError" });
    expect(sent).toHaveLength(1);
  });

  it("does not try MKCOL after another refusal", async () => {
    const { error, sent } = await fail(
      new Response(null, { status: 403 }),
      CalDav.makeCalendar("/cal/new/"),
    );
    expect(error).toMatchObject({ _tag: "DavForbidden" });
    expect(sent).toHaveLength(1);
  });

  it("fails when the server refuses a change", async () => {
    const { error } = await fail(
      multistatus(found("/cal/work/", "<A:calendar-color/>", "403 Forbidden")),
      CalDav.updateCalendar(work, { color: "red" }),
    );
    expect(error).toMatchObject({
      _tag: "CalDavError",
      message: "The server refused the change: calendar-color (403)",
    });
  });
});

describe("reading objects", () => {
  it("reads one, and fails for one that is not iCalendar", async () => {
    const { value } = await succeed(
      new Response(encodeSync(calendarOf({ events: [event("a")] })), { headers: { etag: '"1"' } }),
      CalDav.getObject(`${work}a.ics`),
    );
    expect(value).toMatchObject({ etag: '"1"', calendar: { events: [{ uid: { value: "a" } }] } });
    const { error } = await fail(new Response("<html>"), CalDav.getObject(`${work}a.ics`));
    expect(error).toMatchObject({ _tag: "ParseError" });
  });

  it("searches", async () => {
    const { value, sent } = await succeed(
      multistatus(
        [
          stored("a.ics", calendarOf({ events: [event("a")] })),
          found("/cal/work/bad.ics", "<C:calendar-data>nonsense</C:calendar-data>"),
          refused("/cal/work/", "507 Insufficient Storage"),
        ].join(""),
      ),
      CalDav.queryObjects(work, { filter: { name: "VEVENT", timeRange: span } }),
    );
    expect(value).toMatchObject({
      objects: [{ url: `${work}a.ics`, etag: '"a.ics"' }],
      failed: [{ url: `${work}bad.ics` }],
      isTruncated: true,
    });
    expect(sent[0]).toMatchObject({ method: "REPORT", headers: { depth: "1" } });
    expect(sent[0]?.body).toContain(
      '<C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT">',
    );
  });

  it.each([
    ["expand", { expand: span }],
    ["limit-recurrence-set", { limitInstances: span }],
  ])("gives no ETag with %s, so that a part cannot be written back", async (name, query) => {
    const { value, sent } = await succeed(
      multistatus(
        found(
          "/cal/work/a.ics",
          `<C:calendar-data>${encodeSync(calendarOf({ events: [event("a")] }))}</C:calendar-data>`,
        ),
      ),
      CalDav.queryObjects(work, query),
    );
    expect(value.objects[0]).not.toHaveProperty("etag");
    expect(sent[0]?.body).toContain(
      `<C:calendar-data><C:${name} start="${span.start}" end="${span.end}"/></C:calendar-data>`,
    );
    expect(sent[0]?.body).not.toContain("getetag");
  });

  it("reads several, and reports one that is gone", async () => {
    const { value } = await succeed(
      multistatus(
        stored("a.ics", calendarOf({ events: [event("a")] })) +
          refused("/cal/work/b.ics", "404 Not Found"),
      ),
      CalDav.getObjects(work, [`${work}a.ics`, `${work}b.ics`]),
    );
    expect(value).toMatchObject({
      objects: [{ url: `${work}a.ics` }],
      failed: [{ url: `${work}b.ics`, status: 404 }],
    });
  });

  it("says when the user is busy", async () => {
    const { value, sent } = await succeed(
      new Response(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VFREEBUSY\r\nFREEBUSY:20240115T100000Z/PT1H\r\nEND:VFREEBUSY\r\nEND:VCALENDAR\r\n",
      ),
      CalDav.freeBusy(work, span),
    );
    expect(value).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: "REPORT", headers: { depth: "1" } });
  });
});

describe("splitting a calendar", () => {
  it("keeps the instances of an event together, and loses nothing but METHOD", () => {
    const zone = { component: "VTIMEZONE", tzid: { value: "X" } } as const;
    const moved = event("a", { recurid: { value: "20240116T100000Z" } });
    const available = {
      component: "VAVAILABILITY",
      properties: [{ name: "UID", parameters: [], value: "a" }],
    };
    const objects = CalDav.splitByUid(
      calendarOf({
        method: { value: "PUBLISH" },
        name: { value: "Work" },
        timezones: [zone],
        events: [event("a"), event("b"), moved],
        todos: [{ component: "VTODO", uid: { value: "a" } }],
        components: [available],
      }),
    );
    const shared = calendarOf({ name: { value: "Work" }, timezones: [zone] });
    expect(objects).toEqual([
      { ...shared, events: [event("a"), moved] },
      { ...shared, events: [event("b")] },
      { ...shared, todos: [{ component: "VTODO", uid: { value: "a" } }] },
      { ...shared, components: [available] },
    ]);
  });

  it("puts each component without a UID by itself", () => {
    const todo = { component: "VTODO" } as const;
    expect(CalDav.splitByUid(calendarOf({ todos: [todo, todo] }))).toHaveLength(2);
    expect(CalDav.splitByUid(calendarOf({}))).toEqual([]);
  });
});

describe("writing objects", () => {
  it("creates one at a URL made from its UID, with all its instances", async () => {
    const { value, sent } = await succeed(
      new Response(null, { status: 201 }),
      CalDav.createObject(
        "/cal/work",
        calendarOf({
          events: [event("a@b/c"), event("a@b/c", { recurid: { value: "20240116T100000Z" } })],
        }),
      ),
    );
    expect(value).toEqual({ url: "/cal/work/a%40b_c.ics" });
    expect(sent[0]).toMatchObject({
      method: "PUT",
      url: `${work}a%40b_c.ics`,
      headers: { "if-none-match": "*" },
    });
  });

  it.each([
    ["nothing", {}],
    ["a METHOD", { method: { value: "PUBLISH" }, events: [event("a")] }],
    ["two UIDs", { events: [event("a"), event("b")] }],
    [
      "two types",
      { events: [event("a")], todos: [{ component: "VTODO" as const, uid: { value: "a" } }] },
    ],
    ["no UID", { todos: [{ component: "VTODO" as const }] }],
    ["an empty UID", { events: [event("")] }],
    ["a UID that no URL can hold", { events: [event("\uD800")] }],
  ])("does not send a calendar with %s", async (_, contents) => {
    const { error, sent } = await fail(
      new Response(""),
      CalDav.createObject(work, calendarOf(contents)),
    );
    expect(error).toMatchObject({ _tag: "CalDavError" });
    expect(sent).toEqual([]);
  });

  it("replaces one only if it has not changed", async () => {
    const calendar = calendarOf({ events: [event("a")] });
    const update = CalDav.updateObject({ url: `${work}a.ics`, etag: '"1"', calendar });
    const { value, sent } = await succeed(
      new Response(null, { status: 204, headers: { etag: '"2"' } }),
      update,
    );
    expect(value).toEqual({ url: `${work}a.ics`, etag: '"2"' });
    expect(sent[0]).toMatchObject({ method: "PUT", headers: { "if-match": '"1"' } });
    const { error } = await fail(new Response(null, { status: 412 }), update);
    expect(error).toMatchObject({ _tag: "DavPreconditionFailed" });
  });

  it("says which object has the UID already", async () => {
    const { error } = await fail(
      new Response(
        `<error xmlns="DAV:"><no-uid-conflict xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">/cal/work/x.ics</href></no-uid-conflict></error>`,
        { status: 403 },
      ),
      CalDav.createObject(work, calendarOf({ events: [event("a")] })),
    );
    expect(error).toMatchObject({ _tag: "CalendarUidConflict", existing: `${work}x.ics` });
  });
});

const answer = (body: string) =>
  new Response(
    `<C:schedule-response xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${body}</C:schedule-response>`,
  );

const recipient = (address: string, status: string, more = "") =>
  `<C:response><C:recipient><href>${address}</href></C:recipient><C:request-status>${status}</C:request-status>${more}</C:response>`;

const agents = (component: VEvent) => Array.map(CalDav.deliveries(component), ({ agent }) => agent);

describe("scheduling", () => {
  const me = "mailto:me@example.com";
  const ann = "mailto:ann@example.com";
  const outbox = `${origin}/outbox/`;

  const ask = CalDav.availability(outbox, {
    organizer: me,
    attendees: [ann, "mailto:bob@example.com"],
    from: DateTime.makeUnsafe("2024-01-15T00:00:00.500Z"),
    to: DateTime.makeUnsafe("2024-01-16T00:00:00Z"),
  });

  it("asks when people are busy, and tells no answer from a free one", async () => {
    const free = encodeSync(
      calendarOf({
        freebusys: [
          { component: "VFREEBUSY", dtstart: { value: span.start }, dtend: { value: span.end } },
        ],
      }),
    );
    const { value, sent } = await succeed(
      answer(
        [
          recipient(ann, "2.0;Success", `<C:calendar-data>${free}</C:calendar-data>`),
          recipient("mailto:bob@example.com", "3.7;Invalid calendar user"),
          recipient("mailto:cat@example.com", "2.0", "<C:calendar-data>oops</C:calendar-data>"),
        ].join(""),
      ),
      ask,
    );
    expect(value).toMatchObject([
      { attendee: ann, requestStatus: "2.0;Success" },
      { attendee: "mailto:bob@example.com", requestStatus: "3.7;Invalid calendar user" },
      { attendee: "mailto:cat@example.com", requestStatus: "2.0" },
    ]);
    expect(Array.map(value, ({ freebusy }) => Option.isSome(freebusy))).toEqual([
      true,
      false,
      false,
    ]);
    expect(sent[0]).toMatchObject({ method: "POST", url: outbox });
    expect(sent[0]?.headers["content-type"]).toContain("text/calendar");
    expect(sent[0]?.body).toContain("METHOD:REQUEST\r\n");
    expect(sent[0]?.body).toContain("DTSTART:20240115T000000Z\r\n");
    expect(sent[0]?.body).toContain(`ATTENDEE:${ann}\r\nATTENDEE:mailto:bob@example.com\r\n`);
  });

  it("fails for an answer that does not say whom it is about", async () => {
    const { error } = await fail(
      answer("<C:response><C:request-status>2.0</C:request-status></C:response>"),
      ask,
    );
    expect(error).toMatchObject({ _tag: "DavXmlError" });
  });

  it("replaces an attendee's copy unless the organizer has changed it", async () => {
    const calendar = calendarOf({ events: [event("a")] });
    const read = await succeed(
      new Response(encodeSync(calendar), { headers: { etag: '"1"', "schedule-tag": '"s1"' } }),
      CalDav.getObject(`${work}a.ics`),
    );
    expect(read.value).toMatchObject({ etag: '"1"', scheduleTag: '"s1"' });
    const update = CalDav.updateParticipation({ ...read.value, scheduleTag: '"s1"' });
    const { value, sent } = await succeed(
      new Response(null, { status: 204, headers: { "schedule-tag": '"s1"' } }),
      update,
    );
    expect(value).toEqual({ url: `${work}a.ics`, scheduleTag: '"s1"' });
    expect(sent[0]).toMatchObject({
      method: "PUT",
      headers: { "if-schedule-tag-match": '"s1"' },
    });
    expect(sent[0]?.headers).not.toHaveProperty("if-match");
    const { error } = await fail(new Response(null, { status: 412 }), update);
    expect(error).toMatchObject({ _tag: "DavPreconditionFailed" });
  });

  it("reads and sets who sends the messages", () => {
    const meeting = event("a", {
      organizer: { value: me },
      attendee: [
        {
          value: ann,
          parameters: [
            { name: "CN", values: ["Ann"] },
            { name: "SCHEDULE-STATUS", values: ["1.1,5.1"] },
          ],
        },
        {
          value: "mailto:bob@example.com",
          parameters: [{ name: "SCHEDULE-AGENT", values: ["X-OTHER"] }],
        },
      ],
    });
    expect(CalDav.deliveries(meeting)).toEqual([
      { address: me, agent: "SERVER", statuses: [] },
      { address: ann, agent: "SERVER", statuses: ["1.1", "5.1"] },
      { address: "mailto:bob@example.com", agent: "NONE", statuses: [] },
    ]);
    expect(agents(CalDav.setDelivery(meeting, { agent: "NONE" }))).toEqual([
      "NONE",
      "NONE",
      "NONE",
    ]);
    const one = CalDav.setDelivery(meeting, {
      to: "ANN@example.com",
      agent: "CLIENT",
      forceSend: "REQUEST",
    });
    expect(agents(one)).toEqual(["SERVER", "CLIENT", "NONE"]);
    expect(encodeSync(calendarOf({ events: [one] })).replaceAll("\r\n ", "")).toContain(
      'ATTENDEE;CN=Ann;SCHEDULE-STATUS="1.1,5.1";SCHEDULE-AGENT=CLIENT;SCHEDULE-FORCE-SEND=REQUEST:mailto:ann@example.com',
    );
    expect(CalDav.deliveries(CalDav.setDelivery(event("a"), { agent: "NONE" }))).toEqual([]);
  });
});

describe("people", () => {
  it("finds them by name and address, without those the server refuses", async () => {
    const { value, sent } = await succeed(
      multistatus(
        [
          found(
            "/principals/ann/",
            `<displayname>Ann</displayname><C:calendar-user-address-set><href>mailto:ann@example.com</href></C:calendar-user-address-set>`,
          ),
          found("/principals/room/", "<displayname/>", "403 Forbidden"),
          refused("/principals/bob/", "403 Forbidden"),
        ].join(""),
      ),
      CalDav.searchPrincipals("/principals/me/", { displayName: "a&n", address: "example" }),
    );
    expect(value).toEqual([
      {
        url: `${origin}/principals/ann/`,
        displayName: "Ann",
        addresses: ["mailto:ann@example.com"],
      },
      { url: `${origin}/principals/room/`, addresses: [] },
    ]);
    expect(sent[0]).toMatchObject({ method: "REPORT", headers: { depth: "0" } });
    expect(sent[0]?.body).toContain("<D:displayname/></D:prop><D:match>a&amp;n</D:match>");
    expect(sent[0]?.body).toContain("<D:match>example</D:match>");
  });

  it("asks nothing without something to look for", async () => {
    const { value, sent } = await succeed([], CalDav.searchPrincipals("/principals/me/", {}));
    expect(value).toEqual([]);
    expect(sent).toEqual([]);
  });
});
