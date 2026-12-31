/**
 * The start of a component as a wall-clock time and back. Internal.
 *
 * @module
 */

import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as RuleDates from "./ruleDates.ts";
import type * as Value from "../Value.ts";

/**
 * A rule that has no meaning, or none that can be worked out: its parts do not
 * fit together, its `until` cannot be compared with its start, or it goes on
 * without ever finding another date (the 30th of February).
 */
export class RecurrenceError extends Schema.TaggedError<
  RecurrenceError,
  { readonly brand: unique symbol }
>()("RecurrenceError", { message: Schema.String }) {}

export const isDate = Predicate.isTagged("CalendarDate");

const midnight = { hour: 0, minute: 0, second: 0 };

/** What a component can start at. */
export type Start = Value.CalendarDate | Value.DateTime;

/** A date is its midnight. */
export const wallOf = (value: Start): number => RuleDates.toSeconds({ ...midnight, ...value });

/** A wall-clock time as a value of the same type, and in the same zone, as another. */
export const atWall = <A extends Start>(like: A, seconds: number): A => {
  const { year, month, day, ...clock } = RuleDates.fromSeconds(seconds);
  const date = { ...like, year, month, day };
  return isDate(like) ? date : { ...date, ...clock };
};

/** The last second that `until` lets a date start in, on the wall clock of `start`. */
export const lastTime = (
  until: NonNullable<Value.RecurrenceRule["until"]>,
  start: Start,
): Result.Result<number, RecurrenceError> => {
  if (isDate(until)) {
    return Result.succeed(RuleDates.toSeconds({ ...until, ...midnight }) + RuleDates.dayLength - 1);
  }
  return Predicate.isTagged(until, "Utc") && Predicate.isTagged(start, "Zoned")
    ? Result.fail(
        new RecurrenceError({
          message: `UNTIL is in UTC and the start in "${start.tzid}": give UNTIL as a time in that zone`,
        }),
      )
    : Result.succeed(RuleDates.toSeconds(until));
};
