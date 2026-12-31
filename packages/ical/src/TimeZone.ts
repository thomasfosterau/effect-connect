/**
 * What a `TZID` means, and the instant of a time in its zone: from the
 * calendar's own `VTIMEZONE`, or from the time zone database of the platform.
 *
 * @module
 * @since 0.16.0
 */

import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Iterable from "effect/Iterable";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as RuleDates from "./internal/ruleDates.ts";
import { describe } from "./internal/timeZoneRules.ts";
import type * as Model from "./Model.ts";
import * as Value from "./Value.ts";
import { windowsZones } from "./internal/windowsZones.ts";

/**
 * A `TZID` could not be resolved, or a time has no zone. `tzid` is empty for a
 * floating time, and for a `VTIMEZONE` without one.
 *
 * @since 0.16.0
 */
export class TimeZoneError extends Schema.TaggedError<
  TimeZoneError,
  { readonly brand: unique symbol }
>()("TimeZoneError", { message: Schema.String, tzid: Schema.String }) {}

/**
 * The offsets of a time zone from UTC.
 *
 * @since 0.16.0
 */
export interface TimeZone {
  /** The IANA name, or the `TZID` of the `VTIMEZONE` it comes from. */
  readonly id: string;
  /** The offset at an instant, in milliseconds east of UTC. Both count as in `effect/DateTime`. */
  readonly offsetAt: (epochMillis: number) => number;
}

// ---------------------------------------------------------------------------
// The platform's zones
// ---------------------------------------------------------------------------

/**
 * A zone of `effect/DateTime`.
 *
 * @example
 * ```ts
 * import { TimeZone } from "@thomasfosterau/effect-ical"
 * import * as DateTime from "effect/DateTime"
 *
 * TimeZone.fromZone(DateTime.zoneMakeOffset(3_600_000)).offsetAt(0) // 3600000
 * ```
 *
 * @since 0.16.0
 */
export const fromZone = (zone: DateTime.TimeZone): TimeZone => ({
  id: DateTime.zoneToString(zone),
  offsetAt: (epochMillis) =>
    DateTime.zonedOffset(DateTime.makeZonedUnsafe(epochMillis, { timeZone: zone })),
});

/** The last three, two and one parts of a `TZID` with a prefix (`/example.org/Europe/Berlin`). */
const withoutPrefix = (tzid: string): ReadonlyArray<string> => {
  if (!String.startsWith("/")(tzid)) {
    return [];
  }
  const parts = Array.filter(String.split(tzid, "/"), String.isNonEmpty);
  return Array.map([3, 2, 1], (length) => Array.join(Array.takeRight(parts, length), "/"));
};

/**
 * The zone of the platform that a `TZID` names: by its IANA name, by the name
 * Windows has for it (`W. Europe Standard Time`, which Outlook writes), or by
 * either after a prefix (`/citadel.org/20210210_1/Europe/Berlin`).
 *
 * @example
 * ```ts
 * import { TimeZone } from "@thomasfosterau/effect-ical"
 *
 * TimeZone.named("W. Europe Standard Time") // Option.some({ id: "Europe/Berlin", … })
 * ```
 *
 * @since 0.16.0
 */
export const named = (tzid: string): Option.Option<TimeZone> =>
  Option.map(
    Array.findFirst([tzid, ...withoutPrefix(tzid)], (name) =>
      DateTime.zoneMakeNamed(Option.getOrElse(Record.get(windowsZones, name), () => name)),
    ),
    fromZone,
  );

// ---------------------------------------------------------------------------
// VTIMEZONE
// ---------------------------------------------------------------------------

interface Problem {
  readonly message: string;
}

/** Some of the changes of an observance: the last one no later than a time, in wall-clock seconds. */
type LastUpTo = (seconds: number) => Option.Option<number>;

/** Times of an observance, which change the offset from `before` to `after`. */
interface Changes {
  readonly start: number;
  readonly before: number;
  readonly after: number;
  readonly lastUpTo: LastUpTo;
}

/** The times that have been read, all of them up to `end`. */
interface Known {
  readonly end: number;
  readonly times: ReadonlyArray<number>;
}

const decade = 10 * 366 * RuleDates.dayLength;

/**
 * Finds times in a list that is in order and may be endless. What it has read
 * is kept, with some to spare, because most questions are about the same years.
 */
const lastOf = (times: Iterable<number>): LastUpTo => {
  let known: Known = {
    end: globalThis.Number.NEGATIVE_INFINITY,
    times: [],
  };
  return (time) => {
    if (time > known.end) {
      const end = time + decade;
      known = { end, times: Array.fromIterable(Iterable.takeWhile(times, (at) => at <= end)) };
    }
    return Array.findLast(known.times, (at) => at <= time);
  };
};

const first = <A>(
  values: Result.Result<ReadonlyArray<A>, Value.ValueError>,
  property: string,
): Result.Result<A, Problem> =>
  Result.flatMap(values, (all) =>
    Result.fromOption(Array.head(all), () => ({ message: `It has no ${property}` })),
  );

/** A wall-clock time of an observance, which is one without a zone. */
const wallSeconds = (value: Value.DateValue): Result.Result<number, Problem> =>
  Predicate.isTagged(value, "Floating")
    ? Result.succeed(RuleDates.toSeconds(value))
    : Result.fail({ message: "A date of an observance is not a local time" });

/**
 * The times that a rule of an observance has. A zone changes at most once a
 * day, so a rule for anything else is refused: it would only waste time.
 */
const ruleChanges = (
  rule: Value.RecurrenceRule,
  start: number,
  before: number,
): Result.Result<Iterable<number>, Problem> => {
  const { frequency, until } = rule;
  const isOften = Array.some(
    [rule.byHour, rule.byMinute, rule.bySecond],
    (part) => part !== undefined && part.length > 1,
  );
  if ((frequency !== "YEARLY" && frequency !== "MONTHLY") || isOften) {
    return Result.fail({ message: "An RRULE of an observance is more than once a day" });
  }
  return Option.match(RuleDates.conflictIn(rule, false), {
    onSome: (message) => Result.fail({ message }),
    onNone: () => {
      const last = Option.map(
        Option.fromUndefinedOr(until),
        // An observance's UNTIL is in UTC, and its times have the offset from before the change.
        (value) =>
          Predicate.isTagged(value, "CalendarDate")
            ? RuleDates.toSeconds({ ...value, hour: 23, minute: 59, second: 59 })
            : RuleDates.toSeconds(value) + (Predicate.isTagged(value, "Utc") ? before : 0),
      );
      const times = RuleDates.ruleTimes(
        rule,
        start,
        Option.match(last, { onNone: () => ({}), onSome: (value) => ({ until: value }) }),
      );
      // A rule that finds no more dates has had its last change.
      return Result.succeed(Iterable.getSuccesses(times));
    },
  });
};

/** The changes of one `STANDARD` or `DAYLIGHT`: its start and `RDATE`s, and those of each rule. */
const observanceChanges = (
  observance: Model.Observance,
): Result.Result<ReadonlyArray<Changes>, Problem> =>
  Result.gen(function* () {
    const before = yield* first(
      Value.read(observance, "TZOFFSETFROM", Value.UtcOffsetFromString),
      "TZOFFSETFROM",
    );
    const after = yield* first(
      Value.read(observance, "TZOFFSETTO", Value.UtcOffsetFromString),
      "TZOFFSETTO",
    );
    const start = yield* Result.flatMap(
      first(Value.readDates(observance, "DTSTART"), "DTSTART"),
      wallSeconds,
    );
    const rules = yield* Value.read(observance, "RRULE", Value.RecurrenceRuleFromString);
    const byRule = yield* Result.all(Array.map(rules, (rule) => ruleChanges(rule, start, before)));
    const dates = yield* Value.readDates(observance, "RDATE");
    const byDate = yield* Result.all(Array.map(dates, wallSeconds));

    return Array.map([Array.sort([start, ...byDate], Number.Order), ...byRule], (times) => ({
      start,
      before,
      after,
      lastUpTo: lastOf(times),
    }));
  });

const byInstant = Order.mapInput(Number.Order, ({ at }: { readonly at: number }) => at);

/**
 * The zone that a `VTIMEZONE` defines. Before its first observance starts, the
 * offset is the one that observance changes from.
 *
 * It fails for a definition that cannot be read, or that has a rule for more
 * than one change a day.
 *
 * @example
 * ```ts
 * import { type Model, TimeZone } from "@thomasfosterau/effect-ical"
 *
 * const definition: Model.VTimezone = {
 *   component: "VTIMEZONE",
 *   tzid: { value: "Office" },
 *   standard: [
 *     {
 *       dtstart: { value: "19700101T000000" },
 *       tzoffsetfrom: { value: "+0100" },
 *       tzoffsetto: { value: "+0100" },
 *     },
 *   ],
 * }
 * TimeZone.fromVTimezone(definition) // Result.succeed({ id: "Office", … })
 * ```
 *
 * @since 0.16.0
 */
export const fromVTimezone = (
  definition: Model.VTimezone,
): Result.Result<TimeZone, TimeZoneError> => {
  const { standard = [], daylight = [] } = definition;
  const tzid = definition.tzid?.value;
  if (tzid === undefined) {
    return Result.fail(new TimeZoneError({ message: "The VTIMEZONE has no TZID", tzid: "" }));
  }
  const all = Result.map(
    Result.all(Array.map([...standard, ...daylight], observanceChanges)),
    Array.flatten,
  );
  return Result.flatMap(all, (changes) =>
    Array.match(changes, {
      onEmpty: () => Result.fail<Problem>({ message: "It has no STANDARD or DAYLIGHT" }),
      onNonEmpty: (some) => {
        const earliest = Array.min(
          Array.map(some, ({ start, before }) => ({ at: start - before, offset: before })),
          byInstant,
        );
        return Result.succeed<TimeZone>({
          id: tzid,
          offsetAt: (epochMillis) => {
            const seconds = Math.floor(epochMillis / 1000);
            const latest = Array.reduce(
              some,
              { at: globalThis.Number.NEGATIVE_INFINITY, offset: earliest.offset },
              (last, { before, after, lastUpTo }) =>
                Option.match(lastUpTo(seconds + before), {
                  onNone: () => last,
                  onSome: (wall) =>
                    wall - before < last.at ? last : { at: wall - before, offset: after },
                }),
            );
            return latest.offset * 1000;
          },
        });
      },
    }),
  ).pipe(
    Result.mapError(
      ({ message }) =>
        new TimeZoneError({ message: `Cannot use the VTIMEZONE "${tzid}": ${message}`, tzid }),
    ),
  );
};

/**
 * What {@link toVTimezone} has to be right about.
 *
 * @since 0.16.0
 */
export interface ToVTimezoneOptions {
  /** The first instant that the calendar uses the zone for. */
  readonly from: DateTime.DateTime;
  /** The last one, not counting the dates of an endless rule. */
  readonly to: DateTime.DateTime;
  /** The `TZID` to write, which is otherwise the zone's own `id`. */
  readonly tzid?: string;
}

/**
 * A `VTIMEZONE` for a zone, which RFC 5545 §3.6.5 asks of a calendar for each
 * `TZID` that it uses.
 *
 * It has the offsets between `from` and `to`. After that it goes on with the
 * yearly rule the zone then has, for the sake of endless rules. A zone whose
 * changes no such rule can say (in Morocco they go by the moon) is written for
 * another 28 years.
 *
 * @example
 * ```ts
 * import { TimeZone } from "@thomasfosterau/effect-ical"
 * import * as DateTime from "effect/DateTime"
 *
 * const paris = TimeZone.fromZone(DateTime.zoneMakeNamedUnsafe("Europe/Paris"))
 * const definition = TimeZone.toVTimezone(paris, {
 *   from: DateTime.makeUnsafe("2024-01-01T00:00:00Z"),
 *   to: DateTime.makeUnsafe("2024-12-31T00:00:00Z"),
 * })
 * definition.daylight?.[0]?.rrule?.value // "FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3"
 * ```
 *
 * @since 0.16.0
 */
export const toVTimezone = (
  { id, offsetAt }: TimeZone,
  { from, to, tzid = id }: ToVTimezoneOptions,
): Model.VTimezone =>
  describe(tzid, offsetAt, DateTime.toEpochSeconds(from), DateTime.toEpochSeconds(to));

// ---------------------------------------------------------------------------
// Resolving
// ---------------------------------------------------------------------------

/**
 * How a `TZID` is looked up.
 *
 * @since 0.16.0
 */
export interface ResolverService {
  readonly resolve: (tzid: string) => Effect.Effect<TimeZone, TimeZoneError>;
}

/**
 * How {@link toUtc} looks up a `TZID`: by default with {@link named}. Provide
 * your own to know other names, and put {@link withCalendar} inside it.
 *
 * @since 0.16.0
 */
export const Resolver: Context.Reference<ResolverService> = /*#__PURE__*/ Context.Reference(
  "@thomasfosterau/effect-ical/TimeZone/Resolver",
  {
    defaultValue: (): ResolverService => ({
      resolve: (tzid) =>
        Effect.fromOption(named(tzid)).pipe(
          Effect.mapError(
            () => new TimeZoneError({ message: `"${tzid}" is not a known time zone`, tzid }),
          ),
        ),
    }),
  },
);

/**
 * Look up a `TZID` with the current {@link Resolver}.
 *
 * @since 0.16.0
 */
export const resolve = (tzid: string): Effect.Effect<TimeZone, TimeZoneError> =>
  Effect.flatMap(Resolver, (resolver) => resolver.resolve(tzid));

const zonedProperties = ["DTSTART", "DTEND", "DUE", "RECURRENCE-ID", "RDATE", "EXDATE"];

const zonedIn = (value: Value.DateValue): ReadonlyArray<Value.Zoned> => {
  const times: ReadonlyArray<Value.DateValue | Value.IsoDuration> = Predicate.isTagged(
    value,
    "Period",
  )
    ? [value.start, value.end]
    : [value];
  return Array.filter(times, (time) => Predicate.isTagged(time, "Zoned"));
};

/** Every time of a calendar that has a `TZID`. */
const zonedTimes = (
  calendar: Model.VCalendar,
): Result.Result<ReadonlyArray<Value.Zoned>, Value.ValueError> => {
  const components: ReadonlyArray<Value.Component> = [
    ...(calendar.events ?? []),
    ...(calendar.todos ?? []),
    ...(calendar.journals ?? []),
    ...(calendar.freebusys ?? []),
  ];
  return Result.map(
    Result.all(
      Array.flatMap(components, (component) =>
        Array.map(zonedProperties, (property) => Value.readDates(component, property)),
      ),
    ),
    (all) => Array.flatMap(Array.flatten(all), zonedIn),
  );
};

/**
 * The calendar with a `VTIMEZONE` for each `TZID` that its dates use and it
 * does not define, as RFC 5545 §3.6.5 asks. Do this before you encode a
 * calendar for others to read.
 *
 * The zones come from the {@link Resolver}, and are written with
 * {@link toVTimezone} for the dates that use them. Leave it out for a CalDAV
 * server that takes calendars without definitions (RFC 7809).
 *
 * @example
 * ```ts
 * import { Encoder, type Model, TimeZone } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const write = (calendar: Model.VCalendar) =>
 *   Effect.flatMap(TimeZone.addVTimezones(calendar), (complete) => Encoder.encode(complete))
 * ```
 *
 * @since 0.16.0
 */
export const addVTimezones = Effect.fn("TimeZone.addVTimezones")(function* (
  calendar: Model.VCalendar,
): Effect.fn.Return<Model.VCalendar, TimeZoneError | Value.ValueError> {
  const defined = Array.map(calendar.timezones ?? [], ({ tzid }) => tzid?.value);
  const times = Array.filter(
    yield* Effect.fromResult(zonedTimes(calendar)),
    ({ tzid }) => !Array.contains(defined, tzid),
  );
  const added = yield* Effect.forEach(
    Record.values(Array.groupBy(times, ({ tzid }) => tzid)),
    Effect.fn(function* (used) {
      const { tzid } = used[0];
      const zone = yield* resolve(tzid);
      const instants = yield* Effect.forEach(used, (time) => toUtc(time), { concurrency: 1 });

      return toVTimezone(zone, {
        from: Array.min(instants, DateTime.Order),
        to: Array.max(instants, DateTime.Order),
        tzid,
      });
    }),
    { concurrency: 1 },
  );

  return Array.isReadonlyArrayEmpty(added)
    ? calendar
    : { ...calendar, timezones: [...(calendar.timezones ?? []), ...added] };
});

/**
 * Run an effect in which a `TZID` means what the calendar's own `VTIMEZONE`
 * says, and otherwise what the {@link Resolver} around it says. That is also
 * asked about a `VTIMEZONE` that cannot be used; when it does not know the
 * name either, the error is about the `VTIMEZONE`.
 *
 * @example
 * ```ts
 * import { Parser, TimeZone, Value } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const starts = Effect.fn(function* (text: string) {
 *   const calendar = yield* Parser.parse(text)
 *   const dates = yield* Effect.fromResult(
 *     Value.readDates(calendar.events?.[0] ?? { component: "VEVENT" }, "DTSTART"),
 *   )
 *   return yield* Effect.forEach(
 *     dates.filter((date) => date._tag === "Zoned"),
 *     (date) => TimeZone.toUtc(date),
 *     { concurrency: 1 },
 *   ).pipe(TimeZone.withCalendar(calendar))
 * })
 * ```
 *
 * @since 0.16.0
 */
export const withCalendar =
  (calendar: Model.VCalendar) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    const own = Record.fromEntries(
      Array.flatMap(calendar.timezones ?? [], (definition) =>
        definition.tzid === undefined
          ? []
          : [[definition.tzid.value, fromVTimezone(definition)] as const],
      ),
    );
    return Effect.flatMap(Resolver, (parent) =>
      Effect.provideService(self, Resolver, {
        resolve: (tzid) =>
          Option.match(Record.get(own, tzid), {
            onNone: () => parent.resolve(tzid),
            onSome: (zone) =>
              Effect.fromResult(zone).pipe(
                Effect.catch((error) => Effect.mapError(parent.resolve(tzid), () => error)),
              ),
          }),
      }),
    );
  };

// ---------------------------------------------------------------------------
// Instants
// ---------------------------------------------------------------------------

/**
 * What {@link toUtc} does with a time that names no zone, or one nobody knows.
 *
 * @since 0.16.0
 */
export interface ToUtcOptions {
  /** The zone of a floating time: the reader's own. Without it, one is an error. */
  readonly local?: TimeZone;
  /** Read a time as floating when its `TZID` cannot be resolved, instead of failing. */
  readonly unknownAsFloating?: boolean;
}

const utc = /*#__PURE__*/ fromZone(/*#__PURE__*/ DateTime.zoneMakeOffset(0));

/**
 * The zone that a date-time is in.
 *
 * @since 0.16.0
 */
export const zoneOf = (
  value: Value.DateTime,
  { local, unknownAsFloating = false }: ToUtcOptions = {},
): Effect.Effect<TimeZone, TimeZoneError> => {
  if (Predicate.isTagged(value, "Utc")) {
    return Effect.succeed(utc);
  }
  const floating = Effect.mapError(
    Effect.fromOption(Option.fromUndefinedOr(local)),
    () =>
      new TimeZoneError({ message: "The time has no zone, and no `local` was given", tzid: "" }),
  );
  return Predicate.isTagged(value, "Floating")
    ? floating
    : unknownAsFloating
      ? resolve(value.tzid).pipe(Effect.catch(() => floating))
      : resolve(value.tzid);
};

/**
 * The instant of a date-time, in the zone that its `TZID` resolves to.
 *
 * A time that the clocks skip is as long after the change as if they had not,
 * and a time that they repeat is the first of the two (RFC 5545 §3.3.5).
 *
 * @example
 * ```ts
 * import { TimeZone } from "@thomasfosterau/effect-ical"
 *
 * const start = TimeZone.toUtc({
 *   _tag: "Zoned", tzid: "Europe/Paris", year: 2024, month: 7, day: 1, hour: 10, minute: 0, second: 0,
 * }) // 2024-07-01T08:00:00Z
 * ```
 *
 * @since 0.16.0
 */
export const toUtc = (
  value: Value.DateTime,
  options?: ToUtcOptions,
): Effect.Effect<DateTime.Utc, TimeZoneError> =>
  Effect.map(zoneOf(value, options), ({ offsetAt }) =>
    DateTime.makeUnsafe(RuleDates.toInstant(RuleDates.toSeconds(value), offsetAt)),
  );

/**
 * The wall-clock time of an instant in a zone, to the second. `tzid` is the
 * name to write it with, which is otherwise the zone's own.
 *
 * @since 0.16.0
 */
export const fromUtc = (
  instant: DateTime.DateTime,
  zone: TimeZone,
  tzid: string = zone.id,
): Value.Zoned => {
  const millis = DateTime.toEpochMillis(instant);
  return {
    _tag: "Zoned",
    ...RuleDates.fromSeconds(RuleDates.toWall(millis, zone.offsetAt)),
    tzid,
  };
};
