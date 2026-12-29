/**
 * Pipeable constructors and setters for iCalendar `VTODO` components, as an
 * Effect Schema class.
 *
 * Start from `Todo.make()` and pipe setters (`Todo.withSummary`,
 * `Todo.withDue`, …); each returns a new to-do (an instance of the class,
 * so properties it does not declare are not carried over) and leaves its
 * input untouched. `Todo.encode` renders the to-do's content lines.
 *
 * @module
 * @since 0.1.0
 */

// The barrel re-exports this module only as a namespace (`export * as Todo`),
// so its setter and `encode` names never collide with a sibling module's.
// fallow-ignore-file duplicate-export
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type EncodeError, todoLines, formatLines } from "./internal/components.ts";
import { actionFields } from "./internal/schemaFields.ts";

/**
 * A `VTODO` component: an action item, as an Effect Schema class.
 *
 * @since 0.1.0
 */
export class Todo extends Schema.Class<Todo, { readonly brand: unique symbol }>("Todo")({
  ...actionFields,
  component: Schema.Literal("VTODO"),
  due: Schema.optional(Schema.String),
  status: Schema.optional(
    Schema.Literals(["NEEDS-ACTION", "COMPLETED", "IN-PROCESS", "CANCELLED"]),
  ),
  percent: Schema.optional(Schema.Finite),
  completed: Schema.optional(Schema.String),
}) {}

/**
 * Create an empty to-do.
 *
 * @since 0.1.0
 */
export const make = (): Todo => {
  return new Todo({
    component: "VTODO",
  });
};

/**
 * Return a copy of the to-do with its unique identifier (`UID`) set.
 *
 * @since 0.1.0
 */
export const withUid =
  (uid: string) =>
  (todo: Todo): Todo =>
    new Todo({
      ...todo,
      uid,
    });

/**
 * Return a copy of the to-do with its start (`DTSTART`) set.
 *
 * @since 0.1.0
 */
export const withDtstart =
  (dtstart: string) =>
  (todo: Todo): Todo =>
    new Todo({
      ...todo,
      dtstart,
    });

/**
 * Return a copy of the to-do with its due date (`DUE`) set.
 *
 * @since 0.1.0
 */
export const withDue =
  (due: string) =>
  (todo: Todo): Todo =>
    new Todo({
      ...todo,
      due,
    });

/**
 * Return a copy of the to-do with its summary (`SUMMARY`) set.
 *
 * @since 0.1.0
 */
export const withSummary =
  (summary: string) =>
  (todo: Todo): Todo =>
    new Todo({
      ...todo,
      summary,
    });

/**
 * Return a copy of the to-do with its description (`DESCRIPTION`) set.
 *
 * @since 0.1.0
 */
export const withDescription =
  (description: string) =>
  (todo: Todo): Todo =>
    new Todo({
      ...todo,
      description,
    });

/**
 * Return a copy of the to-do with its location (`LOCATION`) set.
 *
 * @since 0.1.0
 */
export const withLocation =
  (location: string) =>
  (todo: Todo): Todo =>
    new Todo({
      ...todo,
      location,
    });

/**
 * Return a copy of the to-do with its status (`STATUS`) set.
 *
 * @since 0.1.0
 */
export const withStatus =
  (status: "NEEDS-ACTION" | "COMPLETED" | "IN-PROCESS" | "CANCELLED") =>
  (todo: Todo): Todo =>
    new Todo({
      ...todo,
      status,
    });

/**
 * Return a copy of the to-do with its completion (`PERCENT-COMPLETE`) set, clamped to 0–100.
 *
 * @since 0.1.0
 */
export const withPercent =
  (percent: number) =>
  (todo: Todo): Todo =>
    new Todo({
      ...todo,
      percent: Math.max(0, Math.min(100, percent)),
    });

/**
 * Return a copy of the to-do with its completion time (`COMPLETED`) set.
 *
 * @since 0.1.0
 */
export const withCompleted =
  (completed: string) =>
  (todo: Todo): Todo =>
    new Todo({
      ...todo,
      completed,
    });

/**
 * Return a copy of the to-do with its priority (`PRIORITY`: 0 undefined, 1 highest, 9 lowest) set.
 *
 * @since 0.1.0
 */
export const withPriority =
  (priority: number) =>
  (todo: Todo): Todo =>
    new Todo({
      ...todo,
      priority,
    });

/**
 * Return a copy of the to-do with its recurrence rule (`RRULE`) set.
 *
 * @since 0.1.0
 */
export const withRrule =
  (rrule: string) =>
  (todo: Todo): Todo =>
    new Todo({
      ...todo,
      rrule,
    });

/**
 * Return a copy of the to-do with its time stamp (`DTSTAMP`) set.
 *
 * @since 0.16.0
 */
export const withDtstamp =
  (dtstamp: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, dtstamp });

/**
 * Return a copy of the to-do with its duration (`DURATION`, e.g. `P1D`) set.
 *
 * @since 0.16.0
 */
export const withDuration =
  (duration: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, duration });

/**
 * Return a copy of the to-do with its organizer (`ORGANIZER`, e.g. a `mailto:` URI) set.
 *
 * @since 0.16.0
 */
export const withOrganizer =
  (organizer: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, organizer });

/**
 * Return a copy of the to-do with one more attendee (`ATTENDEE`) appended.
 *
 * @since 0.16.0
 */
export const withAttendee =
  (attendee: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, attendee: [...(todo.attendee ?? []), attendee] });

/**
 * Return a copy of the to-do with its categories (`CATEGORIES`) replaced.
 *
 * @since 0.16.0
 */
export const withCategories =
  (categories: ReadonlyArray<string>) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, categories });

/**
 * Return a copy of the to-do with its URL (`URL`) set.
 *
 * @since 0.16.0
 */
export const withUrl =
  (url: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, url });

/**
 * Return a copy of the to-do with its access classification (`CLASS`) set.
 *
 * @since 0.16.0
 */
export const withClassification =
  (classification: "PUBLIC" | "PRIVATE" | "CONFIDENTIAL") =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, class: classification });

/**
 * Return a copy of the to-do with its recurrence dates (`RDATE`) replaced.
 *
 * @since 0.16.0
 */
export const withRdate =
  (rdate: ReadonlyArray<string>) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, rdate });

/**
 * Return a copy of the to-do with its exception dates (`EXDATE`) replaced.
 *
 * @since 0.16.0
 */
export const withExdate =
  (exdate: ReadonlyArray<string>) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, exdate });

/**
 * Return a copy of the to-do with its geographic position (`GEO`) set, in degrees.
 *
 * @since 0.16.0
 */
export const withGeo =
  (lat: number, lon: number) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, geo: { lat, lon } });

/**
 * Return a copy of the to-do with the resources it needs (`RESOURCES`) replaced.
 *
 * @since 0.16.0
 */
export const withResources =
  (resources: ReadonlyArray<string>) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, resources });

/**
 * Return a copy of the to-do with its revision number (`SEQUENCE`) set.
 *
 * @since 0.16.0
 */
export const withSequence =
  (sequence: number) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, sequence });

/**
 * Return a copy of the to-do with its creation time (`CREATED`) set.
 *
 * @since 0.16.0
 */
export const withCreated =
  (created: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, created });

/**
 * Return a copy of the to-do with the time of its last change (`LAST-MODIFIED`) set.
 *
 * @since 0.16.0
 */
export const withLastModified =
  (lastmod: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, lastmod });

/**
 * Return a copy of the to-do with the occurrence it replaces (`RECURRENCE-ID`) set, as that occurrence's
 * original start.
 *
 * @since 0.16.0
 */
export const withRecurrenceId =
  (recurid: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, recurid });

/**
 * Return a copy of the to-do with one more related component (`RELATED-TO`, its `UID`) appended.
 *
 * @since 0.16.0
 */
export const withRelatedTo =
  (uid: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, related: [...(todo.related ?? []), uid] });

/**
 * Return a copy of the to-do with one more attachment (`ATTACH`, a URI) appended.
 *
 * @since 0.16.0
 */
export const withAttachment =
  (attachment: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, attach: [...(todo.attach ?? []), attachment] });

/**
 * Return a copy of the to-do with one more comment (`COMMENT`) appended.
 *
 * @since 0.16.0
 */
export const withComment =
  (comment: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, comment: [...(todo.comment ?? []), comment] });

/**
 * Return a copy of the to-do with one more contact (`CONTACT`) appended.
 *
 * @since 0.16.0
 */
export const withContact =
  (contact: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, contact: [...(todo.contact ?? []), contact] });

/**
 * Return a copy of the to-do with one more request status (`REQUEST-STATUS`, e.g. `2.0;Success`) appended.
 *
 * @since 0.16.0
 */
export const withRequestStatus =
  (rstatus: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, rstatus: [...(todo.rstatus ?? []), rstatus] });

/**
 * Return a copy of the to-do with one more conference to join (`CONFERENCE`, a URI) appended.
 *
 * @since 0.16.0
 */
export const withConference =
  (uri: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, conference: [...(todo.conference ?? []), uri] });

/**
 * Return a copy of the to-do with its colour (`COLOR`, a CSS3 colour name) set.
 *
 * @since 0.16.0
 */
export const withColor =
  (color: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, color });

/**
 * Return a copy of the to-do with one more image (`IMAGE`, a URI) appended.
 *
 * @since 0.16.0
 */
export const withImage =
  (uri: string) =>
  (todo: Todo): Todo =>
    new Todo({ ...todo, image: [...(todo.image ?? []), uri] });

/**
 * Render a to-do as its iCalendar content lines, from `BEGIN:VTODO` to
 * `END:VTODO`.
 *
 * Written as the `encode` function at the package root writes it: TEXT values
 * are escaped and a line longer than 75 octets is folded (its element then
 * holds the `CRLF`s and spaces of the fold). It fails with an `EncodeError` when
 * a value that is not TEXT contains a line break, since that would add content
 * lines of its own. Empty optional strings are omitted; `percent` and
 * `priority` are written whenever they are set, including `0`.
 *
 * @since 0.1.0
 */
export const encode = (todo: Todo): Effect.Effect<Array<string>, EncodeError> =>
  Effect.suspend(() => Effect.fromResult(formatLines(todoLines(todo))));
