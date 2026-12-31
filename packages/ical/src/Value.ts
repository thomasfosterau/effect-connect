/**
 * The value types of RFC 5545 §3.3 as Effect Schemas: dates, date-times,
 * durations, periods, UTC offsets and recurrence rules; and those of RFC 6350
 * §4 that only vCard has.
 *
 * The object model keeps each value as the text it was read from. The
 * `*FromString` schemas decode that text and write it back, and
 * {@link read} and {@link readDates} apply them to a property of a
 * component, with its `TZID` and `VALUE`.
 *
 * @module
 * @since 0.16.0
 */

import * as Ascii from "@thomasfosterau/effect-parse/Ascii";
import * as Parser from "@thomasfosterau/effect-parse/Parser";
import * as Token from "@thomasfosterau/effect-parse/Token";
import * as Array from "effect/Array";
import * as DateTimes from "effect/DateTime";
import * as Durations from "effect/Duration";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Struct from "effect/Struct";
import type { Encodable } from "./internal/components.ts";
import type * as ContentLine from "./ContentLine.ts";
import { fieldValues } from "./internal/fields.ts";
import type * as Model from "./Model.ts";
import {
  constraint,
  dateFields,
  dateTimeFields,
  dayExists,
  digits,
  float,
  fromText,
  intBetween,
  pad,
  sign,
  signed,
  signedValue,
  type YearMonthDay,
} from "./internal/valueText.ts";

export {
  /**
   * A date, a time or both, with parts left out (`DATE-AND-OR-TIME`, RFC 6350
   * §4.3.4). A birthday without its year is `{ month: 4, day: 12 }`.
   *
   * @since 0.16.0
   */
  DateAndOrTime,
  /**
   * Reads a `DATE-AND-OR-TIME`, which `BDAY` and `ANNIVERSARY` have: `19850412`,
   * `1985-04`, `--0412`, `T1022`, `19850412T102200Z`. It covers `DATE`, `TIME`
   * after its `T`, and `DATE-TIME` as well.
   *
   * @since 0.16.0
   */
  DateAndOrTimeFromString,
  /**
   * A `LANGUAGE-TAG` (RFC 6350 §4.8, RFC 5646 §2.1), which `LANG` and the
   * `LANGUAGE` parameter have: `en`, `zh-Hant-TW`, `x-private`. The text is
   * kept as it is, once it has the form of a tag; whether its parts are
   * registered is not checked.
   *
   * @since 0.16.0
   */
  LanguageTag,
  /**
   * A complete date and time (`TIMESTAMP`, RFC 6350 §4.3.5), as `REV` has.
   * `offset` is in seconds east of UTC, `0` for `Z`; without it the time is
   * local.
   *
   * @since 0.16.0
   */
  Timestamp,
  /**
   * Reads a `TIMESTAMP`, which `REV` has: `19961022T140000Z`,
   * `19961022T140000-05`.
   *
   * @since 0.16.0
   */
  TimestampFromString,
} from "./internal/cardValue.ts";

// ---------------------------------------------------------------------------
// DATE and DATE-TIME
// ---------------------------------------------------------------------------

/**
 * A calendar date (`DATE`, RFC 5545 §3.3.4): a day, in no time zone.
 *
 * @since 0.16.0
 */
export const CalendarDate = Schema.TaggedStruct("CalendarDate", dateFields).check(dayExists);

/**
 * The type of a {@link CalendarDate}.
 *
 * @since 0.16.0
 */
export type CalendarDate = typeof CalendarDate.Type;

/**
 * A date and time in UTC (`19970714T173000Z`, RFC 5545 §3.3.5).
 *
 * @since 0.16.0
 */
export const Utc = Schema.TaggedStruct("Utc", dateTimeFields).check(dayExists);

/**
 * The type of a {@link Utc}.
 *
 * @since 0.16.0
 */
export type Utc = typeof Utc.Type;

/**
 * A date and time in no time zone (`19970714T173000`): the same wall-clock
 * time wherever it is read.
 *
 * @since 0.16.0
 */
export const Floating = Schema.TaggedStruct("Floating", dateTimeFields).check(dayExists);

/**
 * The type of a {@link Floating}.
 *
 * @since 0.16.0
 */
export type Floating = typeof Floating.Type;

/**
 * A wall-clock time in the time zone its `TZID` parameter names. The name is
 * that of a `VTIMEZONE` in the calendar, and is often an IANA name too.
 *
 * @since 0.16.0
 */
export const Zoned = Schema.TaggedStruct("Zoned", {
  ...dateTimeFields,
  tzid: Schema.NonEmptyString,
}).check(dayExists);

/**
 * The type of a {@link Zoned}.
 *
 * @since 0.16.0
 */
export type Zoned = typeof Zoned.Type;

/**
 * A date and time (`DATE-TIME`, RFC 5545 §3.3.5).
 *
 * @since 0.16.0
 */
export const DateTime = Schema.Union([Utc, Floating, Zoned]);

/**
 * The type of a {@link DateTime}.
 *
 * @since 0.16.0
 */
export type DateTime = typeof DateTime.Type;

/** What the text of a date-time says by itself, without a `TZID`. */
const Unzoned = Schema.Union([Utc, Floating]);

type Unzoned = typeof Unzoned.Type;

const isCalendarDate = /*#__PURE__*/ Predicate.isTagged("CalendarDate");
const isUtc = /*#__PURE__*/ Predicate.isTagged("Utc");
const isFloating = /*#__PURE__*/ Predicate.isTagged("Floating");
const isZoned = /*#__PURE__*/ Predicate.isTagged("Zoned");
const isIsoDuration = /*#__PURE__*/ Predicate.isTagged("IsoDuration");
const isPeriod = /*#__PURE__*/ Predicate.isTagged("Period");

const yearMonthDay = /*#__PURE__*/ Parser.struct({
  year: /*#__PURE__*/ digits(4),
  month: /*#__PURE__*/ digits(2),
  day: /*#__PURE__*/ digits(2),
});

const calendarDate = Parser.map(yearMonthDay, (date): CalendarDate => ({
  _tag: "CalendarDate",
  ...date,
}));

const unzoned = /*#__PURE__*/ Parser.seqWith(
  [
    yearMonthDay,
    /*#__PURE__*/ Ascii.caseless("T"),
    /*#__PURE__*/ Parser.struct({
      hour: /*#__PURE__*/ digits(2),
      minute: /*#__PURE__*/ digits(2),
      second: /*#__PURE__*/ digits(2),
    }),
    /*#__PURE__*/ Parser.opt(/*#__PURE__*/ Ascii.caseless("Z")),
  ],
  (date, _, time, utc): Unzoned => ({
    _tag: Option.isSome(utc) ? "Utc" : "Floating",
    ...date,
    ...time,
  }),
);

const dateText = ({ year, month, day }: YearMonthDay): string =>
  `${pad(year, 4)}${pad(month)}${pad(day)}`;

const dateTimeText = (value: DateTime): string =>
  `${dateText(value)}T${pad(value.hour)}${pad(value.minute)}${pad(value.second)}${
    isUtc(value) ? "Z" : ""
  }`;

/**
 * Reads a `DATE`: `19970714`.
 *
 * @since 0.16.0
 */
export const CalendarDateFromString = /*#__PURE__*/ fromText(
  CalendarDate,
  "a DATE (YYYYMMDD)",
  calendarDate,
  dateText,
);

/**
 * Reads a `DATE-TIME`: `19970714T173000Z` is a {@link Utc},
 * `19970714T173000` a {@link Floating}.
 *
 * The text does not say its time zone, so a {@link Zoned} is neither read nor
 * written here: see {@link readDates} and {@link formatDate}.
 *
 * @example
 * ```ts
 * import { Value } from "@thomasfosterau/effect-ical"
 * import * as Schema from "effect/Schema"
 *
 * Schema.decodeSync(Value.DateTimeFromString)("19970714T173000Z")
 * // { _tag: "Utc", year: 1997, month: 7, day: 14, hour: 17, minute: 30, second: 0 }
 * ```
 *
 * @since 0.16.0
 */
export const DateTimeFromString = /*#__PURE__*/ fromText(
  Unzoned,
  "a DATE-TIME (YYYYMMDDTHHMMSS, then Z for UTC)",
  unzoned,
  dateTimeText,
);

/**
 * The instant a {@link Utc} names, as an Effect `DateTime`. A leap second is
 * read as second 59, as RFC 5545 §3.3.12 says.
 *
 * @since 0.16.0
 */
export const toDateTime = ({ year, month, day, hour, minute, second }: Utc): DateTimes.Utc =>
  DateTimes.makeUnsafe({
    year,
    month,
    day,
    hour,
    minute,
    second: Number.min(second, 59),
    millisecond: 0,
  });

/**
 * An Effect `DateTime` as a {@link Utc}, without its milliseconds.
 *
 * @since 0.16.0
 */
export const fromDateTime = (dateTime: DateTimes.DateTime): Utc => ({
  _tag: "Utc",
  ...Struct.pick(DateTimes.toPartsUtc(dateTime), [
    "year",
    "month",
    "day",
    "hour",
    "minute",
    "second",
  ]),
});

// ---------------------------------------------------------------------------
// DURATION
// ---------------------------------------------------------------------------

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * A length of time (`DURATION`, RFC 5545 §3.3.6).
 *
 * Weeks and days are nominal: a day lasts from one wall-clock time to the
 * same time on the next day, which is not 24 hours when the clocks change.
 * Weeks do not combine with the other parts.
 *
 * @since 0.16.0
 */
export const IsoDuration = Schema.TaggedStruct("IsoDuration", {
  negative: Schema.Boolean,
  weeks: count,
  days: count,
  hours: count,
  minutes: count,
  seconds: count,
}).check(
  constraint(
    "WeeksAlone",
    "Weeks do not combine with the other parts of a DURATION",
    ({ weeks, days, hours, minutes, seconds }) =>
      weeks === 0 || days + hours + minutes + seconds === 0,
  ),
);

/**
 * The type of an {@link IsoDuration}.
 *
 * @since 0.16.0
 */
export type IsoDuration = typeof IsoDuration.Type;

type Parts = Omit<IsoDuration, "_tag" | "negative">;

const noParts: Parts = { weeks: 0, days: 0, hours: 0, minutes: 0, seconds: 0 };

/** A number of at most 15 digits (a safe integer) and the letter of its unit. */
const amount = (unit: string) => Parser.terminated(digits(1, 15), Ascii.caseless(unit));

const amountOrZero = (unit: string) =>
  Parser.map(
    Parser.opt(amount(unit)),
    Option.getOrElse(() => 0),
  );

const timeParts = /*#__PURE__*/ Parser.preceded(
  // At least one part must follow the `T`.
  /*#__PURE__*/ Parser.seq(
    /*#__PURE__*/ Ascii.caseless("T"),
    /*#__PURE__*/ Parser.peek(/*#__PURE__*/ digits(1, 15)),
  ),
  /*#__PURE__*/ Parser.struct({
    hours: /*#__PURE__*/ amountOrZero("H"),
    minutes: /*#__PURE__*/ amountOrZero("M"),
    seconds: /*#__PURE__*/ amountOrZero("S"),
  }),
);

const isoDuration = /*#__PURE__*/ Parser.seqWith(
  [
    sign,
    /*#__PURE__*/ Ascii.caseless("P"),
    /*#__PURE__*/ Parser.alt(
      /*#__PURE__*/ Parser.map(/*#__PURE__*/ amount("W"), (weeks): Parts => ({
        ...noParts,
        weeks,
      })),
      /*#__PURE__*/ Parser.map(
        /*#__PURE__*/ Parser.seq(/*#__PURE__*/ amount("D"), /*#__PURE__*/ Parser.opt(timeParts)),
        ([days, time]): Parts => ({
          ...noParts,
          days,
          ...Option.getOrUndefined(time),
        }),
      ),
      /*#__PURE__*/ Parser.map(timeParts, (time): Parts => ({ ...noParts, ...time })),
    ),
  ],
  (factor, _, parts): IsoDuration => ({ _tag: "IsoDuration", negative: factor < 0, ...parts }),
);

const amountText = (value: number, unit: string): string => (value === 0 ? "" : `${value}${unit}`);

const timeText = ({ hours, minutes, seconds }: Parts): string =>
  hours + minutes + seconds === 0
    ? ""
    : // The grammar has no hours followed by seconds.
      `T${amountText(hours, "H")}${
        hours > 0 && seconds > 0 ? `${minutes}M` : amountText(minutes, "M")
      }${amountText(seconds, "S")}`;

const durationText = (duration: IsoDuration): string => {
  const parts = `${amountText(duration.weeks, "W")}${amountText(duration.days, "D")}${timeText(duration)}`;
  return `${duration.negative ? "-" : ""}P${parts || "T0S"}`;
};

/**
 * Reads a `DURATION`: `P7W`, `-PT15M`, `P1DT2H`. Written back in its shortest
 * form: `PT60M` stays, `PT1H0M` becomes `PT1H`.
 *
 * @example
 * ```ts
 * import { Value } from "@thomasfosterau/effect-ical"
 * import * as Schema from "effect/Schema"
 *
 * Schema.decodeSync(Value.IsoDurationFromString)("-PT15M")
 * // { _tag: "IsoDuration", negative: true, weeks: 0, days: 0, hours: 0, minutes: 15, seconds: 0 }
 * ```
 *
 * @since 0.16.0
 */
export const IsoDurationFromString = /*#__PURE__*/ fromText(
  IsoDuration,
  "a DURATION (such as PT15M or P1D)",
  isoDuration,
  durationText,
);

/**
 * An {@link IsoDuration} as an Effect `Duration`. `None` when it has weeks or
 * days, whose length depends on the date they are added to.
 *
 * @since 0.16.0
 */
export const toDuration = ({
  negative,
  weeks,
  days,
  hours,
  minutes,
  seconds,
}: IsoDuration): Option.Option<Durations.Duration> =>
  weeks + days > 0
    ? Option.none()
    : Option.some(
        Durations.seconds(signedValue(negative ? -1 : 1, hours * 3600 + minutes * 60 + seconds)),
      );

// ---------------------------------------------------------------------------
// PERIOD
// ---------------------------------------------------------------------------

const zoneOf = (value: DateTime): string => (isZoned(value) ? value.tzid : value._tag);

interface Span {
  readonly start: DateTime;
  readonly end: DateTime | IsoDuration;
}

const endsAfterStart = constraint(
  "PeriodEnd",
  "A PERIOD ends in the time zone it starts in, or after a DURATION that is not negative",
  ({ start, end }: Span) => (isIsoDuration(end) ? !end.negative : zoneOf(start) === zoneOf(end)),
);

/**
 * A span of time (`PERIOD`, RFC 5545 §3.3.9). It ends at a time or, when
 * `end` is an {@link IsoDuration}, after one.
 *
 * @since 0.16.0
 */
export const Period = Schema.TaggedStruct("Period", {
  start: DateTime,
  end: Schema.Union([DateTime, IsoDuration]),
}).check(endsAfterStart);

/**
 * The type of a {@link Period}.
 *
 * @since 0.16.0
 */
export type Period = typeof Period.Type;

const UnzonedPeriod = Schema.TaggedStruct("Period", {
  start: Unzoned,
  end: Schema.Union([Unzoned, IsoDuration]),
}).check(endsAfterStart);

type UnzonedPeriod = typeof UnzonedPeriod.Type;

const unzonedPeriod = /*#__PURE__*/ Parser.seqWith(
  [unzoned, /*#__PURE__*/ Token.literal("/"), /*#__PURE__*/ Parser.alt(unzoned, isoDuration)],
  (start, _, end): UnzonedPeriod => ({ _tag: "Period", start, end }),
);

const periodText = ({ start, end }: Period): string =>
  `${dateTimeText(start)}/${isIsoDuration(end) ? durationText(end) : dateTimeText(end)}`;

/**
 * Reads a `PERIOD`: `19970101T180000Z/19970102T070000Z` or
 * `19970101T180000Z/PT5H30M`. As with {@link DateTimeFromString}, its times
 * are never {@link Zoned}.
 *
 * @since 0.16.0
 */
export const PeriodFromString = /*#__PURE__*/ fromText(
  UnzonedPeriod,
  "a PERIOD (two DATE-TIMEs, or a DATE-TIME and a DURATION, separated by /)",
  unzonedPeriod,
  periodText,
);

// ---------------------------------------------------------------------------
// UTC-OFFSET, BOOLEAN, INTEGER and FLOAT
// ---------------------------------------------------------------------------

const maximumOffset = 86_399;

/** Seconds from a signed `HHMM[SS]`. `-0000` is not an offset (RFC 5545 §3.3.14). */
const utcOffset = /*#__PURE__*/ Parser.filterMap(
  /*#__PURE__*/ Parser.seq(
    /*#__PURE__*/ Token.oneOf("+-"),
    /*#__PURE__*/ digits(2),
    /*#__PURE__*/ Parser.filter(/*#__PURE__*/ digits(2), Number.isLessThan(60)),
    /*#__PURE__*/ Parser.opt(
      /*#__PURE__*/ Parser.filter(/*#__PURE__*/ digits(2), Number.isLessThan(60)),
    ),
  ),
  ([char, hours, minutes, seconds]) => {
    const total = hours * 3600 + minutes * 60 + Option.getOrElse(seconds, () => 0);
    return char === "-" && total === 0 ? Option.none() : Option.some(char === "-" ? -total : total);
  },
);

const offsetText = (offset: number): string => {
  const total = Math.abs(offset);
  const seconds = total % 60;
  return `${offset < 0 ? "-" : "+"}${pad(Math.floor(total / 3600))}${pad(
    Math.floor(total / 60) % 60,
  )}${seconds === 0 ? "" : pad(seconds)}`;
};

/**
 * Reads a `UTC-OFFSET` (RFC 5545 §3.3.14) as a number of seconds, positive
 * east of UTC: `+1000` is `36000`, `-0500` is `-18000`.
 *
 * @since 0.16.0
 */
export const UtcOffsetFromString = /*#__PURE__*/ fromText(
  intBetween(-maximumOffset, maximumOffset),
  "a UTC-OFFSET (such as +1000 or -0500)",
  utcOffset,
  offsetText,
);

/**
 * Reads a `BOOLEAN` (RFC 5545 §3.3.2): `TRUE` or `FALSE`, in any case.
 *
 * @since 0.16.0
 */
export const BooleanFromString = /*#__PURE__*/ fromText(
  Schema.Boolean,
  "a BOOLEAN (TRUE or FALSE)",
  /*#__PURE__*/ Parser.alt(
    /*#__PURE__*/ Parser.as(/*#__PURE__*/ Ascii.caseless("TRUE"), true),
    /*#__PURE__*/ Parser.as(/*#__PURE__*/ Ascii.caseless("FALSE"), false),
  ),
  (value) => (value ? "TRUE" : "FALSE"),
);

/**
 * Reads an `INTEGER` (RFC 5545 §3.3.8), from -2147483648 to 2147483647.
 *
 * @since 0.16.0
 */
export const IntegerFromString = /*#__PURE__*/ fromText(
  intBetween(-2_147_483_648, 2_147_483_647),
  "an INTEGER",
  /*#__PURE__*/ signed(15),
  globalThis.String,
);

/**
 * Reads a `FLOAT` (RFC 5545 §3.3.7), which has no exponent. A number that
 * JavaScript writes with one (`1e-7`, `1e21`) cannot be written.
 *
 * @since 0.16.0
 */
export const FloatFromString = /*#__PURE__*/ fromText(
  Schema.Finite.check(
    constraint(
      "NoExponent",
      "A FLOAT has no exponent, so this number cannot be written",
      (value) => !String.includes("e")(`${value}`),
    ),
  ),
  "a FLOAT",
  float,
  globalThis.String,
);

// ---------------------------------------------------------------------------
// RECUR
// ---------------------------------------------------------------------------

const frequencies = [
  "SECONDLY",
  "MINUTELY",
  "HOURLY",
  "DAILY",
  "WEEKLY",
  "MONTHLY",
  "YEARLY",
] as const;

const weekdays = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

/**
 * A day of the week, as RFC 5545 writes it.
 *
 * @since 0.16.0
 */
export const Weekday = Schema.Literals(weekdays);

/**
 * The type of a {@link Weekday}.
 *
 * @since 0.16.0
 */
export type Weekday = typeof Weekday.Type;

const listOf = <S extends Schema.Constraint>(item: S) =>
  Schema.optionalKey(Schema.NonEmptyArray(item));

/** From `-limit` to `limit`, counted from the end when negative; never 0. */
const ordinal = (limit: number) =>
  intBetween(-limit, limit).check(constraint("NotZero", "Must not be 0", (value) => value !== 0));

/**
 * A recurrence rule (`RECUR`, RFC 5545 §3.3.10), one field for each part it
 * has. A part it lacks has the default the RFC gives: `interval` 1,
 * `weekStart` `MO`.
 *
 * Each part is checked by itself. Whether the parts make sense together (a
 * `byWeekNumber` needs a `YEARLY` rule) is not.
 *
 * @since 0.16.0
 */
export const RecurrenceRule = Schema.Struct({
  frequency: Schema.Literals(frequencies),
  /** The last date or time an occurrence may start. Never set with `count`. */
  until: Schema.optionalKey(Schema.Union([CalendarDate, Utc, Floating])),
  /** How many occurrences there are. */
  count: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  interval: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  bySecond: listOf(intBetween(0, 60)),
  byMinute: listOf(intBetween(0, 59)),
  byHour: listOf(intBetween(0, 23)),
  /** Weekdays; `{ ordinal: -1, weekday: "FR" }` is the last Friday of the month or year. */
  byDay: listOf(Schema.Struct({ ordinal: Schema.optionalKey(ordinal(53)), weekday: Weekday })),
  byMonthDay: listOf(ordinal(31)),
  byYearDay: listOf(ordinal(366)),
  byWeekNumber: listOf(ordinal(53)),
  byMonth: listOf(intBetween(1, 12)),
  bySetPosition: listOf(ordinal(366)),
  weekStart: Schema.optionalKey(Weekday),
}).check(
  constraint(
    "UntilOrCount",
    "A RECUR cannot have both UNTIL and COUNT",
    ({ until, count: times }) => until === undefined || times === undefined,
  ),
);

/**
 * The type of a {@link RecurrenceRule}.
 *
 * @since 0.16.0
 */
export type RecurrenceRule = typeof RecurrenceRule.Type;

const anyOf = <const A extends string>(names: ReadonlyArray<A>) =>
  Parser.alt(...Array.map(names, (name) => Parser.as(Ascii.caseless(name), name)));

const commaList = <A>(item: Parser.Parser<A>) =>
  Parser.filterMap(Parser.separated(item, Token.literal(","), { min: 1 }), (items) =>
    Array.isReadonlyArrayNonEmpty(items) ? Option.some(items) : Option.none(),
  );

const weekdayNumber = /*#__PURE__*/ Parser.seqWith(
  [/*#__PURE__*/ Parser.opt(/*#__PURE__*/ signed(2)), /*#__PURE__*/ anyOf(weekdays)],
  (position, weekday) =>
    Option.match(position, {
      onNone: () => ({ weekday }),
      onSome: (value) => ({ ordinal: value, weekday }),
    }),
);

const rulePart = <A>(
  name: string,
  value: Parser.Parser<A>,
  toRule: (value: A) => Partial<RecurrenceRule>,
) =>
  /*#__PURE__*/ Parser.map(
    /*#__PURE__*/ Parser.preceded(/*#__PURE__*/ Ascii.caseless(`${name}=`), value),
    toRule,
  );

const rulePartGrammar = /*#__PURE__*/ Parser.alt(
  /*#__PURE__*/ rulePart("FREQ", /*#__PURE__*/ anyOf(frequencies), (frequency) => ({ frequency })),
  /*#__PURE__*/ rulePart("UNTIL", /*#__PURE__*/ Parser.alt(unzoned, calendarDate), (until) => ({
    until,
  })),
  /*#__PURE__*/ rulePart("COUNT", /*#__PURE__*/ digits(1, 15), (times) => ({ count: times })),
  /*#__PURE__*/ rulePart("INTERVAL", /*#__PURE__*/ digits(1, 15), (interval) => ({ interval })),
  /*#__PURE__*/ rulePart(
    "BYSECOND",
    /*#__PURE__*/ commaList(/*#__PURE__*/ digits(1, 2)),
    (bySecond) => ({ bySecond }),
  ),
  /*#__PURE__*/ rulePart(
    "BYMINUTE",
    /*#__PURE__*/ commaList(/*#__PURE__*/ digits(1, 2)),
    (byMinute) => ({ byMinute }),
  ),
  /*#__PURE__*/ rulePart(
    "BYHOUR",
    /*#__PURE__*/ commaList(/*#__PURE__*/ digits(1, 2)),
    (byHour) => ({ byHour }),
  ),
  /*#__PURE__*/ rulePart("BYDAY", /*#__PURE__*/ commaList(weekdayNumber), (byDay) => ({ byDay })),
  /*#__PURE__*/ rulePart(
    "BYMONTHDAY",
    /*#__PURE__*/ commaList(/*#__PURE__*/ signed(2)),
    (byMonthDay) => ({ byMonthDay }),
  ),
  /*#__PURE__*/ rulePart(
    "BYYEARDAY",
    /*#__PURE__*/ commaList(/*#__PURE__*/ signed(3)),
    (byYearDay) => ({ byYearDay }),
  ),
  /*#__PURE__*/ rulePart(
    "BYWEEKNO",
    /*#__PURE__*/ commaList(/*#__PURE__*/ signed(2)),
    (byWeekNumber) => ({ byWeekNumber }),
  ),
  /*#__PURE__*/ rulePart(
    "BYMONTH",
    /*#__PURE__*/ commaList(/*#__PURE__*/ digits(1, 2)),
    (byMonth) => ({ byMonth }),
  ),
  /*#__PURE__*/ rulePart(
    "BYSETPOS",
    /*#__PURE__*/ commaList(/*#__PURE__*/ signed(3)),
    (bySetPosition) => ({ bySetPosition }),
  ),
  /*#__PURE__*/ rulePart("WKST", /*#__PURE__*/ anyOf(weekdays), (weekStart) => ({ weekStart })),
);

/** The parts in any order, each at most once, with a frequency among them. */
const recurrenceRule = /*#__PURE__*/ Parser.filterMap(
  /*#__PURE__*/ Parser.separated(rulePartGrammar, /*#__PURE__*/ Token.literal(";"), { min: 1 }),
  (parts): Option.Option<RecurrenceRule> => {
    const rule = Array.reduce(parts, {}, (merged: Partial<RecurrenceRule>, part) => ({
      ...merged,
      ...part,
    }));
    return rule.frequency !== undefined && Struct.keys(rule).length === parts.length
      ? Option.some({ ...rule, frequency: rule.frequency })
      : Option.none();
  },
);

const untilText = (until: CalendarDate | Unzoned): string =>
  isCalendarDate(until) ? dateText(until) : dateTimeText(until);

const weekdayText = (day: { readonly ordinal?: number; readonly weekday: Weekday }): string =>
  `${day.ordinal ?? ""}${day.weekday}`;

const listText = (name: string, values: ReadonlyArray<number | string> = []) =>
  Array.isReadonlyArrayNonEmpty(values)
    ? [`${name}=${Array.join(Array.map(values, globalThis.String), ",")}`]
    : [];

const partText = (name: string) => (value: number | string) => `${name}=${value}`;

const ruleText = (rule: RecurrenceRule): string =>
  Array.join(
    [
      `FREQ=${rule.frequency}`,
      ...Array.map(Array.fromNullishOr(rule.until), (until) => `UNTIL=${untilText(until)}`),
      ...Array.map(Array.fromNullishOr(rule.count), partText("COUNT")),
      ...Array.map(Array.fromNullishOr(rule.interval), partText("INTERVAL")),
      ...listText("BYSECOND", rule.bySecond),
      ...listText("BYMINUTE", rule.byMinute),
      ...listText("BYHOUR", rule.byHour),
      ...listText("BYDAY", Array.map(rule.byDay ?? [], weekdayText)),
      ...listText("BYMONTHDAY", rule.byMonthDay),
      ...listText("BYYEARDAY", rule.byYearDay),
      ...listText("BYWEEKNO", rule.byWeekNumber),
      ...listText("BYMONTH", rule.byMonth),
      ...listText("BYSETPOS", rule.bySetPosition),
      ...Array.map(Array.fromNullishOr(rule.weekStart), partText("WKST")),
    ],
    ";",
  );

/**
 * Reads a `RECUR`: `FREQ=MONTHLY;BYDAY=-1FR;COUNT=10`. The parts may come in
 * any order; they are written in the order of the RFC's grammar.
 *
 * A part the RFC does not define is an error, since ignoring it would change
 * what the rule means. So are the parts of RFC 7529 (`RSCALE`, `SKIP`).
 *
 * @example
 * ```ts
 * import { Value } from "@thomasfosterau/effect-ical"
 * import * as Schema from "effect/Schema"
 *
 * Schema.decodeSync(Value.RecurrenceRuleFromString)("FREQ=MONTHLY;BYDAY=-1FR;COUNT=10")
 * // { frequency: "MONTHLY", byDay: [{ ordinal: -1, weekday: "FR" }], count: 10 }
 * ```
 *
 * @since 0.16.0
 */
export const RecurrenceRuleFromString = /*#__PURE__*/ fromText(
  RecurrenceRule,
  "a RECUR (FREQ and any other parts of RFC 5545 §3.3.10, each once)",
  recurrenceRule,
  ruleText,
);

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

/**
 * A property's value could not be read. `property` is its name and `value`
 * the text that failed.
 *
 * @since 0.16.0
 */
export class ValueError extends Schema.TaggedError<ValueError, { readonly brand: unique symbol }>()(
  "ValueError",
  {
    message: Schema.String,
    property: Schema.String,
    value: Schema.String,
  },
) {}

/**
 * What a date property holds: `DTSTART` and its like a date or a date-time,
 * `RDATE` also periods, and `FREEBUSY` only those.
 *
 * @since 0.16.0
 */
export const DateValue = Schema.Union([CalendarDate, Utc, Floating, Zoned, Period]);

/**
 * The type of a {@link DateValue}.
 *
 * @since 0.16.0
 */
export type DateValue = typeof DateValue.Type;

/**
 * A component of the object model, from the parser or from the `Event` and
 * `Todo` modules.
 *
 * @since 0.16.0
 */
export type Component = Encodable<
  | Model.VCalendar
  | Model.VEvent
  | Model.VTodo
  | Model.VJournal
  | Model.VFreeBusy
  | Model.VTimezone
  | Model.Observance
  | Model.VAlarm
>;

/** A property's values as text, each with the parameters of its line. */
const valuesOf = (component: Component, property: string) =>
  fieldValues(
    // `STANDARD` and `DAYLIGHT` do not name their type, and type the same properties.
    {
      type: ("component" in component ? component.component : undefined) ?? "STANDARD",
      component,
    },
    String.toUpperCase(property),
  );

const errorAt =
  (property: string, value: string) =>
  ({ message }: { readonly message: string }): ValueError =>
    new ValueError({
      message: `Cannot read ${String.toUpperCase(property)}: ${message}`,
      property: String.toUpperCase(property),
      value,
    });

/**
 * Reads every value a component has for a property with a schema, in order.
 * The property may be one the model types or one it keeps in `extra`. The
 * result is empty when the component does not have it.
 *
 * Use it for a property whose value is not TEXT, and {@link readDates} for
 * one that holds dates.
 *
 * @example
 * ```ts
 * import { type Model, Value } from "@thomasfosterau/effect-ical"
 *
 * const event: Model.VEvent = {
 *   component: "VEVENT",
 *   dtstart: { value: "20240115" },
 *   rrule: { value: "FREQ=DAILY" },
 * }
 * Value.read(event, "RRULE", Value.RecurrenceRuleFromString) // Result.succeed([{ frequency: "DAILY" }])
 * ```
 *
 * @since 0.16.0
 */
export const read = <A>(
  component: Component,
  property: string,
  schema: Schema.Codec<A, string>,
): Result.Result<ReadonlyArray<A>, ValueError> => {
  const decode = Schema.decodeResult(schema);
  return Result.all(
    Array.map(valuesOf(component, property), ({ text }) =>
      Result.mapError(decode(text), errorAt(property, text)),
    ),
  );
};

const decodeDate = Schema.decodeResult(CalendarDateFromString);
const decodeDateTime = Schema.decodeResult(DateTimeFromString);
const decodePeriod = Schema.decodeResult(PeriodFromString);

/** Reads the text of a date value as the type its shape says it has. */
const decodeDateValue = (
  text: string,
): Result.Result<CalendarDate | Unzoned | UnzonedPeriod, Schema.SchemaError> =>
  String.includes("/")(text)
    ? decodePeriod(text)
    : String.includes("T")(String.toUpperCase(text))
      ? decodeDateTime(text)
      : decodeDate(text);

const inZone =
  (tzid: string) =>
  <A extends DateTime | IsoDuration>(value: A): A | Zoned =>
    isFloating(value) ? { ...value, _tag: "Zoned", tzid } : value;

const valueTypes = {
  CalendarDate: "DATE",
  Utc: "DATE-TIME",
  Floating: "DATE-TIME",
  Zoned: "DATE-TIME",
  Period: "PERIOD",
} as const;

const parameterOf = (
  parameters: ReadonlyArray<ContentLine.Parameter>,
  name: string,
): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(parameters, (parameter) => parameter.name === name),
    ({ values }) => Option.filter(Array.head(values), String.isNonEmpty),
  );

const withZone = (
  value: CalendarDate | Unzoned | UnzonedPeriod,
  tzid: Option.Option<string>,
): DateValue =>
  Option.match(tzid, {
    onNone: () => value,
    onSome: (zone) =>
      isCalendarDate(value)
        ? value
        : isPeriod(value)
          ? { ...value, start: inZone(zone)(value.start), end: inZone(zone)(value.end) }
          : inZone(zone)(value),
  });

/**
 * Reads every date a component has for a property, in order, the ones of a
 * list (`EXDATE:19970902,19970903`) included. The result is empty when the
 * component does not have the property.
 *
 * A time without `Z` is {@link Zoned} when its line has a `TZID`, and
 * {@link Floating} otherwise. The type of a value is the one its text has;
 * a `VALUE` parameter that says something else is an error.
 *
 * @example
 * ```ts
 * import { Parser, Value } from "@thomasfosterau/effect-ical"
 * import * as Result from "effect/Result"
 *
 * const calendar = Result.getOrThrow(
 *   Parser.parseResult(
 *     "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\nBEGIN:VEVENT\r\n" +
 *       "DTSTART;TZID=Europe/Paris:20240115T100000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
 *   ),
 * )
 * const starts = calendar.events?.map((event) => Value.readDates(event, "DTSTART"))
 * // [Result.succeed([{ _tag: "Zoned", tzid: "Europe/Paris", year: 2024, month: 1, day: 15, hour: 10, minute: 0, second: 0 }])]
 * ```
 *
 * @since 0.16.0
 */
export const readDates = (
  component: Component,
  property: string,
): Result.Result<ReadonlyArray<DateValue>, ValueError> =>
  Result.all(
    Array.flatMap(valuesOf(component, property), ({ text: list, parameters }) => {
      const tzid = parameterOf(parameters, "TZID");
      const stated = Option.map(parameterOf(parameters, "VALUE"), String.toUpperCase);
      return Array.map(String.split(list, ","), (text) =>
        Result.mapError(
          Result.flatMap(decodeDateValue(text), (date) => {
            const type = valueTypes[date._tag];
            return Option.contains(stated, type) || Option.isNone(stated)
              ? Result.succeed(withZone(date, tzid))
              : Result.fail({ message: `"${text}" is a ${type}, not a ${stated.value}` });
          }),
          errorAt(property, text),
        ),
      );
    }),
  );

const validDate = Schema.encodeResult(DateValue);

const zoneParameter = (value: DateValue): ReadonlyArray<ContentLine.Parameter> => {
  const time = isPeriod(value) ? value.start : value;
  return isZoned(time) ? [{ name: "TZID", values: [time.tzid] }] : [];
};

const valueParameter = (value: DateValue): ReadonlyArray<ContentLine.Parameter> =>
  isCalendarDate(value) || isPeriod(value)
    ? [{ name: "VALUE", values: [valueTypes[value._tag]] }]
    : [];

/**
 * The text of a date value and the parameters its line needs: a `VALUE` for a
 * date or a period, a `TZID` for a {@link Zoned} time. It is what
 * {@link readDates} reads back.
 *
 * @example
 * ```ts
 * import { Value } from "@thomasfosterau/effect-ical"
 *
 * Value.formatDate({ _tag: "CalendarDate", year: 2024, month: 1, day: 15 })
 * // Result.succeed({ value: "20240115", parameters: [{ name: "VALUE", values: ["DATE"] }] })
 * ```
 *
 * @since 0.16.0
 */
export const formatDate = (
  value: DateValue,
): Result.Result<Pick<ContentLine.ContentLine, "value" | "parameters">, Schema.SchemaError> =>
  Result.map(validDate(value), () => ({
    value: isCalendarDate(value)
      ? dateText(value)
      : isPeriod(value)
        ? periodText(value)
        : dateTimeText(value),
    parameters: [...valueParameter(value), ...zoneParameter(value)],
  }));
