import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { assert, describe, expect, it } from "vite-plus/test";
import { type Model, Parser, TimeZone, type Value } from "../src/index.ts";
import { runResult } from "./helpers/effect.ts";

const minute = 60_000;
const hour = 60 * minute;

const instant = (text: string): number => DateTime.toEpochMillis(DateTime.makeUnsafe(text));

const zoneOf = (name: string): TimeZone.TimeZone => {
  const zone = TimeZone.named(name);
  assert(Option.isSome(zone), `${name} is not known`);
  return zone.value;
};

const definitionOf = (tzid: string, observances: string): Model.VTimezone => {
  const calendar = Parser.parseResult(
    `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nBEGIN:VTIMEZONE\nTZID:${tzid}\n${observances}\nEND:VTIMEZONE\nEND:VCALENDAR\n`,
  );
  assert(Result.isSuccess(calendar));
  const definition = calendar.success.timezones?.[0];
  assert(definition !== undefined);
  return definition;
};

const definedBy = (definition: Model.VTimezone): TimeZone.TimeZone => {
  const zone = TimeZone.fromVTimezone(definition);
  assert(Result.isSuccess(zone));
  return zone.success;
};

const observance = (kind: string, start: string, from: string, to: string, rest = "") =>
  `BEGIN:${kind}\nDTSTART:${start}\nTZOFFSETFROM:${from}\nTZOFFSETTO:${to}\n${rest}END:${kind}`;

/** The full definition of New York in RFC 5545 §3.6.5. */
const newYork = definitionOf(
  "America/New_York",
  [
    ["19670430", "RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=-1SU;UNTIL=19730429T070000Z\n"],
    ["19740106", "RDATE:19750223T020000\n"],
    ["19760425", "RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=-1SU;UNTIL=19860427T070000Z\n"],
    ["19870405", "RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU;UNTIL=20060402T070000Z\n"],
    ["20070311", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU\n"],
  ]
    .map(([day, rule]) => observance("DAYLIGHT", `${day}T020000`, "-0500", "-0400", rule))
    .concat(
      [
        ["19671029", "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU;UNTIL=20061029T060000Z\n"],
        ["20071104", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU\n"],
      ].map(([day, rule]) => observance("STANDARD", `${day}T020000`, "-0400", "-0500", rule)),
    )
    .join("\n"),
);

/** What Outlook writes: rules from 1601, before there were time zones. */
const outlook = definitionOf(
  "W. Europe Standard Time",
  [
    observance(
      "STANDARD",
      "16010101T030000",
      "+0200",
      "+0100",
      "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10\n",
    ),
    observance(
      "DAYLIGHT",
      "16010101T020000",
      "+0100",
      "+0200",
      "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3\n",
    ),
  ].join("\n"),
);

const zoned = (tzid: string, text: string): Value.Zoned => {
  const {
    year,
    month,
    day,
    hour: hours,
    minute: minutes,
    second,
  } = DateTime.toPartsUtc(DateTime.makeUnsafe(`${text}Z`));
  return { _tag: "Zoned", tzid, year, month, day, hour: hours, minute: minutes, second };
};

const utcOf = (value: Value.DateTime, options?: TimeZone.ToUtcOptions) =>
  runResult(Effect.map(TimeZone.toUtc(value, options), DateTime.formatIso));

describe("named", () => {
  it.each([
    ["Europe/Berlin", "Europe/Berlin"],
    ["W. Europe Standard Time", "Europe/Berlin"],
    ["Tasmania Standard Time", "Australia/Hobart"],
    ["/citadel.org/20210210_1/Europe/Berlin", "Europe/Berlin"],
    [
      "/freeassociation.sourceforge.net/Tzfile/America/Argentina/Buenos_Aires",
      "America/Argentina/Buenos_Aires",
    ],
    ["/example.org/Etc/GMT+1", "Etc/GMT+1"],
  ])("%s", (tzid, id) => {
    expect(Option.map(TimeZone.named(tzid), (zone) => zone.id)).toEqual(Option.some(id));
  });

  it.each(["", "/", "Berlin", "Office/Europe/Berlin", "toString"])("does not know %j", (tzid) => {
    expect(TimeZone.named(tzid)).toEqual(Option.none());
  });
});

describe("fromVTimezone", () => {
  it.each([
    ["America/New_York", newYork, "1967-05-01T00:00:00Z"],
    ["Europe/Berlin", outlook, "1997-01-01T00:00:00Z"],
  ])("agrees with the platform about %s", (name, definition, from) => {
    const own = definedBy(definition);
    const platform = zoneOf(name);
    // Every 22 hours and 59 minutes until 2040, so at all times of day, and the changes with it.
    const step = 22 * hour + 59 * minute;
    const count = Math.floor((instant("2040-01-01T00:00:00Z") - instant(from)) / step);
    const wrong = Array.filter(
      Array.makeBy(count, (index) => instant(from) + index * step),
      (at) => own.offsetAt(at) !== platform.offsetAt(at),
    );
    expect(wrong).toEqual([]);
  });

  it("changes at the very second", () => {
    const own = definedBy(newYork);
    const change = instant("2024-03-10T07:00:00Z");
    expect([own.offsetAt(change - 1), own.offsetAt(change)]).toEqual([-5 * hour, -4 * hour]);
  });

  it("has the first offset before its first change", () => {
    expect(definedBy(newYork).offsetAt(instant("1900-07-01T00:00:00Z"))).toBe(-5 * hour);
  });

  it("answers about earlier times after later ones", () => {
    const own = definedBy(newYork);
    expect(own.offsetAt(instant("2400-07-01T00:00:00Z"))).toBe(-4 * hour);
    expect(own.offsetAt(instant("1968-01-01T00:00:00Z"))).toBe(-5 * hour);
  });

  it("keeps the last offset when the rule of an observance has no more dates", () => {
    const own = definedBy(
      definitionOf(
        "X",
        observance(
          "STANDARD",
          "20000101T000000",
          "+0000",
          "+0100",
          "RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30\n",
        ),
      ),
    );
    expect(own.offsetAt(instant("2050-01-01T00:00:00Z"))).toBe(hour);
  });

  it.each<[string, string, Partial<Model.Observance>]>([
    ["an offset that is none", "TZOFFSETTO", { tzoffsetto: { value: "one hour" } }],
    ["a start in UTC", "not a local time", { dtstart: { value: "20240101T000000Z" } }],
    ["a rule for every second", "more than once a day", { rrule: { value: "FREQ=SECONDLY" } }],
    [
      "a rule for many times a day",
      "more than once a day",
      { rrule: { value: "FREQ=YEARLY;BYHOUR=1,2" } },
    ],
    ["a rule without a meaning", "BYWEEKNO", { rrule: { value: "FREQ=MONTHLY;BYWEEKNO=2" } }],
  ])("refuses %s", (_, message, change) => {
    const definition: Model.VTimezone = {
      component: "VTIMEZONE",
      tzid: { value: "Office" },
      standard: [
        {
          dtstart: { value: "20240101T000000" },
          tzoffsetfrom: { value: "+0100" },
          tzoffsetto: { value: "+0100" },
          ...change,
        },
      ],
    };
    expect(TimeZone.fromVTimezone(definition)).toMatchObject({
      failure: { _tag: "TimeZoneError", tzid: "Office", message: expect.stringContaining(message) },
    });
  });

  it("refuses a definition without observances", () => {
    expect(TimeZone.fromVTimezone({ component: "VTIMEZONE", tzid: { value: "X" } })).toMatchObject({
      failure: { message: expect.stringContaining("no STANDARD") },
    });
  });

  it("refuses a definition without a name", () => {
    expect(TimeZone.fromVTimezone({ component: "VTIMEZONE" })).toMatchObject({
      failure: { _tag: "TimeZoneError", message: expect.stringContaining("no TZID") },
    });
  });
});

describe("toUtc", () => {
  it.each([
    ["in winter", "2024-01-15T10:00:00", "2024-01-15T15:00:00.000Z"],
    ["in summer", "2024-07-15T10:00:00", "2024-07-15T14:00:00.000Z"],
    // The two examples of RFC 5545 §3.3.5.
    ["at a repeated time", "2007-11-04T01:30:00", "2007-11-04T05:30:00.000Z"],
    ["at a skipped time", "2007-03-11T02:30:00", "2007-03-11T07:30:00.000Z"],
  ])("%s", (_, wall, expected) => {
    const value = zoned("America/New_York", wall);
    expect(utcOf(value)).toEqual(Result.succeed(expected));
    expect(
      runResult(
        TimeZone.toUtc(value).pipe(
          Effect.map(DateTime.formatIso),
          TimeZone.withCalendar({
            component: "VCALENDAR",
            version: "2.0",
            prodid: { value: "x" },
            timezones: [newYork],
          }),
        ),
      ),
    ).toEqual(Result.succeed(expected));
  });

  it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago", "Australia/Lord_Howe", "Africa/Casablanca"])(
    "agrees with DateTime about every hour of a year in %s",
    (timeZone) => {
      const start = instant("2024-01-01T00:00:00Z");
      const walls = Array.makeBy(366 * 24, (index) =>
        DateTime.formatIso(DateTime.makeUnsafe(start + index * hour + 15 * minute)).slice(0, 19),
      );
      const wrong = Array.filter(walls, (wall) => {
        const expected = DateTime.makeZonedUnsafe(`${wall}Z`, {
          timeZone,
          adjustForTimeZone: true,
        });
        return (
          Result.getOrElse(utcOf(zoned(timeZone, wall)), String) !== DateTime.formatIso(expected)
        );
      });
      expect(wrong).toEqual([]);
    },
  );

  const wall = { year: 2024, month: 1, day: 15, hour: 10, minute: 0, second: 0 };
  const local = zoneOf("Europe/Berlin");

  it("leaves a time in UTC as it is", () => {
    expect(utcOf({ _tag: "Utc", ...wall })).toEqual(Result.succeed("2024-01-15T10:00:00.000Z"));
  });

  it("reads a floating time in the local zone, if there is one", () => {
    expect(utcOf({ _tag: "Floating", ...wall }, { local })).toEqual(
      Result.succeed("2024-01-15T09:00:00.000Z"),
    );
    expect(utcOf({ _tag: "Floating", ...wall })).toMatchObject({
      failure: { _tag: "TimeZoneError" },
    });
  });

  it("fails for an unknown zone, or reads the time as floating", () => {
    const value = zoned("Mars/Olympus", "2024-01-15T10:00:00");
    expect(utcOf(value, { local })).toMatchObject({ failure: { tzid: "Mars/Olympus" } });
    expect(utcOf(value, { local, unknownAsFloating: true })).toEqual(
      Result.succeed("2024-01-15T09:00:00.000Z"),
    );
  });
});

describe("withCalendar", () => {
  const broken: Model.VTimezone = { component: "VTIMEZONE", tzid: { value: "Europe/Paris" } };
  const calendar: Model.VCalendar = {
    component: "VCALENDAR",
    version: "2.0",
    prodid: { value: "x" },
    timezones: [
      definitionOf("Europe/Berlin", observance("STANDARD", "19700101T000000", "+0500", "+0500")),
      broken,
      { component: "VTIMEZONE" },
      { ...broken, tzid: { value: "Office" } },
    ],
  };
  const offset = (tzid: string) =>
    runResult(
      TimeZone.resolve(tzid).pipe(
        Effect.map((zone) => zone.offsetAt(0)),
        TimeZone.withCalendar(calendar),
      ),
    );

  it("prefers the calendar's own definition", () => {
    expect(offset("Europe/Berlin")).toEqual(Result.succeed(5 * hour));
  });

  it("asks the resolver around it about other names, and definitions it cannot use", () => {
    expect(offset("Europe/Paris")).toEqual(Result.succeed(hour));
    expect(offset("Etc/GMT+1")).toEqual(Result.succeed(-hour));
  });

  it("says what is wrong with a definition when nobody knows the name", () => {
    expect(offset("Office")).toMatchObject({
      failure: { tzid: "Office", message: expect.stringContaining("VTIMEZONE") },
    });
  });
});

it("gives the wall-clock time of an instant", () => {
  const at = DateTime.makeUnsafe("2024-07-01T08:00:00.900Z");
  expect(TimeZone.fromUtc(at, zoneOf("Europe/Paris"))).toEqual(
    zoned("Europe/Paris", "2024-07-01T10:00:00"),
  );
  expect(TimeZone.fromUtc(at, zoneOf("Romance Standard Time"), "Romance Standard Time").tzid).toBe(
    "Romance Standard Time",
  );
});

/** The changes a definition has, as `from to start rule`. */
const changesOf = ({ standard = [], daylight = [] }: Model.VTimezone) =>
  Array.map([...standard, ...daylight], ({ dtstart, tzoffsetfrom, tzoffsetto, rrule }) =>
    Array.join(
      [tzoffsetfrom, tzoffsetto, dtstart, rrule].map((part) => part?.value ?? ""),
      " ",
    ).trim(),
  );

describe("toVTimezone", () => {
  const from = DateTime.makeUnsafe("2024-02-01");
  const to = DateTime.makeUnsafe("2024-12-01");

  it.each([
    [
      "Europe/Paris",
      [
        "+0200 +0100 20231029T030000 FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10",
        "+0100 +0200 20230326T020000 FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3",
      ],
    ],
    [
      "America/New_York",
      [
        "-0400 -0500 20231105T020000 FREQ=YEARLY;BYDAY=1SU;BYMONTH=11",
        "-0500 -0400 20230312T020000 FREQ=YEARLY;BYDAY=2SU;BYMONTH=3",
      ],
    ],
    // The Friday before the last Sunday of March.
    [
      "Asia/Jerusalem",
      [
        "+0300 +0200 20231029T020000 FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10",
        "+0200 +0300 20230324T020000 FREQ=YEARLY;BYDAY=FR;BYMONTHDAY=23,24,25,26,27,28,29;BYMONTH=3",
      ],
    ],
    ["Asia/Tokyo", ["+0900 +0900 19700101T000000"]],
  ])("writes the rules of %s", (name, expected) => {
    expect(changesOf(TimeZone.toVTimezone(zoneOf(name), { from, to }))).toEqual(expected);
  });

  it.each([
    // Rules that change, one that ends, none at all, and changes that no rule can say.
    ["America/New_York", "1975-01-01", "2024-12-01"],
    ["Europe/Istanbul", "2010-01-01", "2024-12-01"],
    ["Asia/Kolkata", "2020-01-01", "2020-01-02"],
    ["Africa/Casablanca", "2015-01-01", "2024-12-01"],
    ["Australia/Lord_Howe", "2020-01-01", "2020-01-02"],
  ])("makes a definition of %s that reads back the same", (name, start, end) => {
    const zone = zoneOf(name);
    const own = definedBy(
      TimeZone.toVTimezone(zone, {
        from: DateTime.makeUnsafe(start),
        to: DateTime.makeUnsafe(end),
      }),
    );
    const days = (instant("2047-01-01T00:00:00Z") - instant(start)) / (24 * hour);
    const wrong = Array.filter(
      Array.makeBy(days, (index) => instant(start) + index * 24 * hour),
      (at) => own.offsetAt(at) !== zone.offsetAt(at),
    );
    expect(wrong).toEqual([]);
  });
});

describe("addVTimezones", () => {
  const calendar: Model.VCalendar = {
    component: "VCALENDAR",
    version: "2.0",
    prodid: { value: "x" },
    timezones: [newYork],
    events: [
      {
        component: "VEVENT",
        dtstart: {
          value: "20240115T100000",
          parameters: [{ name: "TZID", values: ["America/New_York"] }],
        },
        rdate: [
          { value: "20180115T100000Z/20180115T110000Z" },
          {
            value: "20180116T100000/PT1H",
            parameters: [{ name: "TZID", values: ["W. Europe Standard Time"] }],
          },
        ],
      },
    ],
  };

  it("adds the ones that are missing, under the names that are used", () => {
    const complete = runResult(TimeZone.addVTimezones(calendar));
    expect(
      Result.map(complete, ({ timezones = [] }) =>
        Array.map(
          timezones,
          ({ tzid, standard }) => `${tzid?.value} ${standard?.[0]?.dtstart?.value}`,
        ),
      ),
    ).toEqual(
      Result.succeed([
        "America/New_York 19671029T020000",
        "W. Europe Standard Time 20171029T030000",
      ]),
    );
    expect(Result.flatMap(complete, (added) => runResult(TimeZone.addVTimezones(added)))).toEqual(
      complete,
    );
  });

  it("fails for a name nobody knows", () => {
    const events = [
      {
        component: "VEVENT" as const,
        dtstart: { value: "20240115T100000", parameters: [{ name: "TZID", values: ["Mars"] }] },
      },
    ];
    expect(runResult(TimeZone.addVTimezones({ ...calendar, events }))).toMatchObject({
      failure: { _tag: "TimeZoneError", tzid: "Mars" },
    });
  });
});
