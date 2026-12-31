/**
 * The dates of a recurrence rule (RFC 5545 §3.3.10) in wall-clock time, where
 * every day has 24 hours. Internal: `Recurrence` is the API.
 *
 * A time is a number of seconds, and a day a number of days, since 1970-01-01
 * on the wall clock, whatever the zone.
 *
 * @module
 */

import * as Array from "effect/Array";
import * as Iterable from "effect/Iterable";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import type * as Value from "../Value.ts";
import { daysIn, type YearMonthDay } from "./valueText.ts";

// ---------------------------------------------------------------------------
// The calendar
// ---------------------------------------------------------------------------

export interface WallTime extends YearMonthDay {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const minuteLength = 60;
const hourLength = 3600;
export const dayLength = 86_400;

/** The remainder that is never negative. */
const modulo = (value: number, by: number): number => ((value % by) + by) % by;

/** Counts years from March, so that a leap day is the last day of one. */
export const toDay = ({ year, month, day }: YearMonthDay): number => {
  const marchYear = month > 2 ? year : year - 1;
  const era = Math.floor(marchYear / 400);
  const yearOfEra = marchYear - era * 400;
  const dayOfYear = Math.floor((153 * modulo(month - 3, 12) + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146_097 + dayOfEra - 719_468;
};

export const fromDay = (days: number): YearMonthDay => {
  const shifted = days + 719_468;
  const era = Math.floor(shifted / 146_097);
  const dayOfEra = shifted - era * 146_097;
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36_524) -
      Math.floor(dayOfEra / 146_096)) /
      365,
  );
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const marchMonth = Math.floor((5 * dayOfYear + 2) / 153);
  const month = marchMonth < 10 ? marchMonth + 3 : marchMonth - 9;
  return {
    year: yearOfEra + era * 400 + (month <= 2 ? 1 : 0),
    month,
    day: dayOfYear - Math.floor((153 * marchMonth + 2) / 5) + 1,
  };
};

/** A leap second is the second before it, for want of leap seconds. */
export const toSeconds = (time: WallTime): number =>
  toDay(time) * dayLength +
  time.hour * hourLength +
  time.minute * minuteLength +
  Math.min(time.second, 59);

export const fromSeconds = (seconds: number): WallTime => {
  const inDay = modulo(seconds, dayLength);
  return {
    ...fromDay(Math.floor(seconds / dayLength)),
    hour: Math.floor(inDay / hourLength),
    minute: Math.floor((inDay % hourLength) / minuteLength),
    second: inDay % minuteLength,
  };
};

/**
 * The instant, in milliseconds, of a wall-clock time in a zone. One that the
 * clocks skip has the offset from before the gap, and one that they repeat is
 * the first (RFC 5545 §3.3.5).
 */
export const toInstant = (seconds: number, offsetAt: (epochMillis: number) => number): number => {
  const wall = seconds * 1000;
  const before = offsetAt(wall - dayLength * 1000);
  const after = offsetAt(wall + dayLength * 1000);
  const offset = Array.findFirst([before, after], (at) => offsetAt(wall - at) === at);
  return wall - Option.getOrElse(offset, () => before);
};

/** The wall-clock time of an instant in a zone. */
export const toWall = (epochMillis: number, offsetAt: (epochMillis: number) => number): number =>
  Math.floor((epochMillis + offsetAt(epochMillis)) / 1000);

const weekdays: ReadonlyArray<Value.Weekday> = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** 0 for Sunday. */
const weekdayOf = (day: number): number => modulo(day + 4, 7);

export const weekdayName = (day: number): Value.Weekday => weekdays[weekdayOf(day)] ?? "SU";

const weekdayNumber = (weekday: Value.Weekday): number => weekdays.indexOf(weekday);

/** The first day of the week that a day is in. */
const startOfWeek = (day: number, weekStart: number): number =>
  day - modulo(weekdayOf(day) - weekStart, 7);

const firstOfYear = (year: number): number => toDay({ year, month: 1, day: 1 });

const yearLength = (year: number): number => firstOfYear(year + 1) - firstOfYear(year);

/**
 * The number of the week that a day is in, from the start and from the end of
 * the week's year: the year that has at least four of its days.
 */
const weekNumbers = (day: number, weekStart: number): readonly [number, number] => {
  const fourth = startOfWeek(day, weekStart) + 3;
  const { year } = fromDay(fourth);
  const number = (of: number) => Math.floor((of - firstOfYear(year)) / 7) + 1;
  // 28 December is always in the last week.
  const last = startOfWeek(toDay({ year, month: 12, day: 28 }), weekStart) + 3;
  return [number(fourth), number(fourth) - number(last) - 1];
};

// ---------------------------------------------------------------------------
// The days a rule allows
// ---------------------------------------------------------------------------

type Rule = Value.RecurrenceRule;

const isCoarse = ({ frequency }: Rule): boolean =>
  frequency === "YEARLY" ||
  frequency === "MONTHLY" ||
  frequency === "WEEKLY" ||
  frequency === "DAILY";

/** Why a rule means nothing, if its parts do not fit together (RFC 5545 §3.3.10). */
export const conflictIn = (rule: Rule, isDate: boolean): Option.Option<string> => {
  const { frequency } = rule;
  const isYearly = frequency === "YEARLY";
  const hasOrdinal = Array.some(rule.byDay ?? [], ({ ordinal }) => ordinal !== undefined);
  const others = [
    rule.bySecond,
    rule.byMinute,
    rule.byHour,
    rule.byDay,
    rule.byMonthDay,
    rule.byYearDay,
    rule.byWeekNumber,
    rule.byMonth,
  ];
  const conflicts: ReadonlyArray<readonly [boolean, string]> = [
    [isDate && !isCoarse(rule), `A ${frequency} rule needs a time to start from, not a date`],
    [rule.byWeekNumber !== undefined && !isYearly, "BYWEEKNO is only for a YEARLY rule"],
    [
      rule.byYearDay !== undefined && isCoarse(rule) && !isYearly,
      `BYYEARDAY is not for a ${frequency} rule`,
    ],
    [
      rule.byMonthDay !== undefined && frequency === "WEEKLY",
      "BYMONTHDAY is not for a WEEKLY rule",
    ],
    [
      hasOrdinal && !(isYearly || frequency === "MONTHLY"),
      `A BYDAY with a number is not for a ${frequency} rule`,
    ],
    [
      hasOrdinal && rule.byWeekNumber !== undefined,
      "A BYDAY with a number cannot be used with BYWEEKNO",
    ],
    [
      rule.bySetPosition !== undefined && Array.every(others, (part) => part === undefined),
      "BYSETPOS needs another BY part",
    ],
  ];
  return Option.map(
    Array.findFirst(conflicts, ([isConflict]) => isConflict),
    ([, message]) => message,
  );
};

/** The parts that choose days, with what the rule leaves to its start (RFC 5545 §3.3.10). */
const withDefaults = (rule: Rule, start: number): Rule => {
  const { month, day } = fromDay(start);
  const isOpen =
    rule.byDay === undefined && rule.byMonthDay === undefined && rule.byYearDay === undefined;
  const weekday = { weekday: weekdayName(start) };
  if (!isOpen) {
    return rule;
  }
  if (rule.frequency === "WEEKLY" || rule.byWeekNumber !== undefined) {
    return { ...rule, byDay: [weekday] };
  }
  if (rule.frequency === "MONTHLY") {
    return { ...rule, byMonthDay: [day] };
  }
  return rule.frequency === "YEARLY" ? { byMonth: [month], ...rule, byMonthDay: [day] } : rule;
};

/** Whether a list has a position, counted from 1 or, when negative, from the end. */
const hasPosition = (list: ReadonlyArray<number>, position: number, length: number): boolean =>
  Array.contains(list, position) || Array.contains(list, position - length - 1);

/** The parts of a rule that choose days, as one condition. */
const dayFilter = (rule: Rule): ((day: number) => boolean) => {
  const { byMonth, byMonthDay, byYearDay, byWeekNumber, byDay } = rule;
  const weekStart = weekdayNumber(rule.weekStart ?? "MO");
  // The numbers of BYDAY count in the month, or in the year of a YEARLY rule without BYMONTH.
  const isInYear = rule.frequency === "YEARLY" && byMonth === undefined;
  const byWeekday = Option.map(
    Option.fromUndefinedOr(byDay),
    Array.map(({ ordinal, weekday }) => ({ ordinal, weekday: weekdayNumber(weekday) })),
  );
  return (days) => {
    const { year, month, day } = fromDay(days);
    if (byMonth !== undefined && !Array.contains(byMonth, month)) {
      return false;
    }
    if (byMonthDay !== undefined && !hasPosition(byMonthDay, day, daysIn(year, month))) {
      return false;
    }
    const dayOfYear = days - firstOfYear(year) + 1;
    if (byYearDay !== undefined && !hasPosition(byYearDay, dayOfYear, yearLength(year))) {
      return false;
    }
    if (byWeekNumber !== undefined) {
      const [fromStart, fromEnd] = weekNumbers(days, weekStart);
      if (!Array.contains(byWeekNumber, fromStart) && !Array.contains(byWeekNumber, fromEnd)) {
        return false;
      }
    }
    return Option.match(byWeekday, {
      onNone: () => true,
      onSome: Array.some(({ ordinal, weekday }) => {
        if (weekday !== weekdayOf(days)) {
          return false;
        }
        const position = isInYear ? dayOfYear : day;
        const length = isInYear ? yearLength(year) : daysIn(year, month);
        return (
          ordinal === undefined ||
          (ordinal > 0
            ? ordinal === Math.ceil(position / 7)
            : ordinal === -Math.ceil((length - position + 1) / 7))
        );
      }),
    });
  };
};

// ---------------------------------------------------------------------------
// The times of a rule
// ---------------------------------------------------------------------------

/**
 * One period of a rule: when it begins, its times and the number of the next
 * one to look at. The times are each of `times` after each of `bases`, both in
 * order. They are not worked out, because a year can have 31 million.
 */
interface Period {
  readonly begins: number;
  readonly bases: ReadonlyArray<number>;
  readonly times: ReadonlyArray<number>;
  readonly next: number;
}

const sorted = (numbers: ReadonlyArray<number>): ReadonlyArray<number> =>
  Array.dedupe(Array.sort(numbers, Number.Order));

const combine = (
  bases: ReadonlyArray<number>,
  parts: ReadonlyArray<number>,
  unit: number,
): ReadonlyArray<number> =>
  Array.flatMap(bases, (base) => Array.map(parts, (part) => base + part * unit));

/** The periods of a rule of whole days: the days of each, and which one a day is in. */
interface Days {
  readonly at: (index: number) => { readonly first: number; readonly length: number };
  readonly indexOf: (day: number) => number;
}

const periodDays = ({ frequency, interval = 1, weekStart = "MO" }: Rule, start: number): Days => {
  const { year, month } = fromDay(start);
  if (frequency === "YEARLY") {
    return {
      at: (index) => {
        const at = year + index * interval;
        return { first: firstOfYear(at), length: yearLength(at) };
      },
      indexOf: (day) => Math.floor((fromDay(day).year - year) / interval),
    };
  }
  if (frequency === "MONTHLY") {
    const first = year * 12 + month - 1;
    return {
      at: (index) => {
        const months = first + index * interval;
        const at = { year: Math.floor(months / 12), month: (months % 12) + 1 };
        return { first: toDay({ ...at, day: 1 }), length: daysIn(at.year, at.month) };
      },
      indexOf: (day) => {
        const at = fromDay(day);
        return Math.floor((at.year * 12 + at.month - 1 - first) / interval);
      },
    };
  }
  const length = frequency === "WEEKLY" ? 7 : 1;
  const first = frequency === "WEEKLY" ? startOfWeek(start, weekdayNumber(weekStart)) : start;
  return {
    at: (index) => ({ first: first + index * interval * length, length }),
    indexOf: (day) => Math.floor((day - first) / (interval * length)),
  };
};

/** The periods of a rule, and which one a time is in. */
interface Periods {
  readonly at: (index: number) => Period;
  readonly indexOf: (seconds: number) => number;
}

const coarsePeriods = (rule: Rule, start: number, isDate: boolean): Periods => {
  const { hour, minute, second } = fromSeconds(start);
  const day = Math.floor(start / dayLength);
  const isAllowed = dayFilter(withDefaults(rule, day));
  const days = periodDays(rule, day);
  const timesOfDay = isDate
    ? [0]
    : combine(
        combine(
          combine([0], sorted(rule.byHour ?? [hour]), hourLength),
          sorted(rule.byMinute ?? [minute]),
          minuteLength,
        ),
        sorted(Array.map(rule.bySecond ?? [second], (at) => Math.min(at, 59))),
        1,
      );
  const at = (index: number): Period => {
    const { first, length } = days.at(index);
    const allowed = Array.filter(
      Array.makeBy(length, (offset) => first + offset),
      isAllowed,
    );
    return {
      begins: first * dayLength,
      bases: Array.map(allowed, (each) => each * dayLength),
      times: timesOfDay,
      next: index + 1,
    };
  };
  return { at, indexOf: (seconds) => days.indexOf(Math.floor(seconds / dayLength)) };
};

const units = { HOURLY: hourLength, MINUTELY: minuteLength, SECONDLY: 1 };

const allows = (value: number, part?: ReadonlyArray<number>): boolean =>
  part === undefined || Array.contains(part, value);

const finePeriods = (rule: Rule, unit: number, start: number): Periods => {
  const { minute, second } = fromSeconds(start);
  const isAllowed = dayFilter(rule);
  const length = (rule.interval ?? 1) * unit;
  const origin = Math.floor(start / unit) * unit;
  const inMinute = sorted(Array.map(rule.bySecond ?? [second], (at) => Math.min(at, 59)));
  const times =
    unit === hourLength
      ? combine(combine([0], sorted(rule.byMinute ?? [minute]), minuteLength), inMinute, 1)
      : unit === minuteLength
        ? inMinute
        : [0];
  const periodAt = (index: number): Period => {
    const begins = origin + index * length;
    const at = fromSeconds(begins);
    /** Nothing until the next multiple of `span`, so look there next. */
    const skip = (span: number): Period => ({
      begins,
      bases: [],
      times: [],
      next: Math.max(
        index + 1,
        Math.ceil(((Math.floor(begins / span) + 1) * span - origin) / length),
      ),
    });
    if (!isAllowed(Math.floor(begins / dayLength))) {
      return skip(dayLength);
    }
    if (!allows(at.hour, rule.byHour)) {
      return skip(hourLength);
    }
    if (unit < hourLength && !allows(at.minute, rule.byMinute)) {
      return skip(minuteLength);
    }
    if (unit === 1 && rule.bySecond !== undefined && !Array.contains(inMinute, at.second)) {
      return skip(1);
    }
    return { begins, bases: [begins], times, next: index + 1 };
  };
  return { at: periodAt, indexOf: (time) => Math.floor((time - origin) / length) };
};

/** The times of a period from `start` on: all of them, or those at the positions of BYSETPOS. */
const timesIn = (
  { bases, times }: Period,
  start: number,
  positions?: ReadonlyArray<number>,
): Iterable<number> => {
  if (positions === undefined) {
    const later = Array.filter(bases, (base) => base + dayLength > start);
    return Iterable.flatMap(later, (base) => Iterable.map(times, (time) => base + time));
  }
  const total = bases.length * times.length;
  const indexes = sorted(
    Array.map(positions, (position) => (position > 0 ? position - 1 : total + position)),
  );
  return Array.getSomes(
    Array.map(indexes, (index) =>
      Option.zipWith(
        Array.get(bases, Math.floor(index / times.length)),
        Array.get(times, modulo(index, times.length)),
        Number.sum,
      ),
    ),
  );
};

/**
 * How many periods in a row may have no time before the rule is given up. The
 * longest wait of a sensible rule, for a leap day on some weekday, is 40 years.
 */
const patience = {
  YEARLY: 1000,
  MONTHLY: 10_000,
  WEEKLY: 10_000,
  DAILY: 100_000,
  HOURLY: 100_000,
  MINUTELY: 100_000,
  SECONDLY: 100_000,
};

/** The end of the last year that iCalendar can write. */
const endOfTime = /*#__PURE__*/ toSeconds({
  year: 9999,
  month: 12,
  day: 31,
  hour: 23,
  minute: 59,
  second: 59,
});

/** Where the search for times has got to. `None` when it is over. */
type Search = Option.Option<{ readonly index: number; readonly empty: number }>;

export interface Options {
  /** The last time there may be. */
  readonly until?: number;
  /**
   * No time before this one is needed, `start` apart. They may come all the
   * same, and do when the rule has a `COUNT`.
   */
  readonly from?: number;
  /** Whether the rule is for whole days, and has no times of day. */
  readonly isDate?: boolean;
}

/**
 * The times of a rule in order, `start` first whether or not the rule has it.
 * It may never end, so take what you need. The last one is a failure when the
 * rule has so long found nothing that it is not likely to.
 *
 * The rule's own `until` is not looked at: whether it is a wall-clock time
 * depends on the zone. Check the rule with {@link conflictIn} first.
 */
export const ruleTimes = (
  rule: Rule,
  start: number,
  { until = endOfTime, from = start, isDate = false }: Options = {},
): Iterable<Result.Result<number, string>> => {
  const end = Math.min(until, endOfTime);
  const { frequency, bySetPosition } = rule;
  const periods =
    frequency === "HOURLY" || frequency === "MINUTELY" || frequency === "SECONDLY"
      ? finePeriods(rule, units[frequency], start)
      : coarsePeriods(rule, start, isDate);
  const initial: Search = Option.some({
    index: rule.count === undefined ? Math.max(0, periods.indexOf(from)) : 0,
    empty: 0,
  });
  const later = Iterable.unfold(
    initial,
    Option.flatMap(({ index, empty }) => {
      const period = periods.at(index);
      if (period.begins > end) {
        return Option.none();
      }
      if (empty >= patience[frequency]) {
        const failure: Iterable<Result.Result<number, string>> = [
          Result.fail("The rule has no more dates that could be found"),
        ];
        const over: Search = Option.none();
        return Option.some([failure, over] as const);
      }
      const chosen = Iterable.filter(
        timesIn(period, start, bySetPosition),
        (time) => time > start && time <= end,
      );
      const search: Search = Option.some({
        index: period.next,
        empty: Option.isNone(Iterable.head(chosen)) ? empty + 1 : 0,
      });
      return Option.some([Iterable.map(chosen, (time) => Result.succeed(time)), search] as const);
    }),
  );
  const all = Iterable.appendAll(
    start <= end ? [Result.succeed(start)] : [],
    Iterable.flatten(later),
  );
  return rule.count === undefined ? all : Iterable.take(all, rule.count);
};
