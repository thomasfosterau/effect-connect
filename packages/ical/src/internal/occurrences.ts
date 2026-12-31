/**
 * The occurrences of a calendar's components. Internal: `Recurrence` is the
 * API.
 *
 * @module
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HashSet from "effect/HashSet";
import * as Iterable from "effect/Iterable";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import type * as ContentLine from "../ContentLine.ts";
import { fieldValues } from "./fields.ts";
import * as RuleDates from "./ruleDates.ts";
import * as SortedLists from "./sortedLists.ts";
import { atWall, isDate, lastTime, RecurrenceError, type Start, wallOf } from "./starts.ts";
import * as TimeZone from "../TimeZone.ts";
import type * as Model from "../Model.ts";
import * as Value from "../Value.ts";

/**
 * A component that can recur.
 */
export type Recurring = Model.VEvent | Model.VTodo | Model.VJournal;

/**
 * One time that an event, to-do or journal entry happens.
 */
export interface Occurrence {
  /** The component that describes it: the changed one, if this occurrence was changed. */
  readonly component: Recurring;
  /** What a `RECURRENCE-ID` for it says: the start it has by the rule, before any change. */
  readonly recurrenceId: Value.CalendarDate | Value.DateTime;
  readonly start: Value.CalendarDate | Value.DateTime;
  /** The first moment, or the first day, after it. Of the same type as `start`. */
  readonly end: Value.CalendarDate | Value.DateTime;
  readonly startsAt: DateTime.Utc;
  readonly endsAt: DateTime.Utc;
}

/**
 * Which occurrences {@link occurrences} gives.
 */
export interface OccurrencesOptions {
  /** Leave out the ones that end at or before this instant. */
  readonly from: DateTime.DateTime;
  /** Leave out the ones that start at or after this instant. Without it, an endless rule has no end. */
  readonly to?: DateTime.DateTime;
  /** The reader's own zone, which says when a floating time is, and when a date begins. */
  readonly local: TimeZone.TimeZone;
  /** Read a time as floating when its `TZID` cannot be resolved, instead of failing. */
  readonly unknownAsFloating?: boolean;
}

/** `days` are from one wall-clock time to the same time on another day; `seconds` are exact. */
interface Length {
  readonly days: number;
  readonly seconds: number;
}

/** A component with what its first occurrence says about the others. */
interface Source {
  readonly component: Recurring;
  readonly start: Start;
  readonly zone: TimeZone.TimeZone;
  readonly length: Length;
}

/** A component with a `RECURRENCE-ID`. */
interface Change {
  readonly source: Source;
  readonly id: Start;
  /** The instant of `id`. */
  readonly at: number;
  readonly isRange: boolean;
}

/** A start by the rules or an `RDATE`, in the zone of the first one. */
interface Planned {
  readonly wall: number;
  /** An `RDATE`, which can be in a zone and have a length of its own. */
  readonly extra?: Source;
}

const endOf = (wall: number, { days, seconds }: Length, zone: TimeZone.TimeZone): number =>
  RuleDates.toInstant(wall + days * RuleDates.dayLength, zone.offsetAt) + seconds * 1000;

const secondsOf = ({ days, seconds }: Length): number => days * RuleDates.dayLength + seconds;

const occurrenceOf = (
  { component, start: like, zone, length }: Source,
  recurrenceId: Start,
  wall: number,
): Occurrence => {
  const start = atWall(like, wall);
  const endsAt = endOf(wall, length, zone);
  return {
    component,
    recurrenceId,
    start,
    end: atWall(like, RuleDates.toWall(endsAt, zone.offsetAt)),
    startsAt: DateTime.makeUnsafe(RuleDates.toInstant(wall, zone.offsetAt)),
    endsAt: DateTime.makeUnsafe(endsAt),
  };
};

const startsAtOf = ({ startsAt }: Occurrence): number => DateTime.toEpochMillis(startsAt);

type Failure = RecurrenceError | TimeZone.TimeZoneError | Value.ValueError;

/** The dates of a property that has no periods. */
const startsOf = Effect.fn(function* (component: Recurring, property: string) {
  const values = yield* Effect.fromResult(Value.readDates(component, property));

  const starts = Array.filter(values, (value) => !Predicate.isTagged(value, "Period"));
  return starts.length === values.length
    ? starts
    : yield* new RecurrenceError({ message: `${property} is a period, not a date` });
});

const startOf = (component: Recurring, property: string) =>
  Effect.map(startsOf(component, property), Array.head);

const during = ({ negative, weeks, days, hours, minutes, seconds }: Value.IsoDuration): Length =>
  negative
    ? { days: 0, seconds: 0 }
    : { days: weeks * 7 + days, seconds: (hours * 60 + minutes) * 60 + seconds };

/** Reads what depends on the zones of a component. */
const reader = ({ local, unknownAsFloating = false }: OccurrencesOptions) => {
  const zoneOf = (value: Start): Effect.Effect<TimeZone.TimeZone, TimeZone.TimeZoneError> =>
    isDate(value) ? Effect.succeed(local) : TimeZone.zoneOf(value, { local, unknownAsFloating });

  const instantOf = (value: Start) =>
    Effect.map(zoneOf(value), ({ offsetAt }) => RuleDates.toInstant(wallOf(value), offsetAt));

  const between = Effect.fn(function* (start: Start, end: Start) {
    const days = (wallOf(end) - wallOf(start)) / RuleDates.dayLength;
    const length: Length =
      isDate(start) && isDate(end)
        ? { days: Math.max(0, days), seconds: 0 }
        : {
            days: 0,
            seconds: Math.max(0, ((yield* instantOf(end)) - (yield* instantOf(start))) / 1000),
          };

    return length;
  });

  const lengthOf = Effect.fn(function* (component: Recurring, start: Start) {
    const end = yield* startOf(component, component.component === "VTODO" ? "DUE" : "DTEND");
    if (Option.isSome(end)) {
      return yield* between(start, end.value);
    }
    const durations = yield* Effect.fromResult(
      Value.read(component, "DURATION", Value.IsoDurationFromString),
    );

    return Option.match(Array.head(durations), {
      onNone: (): Length => ({ days: isDate(start) ? 1 : 0, seconds: 0 }),
      onSome: during,
    });
  });

  const sourceOf = Effect.fn(function* (component: Recurring, start: Start) {
    const zone = yield* zoneOf(start);
    const source: Source = { component, start, zone, length: yield* lengthOf(component, start) };

    return source;
  });

  /** An `RDATE`, in its own zone. */
  const extraOf = Effect.fn(function* (value: Value.DateValue, main: Source) {
    if (!Predicate.isTagged(value, "Period")) {
      const source: Source = { ...main, start: value, zone: yield* zoneOf(value) };
      return source;
    }
    const { start, end } = value;
    const length = Predicate.isTagged(end, "IsoDuration")
      ? during(end)
      : yield* between(start, end);
    const source: Source = { ...main, start, zone: yield* zoneOf(start), length };

    return source;
  });

  const changeOf = Effect.fn(function* (component: Recurring, id: Start) {
    const start = Option.getOrElse(yield* startOf(component, "DTSTART"), () => id);
    const change: Change = {
      source: yield* sourceOf(component, start),
      id,
      at: yield* instantOf(id),
      isRange: Array.some(
        fieldValues({ type: component.component, component }, "RECURRENCE-ID"),
        ({ parameters }) => Array.some(parameters, isThisAndFuture),
      ),
    };

    return change;
  });

  return { instantOf, sourceOf, extraOf, changeOf };
};

const isThisAndFuture = ({ name, values }: ContentLine.Parameter): boolean =>
  name === "RANGE" && Array.some(values, (value) => String.toUpperCase(value) === "THISANDFUTURE");

type Reader = ReturnType<typeof reader>;

/** Of the changes to one occurrence, the last revision. */
const latest = (changes: ReadonlyArray<Change>): ReadonlyArray<Change> =>
  Array.map(
    Record.values(
      Array.groupBy(changes, ({ at, isRange }) => `${at} ${globalThis.String(isRange)}`),
    ),
    (same) =>
      Array.reduce(same, Array.headNonEmpty(same), (best, next) =>
        (next.source.component.sequence?.value ?? 0) >= (best.source.component.sequence?.value ?? 0)
          ? next
          : best,
      ),
  );

/** How much later the occurrences after a `THISANDFUTURE` change are than by the rule. */
const shiftOf = ({ source, at }: Change, zone: TimeZone.TimeZone): number =>
  wallOf(source.start) - RuleDates.toWall(at, zone.offsetAt);

/** Zones, and changes of their clocks, differ by less than this. */
const margin = 2 * RuleDates.dayLength;

/** The occurrences that a component has by its rules. */
interface Series {
  /** Whether it has no rule, and so only the dates it names. */
  readonly isFinite: boolean;
  /** They can be read once from each list this gives. */
  readonly list: () => SortedLists.SortedList<Occurrence>;
}

/** The occurrences of a component without the changed ones, from `from` until `to`, both in seconds. */
const seriesOf = Effect.fn(function* (
  read: Reader,
  component: Recurring,
  start: Start,
  changes: ReadonlyArray<Change>,
  { from, to }: { readonly from: number; readonly to: number },
) {
  const main = yield* read.sourceOf(component, start);
  const { zone } = main;
  const extras = yield* Effect.forEach(
    yield* Effect.fromResult(Value.readDates(component, "RDATE")),
    (value) =>
      Effect.map(read.extraOf(value, main), (extra): Planned => ({
        wall: RuleDates.toWall(
          RuleDates.toInstant(wallOf(extra.start), extra.zone.offsetAt),
          zone.offsetAt,
        ),
        extra,
      })),
    { concurrency: 1 },
  );
  const excluded = yield* Effect.forEach(yield* startsOf(component, "EXDATE"), read.instantOf, {
    concurrency: 1,
  });
  const rules = yield* Effect.fromResult(
    Value.read(component, "RRULE", Value.RecurrenceRuleFromString),
  );
  const ranges = Array.sort(
    Array.filter(changes, ({ isRange }) => isRange),
    Order.mapInput(Number.Order, ({ at }: Change) => at),
  );
  const shifts = Array.map(ranges, (range) => shiftOf(range, zone));
  const lengths: Array.NonEmptyReadonlyArray<Length> = [
    main.length,
    ...Array.map(ranges, ({ source }) => source.length),
    ...Array.getSomes(Array.map(extras, (each) => Option.fromUndefinedOr(each.extra?.length))),
  ];
  // Where a rule has to be read, so that no occurrence between `from` and `to` is missed.
  const earliest =
    from -
    Array.max(Array.map(lengths, secondsOf), Number.Order) -
    Array.max([0, ...shifts], Number.Order) -
    margin;
  const slack = Array.isReadonlyArrayEmpty(ranges)
    ? 0
    : margin - Array.min([0, ...shifts], Number.Order);
  const last = to + slack + margin;

  const byRule = yield* Effect.forEach(
    rules,
    Effect.fn(function* (rule) {
      const conflict = RuleDates.conflictIn(rule, isDate(start));
      if (Option.isSome(conflict)) {
        return yield* new RecurrenceError({ message: conflict.value });
      }
      const { until } = rule;
      const end =
        until === undefined
          ? last
          : Predicate.isTagged(until, "Utc")
            ? RuleDates.toWall(yield* read.instantOf(until), zone.offsetAt)
            : yield* Effect.fromResult(lastTime(until, start));

      return { rule, end: Math.min(last, end) };
    }),
    { concurrency: 1 },
  );
  const unwanted = HashSet.fromIterable([...excluded, ...Array.map(changes, ({ at }) => at)]);

  const make = ({ wall, extra }: Planned): Option.Option<Occurrence> => {
    const source = extra ?? main;
    const own = occurrenceOf(
      source,
      extra?.start ?? atWall(start, wall),
      extra === undefined ? wall : wallOf(extra.start),
    );
    const at = startsAtOf(own);
    return HashSet.has(unwanted, at)
      ? Option.none()
      : Option.some(
          Option.match(
            Array.findLast(ranges, (range) => range.at <= at),
            {
              onNone: () => own,
              onSome: (range) =>
                occurrenceOf(range.source, own.recurrenceId, wall + shiftOf(range, zone)),
            },
          ),
        );
  };

  const series: Series = {
    isFinite: Array.isReadonlyArrayEmpty(rules),
    list: (): SortedLists.SortedList<Occurrence> =>
      SortedLists.arrange(
        SortedLists.merge<Planned>(
          [
            Array.map(
              Array.sort(
                extras,
                Order.mapInput(Number.Order, ({ wall }: Planned) => wall),
              ),
              (each) => Result.succeed(each),
            ),
            [Result.succeed({ wall: wallOf(start) })],
            ...Array.map(byRule, ({ rule, end }) =>
              Iterable.map(
                RuleDates.ruleTimes(rule, wallOf(start), {
                  until: end,
                  from: earliest,
                  isDate: isDate(start),
                }),
                Result.map((wall): Planned => ({ wall })),
              ),
            ),
          ],
          ({ wall }) => wall,
        ),
        {
          from: ({ wall }) => wall,
          start: earliest,
          make,
          to: (occurrence) => RuleDates.toWall(startsAtOf(occurrence), zone.offsetAt),
          slack,
        },
      ),
  };
  return series;
});

const inOrder = Order.mapInput(Number.Order, startsAtOf);

/** The occurrences of the components that have one `UID`. */
const groupOf = Effect.fn(function* (
  read: Reader,
  components: ReadonlyArray<Recurring>,
  range: { readonly from: number; readonly to: number },
) {
  const dated = yield* Effect.forEach(
    components,
    Effect.fn(function* (component) {
      const id = yield* startOf(component, "RECURRENCE-ID");

      return { component, id, start: yield* startOf(component, "DTSTART") };
    }),
    { concurrency: 1 },
  );
  const changes = latest(
    yield* Effect.forEach(
      Array.getSomes(
        Array.map(dated, ({ component, id }) => Option.map(id, (value) => ({ component, value }))),
      ),
      ({ component, value }) => read.changeOf(component, value),
      { concurrency: 1 },
    ),
  );
  const series = yield* Effect.forEach(
    Array.getSomes(
      Array.map(dated, ({ component, id, start }) =>
        Option.isSome(id) ? Option.none() : Option.map(start, (value) => ({ component, value })),
      ),
    ),
    ({ component, value }) => seriesOf(read, component, value, changes, range),
    { concurrency: 1 },
  );

  // A change to one occurrence is stronger than a change to all from there on.
  const single = Array.filter(
    changes,
    ({ at, isRange }) =>
      !isRange || !Array.some(changes, (other) => !other.isRange && other.at === at),
  );
  const changed = Array.map(single, ({ source, id }) =>
    occurrenceOf(source, id, wallOf(source.start)),
  );
  return { series, changed };
});

/**
 * The occurrences of a calendar's events, to-dos and journal entries between
 * two instants, in the order they start: what is on the calendar this week.
 *
 * It takes in the `RRULE`s and `RDATE`s, leaves out the `EXDATE`s, and puts
 * the changed occurrences (`RECURRENCE-ID`, also for `THISANDFUTURE`) in the
 * place of the ones they change. One that is cancelled is still there, with
 * the `status` of its component. A component without a `DTSTART` has none.
 *
 * An event keeps its wall-clock time when the clocks change. With a `DTEND`
 * it always takes as long as the first time; the days and weeks of a
 * `DURATION` are from one wall-clock time to the same on another day. A
 * `TZID` means what the calendar's own `VTIMEZONE` says, and otherwise what
 * `TimeZone.Resolver` says.
 *
 * It is worked out as you read it, so without a `to` take what you need.
 *
 * @example
 * ```ts
 * import { type Model, Recurrence, TimeZone } from "@thomasfosterau/effect-ical"
 * import * as DateTime from "effect/DateTime"
 * import * as Stream from "effect/Stream"
 *
 * const thisWeek = (calendar: Model.VCalendar) =>
 *   Recurrence.occurrences(calendar, {
 *     from: DateTime.makeUnsafe("2024-01-15T00:00:00Z"),
 *     to: DateTime.makeUnsafe("2024-01-22T00:00:00Z"),
 *     local: TimeZone.fromZone(DateTime.zoneMakeLocal()),
 *   }).pipe(Stream.runCollect)
 * ```
 */
export const occurrences = (
  calendar: Model.VCalendar,
  options: OccurrencesOptions,
): Stream.Stream<Occurrence, Failure> => {
  const from = DateTime.toEpochMillis(options.from);
  const to =
    options.to === undefined
      ? globalThis.Number.POSITIVE_INFINITY
      : DateTime.toEpochMillis(options.to);
  const isWanted = ({ startsAt, endsAt }: Occurrence): boolean => {
    const start = DateTime.toEpochMillis(startsAt);
    const end = DateTime.toEpochMillis(endsAt);
    return start < to && (end > from || (start === end && start >= from));
  };
  const components: ReadonlyArray<Recurring> = [
    ...(calendar.events ?? []),
    ...(calendar.todos ?? []),
    ...(calendar.journals ?? []),
  ];
  const groups = Record.values(
    Array.groupBy(
      Array.map(components, (component, index) => ({ component, index })),
      ({ component, index }) =>
        component.uid === undefined
          ? `no UID ${index}`
          : `${component.component} UID ${component.uid.value}`,
    ),
  );
  const prepared = Effect.forEach(
    groups,
    (group) =>
      groupOf(
        reader(options),
        Array.map(group, ({ component }) => component),
        { from: from / 1000, to: to / 1000 },
      ),
    { concurrency: 1 },
  ).pipe(TimeZone.withCalendar(calendar));
  return Stream.unwrap(
    Effect.map(prepared, (all) => {
      const series: ReadonlyArray<Series> = Array.flatMap(all, (group) => group.series);
      // Reading one item takes a look at every list, so the short ones are put together first.
      const [endless, finite] = Array.partition(series, (each) =>
        each.isFinite ? Result.fail(each) : Result.succeed(each),
      );
      const some = Array.flatMap(finite, ({ list }) => Array.fromIterable(list()));
      const short = Result.map(Result.all(some), (own) =>
        Array.sort([...own, ...Array.flatMap(all, ({ changed }) => changed)], inOrder),
      );
      const lists: ReadonlyArray<SortedLists.SortedList<Occurrence>> = [
        Result.match(short, {
          onFailure: (message) => [Result.fail(message)],
          onSuccess: Array.map((each) => Result.succeed(each)),
        }),
        ...Array.map(endless, ({ list }) => list()),
      ];
      return Stream.fromIterable(SortedLists.merge(lists, startsAtOf), { chunkSize: 1 });
    }),
  ).pipe(
    Stream.mapEffect((each) =>
      Effect.mapError(Effect.fromResult(each), (message) => new RecurrenceError({ message })),
    ),
    Stream.takeWhile(({ startsAt }) => DateTime.toEpochMillis(startsAt) < to),
    Stream.filter(isWanted),
  );
};
