/**
 * What a `TZID` means, and the instant of a time in its zone: from the
 * calendar's own `VTIMEZONE`, or from the time zone database of the platform.
 *
 * @module
 */

import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Iterable from "effect/Iterable";
import * as Num from "effect/Number";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as P from "effect/Predicate";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as RuleDates from "./ruleDates.js";
import { describe } from "./timeZoneRules.js";
import type * as Types from "./types.js";
import * as Value from "./Value.js";
import { windowsZones } from "./windowsZones.js";

/**
 * A `TZID` could not be resolved, or a time has no zone. `tzid` is empty for a
 * floating time.
 *
 * @category errors
 */
export class TimeZoneError extends Schema.TaggedError<
  TimeZoneError,
  { readonly brand: unique symbol }
>()("TimeZoneError", { message: Schema.String, tzid: Schema.String }) {}

/**
 * The offsets of a time zone from UTC.
 *
 * @category models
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
 * @category constructors
 */
export const fromZone = (zone: DateTime.TimeZone): TimeZone => ({
  id: DateTime.zoneToString(zone),
  offsetAt: (epochMillis) =>
    DateTime.zonedOffset(DateTime.makeZonedUnsafe(epochMillis, { timeZone: zone })),
});

/** The last three, two and one parts of a `TZID` with a prefix (`/example.org/Europe/Berlin`). */
const withoutPrefix = (tzid: string): ReadonlyArray<string> => {
  if (!Str.startsWith("/")(tzid)) {
    return [];
  }
  const parts = Arr.filter(Str.split(tzid, "/"), Str.isNonEmpty);
  return Arr.map([3, 2, 1], (length) => Arr.join(Arr.takeRight(parts, length), "/"));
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
 * @category constructors
 */
export const named = (tzid: string): Option.Option<TimeZone> =>
  Option.map(
    Arr.findFirst([tzid, ...withoutPrefix(tzid)], (name) =>
      DateTime.zoneMakeNamed(Option.getOrElse(R.get(windowsZones, name), () => name)),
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
    end: Number.NEGATIVE_INFINITY,
    times: [],
  };
  return (time) => {
    if (time > known.end) {
      const end = time + decade;
      known = { end, times: Arr.fromIterable(Iterable.takeWhile(times, (at) => at <= end)) };
    }
    return Arr.findLast(known.times, (at) => at <= time);
  };
};

const first = <A>(
  values: Result.Result<ReadonlyArray<A>, Value.ValueError>,
  property: string,
): Result.Result<A, Problem> =>
  Result.flatMap(values, (all) =>
    Result.fromOption(Arr.head(all), () => ({ message: `It has no ${property}` })),
  );

/** A wall-clock time of an observance, which is one without a zone. */
const wallSeconds = (value: Value.DateValue): Result.Result<number, Problem> =>
  P.isTagged(value, "Floating")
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
  const isOften = Arr.some(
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
          P.isTagged(value, "CalendarDate")
            ? RuleDates.toSeconds({ ...value, hour: 23, minute: 59, second: 59 })
            : RuleDates.toSeconds(value) + (P.isTagged(value, "Utc") ? before : 0),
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
  observance: Types.Observance,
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
    const byRule = yield* Result.all(Arr.map(rules, (rule) => ruleChanges(rule, start, before)));
    const dates = yield* Value.readDates(observance, "RDATE");
    const byDate = yield* Result.all(Arr.map(dates, wallSeconds));
    return Arr.map([Arr.sort([start, ...byDate], Num.Order), ...byRule], (times) => ({
      start,
      before,
      after,
      lastUpTo: lastOf(times),
    }));
  });

const byInstant = Order.mapInput(Num.Order, ({ at }: { readonly at: number }) => at);

/**
 * The zone that a `VTIMEZONE` defines. Before its first observance starts, the
 * offset is the one that observance changes from.
 *
 * It fails for a definition that cannot be read, or that has a rule for more
 * than one change a day.
 *
 * @example
 * ```ts
 * import { TimeZone, type VTimezone } from "@thomasfosterau/effect-ical"
 *
 * const definition: VTimezone = {
 *   component: "VTIMEZONE",
 *   tzid: "Office",
 *   standard: [{ dtstart: "19700101T000000", tzoffsetfrom: "+0100", tzoffsetto: "+0100" }],
 * }
 * TimeZone.fromVTimezone(definition) // Result.succeed({ id: "Office", … })
 * ```
 *
 * @category constructors
 */
export const fromVTimezone = (
  definition: Types.VTimezone,
): Result.Result<TimeZone, TimeZoneError> => {
  const { tzid, standard = [], daylight = [] } = definition;
  const all = Result.map(
    Result.all(Arr.map([...standard, ...daylight], observanceChanges)),
    Arr.flatten,
  );
  return Result.flatMap(all, (changes) =>
    Arr.match(changes, {
      onEmpty: () => Result.fail<Problem>({ message: "It has no STANDARD or DAYLIGHT" }),
      onNonEmpty: (some) => {
        const earliest = Arr.min(
          Arr.map(some, ({ start, before }) => ({ at: start - before, offset: before })),
          byInstant,
        );
        return Result.succeed<TimeZone>({
          id: tzid,
          offsetAt: (epochMillis) => {
            const seconds = Math.floor(epochMillis / 1000);
            const latest = Arr.reduce(
              some,
              { at: Number.NEGATIVE_INFINITY, offset: earliest.offset },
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
 * @category models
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
 * definition.daylight?.[0]?.rrule // "FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3"
 * ```
 *
 * @category conversions
 */
export const toVTimezone = (
  { id, offsetAt }: TimeZone,
  { from, to, tzid = id }: ToVTimezoneOptions,
): Types.VTimezone =>
  describe(tzid, offsetAt, DateTime.toEpochSeconds(from), DateTime.toEpochSeconds(to));

// ---------------------------------------------------------------------------
// Resolving
// ---------------------------------------------------------------------------

/**
 * How a `TZID` is looked up.
 *
 * @category resolving
 */
export interface ResolverService {
  readonly resolve: (tzid: string) => Effect.Effect<TimeZone, TimeZoneError>;
}

/**
 * How {@link toUtc} looks up a `TZID`: by default with {@link named}. Provide
 * your own to know other names, and put {@link withCalendar} inside it.
 *
 * @category resolving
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
 * @category resolving
 */
export const resolve = (tzid: string): Effect.Effect<TimeZone, TimeZoneError> =>
  Effect.flatMap(Resolver, (resolver) => resolver.resolve(tzid));

const zonedProperties = ["DTSTART", "DTEND", "DUE", "RECURRENCE-ID", "RDATE", "EXDATE"];

const zonedIn = (value: Value.DateValue): ReadonlyArray<Value.Zoned> => {
  const times: ReadonlyArray<Value.DateValue | Value.IsoDuration> = P.isTagged(value, "Period")
    ? [value.start, value.end]
    : [value];
  return Arr.filter(times, (time) => P.isTagged(time, "Zoned"));
};

/** Every time of a calendar that has a `TZID`. */
const zonedTimes = (
  calendar: Types.VCalendar,
): Result.Result<ReadonlyArray<Value.Zoned>, Value.ValueError> => {
  const components: ReadonlyArray<Value.Component> = [
    ...(calendar.events ?? []),
    ...(calendar.todos ?? []),
    ...(calendar.journals ?? []),
    ...(calendar.freebusys ?? []),
  ];
  return Result.map(
    Result.all(
      Arr.flatMap(components, (component) =>
        Arr.map(zonedProperties, (property) => Value.readDates(component, property)),
      ),
    ),
    (all) => Arr.flatMap(Arr.flatten(all), zonedIn),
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
 * import { encode, TimeZone, type VCalendar } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const write = (calendar: VCalendar) =>
 *   Effect.flatMap(TimeZone.addVTimezones(calendar), (complete) => encode(complete))
 * ```
 *
 * @category resolving
 */
export const addVTimezones = Effect.fn("TimeZone.addVTimezones")(function* (
  calendar: Types.VCalendar,
): Effect.fn.Return<Types.VCalendar, TimeZoneError | Value.ValueError> {
  const defined = Arr.map(calendar.timezones ?? [], ({ tzid }) => tzid);
  const times = Arr.filter(
    yield* Effect.fromResult(zonedTimes(calendar)),
    ({ tzid }) => !Arr.contains(defined, tzid),
  );
  const added = yield* Effect.forEach(
    R.values(Arr.groupBy(times, ({ tzid }) => tzid)),
    Effect.fn(function* (used) {
      const { tzid } = used[0];
      const zone = yield* resolve(tzid);
      const instants = yield* Effect.forEach(used, (time) => toUtc(time), { concurrency: 1 });
      return toVTimezone(zone, {
        from: Arr.min(instants, DateTime.Order),
        to: Arr.max(instants, DateTime.Order),
        tzid,
      });
    }),
    { concurrency: 1 },
  );
  return Arr.isReadonlyArrayEmpty(added)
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
 * import { parse, TimeZone, Value } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const starts = Effect.fn(function* (text: string) {
 *   const calendar = yield* parse(text)
 *   const dates = yield* Effect.fromResult(
 *     Value.readDates(calendar.events?.[0] ?? { component: "VEVENT", dtstart: "" }, "DTSTART"),
 *   )
 *   return yield* Effect.forEach(
 *     dates.filter((date) => date._tag === "Zoned"),
 *     (date) => TimeZone.toUtc(date),
 *     { concurrency: 1 },
 *   ).pipe(TimeZone.withCalendar(calendar))
 * })
 * ```
 *
 * @category resolving
 */
export const withCalendar =
  (calendar: Types.VCalendar) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    const own = R.fromEntries(
      Arr.map(calendar.timezones ?? [], (definition) => [
        definition.tzid,
        fromVTimezone(definition),
      ]),
    );
    return Effect.flatMap(Resolver, (parent) =>
      Effect.provideService(self, Resolver, {
        resolve: (tzid) =>
          Option.match(R.get(own, tzid), {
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

const dayMillis = 86_400_000;

/**
 * The instant of a wall-clock time. One that the clocks skip has the offset
 * from before the gap, and one that they repeat is the first (RFC 5545 §3.3.5).
 */
const instantAt = (wall: number, zone: TimeZone): number => {
  const before = zone.offsetAt(wall - dayMillis);
  const after = zone.offsetAt(wall + dayMillis);
  const offset = Arr.findFirst([before, after], (at) => zone.offsetAt(wall - at) === at);
  return wall - Option.getOrElse(offset, () => before);
};

/**
 * What {@link toUtc} does with a time that names no zone, or one nobody knows.
 *
 * @category models
 */
export interface ToUtcOptions {
  /** The zone of a floating time: the reader's own. Without it, one is an error. */
  readonly local?: TimeZone;
  /** Read a time as floating when its `TZID` cannot be resolved, instead of failing. */
  readonly unknownAsFloating?: boolean;
}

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
 * @category conversions
 */
export const toUtc = (
  value: Value.DateTime,
  { local, unknownAsFloating = false }: ToUtcOptions = {},
): Effect.Effect<DateTime.Utc, TimeZoneError> => {
  if (P.isTagged(value, "Utc")) {
    return Effect.succeed(Value.toDateTime(value));
  }
  const floating = Effect.mapError(
    Effect.fromOption(Option.fromUndefinedOr(local)),
    () =>
      new TimeZoneError({ message: "The time has no zone, and no `local` was given", tzid: "" }),
  );
  const zone = P.isTagged(value, "Floating")
    ? floating
    : unknownAsFloating
      ? resolve(value.tzid).pipe(Effect.catch(() => floating))
      : resolve(value.tzid);
  return Effect.map(zone, (known) =>
    DateTime.makeUnsafe(instantAt(RuleDates.toSeconds(value) * 1000, known)),
  );
};

/**
 * The wall-clock time of an instant in a zone, to the second. `tzid` is the
 * name to write it with, which is otherwise the zone's own.
 *
 * @category conversions
 */
export const fromUtc = (
  instant: DateTime.DateTime,
  zone: TimeZone,
  tzid: string = zone.id,
): Value.Zoned => {
  const millis = DateTime.toEpochMillis(instant);
  return {
    _tag: "Zoned",
    ...RuleDates.fromSeconds(Math.floor((millis + zone.offsetAt(millis)) / 1000)),
    tzid,
  };
};
