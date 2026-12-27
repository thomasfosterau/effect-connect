/**
 * The value types of RFC 5545 §3.3 as Effect Schemas: dates, date-times,
 * durations, periods, UTC offsets and recurrence rules.
 *
 * The object model keeps each value as the text it was read from. The
 * `*FromString` schemas decode that text and write it back, and
 * {@link read} and {@link readDates} apply them to a property of a
 * component, with its `TZID` and `VALUE`.
 *
 * @module
 */

import * as Ascii from "@thomasfosterau/effect-parse/Ascii";
import * as Compiler from "@thomasfosterau/effect-parse/Compiler";
import * as Parser from "@thomasfosterau/effect-parse/Parser";
import * as Token from "@thomasfosterau/effect-parse/Token";
import * as Arr from "effect/Array";
import * as DateTimes from "effect/DateTime";
import * as Durations from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Num from "effect/Number";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import type { Encodable } from "./components.js";
import type * as ContentLine from "./ContentLine.js";
import { fieldValues } from "./fields.js";
import type * as Types from "./types.js";

// ---------------------------------------------------------------------------
// Grammar and text helpers
// ---------------------------------------------------------------------------

/** A schema for `to` that reads it from text with a grammar. `what` names it in the error. */
const fromText = <A, S extends Schema.Codec<A>>(
  to: S & Schema.Codec<A>,
  what: string,
  grammar: Parser.Parser<A, unknown>,
  print: (value: A) => string,
) => {
  const compiled = Compiler.jit(/*#__PURE__*/ Parser.allConsuming(grammar));
  return Schema.String.pipe(
    Schema.decodeTo(
      to,
      SchemaTransformation.transformEffect({
        decode: (text: string, options) =>
          Effect.mapError(
            Effect.fromResult(/*#__PURE__*/ Parser.parse(compiled, text)),
            () =>
              new SchemaIssue.InvalidValue({ message: `"${text}" is not ${what}` }, text, options),
          ),
        encode: (value: A) => Effect.succeed(print(value)),
      }),
    ),
  );
};

/** An unsigned number of `min` to `max` digits. */
const digits = (min: number, max: number = min) =>
  Parser.map(Token.takeWhile(Ascii.isDigit, { min, max }), Number);

const sign = /*#__PURE__*/ Parser.map(
  /*#__PURE__*/ Parser.opt(/*#__PURE__*/ Token.oneOf("+-")),
  Option.match({ onNone: () => 1, onSome: (char) => (char === "-" ? -1 : 1) }),
);

/** A number with an optional sign. */
const signed = (max: number) => Parser.seqWith([sign, digits(1, max)], signedValue);

/** Never `-0`, which is not equal to `0`. */
const signedValue = (factor: number, value: number): number => (value === 0 ? 0 : factor * value);

const pad = (value: number, length = 2): string => Str.padStart(length, "0")(`${value}`);

/** A check across the fields of a value. `description` is also its error message. */
const constraint = <A>(identifier: string, description: string, holds: (value: A) => boolean) =>
  Schema.makeFilter((value: A) => holds(value) || description, {
    identifier,
    title: identifier,
    description,
  });

const intBetween = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

// ---------------------------------------------------------------------------
// DATE and DATE-TIME
// ---------------------------------------------------------------------------

interface YearMonthDay {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const isLeapYear = (year: number): boolean =>
  year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

const daysIn = (year: number, month: number): number =>
  month === 2 ? (isLeapYear(year) ? 29 : 28) : Arr.contains([4, 6, 9, 11], month) ? 30 : 31;

const dayExists = constraint(
  "DayExists",
  "The month does not have that day",
  ({ year, month, day }: YearMonthDay) => day <= daysIn(year, month),
);

const dateFields = {
  year: intBetween(0, 9999),
  month: intBetween(1, 12),
  day: intBetween(1, 31),
};

const dateTimeFields = {
  ...dateFields,
  hour: intBetween(0, 23),
  minute: intBetween(0, 59),
  /** `60` is a leap second. */
  second: intBetween(0, 60),
};

/**
 * A calendar date (`DATE`, RFC 5545 §3.3.4): a day, in no time zone.
 *
 * @category models
 */
export const CalendarDate = Schema.TaggedStruct("CalendarDate", dateFields).check(dayExists);

/**
 * The type of a {@link CalendarDate}.
 *
 * @category models
 */
export type CalendarDate = typeof CalendarDate.Type;

/**
 * A date and time in UTC (`19970714T173000Z`, RFC 5545 §3.3.5).
 *
 * @category models
 */
export const Utc = Schema.TaggedStruct("Utc", dateTimeFields).check(dayExists);

/**
 * The type of a {@link Utc}.
 *
 * @category models
 */
export type Utc = typeof Utc.Type;

/**
 * A date and time in no time zone (`19970714T173000`): the same wall-clock
 * time wherever it is read.
 *
 * @category models
 */
export const Floating = Schema.TaggedStruct("Floating", dateTimeFields).check(dayExists);

/**
 * The type of a {@link Floating}.
 *
 * @category models
 */
export type Floating = typeof Floating.Type;

/**
 * A wall-clock time in the time zone its `TZID` parameter names. The name is
 * that of a `VTIMEZONE` in the calendar, and is often an IANA name too.
 *
 * @category models
 */
export const Zoned = Schema.TaggedStruct("Zoned", {
  ...dateTimeFields,
  tzid: Schema.NonEmptyString,
}).check(dayExists);

/**
 * The type of a {@link Zoned}.
 *
 * @category models
 */
export type Zoned = typeof Zoned.Type;

/**
 * A date and time (`DATE-TIME`, RFC 5545 §3.3.5).
 *
 * @category models
 */
export const DateTime = Schema.Union([Utc, Floating, Zoned]);

/**
 * The type of a {@link DateTime}.
 *
 * @category models
 */
export type DateTime = typeof DateTime.Type;

/** What the text of a date-time says by itself, without a `TZID`. */
const Unzoned = Schema.Union([Utc, Floating]);

type Unzoned = typeof Unzoned.Type;

const isCalendarDate = /*#__PURE__*/ P.isTagged("CalendarDate");
const isUtc = /*#__PURE__*/ P.isTagged("Utc");
const isFloating = /*#__PURE__*/ P.isTagged("Floating");
const isZoned = /*#__PURE__*/ P.isTagged("Zoned");
const isIsoDuration = /*#__PURE__*/ P.isTagged("IsoDuration");
const isPeriod = /*#__PURE__*/ P.isTagged("Period");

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
 * @category schemas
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
 * @category schemas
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
 * @category conversions
 */
export const toDateTime = ({ year, month, day, hour, minute, second }: Utc): DateTimes.Utc =>
  DateTimes.makeUnsafe({
    year,
    month,
    day,
    hour,
    minute,
    second: Num.min(second, 59),
    millisecond: 0,
  });

/**
 * An Effect `DateTime` as a {@link Utc}, without its milliseconds.
 *
 * @category conversions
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
 * @category models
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
 * @category models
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
 * @category schemas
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
 * @category conversions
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
 * @category models
 */
export const Period = Schema.TaggedStruct("Period", {
  start: DateTime,
  end: Schema.Union([DateTime, IsoDuration]),
}).check(endsAfterStart);

/**
 * The type of a {@link Period}.
 *
 * @category models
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
 * @category schemas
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
    /*#__PURE__*/ Parser.filter(/*#__PURE__*/ digits(2), Num.isLessThan(60)),
    /*#__PURE__*/ Parser.opt(
      /*#__PURE__*/ Parser.filter(/*#__PURE__*/ digits(2), Num.isLessThan(60)),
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
 * @category schemas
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
 * @category schemas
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
 * @category schemas
 */
export const IntegerFromString = /*#__PURE__*/ fromText(
  intBetween(-2_147_483_648, 2_147_483_647),
  "an INTEGER",
  /*#__PURE__*/ signed(15),
  String,
);

/**
 * Reads a `FLOAT` (RFC 5545 §3.3.7), which has no exponent. A number that
 * JavaScript writes with one (`1e-7`, `1e21`) cannot be written.
 *
 * @category schemas
 */
export const FloatFromString = /*#__PURE__*/ fromText(
  Schema.Finite.check(
    constraint(
      "NoExponent",
      "A FLOAT has no exponent, so this number cannot be written",
      (value) => !Str.includes("e")(`${value}`),
    ),
  ),
  "a FLOAT",
  /*#__PURE__*/ Parser.map(
    /*#__PURE__*/ Parser.taken(
      /*#__PURE__*/ Parser.seq(
        sign,
        /*#__PURE__*/ Token.takeWhile(Ascii.isDigit, { min: 1 }),
        /*#__PURE__*/ Parser.opt(
          /*#__PURE__*/ Parser.seq(
            /*#__PURE__*/ Token.literal("."),
            /*#__PURE__*/ Token.takeWhile(Ascii.isDigit, { min: 1 }),
          ),
        ),
      ),
    ),
    // `+ 0` turns -0 into 0.
    (text) => Number(text) + 0,
  ),
  String,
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
 * @category models
 */
export const Weekday = Schema.Literals(weekdays);

/**
 * The type of a {@link Weekday}.
 *
 * @category models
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
 * @category models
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
 * @category models
 */
export type RecurrenceRule = typeof RecurrenceRule.Type;

const anyOf = <const A extends string>(names: ReadonlyArray<A>) =>
  Parser.alt(...Arr.map(names, (name) => Parser.as(Ascii.caseless(name), name)));

const commaList = <A>(item: Parser.Parser<A>) =>
  Parser.filterMap(Parser.separated(item, Token.literal(","), { min: 1 }), (items) =>
    Arr.isReadonlyArrayNonEmpty(items) ? Option.some(items) : Option.none(),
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
    const rule = Arr.reduce(parts, {}, (merged: Partial<RecurrenceRule>, part) => ({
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
  Arr.isReadonlyArrayNonEmpty(values) ? [`${name}=${Arr.join(Arr.map(values, String), ",")}`] : [];

const partText = (name: string) => (value: number | string) => `${name}=${value}`;

const ruleText = (rule: RecurrenceRule): string =>
  Arr.join(
    [
      `FREQ=${rule.frequency}`,
      ...Arr.map(Arr.fromNullishOr(rule.until), (until) => `UNTIL=${untilText(until)}`),
      ...Arr.map(Arr.fromNullishOr(rule.count), partText("COUNT")),
      ...Arr.map(Arr.fromNullishOr(rule.interval), partText("INTERVAL")),
      ...listText("BYSECOND", rule.bySecond),
      ...listText("BYMINUTE", rule.byMinute),
      ...listText("BYHOUR", rule.byHour),
      ...listText("BYDAY", Arr.map(rule.byDay ?? [], weekdayText)),
      ...listText("BYMONTHDAY", rule.byMonthDay),
      ...listText("BYYEARDAY", rule.byYearDay),
      ...listText("BYWEEKNO", rule.byWeekNumber),
      ...listText("BYMONTH", rule.byMonth),
      ...listText("BYSETPOS", rule.bySetPosition),
      ...Arr.map(Arr.fromNullishOr(rule.weekStart), partText("WKST")),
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
 * @category schemas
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
 * @category errors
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
 * @category models
 */
export const DateValue = Schema.Union([CalendarDate, Utc, Floating, Zoned, Period]);

/**
 * The type of a {@link DateValue}.
 *
 * @category models
 */
export type DateValue = typeof DateValue.Type;

/**
 * A component of the object model, from the parser or from the `Event` and
 * `Todo` modules.
 *
 * @category models
 */
export type Component = Encodable<
  | Types.VCalendar
  | Types.VEvent
  | Types.VTodo
  | Types.VJournal
  | Types.VFreeBusy
  | Types.VTimezone
  | Types.Observance
  | Types.VAlarm
>;

/** A property's values as text, each with the parameters of its line. */
const valuesOf = (component: Component, property: string) =>
  Arr.map(
    fieldValues(
      // `STANDARD` and `DAYLIGHT` do not name their type, and type the same properties.
      {
        type: ("component" in component ? component.component : undefined) ?? "STANDARD",
        component,
      },
      Str.toUpperCase(property),
    ),
    // The parser reads an INTEGER as a number.
    ({ value, parameters }) => ({ text: String(value), parameters }),
  );

const errorAt =
  (property: string, value: string) =>
  ({ message }: { readonly message: string }): ValueError =>
    new ValueError({
      message: `Cannot read ${Str.toUpperCase(property)}: ${message}`,
      property: Str.toUpperCase(property),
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
 * import { Value, type VEvent } from "@thomasfosterau/effect-ical"
 *
 * const event: VEvent = { component: "VEVENT", dtstart: "20240115", rrule: "FREQ=DAILY" }
 * Value.read(event, "RRULE", Value.RecurrenceRuleFromString) // Result.succeed([{ frequency: "DAILY" }])
 * ```
 *
 * @category reading
 */
export const read = <A>(
  component: Component,
  property: string,
  schema: Schema.Codec<A, string>,
): Result.Result<ReadonlyArray<A>, ValueError> => {
  const decode = Schema.decodeResult(schema);
  return Result.all(
    Arr.map(valuesOf(component, property), ({ text }) =>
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
  Str.includes("/")(text)
    ? decodePeriod(text)
    : Str.includes("T")(Str.toUpperCase(text))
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
    Arr.findFirst(parameters, (parameter) => parameter.name === name),
    ({ values }) => Option.filter(Arr.head(values), Str.isNonEmpty),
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
 * import { parseResult, Value } from "@thomasfosterau/effect-ical"
 * import * as Result from "effect/Result"
 *
 * const calendar = Result.getOrThrow(
 *   parseResult(
 *     "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\nBEGIN:VEVENT\r\n" +
 *       "DTSTART;TZID=Europe/Paris:20240115T100000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
 *   ),
 * )
 * const starts = calendar.events?.map((event) => Value.readDates(event, "DTSTART"))
 * // [Result.succeed([{ _tag: "Zoned", tzid: "Europe/Paris", year: 2024, month: 1, day: 15, hour: 10, minute: 0, second: 0 }])]
 * ```
 *
 * @category reading
 */
export const readDates = (
  component: Component,
  property: string,
): Result.Result<ReadonlyArray<DateValue>, ValueError> =>
  Result.all(
    Arr.flatMap(valuesOf(component, property), ({ text: list, parameters }) => {
      const tzid = parameterOf(parameters, "TZID");
      const stated = Option.map(parameterOf(parameters, "VALUE"), Str.toUpperCase);
      return Arr.map(Str.split(list, ","), (text) =>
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
 * @category writing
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
