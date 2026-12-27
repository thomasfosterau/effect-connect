/**
 * iCalendar (RFC 5545) encoding and decoding for Effect: the plain object
 * model with its parser and encoder, the fluent builders, the pipeable
 * `Calendar`, `Event` and `Todo` modules, `ContentLine`, the line syntax
 * iCalendar shares with vCard, `VCard`, `Value`, the typed dates, durations
 * and recurrence rules, `Recurrence`, when events happen, `TimeZone`,
 * what a `TZID` means, `FreeBusy`, when someone is busy, `Itip`, invitations
 * and their answers, `JCal` and `JCard`, both formats as JSON, and
 * `Conformance`, the opt-in checks (all but the first two exported as
 * namespaces).
 *
 * @module
 * @since 0.1.0
 */

/** @since 0.1.0 */
export * as Calendar from "./Calendar.ts";
/** @since 0.16.0 */
export * as Conformance from "./Conformance.ts";
/** @since 0.1.0 */
export * as ContentLine from "./ContentLine.ts";
/** @since 0.1.0 */
export * as Event from "./Event.ts";
/** @since 0.16.0 */
export * as FreeBusy from "./FreeBusy.ts";
/** @since 0.16.0 */
export * as Itip from "./Itip.ts";
/** @since 0.16.0 */
export * as JCal from "./JCal.ts";
/** @since 0.16.0 */
export * as JCard from "./JCard.ts";
/** @since 0.16.0 */
export * as Recurrence from "./Recurrence.ts";
/** @since 0.16.0 */
export * as TimeZone from "./TimeZone.ts";
/** @since 0.1.0 */
export * as Todo from "./Todo.ts";
/** @since 0.16.0 */
export * as Value from "./Value.ts";
/** @since 0.1.0 */
export * as VCard from "./VCard.ts";

// The plain object model, its parser and encoder, and the fluent builders.
export {
  /**
   * Parse an iCalendar string into a {@link Types.VCalendar}, failing with a
   * {@link ParseError}. The parse runs when the Effect runs.
   *
   * @since 0.1.0
   */
  parse,
  /**
   * The parser's failure: the input is not a well-formed `VCALENDAR` (no
   * calendar, an unclosed calendar, a line without a `:`, components nested
   * more than 100 levels deep, or a missing or wrong `VERSION` / `PRODID`).
   * `message` says which, for people, and `reason` for code.
   *
   * @since 0.1.0
   */
  ParseError,
  /**
   * Parse an iCalendar string into a {@link Types.VCalendar}, synchronously.
   *
   * @since 0.1.0
   */
  parseResult,
} from "./parser.ts";
/** @since 0.1.0 */
export * from "./stream.ts";
/** @since 0.1.0 */
export * from "./encoder.ts";
/** @since 0.1.0 */
export * from "./types.ts";
/** @since 0.1.0 */
export * from "./builder.ts";
