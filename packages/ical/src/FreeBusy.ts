/**
 * When someone is busy: the periods a calendar takes up, and `VFREEBUSY`
 * components (RFC 5545 §3.6.4) made from them and read.
 *
 * @module
 * @since 0.16.0
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Occurrences from "./internal/occurrences.ts";
import * as TimeZone from "./TimeZone.ts";
import type * as Model from "./Model.ts";
import * as Value from "./Value.ts";

/** Weakest first: where periods overlap, the last of these is what counts. */
const types = ["BUSY-TENTATIVE", "BUSY", "BUSY-UNAVAILABLE"] as const;

/**
 * How busy someone is: maybe, as with a tentative event, or for certain, or so
 * that nothing can be planned at all.
 *
 * @since 0.16.0
 */
export type BusyType = (typeof types)[number];

/**
 * A time that someone is busy.
 *
 * @since 0.16.0
 */
export interface Period {
  readonly type: BusyType;
  readonly start: DateTime.Utc;
  /** The first moment after it. */
  readonly end: DateTime.Utc;
}

/**
 * The time to look at, and how to read a calendar's times.
 *
 * @since 0.16.0
 */
export interface Options extends Occurrences.OccurrencesOptions {
  readonly to: DateTime.DateTime;
}

/** From this time on, one more or one fewer period of a type. */
interface Step {
  readonly at: number;
  readonly type: BusyType;
  readonly count: 1 | -1;
}

type Counts = Readonly<Record<BusyType, number>>;

const noneOpen: Counts = { "BUSY-TENTATIVE": 0, BUSY: 0, "BUSY-UNAVAILABLE": 0 };

const strongest = (open: Counts): Option.Option<BusyType> =>
  Array.findLast(types, (type) => open[type] > 0);

const inOrder = Order.mapInput(Number.Order, ({ at }: Step) => at);

/**
 * Put periods together: in order, without overlaps, and those that touch as
 * one. Where they overlap, `BUSY-UNAVAILABLE` is stronger than `BUSY`, and
 * that than `BUSY-TENTATIVE`. Use it to join the calendars of one person.
 *
 * @example
 * ```ts
 * import { FreeBusy } from "@thomasfosterau/effect-ical"
 *
 * const both = (
 *   work: ReadonlyArray<FreeBusy.Period>,
 *   home: ReadonlyArray<FreeBusy.Period>,
 * ) => FreeBusy.merge([...work, ...home])
 * ```
 *
 * @since 0.16.0
 */
export const merge = (periods: ReadonlyArray<Period>): ReadonlyArray<Period> => {
  const steps = Array.sort(
    Array.flatMap(
      Array.filter(periods, ({ start, end }) => DateTime.isLessThan(start, end)),
      ({ type, start, end }): ReadonlyArray<Step> => [
        { at: DateTime.toEpochMillis(start), type, count: 1 },
        { at: DateTime.toEpochMillis(end), type, count: -1 },
      ],
    ),
    inOrder,
  );
  const [, states] = Array.mapAccum(steps, noneOpen, (open, { at, type, count }) => {
    const next: Counts = { ...open, [type]: open[type] + count };
    return [next, { at, type: strongest(next) }];
  });
  // What holds at a time is the state after its last step, and only changes count.
  const lasting = Array.filter(states, ({ at }, index) => states[index + 1]?.at !== at);
  const changes = Array.dedupeAdjacentWith(
    lasting,
    (self, that) => Option.getOrNull(self.type) === Option.getOrNull(that.type),
  );
  return Array.getSomes(
    Array.zipWith(changes, Array.drop(changes, 1), ({ at, type }, next) =>
      Option.map(type, (busy): Period => ({
        type: busy,
        start: DateTime.makeUnsafe(at),
        end: DateTime.makeUnsafe(next.at),
      })),
    ),
  );
};

const isBusyType = Schema.is(Schema.Literals(types));

/** What an event says about its time; `None` if it leaves it free. */
const typeOf = ({ component }: Occurrences.Occurrence): Option.Option<BusyType> =>
  component.component !== "VEVENT" ||
  component.transp?.value === "TRANSPARENT" ||
  component.status?.value === "CANCELLED"
    ? Option.none()
    : Option.some(component.status?.value === "TENTATIVE" ? "BUSY-TENTATIVE" : "BUSY");

/** The end of a period. Its times are in UTC, where a day is always 24 hours. */
const endOf = (
  start: DateTime.Utc,
  end: Value.Period["end"],
  options?: TimeZone.ToUtcOptions,
): Effect.Effect<DateTime.Utc, TimeZone.TimeZoneError> =>
  Predicate.isTagged(end, "IsoDuration")
    ? Effect.succeed(
        DateTime.add(start, {
          hours: (end.weeks * 7 + end.days) * 24 + end.hours,
          minutes: end.minutes,
          seconds: end.seconds,
        }),
      )
    : TimeZone.toUtc(end, options);

/**
 * The periods of a `VFREEBUSY`, as {@link merge} gives them: what a server or
 * someone else's calendar answers. Time that it says is `FREE` is left out.
 *
 * Its times should be in UTC. The `options` say what others mean, as for
 * `TimeZone.toUtc`.
 *
 * @since 0.16.0
 */
export const read = Effect.fn("FreeBusy.read")(function* (
  component: Model.VFreeBusy,
  options?: TimeZone.ToUtcOptions,
) {
  const { freebusy: entries = [], ...others } = component;
  // A line that does not hold periods is not in `freebusy`, and is an error here.
  yield* Effect.fromResult(Value.readDates(others, "FREEBUSY"));
  const periods = yield* Effect.forEach(
    Array.filter(entries, ({ value }) => value.type !== "FREE"),
    Effect.fn(function* (entry) {
      const { type } = entry.value;
      const values = yield* Effect.fromResult(
        Value.readDates({ ...others, freebusy: [entry] }, "FREEBUSY"),
      );
      return yield* Effect.forEach(
        Array.filter(values, (value) => Predicate.isTagged(value, "Period")),
        Effect.fn(function* (value) {
          const start = yield* TimeZone.toUtc(value.start, options);
          const period: Period = {
            // A type of its own (`X-…`) is busy (RFC 5545 §3.2.9).
            type: isBusyType(type) ? type : "BUSY",
            start,
            end: yield* endOf(start, value.end, options),
          };

          return period;
        }),
        { concurrency: 1 },
      );
    }),
    { concurrency: 1 },
  );

  return merge(Array.flatten(periods));
});

const clip =
  ({ from, to }: Options) =>
  ({ type, start, end }: Period): Period => ({
    type,
    start: DateTime.toUtc(DateTime.max(start, from)),
    end: DateTime.toUtc(DateTime.min(end, to)),
  });

/**
 * When the events of a calendar make someone busy between two instants, as
 * {@link merge} gives it (RFC 4791 §7.10).
 *
 * An event that is `TRANSPARENT` or cancelled leaves the time free, and a
 * tentative one is `BUSY-TENTATIVE`. The calendar's own `VFREEBUSY`s count
 * too; to-dos and journal entries do not. An event that the user has declined
 * still counts, because a calendar does not say whose it is.
 *
 * @example
 * ```ts
 * import { FreeBusy, type Model, TimeZone } from "@thomasfosterau/effect-ical"
 * import * as DateTime from "effect/DateTime"
 *
 * const thisWeek = (calendar: Model.VCalendar) =>
 *   FreeBusy.fromCalendar(calendar, {
 *     from: DateTime.makeUnsafe("2024-01-15T00:00:00Z"),
 *     to: DateTime.makeUnsafe("2024-01-22T00:00:00Z"),
 *     local: TimeZone.fromZone(DateTime.zoneMakeLocal()),
 *   })
 * ```
 *
 * @since 0.16.0
 */
export const fromCalendar = Effect.fn("FreeBusy.fromCalendar")(function* (
  calendar: Model.VCalendar,
  options: Options,
) {
  const { todos: _todos, journals: _journals, ...events } = calendar;
  const occurrences = yield* Stream.runCollect(Occurrences.occurrences(events, options));
  const busy = Array.getSomes(
    Array.map(occurrences, (occurrence) =>
      Option.map(typeOf(occurrence), (type): Period => ({
        type,
        start: occurrence.startsAt,
        end: occurrence.endsAt,
      })),
    ),
  );
  const stated = yield* Effect.forEach(
    calendar.freebusys ?? [],
    (component) => read(component, options),
    { concurrency: 1 },
  ).pipe(TimeZone.withCalendar(calendar));

  return merge(Array.map([...busy, ...Array.flatten(stated)], clip(options)));
});

/**
 * What {@link make} puts in a `VFREEBUSY`: the time that it is about, who
 * answers and who asked.
 *
 * @since 0.16.0
 */
export interface MakeOptions extends Pick<Model.VFreeBusy, "organizer" | "attendee" | "url"> {
  readonly uid: string;
  readonly from: DateTime.DateTime;
  readonly to: DateTime.DateTime;
}

/** To the second; it fails for a year that has more than four digits. */
const textOf = (property: string, instant: DateTime.DateTime) =>
  Effect.mapBoth(Effect.fromResult(Value.formatDate(Value.fromDateTime(instant))), {
    onFailure: ({ message }) =>
      new Value.ValueError({ message, property, value: DateTime.formatIso(instant) }),
    onSuccess: ({ value }) => value,
  });

/**
 * A `VFREEBUSY` that says when someone is busy, with a `DTSTAMP` of now. There
 * is one `FREEBUSY` for each type that there is. Times are to the second.
 *
 * @example
 * ```ts
 * import { FreeBusy, type Model, TimeZone } from "@thomasfosterau/effect-ical"
 * import * as DateTime from "effect/DateTime"
 * import * as Effect from "effect/Effect"
 *
 * const answer = Effect.fn(function* (calendar: Model.VCalendar, from: DateTime.Utc, to: DateTime.Utc) {
 *   const local = TimeZone.fromZone(DateTime.zoneMakeLocal())
 *   const busy = yield* FreeBusy.fromCalendar(calendar, { from, to, local })
 *   return yield* FreeBusy.make(busy, { uid: "1@example.com", from, to })
 * })
 * ```
 *
 * @since 0.16.0
 */
export const make = Effect.fn("FreeBusy.make")(function* (
  periods: ReadonlyArray<Period>,
  { uid, from, to, ...others }: MakeOptions,
) {
  const busy = merge(periods);
  const freebusy = yield* Effect.forEach(
    Array.filter(types, (type) => Array.some(busy, (period) => period.type === type)),
    Effect.fn(function* (type) {
      const entry: Model.FreeBusyPeriods = {
        type,
        periods: yield* Effect.forEach(
          Array.filter(busy, (period) => period.type === type),
          ({ start, end }) =>
            Effect.all(
              { start: textOf("FREEBUSY", start), end: textOf("FREEBUSY", end) },
              { concurrency: 1 },
            ),
          { concurrency: 1 },
        ),
      };

      return { value: entry };
    }),
    { concurrency: 1 },
  );
  const component: Model.VFreeBusy = {
    ...others,
    component: "VFREEBUSY",
    uid: { value: uid },
    dtstamp: { value: yield* textOf("DTSTAMP", yield* DateTime.now) },
    dtstart: { value: yield* textOf("DTSTART", from) },
    dtend: { value: yield* textOf("DTEND", to) },
    freebusy,
  };

  return component;
});
