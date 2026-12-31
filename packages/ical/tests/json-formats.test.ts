/**
 * Unit tests for jCal (RFC 7265) and jCard (RFC 7095): the JSON each value
 * takes, what comes back from JSON, and JSON that is refused.
 */

import * as Array from "effect/Array";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { assert, describe, expect, it } from "vite-plus/test";
import { encodeResult as encodeCalendar } from "../src/Encoder.ts";
import * as JCal from "../src/JCal.ts";
import * as JCard from "../src/JCard.ts";
import { parse, parseResult as parseCalendar } from "../src/Parser.ts";
import * as VCard from "../src/VCard.ts";
import { cards } from "./fixtures/cards.ts";
import { encodeInputs, parseInputs } from "./fixtures/corpus.ts";
import { runTest } from "./helpers/effect.ts";

const calendarText = (lines: ReadonlyArray<string>) =>
  Array.join(
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:x",
      "BEGIN:VEVENT",
      ...lines,
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ],
    "\r\n",
  );

const cardText = (lines: ReadonlyArray<string>) =>
  Array.join(["BEGIN:VCARD", "VERSION:4.0", "FN:x", ...lines, "END:VCARD", ""], "\r\n");

const AnyJson = Schema.fromJsonString(Schema.Json);

/** Through a string, as JSON travels. */
const travel = (json: JCal.Component | JCard.Card): Schema.Json =>
  Schema.decodeSync(AnyJson)(Schema.encodeSync(AnyJson)(json));

const throughJCal = (text: string) =>
  parseCalendar(text).pipe(
    Result.flatMap(JCal.encodeResult),
    Result.map(travel),
    Result.flatMap(JCal.parseResult),
    Result.flatMap(encodeCalendar),
  );

const throughJCard = (text: string) =>
  VCard.parseResult(text).pipe(
    Result.flatMap((all) =>
      Result.all(
        Array.map(all, (card) =>
          JCard.encodeResult(card).pipe(Result.map(travel), Result.flatMap(JCard.parseResult)),
        ),
      ),
    ),
    Result.flatMap(VCard.encodeResult),
  );

/** The JSON of one line of an event. */
const eventProperty = (line: string) => {
  const json = Result.flatMap(parseCalendar(calendarText([line])), JCal.encodeResult);
  assert(Result.isSuccess(json));
  return json.success[2][0]?.[1][0];
};

/** The JSON of one line of a card. */
const cardProperty = (line: string) => {
  const json = VCard.parseResult(cardText([line])).pipe(
    Result.flatMap(([card = VCard.make("none")]) => JCard.encodeResult(card)),
  );
  assert(Result.isSuccess(json));
  return json.success[1].find(([name]) => name !== "version" && name !== "fn");
};

const eventLines: ReadonlyArray<readonly [line: string, json: JCal.Property]> = [
  ["SUMMARY:one\\, two\\nthree", ["summary", {}, "text", "one, two\nthree"]],
  ["SUMMARY;LANGUAGE=en:x", ["summary", { language: "en" }, "text", "x"]],
  ["DTSTART;VALUE=DATE:20240115", ["dtstart", {}, "date", "2024-01-15"]],
  [
    "DTSTART;TZID=Europe/Paris:20240115T100000",
    ["dtstart", { tzid: "Europe/Paris" }, "date-time", "2024-01-15T10:00:00"],
  ],
  ["DTSTART:20240115T100000Z", ["dtstart", {}, "date-time", "2024-01-15T10:00:00Z"]],
  // A value that is not what its type says is kept as it is.
  ["DTSTART:20240115", ["dtstart", {}, "date-time", "20240115"]],
  ["DURATION:PT1H", ["duration", {}, "duration", "PT1H"]],
  ["PRIORITY:5", ["priority", {}, "integer", 5]],
  ["GEO:37.5;-122.25", ["geo", {}, "float", [37.5, -122.25]]],
  ["CATEGORIES:a\\,b,c", ["categories", {}, "text", "a,b", "c"]],
  [
    "EXDATE:20240115T100000Z,20240116T100000Z",
    ["exdate", {}, "date-time", "2024-01-15T10:00:00Z", "2024-01-16T10:00:00Z"],
  ],
  [
    "RDATE;VALUE=PERIOD:20240115T100000Z/PT1H,20240116T100000Z/20240116T110000Z",
    [
      "rdate",
      {},
      "period",
      ["2024-01-15T10:00:00Z", "PT1H"],
      ["2024-01-16T10:00:00Z", "2024-01-16T11:00:00Z"],
    ],
  ],
  [
    "RRULE:FREQ=MONTHLY;COUNT=4;BYDAY=MO,2TU;BYMONTH=1",
    ["rrule", {}, "recur", { freq: "MONTHLY", count: 4, byday: ["MO", "2TU"], bymonth: 1 }],
  ],
  [
    "RRULE:FREQ=DAILY;UNTIL=20240201T000000Z",
    ["rrule", {}, "recur", { freq: "DAILY", until: "2024-02-01T00:00:00Z" }],
  ],
  [
    "REQUEST-STATUS:2.0;Success\\, mostly;x",
    ["request-status", {}, "text", ["2.0", "Success, mostly", "x"]],
  ],
  [
    'ATTENDEE;MEMBER="mailto:a@x","mailto:b@x":mailto:c@x',
    ["attendee", { member: ["mailto:a@x", "mailto:b@x"] }, "cal-address", "mailto:c@x"],
  ],
  ["X-NOTE:a\\,b,c", ["x-note", {}, "unknown", "a\\,b,c"]],
  ["X-NOTE;VALUE=TEXT:a\\,b", ["x-note", {}, "text", "a,b"]],
  ["X-NOTE;VALUE=BOOLEAN:TRUE", ["x-note", {}, "boolean", true]],
  ["X-NOTE;VALUE=BOOLEAN:maybe", ["x-note", {}, "boolean", "maybe"]],
  ["X-NOTE;VALUE=TIME:100000Z", ["x-note", {}, "time", "10:00:00Z"]],
  ["X-NOTE;VALUE=UTC-OFFSET:-0500", ["x-note", {}, "utc-offset", "-05:00"]],
  ["X-NOTE;VALUE=INTEGER:many", ["x-note", {}, "integer", "many"]],
  ["X-NOTE;VALUE=RECUR:FREQ=DAILY;FREQ=WEEKLY", ["x-note", {}, "recur", "FREQ=DAILY;FREQ=WEEKLY"]],
];

const cardLines: ReadonlyArray<readonly [line: string, json: JCard.Property]> = [
  ["N:Doe;Jane,J;;;", ["n", {}, "text", ["Doe", ["Jane", "J"], "", "", ""]]],
  [
    "ADR:;;1 High St;Town\\, North;;;AU",
    ["adr", {}, "text", ["", "", "1 High St", "Town, North", "", "", "AU"]],
  ],
  ["item1.ORG:A\\;B;c", ["org", { group: "item1" }, "text", ["A;B", "c"]]],
  ["ORG:Solo", ["org", {}, "text", "Solo"]],
  ["GENDER:M;Fellow", ["gender", {}, "text", ["M", "Fellow"]]],
  ["NICKNAME:a,b", ["nickname", {}, "text", "a", "b"]],
  ["BDAY:19850412", ["bday", {}, "date-and-or-time", "1985-04-12"]],
  ["BDAY:1985-04", ["bday", {}, "date-and-or-time", "1985-04"]],
  ["BDAY:--0412", ["bday", {}, "date-and-or-time", "--04-12"]],
  ["BDAY:---12", ["bday", {}, "date-and-or-time", "---12"]],
  ["BDAY:19850412T102200-0800", ["bday", {}, "date-and-or-time", "1985-04-12T10:22:00-08:00"]],
  ["BDAY:T1022", ["bday", {}, "date-and-or-time", "T10:22"]],
  ["BDAY:T-2200", ["bday", {}, "date-and-or-time", "T-22:00"]],
  ["BDAY;VALUE=text:circa 1800", ["bday", {}, "text", "circa 1800"]],
  ["REV:20240101T000000Z", ["rev", {}, "timestamp", "2024-01-01T00:00:00Z"]],
  ["CLIENTPIDMAP:1;urn:uuid:a", ["clientpidmap", {}, "text", ["1", "urn:uuid:a"]]],
  ["TEL;VALUE=uri;TYPE=home,voice:tel:1", ["tel", { type: ["home", "voice"] }, "uri", "tel:1"]],
  ["LANG;PREF=1:en", ["lang", { pref: "1" }, "language-tag", "en"]],
  ["X-NOTE:a;b", ["x-note", {}, "unknown", "a;b"]],
];

const minimal = [
  ["version", {}, "text", "2.0"],
  ["prodid", {}, "text", "x"],
] as const;

/** A calendar with the properties and components of one event. */
const withEvent = (
  properties: ReadonlyArray<Schema.Json>,
  components: ReadonlyArray<Schema.Json> = [],
): Schema.Json => ["vcalendar", minimal, [["vevent", properties, components]]];

const calendarFailure = (json: Schema.Json): string => {
  const result = JCal.parseResult(json);
  assert(Result.isFailure(result), "it was read");
  expect(result.failure._tag).toBe("ParseError");
  return result.failure.message;
};

const cardFailure = (json: Schema.Json): string => {
  const result = JCard.parseResult(json);
  assert(Result.isFailure(result), "it was read");
  expect(result.failure._tag).toBe("VCardParseError");
  return result.failure.message;
};

const eventText = (json: Schema.Json) => {
  const text = Result.flatMap(JCal.parseResult(json), encodeCalendar);
  assert(Result.isSuccess(text), Result.isFailure(text) ? text.failure.message : "");
  return text.success;
};

const attack = "x\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:forged";

describe("jCal", () => {
  it.each(eventLines)("writes %s and reads it back", (line, json) => {
    expect(eventProperty(line)).toEqual(json);
    expect(throughJCal(calendarText([line]))).toEqual(
      Result.flatMap(parseCalendar(calendarText([line])), encodeCalendar),
    );
  });

  it.each(Record.toEntries(parseInputs))("reads the calendar %s back the same", (_, text) => {
    expect(throughJCal(text)).toEqual(Result.flatMap(parseCalendar(text), encodeCalendar));
  });

  it.each(Record.toEntries(encodeInputs))(
    "reads the built calendar %s back the same",
    (_, calendar) => {
      const text = encodeCalendar(calendar);
      expect(
        Result.flatMap(Result.flatMap(text, parseCalendar), encodeCalendar).pipe(
          Result.flatMap(throughJCal),
        ),
      ).toEqual(Result.flatMap(Result.flatMap(text, parseCalendar), encodeCalendar));
    },
  );

  it("reads names in any case, and ignores a value parameter", () => {
    const text = eventText([
      "VCALENDAR",
      minimal,
      [["VEVENT", [["DTSTART", { VALUE: "period", TZID: "X" }, "DATE", "2024-01-15"]], []]],
    ]);
    expect(text).toContain("\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE;TZID=X:20240115\r\n");
  });

  it.each<{ readonly json: Schema.Json }>([
    { json: ["summary", {}, "text", attack] },
    { json: ["summary", { language: attack }, "text", "x"] },
    { json: ["summary", {}, attack, "x"] },
  ])("keeps a line break inside its value: $json", ({ json }) => {
    expect(eventText(withEvent([json]))).not.toMatch(/\nSUMMARY:forged/);
  });

  it.each<{ readonly json: Schema.Json }>([
    { json: withEvent([["x-note", {}, "unknown", attack]]) },
    { json: withEvent([["url", {}, "uri", attack]]) },
    { json: withEvent([[attack, {}, "text", "x"]]) },
    { json: withEvent([["summary", { [attack]: "x" }, "text", "x"]]) },
    { json: withEvent([["rrule", {}, "recur", { [attack]: "x" }]]) },
    { json: withEvent([["dtstart", {}, "date-time", attack]]) },
    { json: withEvent([["end", {}, "text", "vevent"]]) },
    { json: withEvent([["Begin", {}, "text", "VALARM"]]) },
    { json: withEvent([["end", {}, "unknown", ["VEVENT"]]]) },
    { json: withEvent([], [["x-a ", [["end", {}, "text", " X-A"]], []]]) },
    { json: withEvent([], [[attack, [], []]]) },
  ])("refuses what would add a line: $json", ({ json }) => {
    expect(calendarFailure(json)).toMatch(/^Invalid jCal: /);
  });

  it.each<readonly [string, Schema.Json]>([
    ["null", null],
    ["an object", {}],
    ["no components", ["vcalendar", minimal]],
    ["a property without a value", withEvent([["summary", {}, "text"]])],
    ["a null value", withEvent([["summary", {}, "text", null]])],
    ["a parameter that is a number", withEvent([["summary", { language: 1 }, "text", "x"]])],
    ["an object as a text", withEvent([["summary", {}, "text", { a: "b" }]])],
    ["too many levels", withEvent([["summary", {}, "text", [[["x"]]]]])],
    ["a number that needs an exponent", withEvent([["x-small", {}, "float", 1e-7]])],
    ["another component", ["vevent", minimal, []]],
    ["a calendar inside another component", ["x", [], [["vcalendar", minimal, []]]]],
  ])("refuses %s", (_, json) => {
    expect(calendarFailure(json)).toMatch(/^Invalid jCal: /);
  });

  it("refuses JSON that nests without end", () => {
    const deep = Array.reduce(Array.range(1, 100_000), [], (json: Schema.Json) => [json]);
    expect(calendarFailure(deep)).toBe("The JSON is nested too deeply");
    expect(cardFailure(deep)).toBe("The JSON is nested too deeply");
  });

  it("keeps an END of another component as the property it was", () => {
    const json = withEvent([], [["valarm", [["end", {}, "unknown", "VEVENT"]], []]]);
    expect(eventText(json)).toContain(
      "BEGIN:VEVENT\r\nBEGIN:VALARM\r\nEND:VEVENT\r\nEND:VALARM\r\nEND:VEVENT\r\n",
    );
  });

  it("fails as the text does for a calendar without what it needs", () => {
    expect(calendarFailure(["vcalendar", [], []])).not.toMatch(/^Invalid jCal: /);
  });

  it("has Effects that do the same", async () => {
    const calendar = await runTest(parse(calendarText(["SUMMARY:x"])));
    const json = await runTest(JCal.encode(calendar));
    expect(await runTest(JCal.parse(travel(json)))).toEqual(calendar);
  });
});

describe("jCard", () => {
  it.each(cardLines)("writes %s and reads it back", (line, json) => {
    expect(cardProperty(line)).toEqual(json);
    expect(throughJCard(cardText([line]))).toEqual(
      Result.flatMap(VCard.parseResult(cardText([line])), VCard.encodeResult),
    );
  });

  it.each(cards)("reads the card back the same: %s", (text) => {
    expect(throughJCard(text)).toEqual(Result.flatMap(VCard.parseResult(text), VCard.encodeResult));
  });

  it("reads a card with a list of components, as some write", () => {
    expect(
      Result.map(
        JCard.parseResult([
          "vcard",
          [
            ["version", {}, "text", "4.0"],
            ["fn", {}, "text", "Jane"],
          ],
          [],
        ]),
        ({ fn }) => fn,
      ),
    ).toEqual(Result.succeed([{ value: "Jane" }]));
  });

  it.each<readonly [string, Schema.Json]>([
    ["a calendar", ["vcalendar", [], []]],
    ["a card inside a card", ["vcard", [["begin", {}, "text", "VCARD"]]]],
    ["a line break", ["vcard", [["x-note", {}, "unknown", "x\r\nFN:forged"]]]],
  ])("refuses %s", (_, json) => {
    expect(cardFailure(json)).toMatch(/^Invalid jCard: /);
  });

  it("has Effects that do the same", async () => {
    const json = await runTest(JCard.encode(VCard.make("Jane Doe")));
    expect(json).toEqual([
      "vcard",
      [
        ["version", {}, "text", "4.0"],
        ["fn", {}, "text", "Jane Doe"],
      ],
    ]);
    expect(await runTest(JCard.parse(travel(json)))).toEqual(VCard.make("Jane Doe"));
  });
});
