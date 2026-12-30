/**
 * Writes the offsets of a time zone as a `VTIMEZONE`. Internal: `TimeZone` is
 * the API.
 *
 * @module
 */

import * as Arr from "effect/Array";
import * as Iterable from "effect/Iterable";
import * as Num from "effect/Number";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as RuleDates from "./ruleDates.ts";
import type * as Model from "../Model.ts";
import * as Value from "../Value.ts";
import { daysIn } from "./valueText.ts";

type OffsetAt = (epochMillis: number) => number;

/** A change of a zone's offset. Times and offsets are in seconds. */
interface Change {
  readonly at: number;
  readonly before: number;
  readonly after: number;
  /** When it is, on the clocks from before it. */
  readonly wall: number;
}

const week = 7 * RuleDates.dayLength;

/**
 * The weekdays of the dates repeat after so many years. A rule is only taken
 * for one when it has been right about all of them.
 */
const cycle = 28;

/** The changes between two times. Two in one week, which no zone has had, count as one. */
const changesBetween = (offsetAt: OffsetAt, start: number, end: number): ReadonlyArray<Change> => {
  const offset = (seconds: number): number => offsetAt(seconds * 1000) / 1000;
  /** The first time after `low`, up to `high`, with another offset than `low`. */
  const search = (low: number, high: number, before: number): number => {
    const middle = Math.floor((low + high) / 2);
    return high - low <= 1
      ? high
      : offset(middle) === before
        ? search(middle, high, before)
        : search(low, middle, before);
  };
  const weeks = Arr.makeBy(Math.ceil((end - start) / week) + 1, (index) => {
    const at = start + index * week;
    return { at, offset: offset(at) };
  });
  return Arr.getSomes(
    Arr.zipWith(weeks, Arr.drop(weeks, 1), (from, to) => {
      if (from.offset === to.offset) {
        return Option.none();
      }
      const at = search(from.at, to.at, from.offset);
      const change: Change = {
        at,
        before: from.offset,
        after: offset(at),
        wall: at + from.offset,
      };
      return Option.some(change);
    }),
  );
};

const yearOf = ({ wall }: Change): number => RuleDates.fromSeconds(wall).year;

const weekdayOf = ({ wall }: Change): Value.Weekday =>
  RuleDates.weekdayName(Math.floor(wall / RuleDates.dayLength));

/** Changes that a rule could be about: in the same month, at the same time and between the same offsets. */
const kindOf = ({ before, after, wall }: Change): string => {
  const { month, hour, minute, second } = RuleDates.fromSeconds(wall);
  return Arr.join(Arr.map([before, after, month, hour, minute, second], String), " ");
};

/** The rule that gives one change in each year of a {@link cycle}, if there is one. */
const ruleOf = (
  changes: Arr.NonEmptyReadonlyArray<Change>,
): Option.Option<Value.RecurrenceRule> => {
  const { year, month } = RuleDates.fromSeconds(changes[0].wall);
  const days = Arr.map(changes, ({ wall }) => RuleDates.fromSeconds(wall).day);
  const first = Arr.min(days, Num.Order);
  const last = Arr.max(days, Num.Order);
  const weekday = weekdayOf(changes[0]);
  const yearly = { frequency: "YEARLY", byMonth: [month] } as const;
  if (changes.length !== cycle || Arr.dedupe(Arr.map(changes, yearOf)).length !== cycle) {
    return Option.none();
  }
  if (first === last) {
    return Option.some({ ...yearly, byMonthDay: [first] });
  }
  if (last - first !== 6 || !Arr.every(changes, (change) => weekdayOf(change) === weekday)) {
    return Option.none();
  }
  // In a whole cycle the days are exactly the seven that the rule allows.
  if (month !== 2 && last === daysIn(year, month)) {
    return Option.some({ ...yearly, byDay: [{ ordinal: -1, weekday }] });
  }
  return Option.some(
    first % 7 === 1
      ? { ...yearly, byDay: [{ ordinal: Math.ceil(first / 7), weekday }] }
      : { ...yearly, byMonthDay: Arr.range(first, last), byDay: [{ weekday }] },
  );
};

/** Whether a rule gives a change, going by the year before it. */
const isBy = (rule: Value.RecurrenceRule, { wall }: Change): boolean =>
  Iterable.some(
    RuleDates.ruleTimes(rule, wall - 400 * RuleDates.dayLength, { until: wall }),
    (time) => Result.getOrUndefined(time) === wall,
  );

/** The last changes of a kind that a rule gives without a gap, and the ones before them. */
const splitBy = (
  rule: Value.RecurrenceRule,
  changes: ReadonlyArray<Change>,
): readonly [ReadonlyArray<Change>, ReadonlyArray<Change>] => {
  const last = Arr.findLastIndex(changes, (change, index) =>
    Option.exists(
      Arr.get(changes, index + 1),
      (next) => !isBy(rule, change) || yearOf(next) !== yearOf(change) + 1,
    ),
  );
  return Arr.splitAt(
    changes,
    Option.match(last, { onNone: () => 0, onSome: (index) => index + 1 }),
  );
};

const offsetText = Schema.encodeSync(Value.UtcOffsetFromString);
const ruleText = Schema.encodeSync(Value.RecurrenceRuleFromString);
const timeText = Schema.encodeSync(Value.DateTimeFromString);

const wallText = ({ wall }: Change): string =>
  timeText({ _tag: "Floating", ...RuleDates.fromSeconds(wall) });

const observanceOf = (changes: Arr.NonEmptyReadonlyArray<Change>): Model.Observance => ({
  dtstart: { value: wallText(changes[0]) },
  tzoffsetfrom: { value: offsetText(changes[0].before) },
  tzoffsetto: { value: offsetText(changes[0].after) },
});

/** Summer time starts when the clocks go forward, and back again within about a year. */
const isDaylight = (all: ReadonlyArray<Change>, { at, before, after }: Change): boolean =>
  after > before &&
  Arr.some(
    all,
    (other) =>
      other.after < other.before && other.at > at && other.at - at < 370 * RuleDates.dayLength,
  );

const yearStart = (year: number): number =>
  RuleDates.toDay({ year, month: 1, day: 1 }) * RuleDates.dayLength;

const inOrder = Order.mapInput(Num.Order, ({ at }: Change) => at);

/** An observance and its first change. */
interface Described {
  readonly first: Change;
  readonly observance: Model.Observance;
}

/**
 * A `VTIMEZONE` that is right from `start` to `end`, in seconds, and for as
 * long after it as the zone keeps the rule it has then.
 */
export const describe = (
  tzid: string,
  offsetAt: OffsetAt,
  start: number,
  end: number,
): Model.VTimezone => {
  const { year } = RuleDates.fromSeconds(end);
  // The change before `start` says which offset it has.
  const all = changesBetween(
    offsetAt,
    start - 370 * RuleDates.dayLength,
    yearStart(year + 1 + cycle) - 1,
  );
  const kinds = Arr.map(R.values(Arr.groupBy(all, kindOf)), (changes) => {
    const rule = Option.flatMap(
      Option.liftPredicate(Arr.isReadonlyArrayNonEmpty)(
        Arr.filter(changes, (change) => yearOf(change) > year),
      ),
      ruleOf,
    );
    const [others, regular] = Option.match(rule, {
      onNone: () => [changes, Arr.empty<Change>()] as const,
      onSome: (found) => splitBy(found, changes),
    });
    return { rule, others, regular };
  });
  const byRule = Arr.getSomes(
    Arr.map(kinds, ({ rule, regular }) =>
      Option.zipWith(
        rule,
        Option.liftPredicate(Arr.isReadonlyArrayNonEmpty)(regular),
        (found, changes): Described => ({
          first: changes[0],
          observance: { ...observanceOf(changes), rrule: { value: ruleText(found) } },
        }),
      ),
    ),
  );
  const others = Arr.sort(
    Arr.flatMap(kinds, (kind) => kind.others),
    inOrder,
  );
  const byDate = Arr.map(
    R.values(
      Arr.groupBy(
        others,
        (change) => `${change.before} ${change.after} ${String(isDaylight(all, change))}`,
      ),
    ),
    (changes): Described => ({
      first: changes[0],
      observance: Arr.match(Arr.drop(changes, 1), {
        onEmpty: () => observanceOf(changes),
        onNonEmpty: (more) => ({
          ...observanceOf(changes),
          rdate: Arr.map(more, (change) => ({ value: wallText(change) })),
        }),
      }),
    }),
  );
  // Without a change before `start`, the zone has long had the offset it has then.
  const known = Arr.isReadonlyArrayNonEmpty(all) && all[0].at <= start;
  const at = Math.min(0, yearStart(RuleDates.fromSeconds(start).year));
  const offset = offsetAt(start * 1000) / 1000;
  const beginning: Change = { at, before: offset, after: offset, wall: at };
  const observances: ReadonlyArray<Described> = [
    ...(known ? [] : [{ first: beginning, observance: observanceOf([beginning]) }]),
    ...byDate,
    ...byRule,
  ];
  const [daylight, standard] = Arr.partition(observances, (each) =>
    isDaylight(all, each.first) ? Result.succeed(each.observance) : Result.fail(each.observance),
  );
  return {
    component: "VTIMEZONE",
    tzid: { value: tzid },
    standard,
    ...R.filter({ daylight }, Arr.isReadonlyArrayNonEmpty),
  };
};
