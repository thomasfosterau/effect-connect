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
 */

export * as Calendar from "./Calendar.js";
export * as Conformance from "./Conformance.js";
export * as ContentLine from "./ContentLine.js";
export * as Event from "./Event.js";
export * as FreeBusy from "./FreeBusy.js";
export * as Itip from "./Itip.js";
export * as JCal from "./JCal.js";
export * as JCard from "./JCard.js";
export * as Recurrence from "./Recurrence.js";
export * as TimeZone from "./TimeZone.js";
export * as Todo from "./Todo.js";
export * as Value from "./Value.js";
export * as VCard from "./VCard.js";

// The plain object model, its parser and encoder, and the fluent builders.
export { parse, ParseError, parseResult } from "./parser.js";
export * from "./stream.js";
export * from "./encoder.js";
export * from "./types.js";
export * from "./builder.js";
