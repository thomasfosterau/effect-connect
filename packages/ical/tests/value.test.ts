/**
 * The typed values of RFC 5545 §3.3: what their grammars accept and refuse,
 * how they are written, and how a component's property is read with its
 * parameters. Unit tests.
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { assert, describe, expect, it } from "vite-plus/test";
import { parseResult } from "../src/Parser.ts";
import type { VEvent } from "../src/Model.ts";
import * as Value from "../src/Value.ts";

const eventWith = (...lines: ReadonlyArray<string>): VEvent => {
  const result = parseResult(
    Array.join(
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Test//EN",
        "BEGIN:VEVENT",
        ...lines,
        "END:VEVENT",
        "END:VCALENDAR",
      ],
      "\r\n",
    ),
  );
  assert(Result.isSuccess(result));
  const event = result.success.events?.[0];
  assert(event !== undefined);
  return event;
};

const succeeds =
  <A>(schema: Schema.Codec<A, string>) =>
  (text: string): boolean =>
    Result.isSuccess(Schema.decodeResult(schema)(text));

/** The text a value is written as once it has been read. */
const rewritten = <A>(schema: Schema.Codec<A, string>, text: string) =>
  Result.flatMap(Schema.decodeResult(schema)(text), Schema.encodeResult(schema));

const day = { year: 1997, month: 7, day: 14 };
const time = { hour: 17, minute: 30, second: 0 };

describe("dates", () => {
  it("tell UTC from floating times", () => {
    const decode = Schema.decodeResult(Value.DateTimeFromString);
    expect(decode("19970714T173000Z")).toEqual(Result.succeed({ _tag: "Utc", ...day, ...time }));
    expect(decode("19970714T173000")).toEqual(
      Result.succeed({ _tag: "Floating", ...day, ...time }),
    );
  });

  it("must exist", () => {
    const dates = [
      "20240229",
      "20000229",
      "20230229",
      "19000229",
      "20240431",
      "20241301",
      "20240100",
    ];
    expect(Array.filter(dates, succeeds(Value.CalendarDateFromString))).toEqual([
      "20240229",
      "20000229",
    ]);
  });

  it.each(["", "2024-01-15", "2024011", "20240115T10", "20240115T100000+0100", "20240115T240000"])(
    "refuse %j as a DATE-TIME",
    (text) => {
      expect(succeeds(Value.DateTimeFromString)(text)).toBe(false);
    },
  );

  it("convert to and from an Effect DateTime, a leap second as second 59", () => {
    const leap: Value.Utc = { _tag: "Utc", ...day, hour: 23, minute: 59, second: 60 };
    const instant = Value.toDateTime(leap);
    expect(DateTime.formatIso(instant)).toBe("1997-07-14T23:59:59.000Z");
    expect(Value.fromDateTime(instant)).toEqual({ ...leap, second: 59 });
  });

  it("keep the early years an Effect DateTime could take for 19xx", () => {
    const early: Value.Utc = { _tag: "Utc", ...day, ...time, year: 50 };
    expect(Value.fromDateTime(Value.toDateTime(early))).toEqual(early);
  });
});

const exact = (text: string) =>
  Result.map(Schema.decodeResult(Value.IsoDurationFromString)(text), Value.toDuration);

describe("durations", () => {
  it.each([
    ["P7W", "P7W"],
    ["+P15DT5H0M20S", "P15DT5H0M20S"],
    ["-PT15M", "-PT15M"],
    ["PT1H0M", "PT1H"],
    ["PT5H20S", "PT5H0M20S"],
    ["P0D", "PT0S"],
    ["pt60m", "PT60M"],
  ])("reads %s and writes %s", (text, written) => {
    expect(rewritten(Value.IsoDurationFromString, text)).toEqual(Result.succeed(written));
  });

  it.each(["P", "PT", "P1DT", "P1W2D", "1D", "P1H", "PT1D", "PT1.5H", "P1M"])(
    "refuses %s",
    (text) => {
      expect(succeeds(Value.IsoDurationFromString)(text)).toBe(false);
    },
  );

  it("are exact only without weeks and days", () => {
    expect(exact("-PT1H30M")).toEqual(Result.succeed(Option.some(Duration.minutes(-90))));
    expect(exact("P1D")).toEqual(Result.succeed(Option.none()));
  });
});

describe("periods", () => {
  it("end at a time or after a duration", () => {
    const start = "19970101T180000Z";
    expect(
      Array.filter(
        [
          `${start}/19970102T070000Z`,
          `${start}/PT5H30M`,
          `${start}/-PT5H30M`,
          `${start}/19970102T070000`,
          `${start}/19970102`,
          start,
        ],
        succeeds(Value.PeriodFromString),
      ),
    ).toEqual([`${start}/19970102T070000Z`, `${start}/PT5H30M`]);
  });
});

describe("numbers", () => {
  it("read UTC offsets in seconds", () => {
    const decode = Schema.decodeResult(Value.UtcOffsetFromString);
    expect(Array.map(["+1000", "-0530", "-001215", "+0000"], (text) => decode(text))).toEqual(
      Array.map([36_000, -19_800, -735, 0], (offset) => Result.succeed(offset)),
    );
  });

  it.each(["-0000", "-000000", "1000", "+10", "+1060", "+2400", "+10:00"])(
    "refuse %s as a UTC offset",
    (text) => {
      expect(succeeds(Value.UtcOffsetFromString)(text)).toBe(false);
    },
  );

  it("read integers within 32 bits", () => {
    const texts = ["+5", "-2147483648", "2147483648", "1.0", "", "-"];
    expect(Array.filter(texts, succeeds(Value.IntegerFromString))).toEqual(["+5", "-2147483648"]);
  });

  it("read and write floats without an exponent", () => {
    expect(rewritten(Value.FloatFromString, "+37.386013")).toEqual(Result.succeed("37.386013"));
    expect(rewritten(Value.FloatFromString, "-0.0")).toEqual(Result.succeed("0"));
    expect(Array.filter(["1e3", ".5", "5.", "Infinity"], succeeds(Value.FloatFromString))).toEqual(
      [],
    );
    expect(Result.isFailure(Schema.encodeResult(Value.FloatFromString)(1e-7))).toBe(true);
  });
});

describe("vCard dates and times", () => {
  it.each([
    ["19850412", { year: 1985, month: 4, day: 12 }],
    ["1985-04", { year: 1985, month: 4 }],
    ["1985", { year: 1985 }],
    ["--0412", { month: 4, day: 12 }],
    ["--0229", { month: 2, day: 29 }],
    ["--04", { month: 4 }],
    ["---12", { day: 12 }],
    ["T102200", { hour: 10, minute: 22, second: 0 }],
    ["T10", { hour: 10 }],
    ["T-2200", { minute: 22, second: 0 }],
    ["T-22", { minute: 22 }],
    ["T--00", { second: 0 }],
    ["T102200Z", { hour: 10, minute: 22, second: 0, offset: 0 }],
    ["T10-0830", { hour: 10, offset: -30_600 }],
    ["T-22+01", { minute: 22, offset: 3600 }],
    ["--1022T1022", { month: 10, day: 22, hour: 10, minute: 22 }],
    ["---22T10", { day: 22, hour: 10 }],
  ])("read %s and write it back", (text, fields) => {
    expect(Schema.decodeResult(Value.DateAndOrTimeFromString)(text)).toEqual(
      Result.succeed({ _tag: "DateAndOrTime", ...fields }),
    );
    expect(rewritten(Value.DateAndOrTimeFromString, text)).toEqual(Result.succeed(text));
  });

  it.each([
    "",
    "T",
    "1985-04-12",
    "198504",
    "--0230",
    "--04T10",
    "1985T10",
    "T2560",
    "19850412T-22",
  ])("refuse %j", (text) => {
    expect(succeeds(Value.DateAndOrTimeFromString)(text)).toBe(false);
  });

  it("refuse to write parts that no text has", () => {
    const encode = Schema.encodeResult(Value.DateAndOrTimeFromString);
    expect(
      Array.filter(
        [
          {},
          { year: 1985, day: 12 },
          { year: 1985, hour: 10 },
          { day: 1, minute: 5 },
          { offset: 0 },
        ],
        (fields) => Result.isSuccess(encode({ _tag: "DateAndOrTime", ...fields })),
      ),
    ).toEqual([]);
  });

  it("are complete in a timestamp", () => {
    const texts = [
      "19961022T140000",
      "19961022T140000Z",
      "19961022T140000-0500",
      "19961022T14",
      "19961022",
    ];
    expect(
      Array.map(texts, (text) => rewritten(Value.TimestampFromString, text)).slice(0, 3),
    ).toEqual([
      Result.succeed("19961022T140000"),
      Result.succeed("19961022T140000Z"),
      Result.succeed("19961022T140000-05"),
    ]);
    expect(Array.filter(texts, succeeds(Value.TimestampFromString))).toHaveLength(3);
  });
});

describe("language tags", () => {
  const isTag = Schema.is(Value.LanguageTag);

  it.each([
    "en",
    "zh-Hant-TW",
    "zh-cmn-Hans-CN",
    "es-419",
    "sl-rozaj-biske",
    "de-CH-1901",
    "en-a-bbb-x-a-ccc",
    "x-whatever",
    "i-klingon",
    "EN-GB-OED",
  ])("accept %s", (tag) => {
    expect(isTag(tag)).toBe(true);
  });

  it.each(["", "e", "en_US", "en-", "-en", "a-DE", "en-a", "en-x", "abcdefghi", "de-419-DE"])(
    "refuse %j",
    (tag) => {
      expect(isTag(tag)).toBe(false);
    },
  );
});

describe("recurrence rules", () => {
  it("read every part, in any order", () => {
    expect(
      Schema.decodeResult(Value.RecurrenceRuleFromString)(
        "UNTIL=19971224T000000Z;INTERVAL=2;WKST=SU;byday=MO,-1fr,+2TU;BYMONTH=1,12;" +
          "BYMONTHDAY=-1,31;BYYEARDAY=-366,100;BYWEEKNO=20;BYHOUR=8,9;BYMINUTE=30;BYSECOND=0;" +
          "BYSETPOS=-1;FREQ=YEARLY",
      ),
    ).toEqual(
      Result.succeed({
        frequency: "YEARLY",
        until: { _tag: "Utc", year: 1997, month: 12, day: 24, hour: 0, minute: 0, second: 0 },
        interval: 2,
        bySecond: [0],
        byMinute: [30],
        byHour: [8, 9],
        byDay: [{ weekday: "MO" }, { ordinal: -1, weekday: "FR" }, { ordinal: 2, weekday: "TU" }],
        byMonthDay: [-1, 31],
        byYearDay: [-366, 100],
        byWeekNumber: [20],
        byMonth: [1, 12],
        bySetPosition: [-1],
        weekStart: "SU",
      }),
    );
  });

  it("are written in the order of the grammar", () => {
    expect(
      rewritten(Value.RecurrenceRuleFromString, "WKST=MO;BYDAY=-1FR;COUNT=10;FREQ=MONTHLY"),
    ).toEqual(Result.succeed("FREQ=MONTHLY;COUNT=10;BYDAY=-1FR;WKST=MO"));
  });

  it.each([
    "INTERVAL=2",
    "FREQ=DAILY;FREQ=WEEKLY",
    "FREQ=DAILY;COUNT=2;UNTIL=20240101",
    "FREQ=DAILY;COUNT=0",
    "FREQ=DAILY;INTERVAL=0",
    "FREQ=MONTHLY;BYMONTHDAY=0",
    "FREQ=MONTHLY;BYDAY=0MO",
    "FREQ=MONTHLY;BYDAY=54MO",
    "FREQ=YEARLY;BYMONTH=13",
    "FREQ=DAILY;BYDAY=",
    "FREQ=DAILY;",
    "RSCALE=CHINESE;FREQ=YEARLY",
  ])("refuse %s", (text) => {
    expect(succeeds(Value.RecurrenceRuleFromString)(text)).toBe(false);
  });
});

describe("Value.readDates", () => {
  const zoned = { _tag: "Zoned", ...day, ...time, tzid: "Europe/Paris" };

  it("puts a local time in the zone of its TZID, and leaves the others", () => {
    const event = eventWith(
      "DTSTART;TZID=Europe/Paris:19970714T173000",
      "DTEND;TZID=Europe/Paris:19970714T173000Z",
      "RDATE;TZID=Europe/Paris;VALUE=PERIOD:19970714T173000/19970714T173000,19970714T173000/PT1H",
      "RDATE;VALUE=DATE:19970714",
    );
    expect(Value.readDates(event, "DTSTART")).toEqual(Result.succeed([zoned]));
    expect(Value.readDates(event, "DTEND")).toEqual(
      Result.succeed([{ _tag: "Utc", ...day, ...time }]),
    );
    expect(Value.readDates(event, "RDATE")).toEqual(
      Result.succeed([
        { _tag: "Period", start: zoned, end: zoned },
        {
          _tag: "Period",
          start: zoned,
          end: {
            _tag: "IsoDuration",
            negative: false,
            weeks: 0,
            days: 0,
            hours: 1,
            minutes: 0,
            seconds: 0,
          },
        },
        { _tag: "CalendarDate", ...day },
      ]),
    );
  });

  it("reads a property the model does not type, whatever the case of its name", () => {
    const event = eventWith("RECURRENCE-ID;TZID=Europe/Paris:19970714T173000");
    expect(Value.readDates(event, "recurrence-id")).toEqual(Result.succeed([zoned]));
    expect(Value.readDates(event, "DTSTART")).toEqual(Result.succeed([]));
  });

  it("names the property and the value it cannot read", () => {
    expect(Value.readDates(eventWith("EXDATE:19970714T173000,19970230"), "EXDATE")).toEqual(
      Result.fail(
        new Value.ValueError({
          message: "Cannot read EXDATE: The month does not have that day",
          property: "EXDATE",
          value: "19970230",
        }),
      ),
    );
  });

  it("refuses a value of another type than its VALUE says", () => {
    const result = Value.readDates(eventWith("DTSTART;VALUE=DATE:19970714T173000"), "DTSTART");
    assert(Result.isFailure(result));
    expect(result.failure.message).toBe(
      'Cannot read DTSTART: "19970714T173000" is a DATE-TIME, not a DATE',
    );
  });
});

describe("Value.read", () => {
  it("reads typed and untyped properties, integers included", () => {
    const event = eventWith("DURATION:PT1H", "PRIORITY:5", "SEQUENCE:2");
    expect(Value.read(event, "PRIORITY", Value.IntegerFromString)).toEqual(Result.succeed([5]));
    expect(Value.read(event, "SEQUENCE", Value.IntegerFromString)).toEqual(Result.succeed([2]));
    const trigger = Schema.Union([Value.IsoDurationFromString, Value.DateTimeFromString]);
    expect(
      Value.read(
        {
          component: "VALARM",
          trigger: { value: "19970714T173000Z" },
        },
        "TRIGGER",
        trigger,
      ),
    ).toEqual(Result.succeed([{ _tag: "Utc", ...day, ...time }]));
  });

  it("reads an observance, which does not name its type", () => {
    const observance = { dtstart: "19961027T020000", tzoffsetfrom: "+0200", tzoffsetto: "+0100" };
    expect(Value.read(observance, "TZOFFSETTO", Value.UtcOffsetFromString)).toEqual(
      Result.succeed([3600]),
    );
  });
});
