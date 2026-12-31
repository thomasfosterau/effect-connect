import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";
import { Recurrence, Value } from "../src/index.ts";
import { fromDay, toDay } from "../src/internal/ruleDates.ts";
import { runOutcome, runResult } from "./helpers/effect.ts";

const Start = Schema.Union([Value.CalendarDateFromString, Value.DateTimeFromString]);

/** The first dates of a rule, as text; at most `length`. */
const datesOf = (rule: string, start: string, length: number) =>
  Effect.gen(function* () {
    const parsed = yield* Schema.decodeEffect(Value.RecurrenceRuleFromString)(rule);
    const from = yield* Schema.decodeEffect(Start)(start);
    const dates = yield* Recurrence.dates(parsed, from).pipe(
      Stream.take(length),
      Stream.runCollect,
    );
    return yield* Effect.forEach(dates, (date) => Schema.encodeEffect(Start)(date), {
      concurrency: 1,
    });
  });

const messageOf = (rule: string, start: string, length = 5): string =>
  Result.match(runResult(datesOf(rule, start, length)), {
    onSuccess: Array.join(" "),
    onFailure: ({ message }) => message,
  });

/**
 * The examples of RFC 5545 §3.8.5.3, all from 09:00 in New York: the rule, the
 * day it starts, its first days, and whether those are all.
 */
const examples: ReadonlyArray<readonly [string, string, string, "all"?]> = [
  [
    "FREQ=DAILY;COUNT=10",
    "19970902",
    "19970902 19970903 19970904 19970905 19970906 19970907 19970908 19970909 19970910 19970911",
    "all",
  ],
  ["FREQ=DAILY;INTERVAL=2", "19970902", "19970902 19970904 19970906 19970908"],
  [
    "FREQ=DAILY;INTERVAL=10;COUNT=5",
    "19970902",
    "19970902 19970912 19970922 19971002 19971012",
    "all",
  ],
  [
    "FREQ=WEEKLY;COUNT=10",
    "19970902",
    "19970902 19970909 19970916 19970923 19970930 19971007 19971014 19971021 19971028 19971104",
    "all",
  ],
  ["FREQ=WEEKLY;INTERVAL=2;WKST=SU", "19970902", "19970902 19970916 19970930 19971014 19971028"],
  [
    "FREQ=WEEKLY;COUNT=10;WKST=SU;BYDAY=TU,TH",
    "19970902",
    "19970902 19970904 19970909 19970911 19970916 19970918 19970923 19970925 19970930 19971002",
    "all",
  ],
  [
    "FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=MO,WE,FR",
    "19970901",
    "19970901 19970903 19970905 19970915 19970917 19970919 19970929 19971001 19971003 19971013",
  ],
  [
    "FREQ=WEEKLY;INTERVAL=2;COUNT=8;WKST=SU;BYDAY=TU,TH",
    "19970902",
    "19970902 19970904 19970916 19970918 19970930 19971002 19971014 19971016",
    "all",
  ],
  [
    "FREQ=MONTHLY;COUNT=10;BYDAY=1FR",
    "19970905",
    "19970905 19971003 19971107 19971205 19980102 19980206 19980306 19980403 19980501 19980605",
    "all",
  ],
  [
    "FREQ=MONTHLY;INTERVAL=2;COUNT=10;BYDAY=1SU,-1SU",
    "19970907",
    "19970907 19970928 19971102 19971130 19980104 19980125 19980301 19980329 19980503 19980531",
    "all",
  ],
  [
    "FREQ=MONTHLY;COUNT=6;BYDAY=-2MO",
    "19970922",
    "19970922 19971020 19971117 19971222 19980119 19980216",
    "all",
  ],
  [
    "FREQ=MONTHLY;BYMONTHDAY=-3",
    "19970928",
    "19970928 19971029 19971128 19971229 19980129 19980226",
  ],
  [
    "FREQ=MONTHLY;COUNT=10;BYMONTHDAY=2,15",
    "19970902",
    "19970902 19970915 19971002 19971015 19971102 19971115 19971202 19971215 19980102 19980115",
    "all",
  ],
  [
    "FREQ=MONTHLY;COUNT=10;BYMONTHDAY=1,-1",
    "19970930",
    "19970930 19971001 19971031 19971101 19971130 19971201 19971231 19980101 19980131 19980201",
    "all",
  ],
  [
    "FREQ=MONTHLY;INTERVAL=18;COUNT=10;BYMONTHDAY=10,11,12,13,14,15",
    "19970910",
    "19970910 19970911 19970912 19970913 19970914 19970915 19990310 19990311 19990312 19990313",
    "all",
  ],
  [
    "FREQ=MONTHLY;INTERVAL=2;BYDAY=TU",
    "19970902",
    "19970902 19970909 19970916 19970923 19970930 19971104 19971111 19971118 19971125 19980106",
  ],
  [
    "FREQ=YEARLY;COUNT=10;BYMONTH=6,7",
    "19970610",
    "19970610 19970710 19980610 19980710 19990610 19990710 20000610 20000710 20010610 20010710",
    "all",
  ],
  [
    "FREQ=YEARLY;INTERVAL=2;COUNT=10;BYMONTH=1,2,3",
    "19970310",
    "19970310 19990110 19990210 19990310 20010110 20010210 20010310 20030110 20030210 20030310",
    "all",
  ],
  [
    "FREQ=YEARLY;INTERVAL=3;COUNT=10;BYYEARDAY=1,100,200",
    "19970101",
    "19970101 19970410 19970719 20000101 20000409 20000718 20030101 20030410 20030719 20060101",
    "all",
  ],
  ["FREQ=YEARLY;BYDAY=20MO", "19970519", "19970519 19980518 19990517"],
  ["FREQ=YEARLY;BYWEEKNO=20;BYDAY=MO", "19970512", "19970512 19980511 19990517"],
  [
    "FREQ=YEARLY;BYMONTH=3;BYDAY=TH",
    "19970313",
    "19970313 19970320 19970327 19980305 19980312 19980319 19980326 19990304",
  ],
  [
    "FREQ=MONTHLY;BYDAY=SA;BYMONTHDAY=7,8,9,10,11,12,13",
    "19970913",
    "19970913 19971011 19971108 19971213 19980110 19980207 19980307 19980411 19980509 19980613",
  ],
  [
    "FREQ=YEARLY;INTERVAL=4;BYMONTH=11;BYDAY=TU;BYMONTHDAY=2,3,4,5,6,7,8",
    "19961105",
    "19961105 20001107 20041102",
  ],
  [
    "FREQ=MONTHLY;COUNT=3;BYDAY=TU,WE,TH;BYSETPOS=3",
    "19970904",
    "19970904 19971007 19971106",
    "all",
  ],
  [
    "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-2",
    "19970929",
    "19970929 19971030 19971127 19971230 19980129 19980226 19980330",
  ],
  [
    "FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=MO",
    "19970805",
    "19970805 19970810 19970819 19970824",
    "all",
  ],
  [
    "FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=SU",
    "19970805",
    "19970805 19970817 19970819 19970831",
    "all",
  ],
  [
    "FREQ=MONTHLY;BYMONTHDAY=15,30;COUNT=5",
    "20070115",
    "20070115 20070130 20070215 20070315 20070330",
    "all",
  ],
  // The start is not a Friday the 13th. The RFC leaves it out with an EXDATE.
  [
    "FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13",
    "19970902",
    "19970902 19980213 19980313 19981113 19990813 20001013",
  ],
];

const at = (day: string) => `${day}T090000`;

describe("the examples of RFC 5545", () => {
  it.each(examples.map(([rule, start, days, all]) => ({ rule, start, days, all })))(
    "$rule",
    ({ rule, start, days, all }) => {
      const expected = days.split(" ");
      expect(runOutcome(datesOf(rule, at(start), expected.length + (all ? 1 : 0)))).toEqual({
        ok: expected.map(at),
      });
    },
  );

  it("weekdays in January, by day and by year", () => {
    const start = "19980101T090000";
    const yearly = "FREQ=YEARLY;UNTIL=20000131T140000;BYMONTH=1;BYDAY=SU,MO,TU,WE,TH,FR,SA";
    const daily = "FREQ=DAILY;UNTIL=20000131T140000;BYMONTH=1";
    const days = runOutcome(datesOf(daily, start, 1000));
    expect(days).toEqual({
      ok: expect.toSatisfy((list: ReadonlyArray<string>) => list.length === 93),
    });
    expect(runOutcome(datesOf(yearly, start, 1000))).toEqual(days);
  });

  it.each([
    ["FREQ=HOURLY;INTERVAL=3;UNTIL=19970902T170000", "090000 120000 150000"],
    ["FREQ=MINUTELY;INTERVAL=15;COUNT=6", "090000 091500 093000 094500 100000 101500"],
    ["FREQ=MINUTELY;INTERVAL=90;COUNT=4", "090000 103000 120000 133000"],
  ])("%s", (rule, times) => {
    expect(messageOf(rule, "19970902T090000", 10)).toBe(
      times
        .split(" ")
        .map((time) => `19970902T${time}`)
        .join(" "),
    );
  });

  it("every 20 minutes from 09:00 to 16:40, two ways", () => {
    const start = "19970902T090000";
    const daily = runOutcome(
      datesOf("FREQ=DAILY;BYHOUR=9,10,11,12,13,14,15,16;BYMINUTE=0,20,40", start, 50),
    );
    expect(daily).toEqual({
      ok: expect.arrayContaining([start, "19970902T164000", "19970903T090000"]),
    });
    expect(
      runOutcome(datesOf("FREQ=MINUTELY;INTERVAL=20;BYHOUR=9,10,11,12,13,14,15,16", start, 50)),
    ).toEqual(daily);
  });
});

describe("dates", () => {
  it.each([
    // The first week of 2009 begins in 2008, and 2009 has a 53rd week that ends in 2010.
    ["FREQ=YEARLY;BYWEEKNO=1;BYDAY=MO", "20080101", "20080101 20081229 20100104 20110103"],
    ["FREQ=YEARLY;BYWEEKNO=-1;BYDAY=SU", "20090101", "20090101 20100103 20110102 20120101"],
    ["FREQ=YEARLY;BYWEEKNO=53", "20091231", "20091231 20151231 20201231"],
    // A day that some years or months do not have is left out, not moved.
    ["FREQ=YEARLY", "18960229", "18960229 19040229 19080229"],
    ["FREQ=MONTHLY", "20230131", "20230131 20230331 20230531"],
    ["FREQ=YEARLY;BYYEARDAY=366,-366", "20230101", "20230101 20240101 20241231 20280101"],
    // A plain weekday and a numbered one are together every such weekday.
    ["FREQ=MONTHLY;BYDAY=MO,1MO", "20240101", "20240101 20240108 20240115"],
    // The whole week counts for BYSETPOS, also what is before the start.
    ["FREQ=WEEKLY;BYDAY=MO,WE,FR;BYSETPOS=2", "20240103", "20240103 20240110 20240117"],
    ["FREQ=WEEKLY;BYDAY=MO,WE,FR;BYSETPOS=1", "20240103", "20240103 20240108 20240115"],
    ["FREQ=DAILY;UNTIL=20240103", "20240101", "20240101 20240102 20240103"],
    ["FREQ=DAILY;UNTIL=20231231", "20240101", ""],
  ])("%s from %s", (rule, start, expected) => {
    expect(messageOf(rule, start, expected === "" ? 5 : expected.split(" ").length)).toBe(expected);
  });

  it("ends at the year 9999", () => {
    expect(messageOf("FREQ=DAILY", "99991230")).toBe("99991230 99991231");
  });

  it.each([
    ["FREQ=DAILY;UNTIL=20240102", "20240101T230000", "20240101T230000 20240102T230000"],
    ["FREQ=DAILY;UNTIL=20240102T225959Z", "20240101T230000Z", "20240101T230000Z"],
    [
      "FREQ=DAILY;BYHOUR=18,6;BYSECOND=60;COUNT=3",
      "20240101T000000",
      "20240101T000000 20240101T060059 20240101T180059",
    ],
    [
      "FREQ=HOURLY;BYDAY=MO;BYHOUR=23;BYMINUTE=30,0",
      "20240101T230000",
      "20240101T230000 20240101T233000 20240108T230000 20240108T233000 20240115T230000",
    ],
    [
      "FREQ=MINUTELY;INTERVAL=7;BYHOUR=0;BYMINUTE=0",
      "20240101T000000",
      "20240101T000000 20240108T000000 20240115T000000 20240122T000000 20240129T000000",
    ],
    [
      "FREQ=SECONDLY;INTERVAL=30;BYMONTH=2;BYSECOND=30",
      "20240101T000000",
      "20240101T000000 20240201T000030 20240201T000130 20240201T000230 20240201T000330",
    ],
    [
      "FREQ=HOURLY;BYMINUTE=0,20,40;BYSETPOS=-1",
      "20240101T000000",
      "20240101T000000 20240101T004000 20240101T014000 20240101T024000 20240101T034000",
    ],
  ])("%s from %s", (rule, start, expected) => {
    expect(messageOf(rule, start)).toBe(expected);
  });

  it("keeps the zone of the start and its wall-clock time", () => {
    const start: Value.DateTime = {
      _tag: "Zoned",
      year: 2024,
      month: 3,
      day: 9,
      hour: 2,
      minute: 30,
      second: 0,
      tzid: "America/New_York",
    };
    expect(
      runResult(Recurrence.dates({ frequency: "DAILY", count: 2 }, start).pipe(Stream.runCollect)),
    ).toEqual(Result.succeed([start, { ...start, day: 10 }]));
  });

  it("does not compare a UTC UNTIL with a start in a zone", () => {
    const time = { year: 2024, month: 1, day: 1, hour: 0, minute: 0, second: 0 };
    const start: Value.DateTime = { ...time, _tag: "Zoned", tzid: "Europe/Paris" };
    const until: Value.DateTime = { ...time, _tag: "Utc", day: 3 };
    expect(
      runResult(Recurrence.dates({ frequency: "DAILY", until }, start).pipe(Stream.runCollect)),
    ).toMatchObject({
      failure: { _tag: "RecurrenceError", message: expect.stringContaining("Europe/Paris") },
    });
  });

  it.each([
    ["FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30", "20240229"],
    ["FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30", "20240101"],
    ["FREQ=MINUTELY;INTERVAL=60;BYMINUTE=1", "20240101T000000"],
  ])("gives up on %s, which has no dates", (rule, start) => {
    expect(messageOf(rule, start)).toContain("no more dates");
  });

  it("reads one time of a rule that has every second of the year", () => {
    const sixty = Array.makeBy(60, String).join(",");
    const hours = Array.makeBy(24, String).join(",");
    const every = `FREQ=YEARLY;BYDAY=SU,MO,TU,WE,TH,FR,SA;BYHOUR=${hours};BYMINUTE=${sixty};BYSECOND=${sixty}`;
    expect(messageOf(every, "20240101T000000", 2)).toBe("20240101T000000 20240101T000001");
    expect(messageOf(`${every};BYSETPOS=-1`, "20240101T000000", 2)).toBe(
      "20240101T000000 20241231T235959",
    );
  });

  it.each([
    ["FREQ=HOURLY", "20240101", "not a date"],
    ["FREQ=MONTHLY;BYWEEKNO=2", "20240101", "BYWEEKNO"],
    ["FREQ=DAILY;BYYEARDAY=2", "20240101", "BYYEARDAY"],
    ["FREQ=WEEKLY;BYMONTHDAY=2", "20240101", "BYMONTHDAY"],
    ["FREQ=WEEKLY;BYDAY=2MO", "20240101", "BYDAY with a number"],
    ["FREQ=YEARLY;BYWEEKNO=2;BYDAY=2MO", "20240101", "BYWEEKNO"],
    ["FREQ=DAILY;BYSETPOS=1", "20240101", "BYSETPOS"],
  ])("refuses %s", (rule, start, message) => {
    expect(messageOf(rule, start)).toContain(message);
  });

  it("works out no more than it is asked for", () => {
    // The search for a second date would fail.
    expect(messageOf("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30", "20240101", 1)).toBe("20240101");
  });
});

it("numbers every day of 800 years like the platform's own calendar", () => {
  const wrong = Array.filter(
    Array.makeBy(292_194, (index) => index - 146_097),
    (day) => {
      const date = fromDay(day);
      return (
        toDay(date) !== day ||
        DateTime.toEpochMillis(DateTime.makeUnsafe(date)) !== day * 86_400_000
      );
    },
  );
  expect(wrong).toEqual([]);
});
