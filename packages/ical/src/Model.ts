/**
 * The plain iCalendar (RFC 5545) object model the parser produces and the
 * encoder consumes: one interface per component, each with a `component`
 * discriminant. Date, time, duration and recurrence values are RFC 5545
 * strings, kept verbatim.
 *
 * @module
 * @since 0.1.0
 */

import type * as ContentLine from "./ContentLine.ts";

/**
 * The parameters of a component's typed fields, keyed by field name (`dtstart`,
 * `attendee`, …), as the parser read them and the encoder writes them back.
 *
 * Each field holds one parameter list per content line its value came from:
 * a single-valued field has one (the first line with a value; repeats are in `extra`); `attendee`,
 * `comment` and the other lists have one per value, in order; `categories` and
 * `resources` have one per line (the encoder writes one line, with the first list). The
 * parser sets a field only when one of its lines carried parameters, and sets
 * `parameters` only when some field did.
 *
 * @example
 * ```ts
 * import { Parser } from "@thomasfosterau/effect-ical"
 * import * as Result from "effect/Result"
 *
 * const text = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\nBEGIN:VEVENT\r\nDTSTART;TZID=Europe/Paris:20240115T100000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
 * const result = Parser.parseResult(text)
 * if (Result.isSuccess(result)) {
 *   result.success.events?.[0]?.parameters?.["dtstart"]?.[0] // [{ name: "TZID", values: ["Europe/Paris"] }]
 * }
 * ```
 *
 * @since 0.1.0
 */
export interface FieldParameters {
  readonly [field: string]: ReadonlyArray<ReadonlyArray<ContentLine.Parameter>>;
}

/**
 * A component kept verbatim: one whose type the model does not hold where it
 * appears (`VAVAILABILITY`, `VLOCATION`, an `X-` component, a `VALARM` inside
 * a `VJOURNAL`, …), with its property lines as read and its own
 * sub-components, in order.
 *
 * @since 0.1.0
 */
export interface UnknownComponent {
  /** The component type its `BEGIN` line names, upper-cased */
  readonly component: string;
  /** Its property lines, in order, with raw (still escaped) values */
  readonly properties: ReadonlyArray<ContentLine.ContentLine>;
  /** Its sub-components, in order */
  readonly components?: ReadonlyArray<UnknownComponent>;
}

/**
 * What every component keeps beyond its typed fields, so that encoding a
 * parsed calendar loses nothing the model can hold.
 *
 * @since 0.1.0
 */
export interface Preserved {
  /** Parameters of the typed fields (`DTSTART;TZID=…`, `ATTENDEE;CN=…`). */
  parameters?: FieldParameters;
  /**
   * The property lines no field holds: the properties the component does not
   * type (`X-` and other IANA properties), the repeats of one it holds once,
   * and a `GEO` or `FREEBUSY` whose value is malformed. They are in order and
   * as read: raw (still escaped) values, parameters included. The
   * encoder writes them after the typed fields.
   */
  extra?: ReadonlyArray<ContentLine.ContentLine>;
  /** Sub-components of a type the model does not hold here, verbatim, in order. */
  components?: ReadonlyArray<UnknownComponent>;
}

/**
 * One of the values that RFC 5545 names, or any other text: a file may have an
 * `X-` name, or a value written in lower case, and the parser keeps it.
 *
 * @since 0.16.0
 */
export type Known<Value extends string> = Value | (string & Record<never, never>);

/**
 * Properties every scheduling component (event, to-do, journal, free/busy) may carry.
 *
 * @since 0.1.0
 */
export interface BaseProperties extends Preserved {
  /** Unique identifier for the component */
  uid?: string;
  /** Date-time stamp indicating when the component was created */
  dtstamp?: string;
}

/**
 * Properties an event, a to-do and a journal entry may all carry. A list whose
 * values have parameters (the `RELTYPE` of a `RELATED-TO`, the `FMTTYPE` of an
 * `ATTACH`) has one parameter list per value in `parameters`.
 *
 * @since 0.16.0
 */
export interface SchedulingProperties extends BaseProperties {
  /** Date-time when the component begins */
  dtstart?: string;
  /** Short summary or subject */
  summary?: string;
  /** Complete description */
  description?: string;
  /** Organizer */
  organizer?: string;
  /** List of attendees */
  attendee?: string[];
  /** Categories */
  categories?: string[];
  /** Classification */
  class?: Known<"PUBLIC" | "PRIVATE" | "CONFIDENTIAL">;
  /** Associated URL */
  url?: string;
  /** Recurrence rule */
  rrule?: string;
  /** Recurrence date-times, one string per `RDATE` line */
  rdate?: string[];
  /** Exception date-times, one string per `EXDATE` line */
  exdate?: string[];
  /** Revision number (`SEQUENCE`), which starts at 0 */
  sequence?: number;
  /** Date-time when it was created */
  created?: string;
  /** Date-time when it was last changed (`LAST-MODIFIED`) */
  lastmod?: string;
  /**
   * Which occurrence of a recurring component this one replaces
   * (`RECURRENCE-ID`): that occurrence's original start
   */
  recurid?: string;
  /** Identifiers of related components (`RELATED-TO`) */
  related?: string[];
  /** Attachments: URIs, or binary data as base64 */
  attach?: string[];
  /** Comments */
  comment?: string[];
  /** Contact information */
  contact?: string[];
  /** Results of a scheduling request (`REQUEST-STATUS`), as written: `2.0;Success` */
  rstatus?: string[];
  /** Colour, as a CSS3 colour name (RFC 7986) */
  color?: string;
  /** Images: URIs, or binary data as base64 (RFC 7986) */
  image?: string[];
}

/**
 * A geographic position (`GEO`).
 *
 * @since 0.16.0
 */
export interface Geo {
  /** Latitude in degrees, positive north of the equator */
  lat: number;
  /** Longitude in degrees, positive east of Greenwich */
  lon: number;
}

/**
 * Properties an event and a to-do may both carry.
 *
 * @since 0.16.0
 */
export interface ActionProperties extends SchedulingProperties {
  /** Duration (alternative to an end or due date) */
  duration?: string;
  /** Physical location */
  location?: string;
  /** Geographic position */
  geo?: Geo;
  /** Priority (0 = undefined, 1 = highest, 9 = lowest) */
  priority?: number;
  /** Equipment or resources it needs */
  resources?: string[];
  /** URIs of conferences to join (RFC 7986) */
  conference?: string[];
  /** Alarm components */
  alarms?: VAlarm[];
}

/**
 * A `VEVENT` component: a scheduled event.
 *
 * @since 0.1.0
 */
export interface VEvent extends ActionProperties {
  /** Component type identifier */
  readonly component: "VEVENT";
  /** Date-time when the event ends */
  dtend?: string;
  /** Status of the event */
  status?: Known<"TENTATIVE" | "CONFIRMED" | "CANCELLED">;
  /** Whether the event takes up time on a calendar (default: OPAQUE) */
  transp?: Known<"OPAQUE" | "TRANSPARENT">;
}

/**
 * A `VTODO` component: an action item.
 *
 * @since 0.1.0
 */
export interface VTodo extends ActionProperties {
  /** Component type identifier */
  readonly component: "VTODO";
  /** Date-time when the to-do is due */
  due?: string;
  /** Status of the to-do */
  status?: Known<"NEEDS-ACTION" | "COMPLETED" | "IN-PROCESS" | "CANCELLED">;
  /** Percent complete (0-100) */
  percent?: number;
  /** Date-time when completed */
  completed?: string;
}

/**
 * A `VJOURNAL` component: a journal entry.
 *
 * @since 0.1.0
 */
export interface VJournal extends SchedulingProperties {
  /** Component type identifier */
  readonly component: "VJOURNAL";
  /** Status of the journal */
  status?: Known<"DRAFT" | "FINAL" | "CANCELLED">;
}

/**
 * The periods of one `FREEBUSY` line, and their type (`FBTYPE`; default: BUSY).
 *
 * @since 0.16.0
 */
export interface FreeBusyPeriods {
  type?: "FREE" | "BUSY" | "BUSY-UNAVAILABLE" | "BUSY-TENTATIVE";
  /** Each from a date-time to a date-time or, in `end`, for a duration (`PT1H`) */
  periods: Array<{ start: string; end: string }>;
}

/**
 * A `VFREEBUSY` component: free or busy time information.
 *
 * @since 0.1.0
 */
export interface VFreeBusy extends BaseProperties {
  /** Component type identifier */
  readonly component: "VFREEBUSY";
  /** Date-time when the free/busy time begins */
  dtstart?: string;
  /** Date-time when the free/busy time ends */
  dtend?: string;
  /** Organizer of the free/busy time */
  organizer?: string;
  /** URL for the free/busy time */
  url?: string;
  /** Attendees */
  attendee?: string[];
  /** Free/busy time periods */
  freebusy?: FreeBusyPeriods[];
  /** Contact information */
  contact?: string;
  /** Comments */
  comment?: string[];
  /** Results of a scheduling request (`REQUEST-STATUS`), as written */
  rstatus?: string[];
}

/**
 * A `STANDARD` or `DAYLIGHT` observance inside a {@link VTimezone}.
 *
 * @since 0.1.0
 */
export interface Observance extends Preserved {
  /** Date-time when the observance begins */
  dtstart?: string;
  /** UTC offset in use before the onset */
  tzoffsetfrom?: string;
  /** UTC offset in use from the onset */
  tzoffsetto?: string;
  /** Recurrence rule for the onset */
  rrule?: string;
  /** Customary name of the observance (e.g. `BST`) */
  tzname?: string;
  /** Further onsets, one string per `RDATE` line */
  rdate?: string[];
  /** Comments */
  comment?: string[];
}

/**
 * A `VTIMEZONE` component: a time zone definition, with its standard and daylight observances.
 *
 * @since 0.1.0
 */
export interface VTimezone extends Preserved {
  /** Component type identifier */
  readonly component: "VTIMEZONE";
  /** Timezone identifier */
  tzid?: string;
  /** Last modified date */
  lastmod?: string;
  /** Timezone URL */
  tzurl?: string;
  /** Standard time components */
  standard?: Observance[];
  /** Daylight saving time components */
  daylight?: Observance[];
}

/**
 * A `VALARM` component: a reminder attached to an event or to-do.
 *
 * @since 0.1.0
 */
export interface VAlarm extends Preserved {
  /** Component type identifier */
  readonly component: "VALARM";
  /** Action to perform when alarm triggers */
  action?: Known<"AUDIO" | "DISPLAY" | "EMAIL">;
  /** Trigger time relative to event or absolute */
  trigger?: string;
  /** Duration for alarm repetition */
  duration?: string;
  /** Number of times to repeat alarm */
  repeat?: number;
  /** Description for display/email alarms */
  description?: string;
  /** Summary for email alarms */
  summary?: string;
  /** Attendees for email alarms */
  attendee?: string[];
  /** Attachment for audio alarms */
  attach?: string;
  /** Unique identifier for the alarm (RFC 9074) */
  uid?: string;
  /** Date-time when the alarm was last acknowledged (RFC 9074) */
  acknowledged?: string;
  /** Identifiers of related alarms (`RELATED-TO`, RFC 9074) */
  related?: string[];
}

/**
 * Any component a `VCALENDAR` can hold directly.
 *
 * @since 0.1.0
 */
export type Component = VEvent | VTodo | VJournal | VFreeBusy | VTimezone;

/**
 * A `VCALENDAR` object: the top-level iCalendar container.
 *
 * @since 0.1.0
 */
export interface VCalendar extends Preserved {
  /** Component type identifier */
  readonly component: "VCALENDAR";
  /** Product identifier */
  prodid: string;
  /** iCalendar version (must be "2.0" for RFC 5545) */
  version: "2.0";
  /** Calendar scale (default: GREGORIAN) */
  calscale?: "GREGORIAN";
  /** Method (used with iTIP) */
  method?: string;
  /** Calendar name */
  name?: string;
  /** Calendar description */
  description?: string;
  /** Unique identifier for the calendar (RFC 7986) */
  uid?: string;
  /** Where to view the calendar (RFC 7986) */
  url?: string;
  /** Date-time when the calendar was last changed (`LAST-MODIFIED`, RFC 7986) */
  lastmod?: string;
  /** Categories (RFC 7986) */
  categories?: string[];
  /** How often to fetch the calendar again (`REFRESH-INTERVAL`, RFC 7986), a duration */
  refresh?: string;
  /** Where to fetch the calendar from (RFC 7986), a URI */
  source?: string;
  /** Colour, as a CSS3 colour name (RFC 7986) */
  color?: string;
  /** Images: URIs, or binary data as base64 (RFC 7986) */
  image?: string[];
  /** Timezone components */
  timezones?: VTimezone[];
  /** Event components */
  events?: VEvent[];
  /** Todo components */
  todos?: VTodo[];
  /** Journal components */
  journals?: VJournal[];
  /** Free/busy components */
  freebusys?: VFreeBusy[];
}
