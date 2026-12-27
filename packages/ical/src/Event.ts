/**
 * Pipeable constructors and setters for iCalendar `VEVENT` components, as an
 * Effect Schema class.
 *
 * Start from `Event.make(dtstart)` and pipe setters (`Event.withSummary`,
 * `Event.withLocation`, …); each returns a new event (an instance of the class,
 * so properties it does not declare are not carried over) and leaves its
 * input untouched. `Event.encode` renders the event's content lines.
 *
 * @module
 * @since 0.1.0
 */

// The barrel re-exports this module only as a namespace (`export * as Event`),
// so its setter and `encode` names never collide with a sibling module's.
// fallow-ignore-file duplicate-export
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type EncodeError, eventLines, formatLines } from "./internal/components.ts";
import { actionFields } from "./internal/schemaFields.ts";

/**
 * A `VEVENT` component: a scheduled event, as an Effect Schema class.
 *
 * @since 0.1.0
 */
export class Event extends Schema.Class<Event, { readonly brand: unique symbol }>("Event")({
  ...actionFields,
  component: Schema.Literal("VEVENT"),
  dtstart: Schema.String,
  dtend: Schema.optional(Schema.String),
  status: Schema.optional(Schema.Literals(["TENTATIVE", "CONFIRMED", "CANCELLED"])),
  transp: Schema.optional(Schema.Literals(["OPAQUE", "TRANSPARENT"])),
}) {}

/**
 * Create an event starting at `dtstart` (an RFC 5545 DATE or DATE-TIME string).
 *
 * @since 0.1.0
 */
export const make = (dtstart: string): Event => {
  return new Event({
    component: "VEVENT",
    dtstart,
  });
};

/**
 * Return a copy of the event with its unique identifier (`UID`) set.
 *
 * @since 0.1.0
 */
export const withUid =
  (uid: string) =>
  (event: Event): Event =>
    new Event({
      ...event,
      uid,
    });

/**
 * Return a copy of the event with its end (`DTEND`) set.
 *
 * @since 0.1.0
 */
export const withDtend =
  (dtend: string) =>
  (event: Event): Event =>
    new Event({
      ...event,
      dtend,
    });

/**
 * Return a copy of the event with its duration (`DURATION`, e.g. `PT1H`) set.
 *
 * @since 0.1.0
 */
export const withDuration =
  (duration: string) =>
  (event: Event): Event =>
    new Event({
      ...event,
      duration,
    });

/**
 * Return a copy of the event with its summary (`SUMMARY`) set.
 *
 * @since 0.1.0
 */
export const withSummary =
  (summary: string) =>
  (event: Event): Event =>
    new Event({
      ...event,
      summary,
    });

/**
 * Return a copy of the event with its description (`DESCRIPTION`) set.
 *
 * @since 0.1.0
 */
export const withDescription =
  (description: string) =>
  (event: Event): Event =>
    new Event({
      ...event,
      description,
    });

/**
 * Return a copy of the event with its location (`LOCATION`) set.
 *
 * @since 0.1.0
 */
export const withLocation =
  (location: string) =>
  (event: Event): Event =>
    new Event({
      ...event,
      location,
    });

/**
 * Return a copy of the event with its organizer (`ORGANIZER`, e.g. a `mailto:` URI) set.
 *
 * @since 0.1.0
 */
export const withOrganizer =
  (organizer: string) =>
  (event: Event): Event =>
    new Event({
      ...event,
      organizer,
    });

/**
 * Return a copy of the event with one more attendee (`ATTENDEE`) appended.
 *
 * @since 0.1.0
 */
export const withAttendee =
  (attendee: string) =>
  (event: Event): Event =>
    new Event({
      ...event,
      attendee: [...(event.attendee || []), attendee],
    });

/**
 * Return a copy of the event with its categories (`CATEGORIES`) replaced.
 *
 * @since 0.1.0
 */
export const withCategories =
  (categories: string[]) =>
  (event: Event): Event =>
    new Event({
      ...event,
      categories,
    });

/**
 * Return a copy of the event with its status (`STATUS`) set.
 *
 * @since 0.1.0
 */
export const withStatus =
  (status: "TENTATIVE" | "CONFIRMED" | "CANCELLED") =>
  (event: Event): Event =>
    new Event({
      ...event,
      status,
    });

/**
 * Return a copy of the event with its recurrence rule (`RRULE`, e.g. `FREQ=WEEKLY`) set.
 *
 * @since 0.1.0
 */
export const withRrule =
  (rrule: string) =>
  (event: Event): Event =>
    new Event({
      ...event,
      rrule,
    });

/**
 * Return a copy of the event with its URL (`URL`) set.
 *
 * @since 0.1.0
 */
export const withUrl =
  (url: string) =>
  (event: Event): Event =>
    new Event({
      ...event,
      url,
    });

/**
 * Return a copy of the event with its priority (`PRIORITY`: 0 undefined, 1 highest, 9 lowest) set.
 *
 * @since 0.1.0
 */
export const withPriority =
  (priority: number) =>
  (event: Event): Event =>
    new Event({
      ...event,
      priority,
    });

/**
 * Return a copy of the event with its access classification (`CLASS`) set.
 *
 * @since 0.1.0
 */
export const withClassification =
  (classification: "PUBLIC" | "PRIVATE" | "CONFIDENTIAL") =>
  (event: Event): Event =>
    new Event({
      ...event,
      class: classification,
    });

/**
 * Return a copy of the event with its time stamp (`DTSTAMP`) set.
 *
 * @since 0.16.0
 */
export const withDtstamp =
  (dtstamp: string) =>
  (event: Event): Event =>
    new Event({ ...event, dtstamp });

/**
 * Return a copy of the event with its time transparency (`TRANSP`) set: whether it takes up time on a calendar.
 *
 * @since 0.16.0
 */
export const withTransparency =
  (transp: "OPAQUE" | "TRANSPARENT") =>
  (event: Event): Event =>
    new Event({ ...event, transp });

/**
 * Return a copy of the event with its recurrence dates (`RDATE`) replaced.
 *
 * @since 0.16.0
 */
export const withRdate =
  (rdate: ReadonlyArray<string>) =>
  (event: Event): Event =>
    new Event({ ...event, rdate });

/**
 * Return a copy of the event with its exception dates (`EXDATE`) replaced.
 *
 * @since 0.16.0
 */
export const withExdate =
  (exdate: ReadonlyArray<string>) =>
  (event: Event): Event =>
    new Event({ ...event, exdate });

/**
 * Return a copy of the event with its geographic position (`GEO`) set, in degrees.
 *
 * @since 0.16.0
 */
export const withGeo =
  (lat: number, lon: number) =>
  (event: Event): Event =>
    new Event({ ...event, geo: { lat, lon } });

/**
 * Return a copy of the event with the resources it needs (`RESOURCES`) replaced.
 *
 * @since 0.16.0
 */
export const withResources =
  (resources: ReadonlyArray<string>) =>
  (event: Event): Event =>
    new Event({ ...event, resources });

/**
 * Return a copy of the event with its revision number (`SEQUENCE`) set.
 *
 * @since 0.16.0
 */
export const withSequence =
  (sequence: number) =>
  (event: Event): Event =>
    new Event({ ...event, sequence });

/**
 * Return a copy of the event with its creation time (`CREATED`) set.
 *
 * @since 0.16.0
 */
export const withCreated =
  (created: string) =>
  (event: Event): Event =>
    new Event({ ...event, created });

/**
 * Return a copy of the event with the time of its last change (`LAST-MODIFIED`) set.
 *
 * @since 0.16.0
 */
export const withLastModified =
  (lastmod: string) =>
  (event: Event): Event =>
    new Event({ ...event, lastmod });

/**
 * Return a copy of the event with the occurrence it replaces (`RECURRENCE-ID`) set, as that occurrence's
 * original start.
 *
 * @since 0.16.0
 */
export const withRecurrenceId =
  (recurid: string) =>
  (event: Event): Event =>
    new Event({ ...event, recurid });

/**
 * Return a copy of the event with one more related component (`RELATED-TO`, its `UID`) appended.
 *
 * @since 0.16.0
 */
export const withRelatedTo =
  (uid: string) =>
  (event: Event): Event =>
    new Event({ ...event, related: [...(event.related ?? []), uid] });

/**
 * Return a copy of the event with one more attachment (`ATTACH`, a URI) appended.
 *
 * @since 0.16.0
 */
export const withAttachment =
  (attachment: string) =>
  (event: Event): Event =>
    new Event({ ...event, attach: [...(event.attach ?? []), attachment] });

/**
 * Return a copy of the event with one more comment (`COMMENT`) appended.
 *
 * @since 0.16.0
 */
export const withComment =
  (comment: string) =>
  (event: Event): Event =>
    new Event({ ...event, comment: [...(event.comment ?? []), comment] });

/**
 * Return a copy of the event with one more contact (`CONTACT`) appended.
 *
 * @since 0.16.0
 */
export const withContact =
  (contact: string) =>
  (event: Event): Event =>
    new Event({ ...event, contact: [...(event.contact ?? []), contact] });

/**
 * Return a copy of the event with one more request status (`REQUEST-STATUS`, e.g. `2.0;Success`) appended.
 *
 * @since 0.16.0
 */
export const withRequestStatus =
  (rstatus: string) =>
  (event: Event): Event =>
    new Event({ ...event, rstatus: [...(event.rstatus ?? []), rstatus] });

/**
 * Return a copy of the event with one more conference to join (`CONFERENCE`, a URI) appended.
 *
 * @since 0.16.0
 */
export const withConference =
  (uri: string) =>
  (event: Event): Event =>
    new Event({ ...event, conference: [...(event.conference ?? []), uri] });

/**
 * Return a copy of the event with its colour (`COLOR`, a CSS3 colour name) set.
 *
 * @since 0.16.0
 */
export const withColor =
  (color: string) =>
  (event: Event): Event =>
    new Event({ ...event, color });

/**
 * Return a copy of the event with one more image (`IMAGE`, a URI) appended.
 *
 * @since 0.16.0
 */
export const withImage =
  (uri: string) =>
  (event: Event): Event =>
    new Event({ ...event, image: [...(event.image ?? []), uri] });

/**
 * Render an event as its iCalendar content lines, from `BEGIN:VEVENT` to
 * `END:VEVENT`.
 *
 * Written as the `encode` function at the package root writes it: TEXT values
 * are escaped and a line longer than 75 octets is folded (its element then
 * holds the `CRLF`s and spaces of the fold). It fails with an `EncodeError` when
 * a value that is not TEXT contains a line break, since that would add content
 * lines of its own. Empty optional strings are omitted; `priority`
 * is written whenever it is set, including `0`.
 *
 * @since 0.1.0
 */
export const encode = (event: Event): Effect.Effect<Array<string>, EncodeError> =>
  Effect.suspend(() => Effect.fromResult(formatLines(eventLines(event))));
