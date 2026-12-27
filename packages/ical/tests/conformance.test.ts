/**
 * `Conformance` checks (RFC 5545, RFC 4791 §4.1, RFC 6350), on values read
 * from text as a server would read them.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { assert, describe, expect, it } from "vite-plus/test";
import * as Conformance from "../src/Conformance.ts";
import { parseResult } from "../src/parser.ts";
import * as VCard from "../src/VCard.ts";
import { runOutcome, runTest } from "./helpers/effect.ts";

const calendar = (...lines: ReadonlyArray<string>) => {
  const text = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Test//EN",
    ...lines,
    "END:VCALENDAR",
  ].join("\n");
  const result = parseResult(text);
  assert(Result.isSuccess(result));
  return result.success;
};

const component = (type: string, ...lines: ReadonlyArray<string>) => [
  `BEGIN:${type}`,
  "UID:a",
  "DTSTAMP:20240101T000000Z",
  ...lines,
  `END:${type}`,
];

const event = (...lines: ReadonlyArray<string>) =>
  component("VEVENT", "DTSTART:20240115T100000Z", ...lines);

const alarm = (...lines: ReadonlyArray<string>) => [
  "BEGIN:VALARM",
  "TRIGGER:-PT5M",
  ...lines,
  "END:VALARM",
];

const timezone = (...lines: ReadonlyArray<string>) => [
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Paris",
  ...lines,
  "END:VTIMEZONE",
];

const standard = [
  "BEGIN:STANDARD",
  "DTSTART:19701025T030000",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "END:STANDARD",
];

/** Each issue as `severity path PROPERTY`. */
const summaries = (issues: ReadonlyArray<Conformance.Issue>) =>
  Arr.map(issues, ({ severity, path, property }) => `${severity} ${path.join(".")} ${property}`);

const issuesOf = (lines: ReadonlyArray<string>, options?: Conformance.Options) =>
  summaries(Conformance.validate(calendar(...lines), options));

describe("validate", () => {
  it("finds nothing wrong with a conforming calendar", () => {
    expect(
      issuesOf([
        ...timezone(...standard),
        ...event(
          "DTEND:20240115T110000Z",
          "SEQUENCE:1",
          "GEO:1.5;2.5",
          "ATTENDEE:mailto:a@example.com",
          "ATTENDEE:mailto:b@example.com",
          "RRULE:FREQ=DAILY",
          ...alarm("ACTION:AUDIO", "DURATION:PT5M", "REPEAT:2"),
          ...alarm("ACTION:display", "DESCRIPTION:Now"),
        ),
        ...component("VTODO", "DTSTART:20240115", "DUE:20240116"),
        ...component("VJOURNAL", "DESCRIPTION:a", "COMMENT:b", "COMMENT:c"),
        ...component("VFREEBUSY"),
      ]),
    ).toEqual([]);
  });

  it.each<[string, ReadonlyArray<string>, ReadonlyArray<string>]>([
    ["an empty calendar", [], ["error  VCALENDAR"]],
    [
      "missing properties",
      ["BEGIN:VEVENT", "UID:", "END:VEVENT"],
      ["error events.0 UID", "error events.0 DTSTAMP", "error events.0 DTSTART"],
    ],
    [
      "an event without DTSTART, unless the calendar has a METHOD",
      ["METHOD:CANCEL", ...component("VEVENT")],
      [],
    ],
    [
      "a repeated property kept in extra",
      event("SEQUENCE:1", "SEQUENCE:2"),
      ["error events.0 SEQUENCE"],
    ],
    [
      "a repeated property the model holds once",
      event("DTSTART:20240115T100000Z", "RRULE:FREQ=DAILY", "RRULE:FREQ=WEEKLY"),
      ["error events.0 DTSTART", "warning events.0 RRULE"],
    ],
    [
      "dates that are malformed or do not exist",
      event("DTEND:20240230T100000Z").concat(component("VTODO", "DUE:2024-01-15")),
      ["error events.0 DTEND", "error todos.0 DUE"],
    ],
    [
      "DTEND with DURATION",
      event("DTEND:20240115T110000Z", "DURATION:PT1H"),
      ["error events.0 DTEND"],
    ],
    [
      "a to-do with a DURATION but no DTSTART",
      component("VTODO", "DURATION:PT1H"),
      ["error todos.0 DTSTART"],
    ],
    ["DTEND before DTSTART", event("DTEND:20240115T090000Z"), ["error events.0 DTEND"]],
    ["DTEND equal to DTSTART", event("DTEND:20240115T100000Z"), ["warning events.0 DTEND"]],
    ["a date mixed with a date-time", event("DTEND;VALUE=DATE:20240116"), ["error events.0 DTEND"]],
    ["a value that is no date", event("DTEND:tomorrow"), ["error events.0 DTEND"]],
    [
      "times in different zones, which it cannot order",
      event("DTEND;TZID=Asia/Tokyo:20240115T090000"),
      [],
    ],
    [
      "a DUE before its DTSTART",
      component("VTODO", "DTSTART:20240115", "DUE:20240114"),
      ["error todos.0 DUE"],
    ],
    [
      "what an alarm's ACTION requires",
      event(...alarm(), ...alarm("ACTION:DISPLAY"), ...alarm("ACTION:EMAIL", "REPEAT:1")),
      [
        "error events.0.alarms.0 ACTION",
        "error events.0.alarms.1 DESCRIPTION",
        "error events.0.alarms.2 DESCRIPTION",
        "error events.0.alarms.2 SUMMARY",
        "error events.0.alarms.2 ATTENDEE",
        "error events.0.alarms.2 DURATION",
      ],
    ],
    ["a time zone with no observance", timezone(), ["error timezones.0 VTIMEZONE"]],
    [
      "an observance's required properties",
      timezone("BEGIN:DAYLIGHT", "DTSTART:19700329T020000", "END:DAYLIGHT"),
      ["error timezones.0.daylight.0 TZOFFSETFROM", "error timezones.0.daylight.0 TZOFFSETTO"],
    ],
  ])("checks %s", (_, lines, expected) => {
    expect(issuesOf(lines)).toEqual(expected);
  });

  it("counts a structured geo and a GEO line together", () => {
    const { events = [], ...rest } = calendar(...event("GEO:1.5;2.5"));
    const doubled = Arr.map(events, (value) => ({ ...value, geo: { lat: 1, lon: 2 } }));
    expect(summaries(Conformance.validate({ ...rest, events: doubled }))).toEqual([
      "error events.0 GEO",
    ]);
  });
});

describe("validate for CalDAV", () => {
  const caldav = { caldav: true };

  it("accepts a recurring event with an override and its time zone", () => {
    expect(
      issuesOf(
        [
          ...timezone(...standard),
          ...component("VEVENT", "DTSTART;TZID=Europe/Paris:20240115T100000", "RRULE:FREQ=DAILY"),
          ...event("RECURRENCE-ID;TZID=Europe/Paris:20240116T100000"),
        ],
        caldav,
      ),
    ).toEqual([]);
  });

  it("matches a TZID whose definition is escaped", () => {
    expect(
      issuesOf(
        [
          "BEGIN:VTIMEZONE",
          "TZID:Canberra\\, Melbourne",
          ...standard,
          "END:VTIMEZONE",
          ...component("VEVENT", 'DTSTART;TZID="Canberra, Melbourne":20240115T100000'),
        ],
        caldav,
      ),
    ).toEqual([]);
  });

  it.each<[string, ReadonlyArray<string>, string]>([
    ["a METHOD", ["METHOD:PUBLISH", ...event()], "METHOD"],
    ["two UIDs", [...event(), ...event().with(1, "UID:b")], "UID"],
    ["two components without RECURRENCE-ID", [...event(), ...event()], "RECURRENCE-ID"],
    [
      "two types of component",
      [...event(), ...component("VTODO", "RECURRENCE-ID:20240115T100000Z")],
      "VCALENDAR",
    ],
    [
      "an undefined TZID on a typed property",
      component("VEVENT", "DTSTART;TZID=Asia/Tokyo:20240115T100000"),
      "TZID",
    ],
    [
      "an undefined TZID in an alarm's unknown sub-component",
      event(
        ...alarm(
          "ACTION:AUDIO",
          "BEGIN:X-A",
          "BEGIN:X-B",
          "X-AT;TZID=Asia/Tokyo:20240115T100000",
          "END:X-B",
          "END:X-A",
        ),
      ),
      "TZID",
    ],
  ])("refuses %s, only when asked to", (_, lines, property) => {
    expect(issuesOf(lines)).toEqual([]);
    expect(issuesOf(lines, caldav)).toEqual([`error  ${property}`]);
  });
});

const card = (...lines: ReadonlyArray<string>) => {
  const text = ["BEGIN:VCARD", "VERSION:4.0", "FN:Jane", ...lines, "END:VCARD"].join("\n");
  const result = VCard.parseResult(text);
  assert(Result.isSuccess(result));
  return Arr.flatMap(result.success, (value) => summaries(Conformance.validateCard(value)));
};

describe("validateCard", () => {
  it("counts instances that share an ALTID as one", () => {
    expect(
      card("N;ALTID=1:Doe;Jane;;;", "N;ALTID=1;LANGUAGE=jp:ドウ;ジェーン;;;", "UID:a"),
    ).toEqual([]);
    expect(card("N;ALTID=1:Doe;Jane;;;", "N;ALTID=2:Roe;Jane;;;", "UID:a", "UID:b")).toEqual([
      "error  N",
      "error  UID",
    ]);
  });

  it("allows MEMBER only on a group", () => {
    expect(card("KIND:Group", "MEMBER:mailto:a@example.com")).toEqual([]);
    expect(card("MEMBER:mailto:a@example.com")).toEqual(["error  MEMBER"]);
  });
});

describe("orFail", () => {
  it("fails on an error, with every issue, and passes warnings through", async () => {
    const warning = Conformance.validate(calendar(...event("DTEND:20240115T100000Z")));
    expect(await runTest(Conformance.orFail(warning))).toEqual(warning);
    const failure = Conformance.orFail(Conformance.validate(calendar())).pipe(
      Effect.as("no error"),
    );
    expect(runOutcome(failure)).toEqual({
      err: {
        tag: "ConformanceError",
        message: "VCALENDAR requires a component (RFC 5545 §3.6)",
      },
    });
  });
});
