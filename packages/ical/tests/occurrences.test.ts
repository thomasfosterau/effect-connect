import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { assert, describe, expect, it } from "vite-plus/test";
import { Parser, Recurrence, TimeZone, Value } from "../src/index.ts";
import { runResult } from "./helpers/effect.ts";

const textOf = (value: Value.DateValue): string =>
  Result.match(Value.formatDate(value), {
    onSuccess: (line) => line.value,
    onFailure: ({ message }) => message,
  });

const berlin = TimeZone.fromZone(DateTime.zoneMakeNamedUnsafe("Europe/Berlin"));

const calendarOf = (components: string) => {
  const calendar = Parser.parseResult(
    `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\n${components}\nEND:VCALENDAR\n`,
  );
  assert(Result.isSuccess(calendar));
  return calendar.success;
};

const event = (...lines: ReadonlyArray<string>) =>
  Array.join(["BEGIN:VEVENT", "UID:a", ...lines, "END:VEVENT"], "\n");

interface Window {
  readonly from?: string;
  readonly to?: string;
  readonly take?: number;
  readonly unknownAsFloating?: boolean;
}

const read = (
  components: string,
  { from = "2024-01-01", to = "2025-01-01", take = 100, unknownAsFloating = false }: Window = {},
) =>
  runResult(
    Recurrence.occurrences(calendarOf(components), {
      from: DateTime.makeUnsafe(from),
      ...Record.getSomes({
        to: Option.map(
          Option.liftPredicate(to, (text) => text !== "never"),
          DateTime.makeUnsafe,
        ),
      }),
      local: berlin,
      unknownAsFloating,
    }).pipe(Stream.take(take), Stream.runCollect),
  );

/** Each occurrence as `summary start/end`, both as instants to the minute. */
const instants = (components: string, window?: Window) =>
  Result.map(
    read(components, window),
    Array.map(
      ({ component, startsAt, endsAt }) =>
        `${component.summary?.value ?? "-"} ${DateTime.formatIso(startsAt).slice(0, 16)}/${DateTime.formatIso(endsAt).slice(0, 16)}`,
    ),
  );

/** Each occurrence as `summary start/end`, both as written in its zone. */
const walls = (components: string, window?: Window) =>
  Result.map(
    read(components, window),
    Array.map(
      ({ component, start, end }) =>
        `${component.summary?.value ?? "-"} ${textOf(start)}/${textOf(end)}`,
    ),
  );

const failure = (components: string, window?: Window): string =>
  Result.match(read(components, window), {
    onSuccess: (all) => `${all.length} occurrences`,
    onFailure: ({ _tag, message }) => `${_tag}: ${message}`,
  });

const times = (start: string, end: string) => event(`DTSTART:${start}Z`, `DTEND:${end}Z`);

const daily = (until: string) =>
  event("DTSTART;TZID=America/New_York:20240101T200000", `RRULE:FREQ=DAILY;UNTIL=${until}`);

const revision = (sequence: number) =>
  event(
    `SUMMARY:${sequence}`,
    `SEQUENCE:${sequence}`,
    "RECURRENCE-ID;TZID=Europe/Berlin:20240108T100000",
    "DTSTART;TZID=Europe/Berlin:20240109T100000",
  );

describe("one event", () => {
  it.each([
    [
      "with a DTEND",
      ["DTSTART:20240115T100000Z", "DTEND:20240115T113000Z"],
      "- 2024-01-15T10:00/2024-01-15T11:30",
    ],
    [
      "with a DTEND in another zone",
      ["DTSTART;TZID=Europe/London:20240115T100000", "DTEND;TZID=America/New_York:20240115T100000"],
      "- 2024-01-15T10:00/2024-01-15T15:00",
    ],
    [
      "with a DURATION",
      ["DTSTART:20240115T100000Z", "DURATION:P1DT1H"],
      "- 2024-01-15T10:00/2024-01-16T11:00",
    ],
    ["with neither", ["DTSTART:20240115T100000Z"], "- 2024-01-15T10:00/2024-01-15T10:00"],
    [
      "on one day, in the local zone",
      ["DTSTART;VALUE=DATE:20240115"],
      "- 2024-01-14T23:00/2024-01-15T23:00",
    ],
    [
      "on some days",
      ["DTSTART;VALUE=DATE:20240115", "DTEND;VALUE=DATE:20240118"],
      "- 2024-01-14T23:00/2024-01-17T23:00",
    ],
    ["at a floating time", ["DTSTART:20240115T100000"], "- 2024-01-15T09:00/2024-01-15T09:00"],
    [
      "that ends before it starts",
      ["DTSTART:20240115T100000Z", "DTEND:20240115T090000Z"],
      "- 2024-01-15T10:00/2024-01-15T10:00",
    ],
    [
      "with a negative DURATION",
      ["DTSTART:20240115T100000Z", "DURATION:-PT1H"],
      "- 2024-01-15T10:00/2024-01-15T10:00",
    ],
  ])("%s", (_, lines, expected) => {
    expect(instants(event(...lines))).toEqual(Result.succeed([expected]));
  });

  it("is there when it overlaps the window, which has its start and not its end", () => {
    const day = { from: "2024-01-15", to: "2024-01-16" };
    const counts = Array.map(
      [
        ["20240114T230000", "20240115T000000"],
        ["20240114T230000", "20240115T000100"],
        ["20240115T000000", "20240115T000000"],
        ["20240115T235900", "20240117T000000"],
        ["20240116T000000", "20240116T000000"],
      ] as const,
      ([start, end]) => Result.map(read(times(start, end), day), Array.length),
    );
    expect(counts).toEqual(Array.map([0, 1, 1, 1, 0], Result.succeed));
  });

  it("is not there without a DTSTART", () => {
    expect(read("BEGIN:VTODO\nUID:a\nDUE:20240115T100000Z\nEND:VTODO")).toEqual(Result.succeed([]));
  });
});

describe("recurring events", () => {
  it("keep their wall-clock time and their length when the clocks change", () => {
    const night = event(
      "DTSTART;TZID=America/New_York:20240308T220000",
      "DTEND;TZID=America/New_York:20240309T060000",
      "RRULE:FREQ=DAILY;COUNT=3",
    );
    // The night of the change has seven hours, so eight end at 07:00.
    expect(walls(night)).toEqual(
      Result.succeed([
        "- 20240308T220000/20240309T060000",
        "- 20240309T220000/20240310T070000",
        "- 20240310T220000/20240311T060000",
      ]),
    );
  });

  it("have nominal days in a DURATION", () => {
    const day = event("DTSTART;TZID=America/New_York:20240309T220000", "DURATION:P1D");
    expect(instants(day)).toEqual(Result.succeed(["- 2024-03-10T03:00/2024-03-11T02:00"]));
  });

  it("end at an UNTIL in UTC, also when they start in a zone", () => {
    expect(walls(daily("20240103T010000Z"))).toEqual(
      Result.succeed(["- 20240101T200000/20240101T200000", "- 20240102T200000/20240102T200000"]),
    );
    expect(Result.map(walls(daily("20240103T005959Z")), Array.length)).toEqual(Result.succeed(1));
  });

  it("have the RDATEs, each once, and not the EXDATEs", () => {
    const some = event(
      "DTSTART;TZID=Europe/Berlin:20240101T100000",
      "DURATION:PT1H",
      "RRULE:FREQ=WEEKLY;COUNT=4",
      "RDATE;TZID=Europe/Berlin:20240108T100000,20240103T120000",
      "RDATE;VALUE=PERIOD:20240105T090000Z/PT2H,20240106T090000Z/20240106T093000Z",
      "RDATE;TZID=America/New_York:20240115T040000",
      "EXDATE:20240101T090000Z",
      "EXDATE;TZID=Europe/Berlin:20240122T100000",
    );
    expect(walls(some)).toEqual(
      Result.succeed([
        "- 20240103T120000/20240103T130000",
        "- 20240105T090000Z/20240105T110000Z",
        "- 20240106T090000Z/20240106T093000Z",
        "- 20240108T100000/20240108T110000",
        "- 20240115T040000/20240115T050000",
      ]),
    );
  });

  it("take in one that began before the window", () => {
    const long = event("DTSTART:20200101T000000Z", "DURATION:P10D", "RRULE:FREQ=MONTHLY");
    expect(instants(long, { from: "2024-01-05", to: "2024-02-02" })).toEqual(
      Result.succeed([
        "- 2024-01-01T00:00/2024-01-11T00:00",
        "- 2024-02-01T00:00/2024-02-11T00:00",
      ]),
    );
  });

  it("can have no end, and are found long after they start", () => {
    const always = event("DTSTART:19700101T000000Z", "RRULE:FREQ=SECONDLY");
    expect(instants(always, { to: "never", take: 1 })).toEqual(
      Result.succeed(["- 2024-01-01T00:00/2024-01-01T00:00"]),
    );
  });

  it("are given up when a COUNT hides too many before the window", () => {
    const many = event("DTSTART:19700101T000000Z", "RRULE:FREQ=SECONDLY;COUNT=999999999");
    expect(failure(many)).toContain("RecurrenceError: The rule has too many dates");
  });

  it("are in the order they start, with other events and across a change of the clocks", () => {
    const all = [
      event(
        "SUMMARY:half",
        "DTSTART;TZID=Europe/Berlin:20240331T013000",
        "RRULE:FREQ=MINUTELY;INTERVAL=30;COUNT=5",
      ),
      "BEGIN:VEVENT\nSUMMARY:one\nDTSTART:20240331T004500Z\nEND:VEVENT",
      "BEGIN:VTODO\nSUMMARY:do\nDTSTART:20240331T010500Z\nDUE:20240331T020000Z\nEND:VTODO",
      "BEGIN:VJOURNAL\nSUMMARY:note\nDTSTART;VALUE=DATE:20240331\nEND:VJOURNAL",
    ].join("\n");
    // 02:00 and 02:30 do not exist, and are the same instants as 03:00 and 03:30.
    expect(Result.map(instants(all), Array.dedupe)).toEqual(
      Result.succeed([
        "note 2024-03-30T23:00/2024-03-31T22:00",
        "half 2024-03-31T00:30/2024-03-31T00:30",
        "one 2024-03-31T00:45/2024-03-31T00:45",
        "half 2024-03-31T01:00/2024-03-31T01:00",
        "do 2024-03-31T01:05/2024-03-31T02:00",
        "half 2024-03-31T01:30/2024-03-31T01:30",
      ]),
    );
  });
});

describe("changed occurrences", () => {
  const weekly = event(
    "SUMMARY:usual",
    "DTSTART;TZID=Europe/Berlin:20240101T100000",
    "DURATION:PT1H",
    "RRULE:FREQ=WEEKLY;COUNT=5",
  );

  it("take the place of the ones they change", () => {
    const changed = event(
      "SUMMARY:later",
      "RECURRENCE-ID:20240108T090000Z",
      "DTSTART;TZID=Europe/Berlin:20240117T100000",
      "DURATION:PT2H",
    );
    expect(walls(`${weekly}\n${changed}`)).toEqual(
      Result.succeed([
        "usual 20240101T100000/20240101T110000",
        "usual 20240115T100000/20240115T110000",
        "later 20240117T100000/20240117T120000",
        "usual 20240122T100000/20240122T110000",
        "usual 20240129T100000/20240129T110000",
      ]),
    );
  });

  it("say which one they were, and the last revision counts", () => {
    expect(
      Result.map(
        read([revision(2), weekly, revision(1)].join("\n")),
        Array.map(
          ({ component, recurrenceId }) => `${component.summary?.value} ${textOf(recurrenceId)}`,
        ),
      ),
    ).toEqual(
      Result.succeed([
        "usual 20240101T100000",
        "2 20240108T100000",
        "usual 20240115T100000",
        "usual 20240122T100000",
        "usual 20240129T100000",
      ]),
    );
  });

  it("move the ones after them too with THISANDFUTURE", () => {
    const from15 = event(
      "SUMMARY:new",
      "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=Europe/Berlin:20240115T100000",
      "DTSTART;TZID=Europe/Berlin:20240113T140000",
      "DURATION:PT30M",
    );
    const only22 = event(
      "SUMMARY:single",
      "RECURRENCE-ID;TZID=Europe/Berlin:20240122T100000",
      "DTSTART;TZID=Europe/Berlin:20240122T080000",
    );
    expect(walls([weekly, from15, only22].join("\n"))).toEqual(
      Result.succeed([
        "usual 20240101T100000/20240101T110000",
        "usual 20240108T100000/20240108T110000",
        "new 20240113T140000/20240113T143000",
        "single 20240122T080000/20240122T080000",
        "new 20240127T140000/20240127T143000",
      ]),
    );
  });

  it("stay in order when they move to before ones that do not", () => {
    const back = event(
      "SUMMARY:back",
      "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=Europe/Berlin:20240115T100000",
      "DTSTART;TZID=Europe/Berlin:20240105T100000",
    );
    expect(
      Result.map(
        walls(`${weekly}\n${back}`),
        Array.map((text) => text.slice(0, 14)),
      ),
    ).toEqual(
      Result.succeed([
        "usual 20240101",
        "back 20240105T",
        "usual 20240108",
        "back 20240112T",
        "back 20240119T",
      ]),
    );
  });

  it("move into the window from outside it", () => {
    const moved = event(
      "SUMMARY:moved",
      "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=Europe/Berlin:20240122T100000",
      "DTSTART;TZID=Europe/Berlin:20240222T100000",
    );
    expect(walls(`${weekly}\n${moved}`, { from: "2024-02-20", to: "2024-02-24" })).toEqual(
      Result.succeed(["moved 20240222T100000/20240222T100000"]),
    );
  });

  it("are there without the event they change", () => {
    expect(walls(event("RECURRENCE-ID:20240108T090000Z", "DTSTART:20240109T090000Z"))).toEqual(
      Result.succeed(["- 20240109T090000Z/20240109T090000Z"]),
    );
    expect(walls(event("RECURRENCE-ID:20240108T090000Z", "STATUS:CANCELLED"))).toEqual(
      Result.succeed(["- 20240108T090000Z/20240108T090000Z"]),
    );
  });
});

describe("failures", () => {
  it.each([
    ["a TZID nobody knows", ["DTSTART;TZID=Mars:20240115T100000"], 'TimeZoneError: "Mars"'],
    ["a date that cannot be read", ["DTSTART:soon"], "ValueError: Cannot read DTSTART"],
    ["a DTSTART that is a period", ["DTSTART:20240115T100000Z/PT1H"], "RecurrenceError: DTSTART"],
    [
      "an EXDATE that is a period",
      ["DTSTART:20240115T100000Z", "EXDATE:20240115T100000Z/PT1H"],
      "RecurrenceError: EXDATE",
    ],
    [
      "a rule without a meaning",
      ["DTSTART:20240115T100000Z", "RRULE:FREQ=DAILY;BYWEEKNO=2"],
      "RecurrenceError: BYWEEKNO",
    ],
  ])("%s", (_, lines, message) => {
    expect(failure(event(...lines))).toContain(message);
  });

  it("not for an unknown TZID that is read as floating", () => {
    expect(
      instants(event("DTSTART;TZID=Mars:20240115T100000"), { unknownAsFloating: true }),
    ).toEqual(Result.succeed(["- 2024-01-15T09:00/2024-01-15T09:00"]));
  });

  it("not for a rule that has no more dates, when there is an end to look until", () => {
    const never = event("DTSTART:20240115T100000Z", "RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30");
    expect(failure(never)).toBe("1 occurrences");
    expect(failure(never, { to: "never" })).toContain("no more dates");
  });
});

it("reads a TZID as the calendar's own VTIMEZONE says", () => {
  const zone =
    "BEGIN:VTIMEZONE\nTZID:Office\nBEGIN:STANDARD\nDTSTART:19700101T000000\nTZOFFSETFROM:+0500\nTZOFFSETTO:+0500\nEND:STANDARD\nEND:VTIMEZONE";
  expect(instants(`${zone}\n${event("DTSTART;TZID=Office:20240115T100000")}`)).toEqual(
    Result.succeed(["- 2024-01-15T05:00/2024-01-15T05:00"]),
  );
});

it("can be read more than once", () => {
  const stream = Recurrence.occurrences(
    calendarOf(event("DTSTART:20240115T100000Z", "RRULE:FREQ=DAILY;COUNT=3")),
    { from: DateTime.makeUnsafe("2024-01-01"), local: berlin },
  );
  const count = Effect.map(Stream.runCollect(stream), Array.length);
  expect([runResult(count), runResult(count)]).toEqual([Result.succeed(3), Result.succeed(3)]);
});
