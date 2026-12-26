/**
 * Encode the plain {@link Types.VCalendar} object model as iCalendar
 * (RFC 5545) text.
 *
 * Output uses CRLF line endings and folds every content line longer than 75
 * octets (UTF-8) onto continuation lines. Text-valued properties (`SUMMARY`,
 * `DESCRIPTION`, `LOCATION`, `NAME`, `TZNAME` and each `CATEGORIES` item) are
 * escaped; every other value is written verbatim, and one that contains a line
 * break fails the encoding: written as it is, it would add content lines of its
 * own. Optional string properties that are empty are omitted.
 * Each typed field's line carries the parameters its component's
 * `parameters` keeps for it (see {@link Types.FieldParameters}); then come
 * the component's `extra` lines and, after its typed sub-components, its
 * unknown `components`, both verbatim (see {@link Types.Preserved}).
 *
 * @module
 */

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { calendarLines, formatLines, joinLines } from "./components.js";
import type * as Types from "./types.js";

/**
 * The encoder's failure: the calendar lacks its required `version` or
 * `prodid`, or holds a line that is not safe to write (a line break in a
 * value that is not TEXT, or a delimiter in a name). `message` says which.
 *
 * @category errors
 */
export class EncodeError extends Schema.TaggedError<
  EncodeError,
  { readonly brand: unique symbol }
>()("EncodeError", {
  message: Schema.String,
}) {}

/**
 * Encode a {@link Types.VCalendar} as iCalendar text, synchronously.
 *
 * Fails when `version` or `prodid` is missing or empty (possible only for a
 * value that bypassed the types), or when a value that is not TEXT contains a
 * line break. Components are written in a fixed order:
 * timezones, events, todos, journals, then free/busy.
 *
 * @example
 * ```ts
 * import { encodeResult } from "@thomasfosterau/effect-ical"
 * import * as Result from "effect/Result"
 *
 * const result = encodeResult({ component: "VCALENDAR", version: "2.0", prodid: "-//Example//EN" })
 * console.log(Result.getOrElse(result, () => "")) // "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n..."
 * ```
 *
 * @category encoding
 */
export const encodeResult = (calendar: Types.VCalendar): Result.Result<string, EncodeError> => {
  if (!calendar.version) {
    return Result.fail(new EncodeError({ message: "VERSION property is required" }));
  }
  if (!calendar.prodid) {
    return Result.fail(new EncodeError({ message: "PRODID property is required" }));
  }
  return Result.mapBoth(formatLines(calendarLines(calendar)), {
    onFailure: ({ message }) => new EncodeError({ message }),
    onSuccess: joinLines,
  });
};

/**
 * Encode a {@link Types.VCalendar} as iCalendar text, failing with an
 * {@link EncodeError}. The encoding runs when the Effect runs.
 *
 * @example
 * ```ts
 * import { encode } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const program = encode({ component: "VCALENDAR", version: "2.0", prodid: "-//Example//EN" })
 * const text = await Effect.runPromise(program)
 * ```
 *
 * @category encoding
 */
export const encode = (calendar: Types.VCalendar): Effect.Effect<string, EncodeError> =>
  Effect.suspend(() => Effect.fromResult(encodeResult(calendar)));

/**
 * Encode a {@link Types.VCalendar} as iCalendar text, throwing the
 * {@link EncodeError} when {@link encodeResult} fails.
 *
 * @example
 * ```ts
 * import { encodeSync } from "@thomasfosterau/effect-ical"
 *
 * const text = encodeSync({ component: "VCALENDAR", version: "2.0", prodid: "-//Example//EN" })
 * ```
 *
 * @category encoding
 */
export const encodeSync = (calendar: Types.VCalendar): string =>
  Result.match(encodeResult(calendar), {
    onFailure: (error) => {
      throw error;
    },
    onSuccess: (text) => text,
  });
