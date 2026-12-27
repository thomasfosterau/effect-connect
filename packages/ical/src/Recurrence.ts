/**
 * The dates of a recurrence rule (`RRULE`, RFC 5545 §3.3.10) and the
 * occurrences of a calendar's events, as lazy streams.
 *
 * @module
 */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as RuleDates from "./ruleDates.js";
import { atWall, isDate, lastTime, RecurrenceError, type Start, wallOf } from "./starts.js";
import type * as Value from "./Value.js";

export {
  type Occurrence,
  occurrences,
  type OccurrencesOptions,
  type Recurring,
} from "./occurrences.js";
export { RecurrenceError } from "./starts.js";

/**
 * The dates that a rule gives from `start`, in order and of the same type as
 * `start`: usually an event's `RRULE` and `DTSTART`. `start` is always the
 * first, and counts for the rule's `count`, whether or not the rule has it.
 *
 * It is worked out as you read it, so a rule without an end is fine: take what
 * you need. It ends with the year 9999.
 *
 * The dates are wall-clock times: an event at 09:00 in some zone stays at 09:00
 * when the clocks change, and may be at a time that the clocks skip. An
 * `until` in UTC with a `start` in a zone is an error, because to compare them
 * takes the rules of the zone; convert it first.
 *
 * It does not look at the `RDATE`, `EXDATE` or `RECURRENCE-ID` of an event:
 * {@link occurrences} does.
 *
 * @example
 * ```ts
 * import { Recurrence, Value } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 * import * as Schema from "effect/Schema"
 * import * as Stream from "effect/Stream"
 *
 * const program = Effect.gen(function* () {
 *   const rule = yield* Schema.decodeEffect(Value.RecurrenceRuleFromString)("FREQ=MONTHLY;BYDAY=-1FR")
 *   const start = yield* Schema.decodeEffect(Value.CalendarDateFromString)("20240126")
 *   return yield* Recurrence.dates(rule, start).pipe(Stream.take(3), Stream.runCollect)
 *   // 2024-01-26, 2024-02-23, 2024-03-29
 * })
 * ```
 *
 * @category recurrence
 */
export const dates = <A extends Start>(
  rule: Value.RecurrenceRule,
  start: A,
): Stream.Stream<A, RecurrenceError> => {
  const conflict = RuleDates.conflictIn(rule, isDate(start));
  if (Option.isSome(conflict)) {
    return Stream.fail(new RecurrenceError({ message: conflict.value }));
  }
  const until = Option.map(Option.fromUndefinedOr(rule.until), (last) => lastTime(last, start));
  return Stream.unwrap(
    Effect.map(Effect.fromResult(Result.transposeOption(until)), (last) =>
      Stream.fromIterable(
        RuleDates.ruleTimes(rule, wallOf(start), {
          isDate: isDate(start),
          ...Option.match(last, { onNone: () => ({}), onSome: (value) => ({ until: value }) }),
        }),
        // Work out no date before it is asked for.
        { chunkSize: 1 },
      ).pipe(
        Stream.mapEffect((time) =>
          Effect.mapBoth(Effect.fromResult(time), {
            onFailure: (message) => new RecurrenceError({ message }),
            onSuccess: (seconds) => atWall(start, seconds),
          }),
        ),
      ),
    ),
  );
};
