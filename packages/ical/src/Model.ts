/**
 * The plain iCalendar (RFC 5545) object model the parser produces and the
 * encoder consumes: one interface per component, each with a `component`
 * discriminant, and each property a {@link Property} with its value and its
 * parameters. Date, time, duration and recurrence values are RFC 5545 strings,
 * kept verbatim.
 *
 * @module
 * @since 0.1.0
 */

import type * as ContentLine from "./ContentLine.ts";

/**
 * A property of a component: its value, and the parameters of its line
 * (`TZID`, `CN`, `LANGUAGE`, …) as written. `parameters` is missing when the
 * line has none.
 *
 * @example
 * ```ts
 * import type { Model } from "@thomasfosterau/effect-ical"
 *
 * const event: Model.VEvent = {
 *   component: "VEVENT",
 *   summary: { value: "Team standup" },
 *   dtstart: {
 *     value: "20240115T100000",
 *     parameters: [{ name: "TZID", values: ["Europe/Paris"] }],
 *   },
 * }
 * ```
 *
 * @since 0.18.0
 */
export interface Property<A = string> {
  readonly value: A;
  readonly parameters?: ReadonlyArray<ContentLine.Parameter>;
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
  uid?: Property;
  /** Date-time stamp indicating when the component was created */
  dtstamp?: Property;
}

/**
 * Properties an event, a to-do and a journal entry may all carry. A property
 * that may repeat is a list, with one item for each line.
 *
 * @since 0.16.0
 */
export interface SchedulingProperties extends BaseProperties {
  /** Date-time when the component begins */
  dtstart?: Property;
  /** Short summary or subject */
  summary?: Property;
  /** Complete description */
  description?: Property;
  /** Organizer */
  organizer?: Property;
  /** List of attendees */
  attendee?: Property[];
  /** Categories: a list for each `CATEGORIES` line */
  categories?: Property<ReadonlyArray<string>>[];
  /** Classification */
  class?: Property<Known<"PUBLIC" | "PRIVATE" | "CONFIDENTIAL">>;
  /** Associated URL */
  url?: Property;
  /** Recurrence rule */
  rrule?: Property;
  /** Recurrence date-times, one item per `RDATE` line */
  rdate?: Property[];
  /** Exception date-times, one item per `EXDATE` line */
  exdate?: Property[];
  /** Revision number (`SEQUENCE`), which starts at 0 */
  sequence?: Property<number>;
  /** Date-time when it was created */
  created?: Property;
  /** Date-time when it was last changed (`LAST-MODIFIED`) */
  lastmod?: Property;
  /**
   * Which occurrence of a recurring component this one replaces
   * (`RECURRENCE-ID`): that occurrence's original start
   */
  recurid?: Property;
  /** Identifiers of related components (`RELATED-TO`) */
  related?: Property[];
  /** Attachments: URIs, or binary data as base64 */
  attach?: Property[];
  /** Comments */
  comment?: Property[];
  /** Contact information */
  contact?: Property[];
  /** Results of a scheduling request (`REQUEST-STATUS`), as written: `2.0;Success` */
  rstatus?: Property[];
  /** Colour, as a CSS3 colour name (RFC 7986) */
  color?: Property;
  /** Images: URIs, or binary data as base64 (RFC 7986) */
  image?: Property[];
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
  duration?: Property;
  /** Physical location */
  location?: Property;
  /** Geographic position */
  geo?: Property<Geo>;
  /** Priority (0 = undefined, 1 = highest, 9 = lowest) */
  priority?: Property<number>;
  /** Equipment or resources it needs: a list for each `RESOURCES` line */
  resources?: Property<ReadonlyArray<string>>[];
  /** URIs of conferences to join (RFC 7986) */
  conference?: Property[];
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
  dtend?: Property;
  /** Status of the event */
  status?: Property<Known<"TENTATIVE" | "CONFIRMED" | "CANCELLED">>;
  /** Whether the event takes up time on a calendar (default: OPAQUE) */
  transp?: Property<Known<"OPAQUE" | "TRANSPARENT">>;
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
  due?: Property;
  /** Status of the to-do */
  status?: Property<Known<"NEEDS-ACTION" | "COMPLETED" | "IN-PROCESS" | "CANCELLED">>;
  /** Percent complete (0-100) */
  percent?: Property<number>;
  /** Date-time when completed */
  completed?: Property;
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
  status?: Property<Known<"DRAFT" | "FINAL" | "CANCELLED">>;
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
  dtstart?: Property;
  /** Date-time when the free/busy time ends */
  dtend?: Property;
  /** Organizer of the free/busy time */
  organizer?: Property;
  /** URL for the free/busy time */
  url?: Property;
  /** Attendees */
  attendee?: Property[];
  /** Free/busy time periods */
  freebusy?: Property<FreeBusyPeriods>[];
  /** Contact information */
  contact?: Property;
  /** Comments */
  comment?: Property[];
  /** Results of a scheduling request (`REQUEST-STATUS`), as written */
  rstatus?: Property[];
}

/**
 * A `STANDARD` or `DAYLIGHT` observance inside a {@link VTimezone}.
 *
 * @since 0.1.0
 */
export interface Observance extends Preserved {
  /** Date-time when the observance begins */
  dtstart?: Property;
  /** UTC offset in use before the onset */
  tzoffsetfrom?: Property;
  /** UTC offset in use from the onset */
  tzoffsetto?: Property;
  /** Recurrence rule for the onset */
  rrule?: Property;
  /** Customary name of the observance (e.g. `BST`) */
  tzname?: Property;
  /** Further onsets, one item per `RDATE` line */
  rdate?: Property[];
  /** Comments */
  comment?: Property[];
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
  tzid?: Property;
  /** Last modified date */
  lastmod?: Property;
  /** Timezone URL */
  tzurl?: Property;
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
  action?: Property<Known<"AUDIO" | "DISPLAY" | "EMAIL">>;
  /** Trigger time relative to event or absolute */
  trigger?: Property;
  /** Duration for alarm repetition */
  duration?: Property;
  /** Number of times to repeat alarm */
  repeat?: Property<number>;
  /** Description for display/email alarms */
  description?: Property;
  /** Summary for email alarms */
  summary?: Property;
  /** Attendees for email alarms */
  attendee?: Property[];
  /** Attachment for audio alarms */
  attach?: Property;
  /** Unique identifier for the alarm (RFC 9074) */
  uid?: Property;
  /** Date-time when the alarm was last acknowledged (RFC 9074) */
  acknowledged?: Property;
  /** Identifiers of related alarms (`RELATED-TO`, RFC 9074) */
  related?: Property[];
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
  prodid: Property;
  /** iCalendar version (must be "2.0" for RFC 5545) */
  version: "2.0";
  /** Calendar scale (default: GREGORIAN) */
  calscale?: Property<"GREGORIAN">;
  /** Method (used with iTIP) */
  method?: Property;
  /** Calendar name */
  name?: Property;
  /** Calendar description */
  description?: Property;
  /** Unique identifier for the calendar (RFC 7986) */
  uid?: Property;
  /** Where to view the calendar (RFC 7986) */
  url?: Property;
  /** Date-time when the calendar was last changed (`LAST-MODIFIED`, RFC 7986) */
  lastmod?: Property;
  /** Categories (RFC 7986): a list for each `CATEGORIES` line */
  categories?: Property<ReadonlyArray<string>>[];
  /** How often to fetch the calendar again (`REFRESH-INTERVAL`, RFC 7986), a duration */
  refresh?: Property;
  /** Where to fetch the calendar from (RFC 7986), a URI */
  source?: Property;
  /** Colour, as a CSS3 colour name (RFC 7986) */
  color?: Property;
  /** Images: URIs, or binary data as base64 (RFC 7986) */
  image?: Property[];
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
