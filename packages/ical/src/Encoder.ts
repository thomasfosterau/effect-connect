/**
 * Encode the plain {@link Model.VCalendar} object model as iCalendar
 * (RFC 5545) text.
 *
 * Output uses CRLF line endings and folds every content line longer than 75
 * octets (UTF-8) onto continuation lines. TEXT values (`SUMMARY`, `UID`,
 * `TZID`, …) and each `CATEGORIES` item are escaped; every other value is written verbatim, and one that contains a line
 * break fails the encoding: written as it is, it would add content lines of its
 * own. A property that is not TEXT and has an empty value is omitted, unless
 * its component needs it. After the typed properties, each with its own
 * parameters, come the component's `extra` lines and, after its typed sub-components, its
 * unknown `components`, both verbatim (see {@link Model.Preserved}).
 *
 * @module
 * @since 0.1.0
 */

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { calendarLines, EncodeError, formatLines, joinLines } from "./internal/components.ts";
import type * as Model from "./Model.ts";

export {
  /**
   * An encoder's failure: a calendar lacks its required `version` or `prodid`,
   * or a component holds a line that is not safe to write (a line break in a
   * value that is not TEXT, or a delimiter in a name). `message` says which.
   *
   * @since 0.1.0
   */
  EncodeError,
};

/**
 * Encode a {@link Model.VCalendar} as iCalendar text, synchronously.
 *
 * Fails when `version` or `prodid` is missing or empty (possible only for a
 * value that bypassed the types), or when a value that is not TEXT contains a
 * line break. Components are written in a fixed order:
 * timezones, events, todos, journals, then free/busy.
 *
 * @example
 * ```ts
 * import { Encoder } from "@thomasfosterau/effect-ical"
 * import * as Result from "effect/Result"
 *
 * const result = Encoder.encodeResult({ component: "VCALENDAR", version: "2.0", prodid: { value: "-//Example//EN" } })
 * console.log(Result.getOrElse(result, () => "")) // "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n..."
 * ```
 *
 * @since 0.1.0
 */
export const encodeResult = (calendar: Model.VCalendar): Result.Result<string, EncodeError> => {
  if (!calendar.version) {
    return Result.fail(new EncodeError({ message: "VERSION property is required" }));
  }
  if (!calendar.prodid?.value) {
    return Result.fail(new EncodeError({ message: "PRODID property is required" }));
  }
  return Result.map(formatLines(calendarLines(calendar)), joinLines);
};

/**
 * Encode a {@link Model.VCalendar} as iCalendar text, failing with an
 * {@link EncodeError}. The encoding runs when the Effect runs.
 *
 * @example
 * ```ts
 * import { Encoder } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const program = Encoder.encode({ component: "VCALENDAR", version: "2.0", prodid: { value: "-//Example//EN" } })
 * const text = await Effect.runPromise(program)
 * ```
 *
 * @since 0.1.0
 */
export const encode = (calendar: Model.VCalendar): Effect.Effect<string, EncodeError> =>
  Effect.suspend(() => Effect.fromResult(encodeResult(calendar)));

/**
 * Encode a {@link Model.VCalendar} as iCalendar text, throwing the
 * {@link EncodeError} when {@link encodeResult} fails.
 *
 * @example
 * ```ts
 * import { Encoder } from "@thomasfosterau/effect-ical"
 *
 * const text = Encoder.encodeSync({ component: "VCALENDAR", version: "2.0", prodid: { value: "-//Example//EN" } })
 * ```
 *
 * @since 0.1.0
 */
export const encodeSync = (calendar: Model.VCalendar): string =>
  Result.match(encodeResult(calendar), {
    onFailure: (error) => {
      throw error;
    },
    onSuccess: (text) => text,
  });
