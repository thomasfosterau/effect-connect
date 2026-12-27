/**
 * The value types of RFC 6350 §4 that iCalendar does not share: dates and
 * times with parts left out, timestamps and language tags. Public through
 * `Value`.
 *
 * @module
 */

import * as Ascii from "@thomasfosterau/effect-parse/Ascii";
import * as Compiler from "@thomasfosterau/effect-parse/Compiler";
import * as Parser from "@thomasfosterau/effect-parse/Parser";
import * as Token from "@thomasfosterau/effect-parse/Token";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import {
  constraint,
  dateTimeFields,
  dayExists,
  daysIn,
  digits,
  fromText,
  intBetween,
  pad,
} from "./valueText.js";

// ---------------------------------------------------------------------------
// Dates and times
// ---------------------------------------------------------------------------

/** Seconds east of UTC, as `UtcOffsetFromString` has; a vCard offset has whole minutes. */
const offset = Schema.optionalKey(intBetween(-86_340, 86_340).check(Schema.isMultipleOf(60)));

/** The parts of a date a text can have, as the initials of their names. */
const dateParts = ["ymd", "ym", "y", "md", "m", "d"];
const timeParts = ["hms", "hm", "h", "ms", "m", "s"];

/** Those that can stand on both sides of a `T`. */
const fullDates = ["ymd", "md", "d"];
const fullTimes = ["hms", "hm", "h"];

interface PartialFields {
  readonly year?: number;
  readonly month?: number;
  readonly day?: number;
  readonly hour?: number;
  readonly minute?: number;
  readonly second?: number;
  readonly offset?: number;
}

const initials = (value: PartialFields, names: ReadonlyArray<keyof PartialFields>): string =>
  Arr.join(
    Arr.map(names, (name) => (value[name] === undefined ? "" : name.slice(0, 1))),
    "",
  );

const isWritable = (value: PartialFields): boolean => {
  const date = initials(value, ["year", "month", "day"]);
  const time = initials(value, ["hour", "minute", "second"]);
  return time === ""
    ? value.offset === undefined && Arr.contains(dateParts, date)
    : date === ""
      ? Arr.contains(timeParts, time)
      : Arr.contains(fullDates, date) && Arr.contains(fullTimes, time);
};

/**
 * A date, a time or both, with parts left out (`DATE-AND-OR-TIME`, RFC 6350
 * §4.3.4). A birthday without its year is `{ month: 4, day: 12 }`.
 *
 * The text has no form for every combination: a year with a day needs the
 * month between them, and a time after a date needs the hour. `offset` is in
 * seconds east of UTC, `0` for `Z`; a time without it is local.
 *
 * @category models
 */
export const DateAndOrTime = /*#__PURE__*/ Schema.TaggedStruct("DateAndOrTime", {
  .../*#__PURE__*/ Struct.map(dateTimeFields, Schema.optionalKey),
  offset,
}).check(
  constraint("Writable", "No DATE-AND-OR-TIME has these parts and no others", isWritable),
  constraint(
    "DayExists",
    "The month does not have that day",
    // 2000 was a leap year: 29 February exists when the year is not known.
    ({ year = 2000, month = 1, day = 1 }: PartialFields) => day <= daysIn(year, month),
  ),
);

/**
 * The type of a {@link DateAndOrTime}.
 *
 * @category models
 */
export type DateAndOrTime = typeof DateAndOrTime.Type;

/**
 * A complete date and time (`TIMESTAMP`, RFC 6350 §4.3.5), as `REV` has.
 * `offset` is in seconds east of UTC, `0` for `Z`; without it the time is
 * local.
 *
 * @category models
 */
export const Timestamp = /*#__PURE__*/ Schema.TaggedStruct("Timestamp", {
  ...dateTimeFields,
  offset,
}).check(dayExists);

/**
 * The type of a {@link Timestamp}.
 *
 * @category models
 */
export type Timestamp = typeof Timestamp.Type;

const two = /*#__PURE__*/ digits(2);
const year = /*#__PURE__*/ digits(4);
const dash = /*#__PURE__*/ Token.literal("-");

/** `Z`, or a sign, hours and perhaps minutes. */
const zone = /*#__PURE__*/ Parser.alt(
  /*#__PURE__*/ Parser.as(/*#__PURE__*/ Ascii.caseless("Z"), { offset: 0 }),
  /*#__PURE__*/ Parser.seqWith(
    [/*#__PURE__*/ Token.oneOf("+-"), two, /*#__PURE__*/ Parser.opt(two)],
    (sign, hours, minutes) => {
      const total = 60 * (hours * 60 + Option.getOrElse(minutes, () => 0));
      return { offset: sign === "-" && total > 0 ? -total : total };
    },
  ),
);

const noFields: PartialFields = {};

const orNothing = <A extends PartialFields>(parser: Parser.Parser<A>) =>
  Parser.map(
    Parser.opt(parser),
    Option.getOrElse(() => noFields),
  );

const merged = (...parts: ReadonlyArray<PartialFields>): PartialFields =>
  Arr.reduce(parts, noFields, (all, part) => ({ ...all, ...part }));

const minuteSecond = /*#__PURE__*/ Parser.seqWith(
  [two, /*#__PURE__*/ orNothing(/*#__PURE__*/ Parser.map(two, (second) => ({ second })))],
  (minute, second) => merged({ minute }, second),
);

/** `hour [minute [second]] [zone]`: what may follow a date. */
const fullTime = /*#__PURE__*/ Parser.seqWith(
  [two, /*#__PURE__*/ orNothing(minuteSecond), /*#__PURE__*/ orNothing(zone)],
  (hour, rest, offsetOf) => merged({ hour }, rest, offsetOf),
);

/** `T`, then a time that may leave out its hour, or its hour and minute. */
const timeAlone = /*#__PURE__*/ Parser.preceded(
  /*#__PURE__*/ Ascii.caseless("T"),
  /*#__PURE__*/ Parser.alt(
    fullTime,
    /*#__PURE__*/ Parser.seqWith(
      [
        dash,
        /*#__PURE__*/ Parser.alt(
          /*#__PURE__*/ Parser.map(/*#__PURE__*/ Parser.preceded(dash, two), (second) => ({
            second,
          })),
          minuteSecond,
        ),
        /*#__PURE__*/ orNothing(zone),
      ],
      (_, time, offsetOf) => merged(time, offsetOf),
    ),
  ),
);

/** The dates a time may follow: all but the ones that end early. */
const fullDate = /*#__PURE__*/ Parser.alt(
  /*#__PURE__*/ Parser.struct({ year, month: two, day: two }),
  /*#__PURE__*/ Parser.preceded(
    /*#__PURE__*/ Token.literal("---"),
    /*#__PURE__*/ Parser.struct({ day: two }),
  ),
  /*#__PURE__*/ Parser.preceded(
    /*#__PURE__*/ Token.literal("--"),
    /*#__PURE__*/ Parser.struct({ month: two, day: two }),
  ),
);

const reducedDate = /*#__PURE__*/ Parser.alt(
  /*#__PURE__*/ Parser.struct({
    year,
    month: /*#__PURE__*/ Parser.preceded(dash, two),
  }),
  /*#__PURE__*/ Parser.struct({ year }),
  /*#__PURE__*/ Parser.preceded(
    /*#__PURE__*/ Token.literal("--"),
    /*#__PURE__*/ Parser.struct({ month: two }),
  ),
);

const dateAndOrTime = /*#__PURE__*/ Parser.map(
  /*#__PURE__*/ Parser.alt(
    timeAlone,
    /*#__PURE__*/ Parser.seqWith(
      [
        fullDate,
        /*#__PURE__*/ orNothing(
          /*#__PURE__*/ Parser.preceded(/*#__PURE__*/ Ascii.caseless("T"), fullTime),
        ),
      ],
      (date, time) => merged(date, time),
    ),
    reducedDate,
  ),
  (fields): DateAndOrTime => ({ _tag: "DateAndOrTime", ...fields }),
);

const part = (value?: number, length = 2): string =>
  value === undefined ? "" : pad(value, length);

const zoneText = (seconds?: number): string => {
  const total = Math.abs(seconds ?? 0) / 60;
  return seconds === undefined
    ? ""
    : seconds === 0
      ? "Z"
      : `${seconds < 0 ? "-" : "+"}${pad(Math.floor(total / 60))}${
          total % 60 === 0 ? "" : pad(total % 60)
        }`;
};

const partialDateText = ({ year: y, month, day }: PartialFields): string =>
  y === undefined
    ? month === undefined
      ? day === undefined
        ? ""
        : `---${part(day)}`
      : `--${part(month)}${part(day)}`
    : `${part(y, 4)}${day === undefined && month !== undefined ? "-" : ""}${part(month)}${part(day)}`;

const partialTimeText = ({ hour, minute, second, offset: seconds }: PartialFields): string =>
  Arr.every([hour, minute, second], P.isUndefined)
    ? ""
    : `T${hour === undefined ? "-" : ""}${hour === undefined && minute === undefined ? "-" : ""}${part(
        hour,
      )}${part(minute)}${part(second)}${zoneText(seconds)}`;

const partialText = (value: PartialFields): string =>
  `${partialDateText(value)}${partialTimeText(value)}`;

/**
 * Reads a `DATE-AND-OR-TIME`, which `BDAY` and `ANNIVERSARY` have: `19850412`,
 * `1985-04`, `--0412`, `T1022`, `19850412T102200Z`. It covers `DATE`, `TIME`
 * after its `T`, and `DATE-TIME` as well.
 *
 * @example
 * ```ts
 * import { Value } from "@thomasfosterau/effect-ical"
 * import * as Schema from "effect/Schema"
 *
 * Schema.decodeSync(Value.DateAndOrTimeFromString)("--0412")
 * // { _tag: "DateAndOrTime", month: 4, day: 12 }
 * ```
 *
 * @category schemas
 */
export const DateAndOrTimeFromString = /*#__PURE__*/ fromText(
  DateAndOrTime,
  "a DATE-AND-OR-TIME (such as 19850412, --0412 or T1022)",
  dateAndOrTime,
  partialText,
);

const timestamp = /*#__PURE__*/ Parser.seqWith(
  [
    /*#__PURE__*/ Parser.struct({ year, month: two, day: two }),
    /*#__PURE__*/ Ascii.caseless("T"),
    /*#__PURE__*/ Parser.struct({ hour: two, minute: two, second: two }),
    /*#__PURE__*/ Parser.opt(zone),
  ],
  (date, _, time, offsetOf): Timestamp => ({
    _tag: "Timestamp",
    ...date,
    ...time,
    ...Option.getOrUndefined(offsetOf),
  }),
);

/**
 * Reads a `TIMESTAMP`, which `REV` has: `19961022T140000Z`,
 * `19961022T140000-05`.
 *
 * @category schemas
 */
export const TimestampFromString = /*#__PURE__*/ fromText(
  Timestamp,
  "a TIMESTAMP (YYYYMMDDTHHMMSS, then Z, an offset or nothing)",
  timestamp,
  partialText,
);

// ---------------------------------------------------------------------------
// Language tags
// ---------------------------------------------------------------------------

const subtagEnd = /*#__PURE__*/ Parser.peek(/*#__PURE__*/ Parser.alt(dash, Parser.eof));

/** A subtag of `min` to `max` letters, digits or both. */
const subtag = (of: (char: string) => boolean, min: number, max: number = min) =>
  Parser.terminated(Token.takeWhile(of, { min, max }), subtagEnd);

const next = <A>(parser: Parser.Parser<A>) => Parser.preceded(dash, parser);

/** `x`, then what its users agreed on. */
const privateUse = /*#__PURE__*/ Parser.seq(
  /*#__PURE__*/ Ascii.caseless("x"),
  /*#__PURE__*/ Parser.repeat(
    /*#__PURE__*/ next(/*#__PURE__*/ subtag(Ascii.isAlphanumeric, 1, 8)),
    {
      min: 1,
    },
  ),
);

const variant = /*#__PURE__*/ Parser.alt(
  /*#__PURE__*/ Parser.asVoid(/*#__PURE__*/ subtag(Ascii.isAlphanumeric, 5, 8)),
  /*#__PURE__*/ Parser.asVoid(
    /*#__PURE__*/ Parser.preceded(
      /*#__PURE__*/ Parser.peek(/*#__PURE__*/ Token.satisfy(Ascii.isDigit)),
      /*#__PURE__*/ subtag(Ascii.isAlphanumeric, 4),
    ),
  ),
);

const extension = /*#__PURE__*/ Parser.seq(
  /*#__PURE__*/ Parser.not(/*#__PURE__*/ Ascii.caseless("x")),
  /*#__PURE__*/ subtag(Ascii.isAlphanumeric, 1),
  /*#__PURE__*/ Parser.repeat(
    /*#__PURE__*/ next(/*#__PURE__*/ subtag(Ascii.isAlphanumeric, 2, 8)),
    {
      min: 1,
    },
  ),
);

/** The `langtag` of RFC 5646 §2.1. */
const languageTag = /*#__PURE__*/ Parser.seq(
  /*#__PURE__*/ Parser.alt(
    /*#__PURE__*/ Parser.asVoid(
      /*#__PURE__*/ Parser.seq(
        /*#__PURE__*/ subtag(Ascii.isAlpha, 2, 3),
        /*#__PURE__*/ Parser.repeat(/*#__PURE__*/ next(/*#__PURE__*/ subtag(Ascii.isAlpha, 3)), {
          max: 3,
        }),
      ),
    ),
    /*#__PURE__*/ Parser.asVoid(/*#__PURE__*/ subtag(Ascii.isAlpha, 4, 8)),
  ),
  /*#__PURE__*/ Parser.opt(/*#__PURE__*/ next(/*#__PURE__*/ subtag(Ascii.isAlpha, 4))),
  /*#__PURE__*/ Parser.opt(
    /*#__PURE__*/ next(
      /*#__PURE__*/ Parser.alt(
        /*#__PURE__*/ subtag(Ascii.isAlpha, 2),
        /*#__PURE__*/ subtag(Ascii.isDigit, 3),
      ),
    ),
  ),
  /*#__PURE__*/ Parser.repeat(/*#__PURE__*/ next(variant)),
  /*#__PURE__*/ Parser.repeat(/*#__PURE__*/ next(extension)),
  /*#__PURE__*/ Parser.opt(/*#__PURE__*/ next(privateUse)),
);

/** The registered tags that do not fit the grammar (RFC 5646 §2.1, `irregular`). */
const irregularTags = [
  "en-gb-oed",
  "i-ami",
  "i-bnn",
  "i-default",
  "i-enochian",
  "i-hak",
  "i-klingon",
  "i-lux",
  "i-mingo",
  "i-navajo",
  "i-pwn",
  "i-tao",
  "i-tay",
  "i-tsu",
  "sgn-be-fr",
  "sgn-be-nl",
  "sgn-ch-de",
];

const wellFormed = /*#__PURE__*/ Compiler.jit(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ Parser.alt(
      /*#__PURE__*/ Parser.asVoid(languageTag),
      /*#__PURE__*/ Parser.asVoid(privateUse),
    ),
  ),
);

/**
 * A `LANGUAGE-TAG` (RFC 6350 §4.8, RFC 5646 §2.1), which `LANG` and the
 * `LANGUAGE` parameter have: `en`, `zh-Hant-TW`, `x-private`. The text is
 * kept as it is, once it has the form of a tag; whether its parts are
 * registered is not checked.
 *
 * @category schemas
 */
export const LanguageTag = /*#__PURE__*/ Schema.String.check(
  constraint(
    "LanguageTag",
    "Must be a language tag, such as en or zh-Hant-TW",
    (tag) =>
      Result.isSuccess(Parser.parse(wellFormed, tag)) ||
      Arr.contains(irregularTags, Str.toLowerCase(tag)),
  ),
);

/**
 * The type of a {@link LanguageTag}.
 *
 * @category models
 */
export type LanguageTag = typeof LanguageTag.Type;
