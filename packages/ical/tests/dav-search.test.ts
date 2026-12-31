/**
 * The filters of `calendar-query` and `addressbook-query`, and the parts of
 * objects, without a server.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as String from "effect/String";
import { assert, describe, expect, it } from "vite-plus/test";
import * as Search from "../src/internal/davSearch.ts";
import type { CardPropFilter, CompFilter, TimeRange } from "../src/DavXml.ts";
import * as TimeZone from "../src/TimeZone.ts";
import { runTest } from "./helpers/effect.ts";

const some = <A>(option: Option.Option<A>): A => {
  assert(Option.isSome(option));
  return option.value;
};

const hobart = some(TimeZone.named("Australia/Hobart"));

const calendarOf = (...lines: ReadonlyArray<string>) =>
  Array.join(
    ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", ...lines, "END:VCALENDAR", ""],
    "\r\n",
  );

const block = (name: string, ...lines: ReadonlyArray<string>) => [
  `BEGIN:${name}`,
  ...lines,
  `END:${name}`,
];

const parsed = (text: string) => some(Result.getSuccess(Search.parseObject(text, hobart)));

const matches = (filter: CompFilter, ...lines: ReadonlyArray<string>) => {
  const isMatch = Search.calendarFilter({ name: "VCALENDAR", compFilters: [filter] });
  assert(Result.isSuccess(isMatch));
  return runTest(isMatch.success(parsed(calendarOf(...lines))));
};

const day = (date: string): TimeRange => ({
  start: `${date}T000000Z`,
  end: `${date}T235959Z`,
});

const movedOn = (date: string): CompFilter => ({
  name: "VEVENT",
  timeRange: day(date),
  propFilters: [{ name: "SUMMARY", textMatch: { text: "MOVED" } }],
});

const since = (start: string) => ({ name: "VEVENT", timeRange: { start } });

const until = (end: string) => ({ name: "VEVENT", timeRange: { end } });

const inHour = (start: string, end: string) => ({ name: "VEVENT", timeRange: { start, end } });

const onTheDay = (name: string) => ({ name, timeRange: day("20240115") });

const journal = (...lines: ReadonlyArray<string>) => block("VJOURNAL", "UID:1", ...lines);

const busy = (...lines: ReadonlyArray<string>) => block("VFREEBUSY", "UID:1", ...lines);

const attendee = (text: string, status: string) => ({
  name: "ATTENDEE",
  textMatch: { text },
  paramFilters: [{ name: "PARTSTAT", textMatch: { text: status, collation: "i;octet" } }],
});

const repeating = (unit: string) =>
  parsed(calendarOf(...block("VEVENT", "UID:1", "DTSTART:20240101T000000Z", `RRULE:FREQ=${unit}`)));

const textIn = (
  name: string,
  value: string,
  matchType?: "equals" | "starts-with" | "ends-with",
) => ({
  name,
  textMatches: [{ text: value, ...(matchType !== undefined && { matchType }) }],
});

const emailOf = (type: string, test: "anyof" | "allof"): CardPropFilter => ({
  name: "EMAIL",
  test,
  textMatches: [{ text: ".com" }],
  paramFilters: [{ name: "TYPE", textMatch: { text: type } }],
});

describe("time ranges", () => {
  const weekly = block(
    "VEVENT",
    "UID:1",
    "DTSTART:20240115T100000Z",
    "DURATION:PT1H",
    "RRULE:FREQ=WEEKLY",
  );
  const moved = block(
    "VEVENT",
    "UID:1",
    "RECURRENCE-ID:20240122T100000Z",
    "DTSTART:20240124T100000Z",
    "SUMMARY:moved",
  );

  it.each([
    ["a time it repeats", "20290115", true],
    ["a time in between", "20290116", false],
    ["a time it was moved from", "20240122", false],
    ["a time it was moved to", "20240124", true],
  ])("finds an endless event at %s", async (_, date, expected) => {
    const filter = { name: "VEVENT", timeRange: day(date) };
    expect(await matches(filter, ...weekly, ...moved)).toBe(expected);
  });

  it("asks one component for the time and the text", async () => {
    expect(await matches(movedOn("20240124"), ...weekly, ...moved)).toBe(true);
    expect(await matches(movedOn("20240129"), ...weekly, ...moved)).toBe(false);
  });

  it("reads a range that is open on one side", async () => {
    expect(await matches(since("20300101T000000Z"), ...weekly)).toBe(true);
    expect(await matches(until("20240115T100000Z"), ...weekly)).toBe(false);
    expect(await matches(until("20240115T100001Z"), ...weekly)).toBe(true);
  });

  it("reads floating times and dates in the zone it is given", async () => {
    const floating = block("VEVENT", "UID:1", "DTSTART:20240115T100000");
    expect(await matches(inHour("20240114T230000Z", "20240114T230100Z"), ...floating)).toBe(true);
    const date = block("VEVENT", "UID:1", "DTSTART;VALUE=DATE:20240115");
    expect(await matches(inHour("20240114T130000Z", "20240114T130100Z"), ...date)).toBe(true);
    expect(await matches(inHour("20240115T130000Z", "20240115T130100Z"), ...date)).toBe(false);
  });

  it.each([
    [["DTSTART:20240110T100000Z", "DUE:20240115T100000Z"], true],
    [["DTSTART:20240110T100000Z"], false],
    [["DUE:20240115T100000Z"], true],
    [["DUE:20240115T000000Z"], false],
    [["DUE;VALUE=DATE:20240116"], true],
    [["COMPLETED:20240115T100000Z"], true],
    [["CREATED:20240110T100000Z", "COMPLETED:20240120T100000Z"], true],
    [["CREATED:20240110T100000Z", "COMPLETED:20240111T100000Z"], false],
    [["CREATED:20240116T100000Z"], false],
    [["SUMMARY:some day"], true],
  ])("finds a to-do with %s", async (lines, expected) => {
    const filter = { name: "VTODO", timeRange: day("20240115") };
    expect(await matches(filter, ...block("VTODO", "UID:1", ...lines))).toBe(expected);
  });

  it("finds journal entries and busy times", async () => {
    expect(await matches(onTheDay("VJOURNAL"), ...journal("DTSTART:20240115T100000Z"))).toBe(true);
    expect(await matches(onTheDay("VJOURNAL"), ...journal())).toBe(false);
    expect(
      await matches(
        onTheDay("VFREEBUSY"),
        ...busy("DTSTART:20240101T000000Z", "DTEND:20240201T000000Z"),
      ),
    ).toBe(true);
    expect(await matches(onTheDay("VFREEBUSY"), ...busy("FREEBUSY:20240115T100000Z/PT1H"))).toBe(
      true,
    );
    expect(await matches(onTheDay("VFREEBUSY"), ...busy("FREEBUSY:20240116T100000Z/PT1H"))).toBe(
      false,
    );
  });

  it.each([
    ["before the start", ["TRIGGER:-P1D"], true],
    ["long before the start", ["TRIGGER:-P2D"], false],
    ["after the end", ["TRIGGER;RELATED=END:-P1DT1H"], true],
    ["again", ["TRIGGER:-P2D", "REPEAT:2", "DURATION:PT12H"], true],
    ["at a given time", ["TRIGGER;VALUE=DATE-TIME:20240114T100000Z"], true],
    ["never", ["TRIGGER:soon"], false],
  ])("finds an alarm that goes off %s", async (_, lines, expected) => {
    const alarm: CompFilter = {
      name: "VEVENT",
      compFilters: [{ name: "VALARM", timeRange: day("20240114") }],
    };
    const event = block(
      "VEVENT",
      "UID:1",
      "DTSTART:20240115T100000Z",
      "DTEND:20240115T110000Z",
      ...block("VALARM", "ACTION:DISPLAY", ...lines),
    );
    expect(await matches(alarm, ...event)).toBe(expected);
  });
});

describe("conditions on properties", () => {
  const event = block(
    "VEVENT",
    "UID:1",
    "DTSTART:20240115T100000Z",
    "SUMMARY:Lunch\\, with Zoë",
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:a@example.com",
    "ATTENDEE;PARTSTAT=DECLINED:mailto:b@example.com",
    "X-ROOM:Blue",
    "COMPLETED:20240115T100000Z",
  );

  it.each([
    ["a property that is there", { name: "x-room" }, true],
    ["one that is not", { name: "LOCATION" }, false],
    ["the lack of one", { name: "LOCATION", isNotDefined: true }, true],
    ["the lack of one that is there", { name: "SUMMARY", isNotDefined: true }, false],
    ["text, without its escapes", { name: "SUMMARY", textMatch: { text: "lunch, WITH" } }, true],
    ["only ASCII letters in either case", { name: "SUMMARY", textMatch: { text: "ZOË" } }, false],
    ["text that is not there", { name: "SUMMARY", textMatch: { text: "x", negate: true } }, true],
    ["a parameter of the same line", attendee("a@", "ACCEPTED"), true],
    ["a parameter of another line", attendee("a@", "DECLINED"), false],
    ["a parameter in the same case", attendee("a@", "accepted"), false],
    [
      "a line without a parameter",
      { name: "X-ROOM", paramFilters: [{ name: "X", isNotDefined: true }] },
      true,
    ],
    ["a line with a parameter", { name: "X-ROOM", paramFilters: [{ name: "X" }] }, false],
    ["the time in a property", { name: "DTSTART", timeRange: day("20240115") }, true],
    ["another time in a property", { name: "DTSTART", timeRange: day("20240116") }, false],
  ])("finds %s", async (_, propFilter, expected) => {
    expect(await matches({ name: "VEVENT", propFilters: [propFilter] }, ...event)).toBe(expected);
  });

  it("finds what an object does not have", async () => {
    expect(await matches({ name: "VTODO", isNotDefined: true }, ...event)).toBe(true);
    expect(await matches({ name: "VEVENT", isNotDefined: true }, ...event)).toBe(false);
    const noAlarm = { name: "VEVENT", compFilters: [{ name: "VALARM", isNotDefined: true }] };
    expect(await matches(noAlarm, ...event)).toBe(true);
  });

  it.each<[string, CompFilter, Search.Problem]>([
    ["another root", { name: "VEVENT" }, "valid-filter"],
    [
      "a time for the whole calendar",
      { name: "VCALENDAR", timeRange: day("20240115") },
      "valid-filter",
    ],
    [
      "a range without ends",
      { name: "VCALENDAR", compFilters: [{ name: "VEVENT", timeRange: {} }] },
      "valid-filter",
    ],
    [
      "a range that is not in UTC",
      {
        name: "VCALENDAR",
        compFilters: [{ name: "VEVENT", timeRange: { start: "20240115T000000" } }],
      },
      "valid-filter",
    ],
    [
      "a collation that is not known",
      {
        name: "VCALENDAR",
        propFilters: [{ name: "X", textMatch: { text: "", collation: "i;x" } }],
      },
      "supported-collation",
    ],
  ])("refuses %s", (_, filter, problem) => {
    expect(Result.getFailure(Search.calendarFilter(filter))).toEqual(Option.some(problem));
  });
});

const january = some(Search.spanOf({ start: "20240101T000000Z", end: "20240201T000000Z" }));

describe("parts of objects", () => {
  const recurring = calendarOf(
    ...block(
      "VTIMEZONE",
      "TZID:Paris",
      ...block("STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0100"),
    ),
    ...block(
      "VEVENT",
      "UID:1",
      "DTSTART;TZID=Paris:20240115T100000",
      "DTEND;TZID=Paris:20240115T110000",
      "RRULE:FREQ=WEEKLY",
      "EXDATE;TZID=Paris:20240129T100000",
    ),
    ...block(
      "VEVENT",
      "UID:1",
      "RECURRENCE-ID;TZID=Paris:20240122T100000",
      "DTSTART;TZID=Paris:20240301T100000",
    ),
    ...block(
      "VEVENT",
      "UID:1",
      "RECURRENCE-ID;TZID=Paris:20240205T100000",
      "DTSTART;TZID=Paris:20240131T100000",
    ),
    ...block(
      "VEVENT",
      "UID:1",
      "RECURRENCE-ID;TZID=Paris:20240304T100000",
      "DTSTART;TZID=Paris:20240305T100000",
    ),
  );

  it("gives each occurrence in UTC", async () => {
    const calendar = await runTest(Search.expand(parsed(recurring), january));
    expect(calendar).not.toHaveProperty("timezones");
    expect(calendar.events).toHaveLength(2);
    expect(calendar.events).toMatchObject([
      {
        recurid: { value: "20240115T090000Z" },
        dtstart: { value: "20240115T090000Z" },
        dtend: { value: "20240115T100000Z" },
      },
      { recurid: { value: "20240205T090000Z" }, dtstart: { value: "20240131T090000Z" } },
    ]);
    expect(calendar.events?.[0]).not.toHaveProperty("rrule");
    expect(calendar.events?.[0]?.dtstart).not.toHaveProperty("parameters");
    expect(calendar.events?.[1]).not.toHaveProperty("dtend");
  });

  it("leaves dates, single events and to-dos without a start as they are", async () => {
    const all = calendarOf(
      ...block("VEVENT", "UID:1", "DTSTART;VALUE=DATE:20240115"),
      ...block("VTODO", "UID:2", "DUE:20240115T100000Z"),
    );
    const { events, todos } = await runTest(Search.expand(parsed(all), january));
    expect(events).toMatchObject([
      { dtstart: { value: "20240115" }, dtend: { value: "20240116" } },
    ]);
    expect(events?.[0]).not.toHaveProperty("recurid");
    expect(todos).toMatchObject([{ due: { value: "20240115T100000Z" } }]);
  });

  it("keeps the changed occurrences that are or were in the time", async () => {
    const calendar = await runTest(Search.limitInstances(parsed(recurring), january));
    expect(Array.map(calendar.events ?? [], ({ recurid }) => recurid)).toMatchObject([
      undefined,
      { value: "20240122T100000" },
      { value: "20240205T100000" },
    ]);
    expect(calendar.timezones).toHaveLength(1);
  });

  it("notices a rule with too many occurrences", async () => {
    expect(await runTest(Search.hasTooMany(repeating("SECONDLY"), january))).toBe(true);
    expect(await runTest(Search.hasTooMany(repeating("HOURLY"), january))).toBe(false);
  });
});

describe("cards", () => {
  const card = Array.join(
    [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Zoë Döe",
      "EMAIL;TYPE=home:zoe@example.com",
      "item1.EMAIL;TYPE=work:zd@example.org",
      "NOTE:one\\, two",
      "END:VCARD",
      "",
    ],
    "\r\n",
  );

  const isFound = (filters: ReadonlyArray<CardPropFilter>, test?: "anyof" | "allof") =>
    some(Result.getSuccess(Search.cardFilter(filters, test)))(card);

  it("compares text without regard to case, in any script", () => {
    expect(isFound([textIn("fn", "ZOË")])).toBe(true);
    expect(isFound([textIn("FN", "zoë", "equals")])).toBe(false);
    expect(isFound([textIn("FN", "zoë", "starts-with")])).toBe(true);
    expect(isFound([textIn("EMAIL", ".ORG", "ends-with")])).toBe(true);
    expect(isFound([textIn("NOTE", "one, two", "equals")])).toBe(true);
  });

  it("combines conditions", () => {
    const both = [textIn("FN", "zoë"), textIn("FN", "bob")];
    expect(isFound([])).toBe(true);
    expect(isFound(both)).toBe(true);
    expect(isFound(both, "allof")).toBe(false);
    expect(isFound([emailOf("home", "allof")])).toBe(true);
    expect(isFound([emailOf("work", "allof")])).toBe(false);
    expect(isFound([emailOf("work", "anyof")])).toBe(true);
  });

  it("looks for groups, and for what is not there", () => {
    expect(isFound([textIn("item1.EMAIL", "zd")])).toBe(true);
    expect(isFound([textIn("item1.EMAIL", "zoe")])).toBe(false);
    expect(isFound([{ name: "TEL", isNotDefined: true }])).toBe(true);
    expect(isFound([{ name: "FN", isNotDefined: true }])).toBe(false);
  });

  it("is not slow for a long name", () => {
    const long = String.repeat(50_000)("é");
    expect(isFound([textIn("FN", long)])).toBe(false);
  });
});
