/**
 * The content lines each component encodes to, before they are formatted:
 * what the root encoder and the pipeable `Calendar`, `Event` and `Todo`
 * encoders share. Internal: not re-exported from the package index.
 *
 * @module
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as ContentLine from "./ContentLine.js";
import { fieldName, isTextProperty } from "./properties.js";
import { geoText, periodsParameters, periodsText } from "./structures.js";
import type * as Types from "./types.js";

/** Content lines still to be formatted. */
type Lines = ReadonlyArray<ContentLine.ContentLine>;

/** An optional field of a Schema class that holds no value. */
type Unset = undefined;

/**
 * A component as the encoder reads it: any field may be missing, since a
 * parsed component may lack one its type requires, and every list is
 * read-only, so the Schema classes fit too.
 */
export type Encodable<T> = { readonly [K in keyof T]?: EncodableField<T[K]> | Unset };

type EncodableField<V> =
  V extends ReadonlyArray<infer A>
    ? ReadonlyArray<A extends Types.Component | Types.VAlarm ? Encodable<A> : A>
    : V;

/** A component's parameter list for one content line. */
type Parameters = ReadonlyArray<ContentLine.Parameter>;

const contentLine = (
  name: string,
  value: string,
  parameters: Parameters = [],
): ContentLine.ContentLine => ({ name, parameters, value });

/**
 * The `VALUE` that RFC 7986 requires on each of these properties, none of
 * which has a default type.
 */
const requiredValueTypes: R.ReadonlyRecord<string, string> = {
  CONFERENCE: "URI",
  IMAGE: "URI",
  "REFRESH-INTERVAL": "DURATION",
  SOURCE: "URI",
};

const isTypeParameter = ({ name }: ContentLine.Parameter): boolean =>
  name === "VALUE" || name === "ENCODING";

/** A line's parameters, with the `VALUE` its property requires if they do not say its type. */
const withValueType = (name: string, parameters: Parameters): Parameters =>
  Arr.some(parameters, isTypeParameter)
    ? parameters
    : Option.match(R.get(requiredValueTypes, name), {
        onNone: () => parameters,
        onSome: (type) => [{ name: "VALUE", values: [type] }, ...parameters],
      });

/**
 * The property-line writers for one component, each escaping a TEXT value and
 * writing the parameters `parameters` keeps for its field (see
 * {@link Types.FieldParameters}).
 */
const writers = (parameters: Types.FieldParameters = {}) => {
  const parametersOf = (name: string, index = 0): Parameters =>
    parameters[fieldName(name)]?.[index] ?? [];
  const line = (name: string, value: string, index = 0): ContentLine.ContentLine =>
    contentLine(
      name,
      isTextProperty(name) ? ContentLine.escapeText(value) : value,
      withValueType(name, parametersOf(name, index)),
    );
  return {
    /**
     * A property line, written even when `value` is empty. A parsed component
     * may lack a property its type requires; it is then left out, as it was.
     */
    required: (name: string, value?: string): Lines =>
      value === undefined ? [] : [line(name, value)],
    /** A property line when `value` is a non-empty string, otherwise nothing. */
    optional: (name: string, value?: string): Lines => (value ? [line(name, value)] : []),
    /** A property line when `value` is a number (zero included), otherwise nothing. */
    optionalNumber: (name: string, value?: number): Lines =>
      value === undefined ? [] : [line(name, value.toString())],
    /** One property line per value, in order, each with its own parameters. */
    each: (name: string, values: ReadonlyArray<string> = []): Lines =>
      Arr.map(values, (value, index) => line(name, value, index)),
    /** One TEXT-list line (`CATEGORIES`, `RESOURCES`): every item escaped, joined with `,`. */
    textList: (name: string, values?: ReadonlyArray<string>): Lines =>
      values
        ? [
            contentLine(
              name,
              Arr.join(Arr.map(values, ContentLine.escapeText), ","),
              parametersOf(name),
            ),
          ]
        : [],
    geo: (value?: Types.Geo): Lines =>
      value === undefined ? [] : [contentLine("GEO", geoText(value), parametersOf("GEO"))],
    /** One `FREEBUSY` line per entry. */
    freeBusy: (entries: ReadonlyArray<Types.FreeBusyPeriods> = []): Lines =>
      Arr.map(entries, (entry, index) =>
        contentLine(
          "FREEBUSY",
          periodsText(entry),
          periodsParameters(entry, parametersOf("FREEBUSY", index)),
        ),
      ),
  };
};

type Writers = ReturnType<typeof writers>;

/** `BEGIN:<name>`, the body, `END:<name>`. */
const block = (name: string, body: ReadonlyArray<Lines>): Lines => [
  contentLine("BEGIN", name),
  ...Arr.flatten(body),
  contentLine("END", name),
];

/** A component's untyped property lines, verbatim. */
const extraLines = (preserved: Encodable<Types.Preserved>): Lines => preserved.extra ?? [];

/** A component kept verbatim, its own sub-components included. */
const unknownLines = (component: Types.UnknownComponent): Lines =>
  block(component.component, [component.properties, unknownsLines(component)]);

/** A component's unknown sub-components, verbatim, in order. */
const unknownsLines = (preserved: Encodable<Types.Preserved>): Lines =>
  Arr.flatMap(preserved.components ?? [], unknownLines);

/**
 * A component's body: its typed property lines, then its `extra` lines, its
 * typed sub-components and its unknown ones.
 */
const body = (
  preserved: Encodable<Types.Preserved>,
  properties: ReadonlyArray<Lines>,
  subComponents: ReadonlyArray<Lines> = [],
): ReadonlyArray<Lines> => [
  ...properties,
  extraLines(preserved),
  ...subComponents,
  unknownsLines(preserved),
];

const alarmLines = (alarm: Encodable<Types.VAlarm>): Lines => {
  const write = writers(alarm.parameters);
  return block(
    "VALARM",
    body(alarm, [
      write.required("ACTION", alarm.action),
      write.required("TRIGGER", alarm.trigger),
      write.optional("DURATION", alarm.duration),
      write.optionalNumber("REPEAT", alarm.repeat),
      write.optional("DESCRIPTION", alarm.description),
      write.optional("SUMMARY", alarm.summary),
      write.each("ATTENDEE", alarm.attendee),
      write.optional("ATTACH", alarm.attach),
      write.optional("UID", alarm.uid),
      write.optional("ACKNOWLEDGED", alarm.acknowledged),
      write.each("RELATED-TO", alarm.related),
    ]),
  );
};

const alarmsLines = (alarms: ReadonlyArray<Encodable<Types.VAlarm>> = []): Lines =>
  Arr.flatMap(alarms, alarmLines);

/** The lines of an event, a to-do or a journal entry that follow those of its own kind. */
const revisionLines = (
  write: Writers,
  component: Encodable<Types.SchedulingProperties>,
): ReadonlyArray<Lines> => [
  write.optionalNumber("SEQUENCE", component.sequence),
  write.optional("CREATED", component.created),
  write.optional("LAST-MODIFIED", component.lastmod),
  write.optional("RECURRENCE-ID", component.recurid),
  write.each("RELATED-TO", component.related),
  write.each("ATTACH", component.attach),
  write.each("COMMENT", component.comment),
  write.each("CONTACT", component.contact),
  write.each("REQUEST-STATUS", component.rstatus),
  write.optional("COLOR", component.color),
  write.each("IMAGE", component.image),
];

/** Who a to-do or a journal entry involves, and the dates it repeats on. */
const groupLines = (
  write: Writers,
  component: Encodable<Types.SchedulingProperties>,
): ReadonlyArray<Lines> => [
  write.optional("ORGANIZER", component.organizer),
  write.each("ATTENDEE", component.attendee),
  write.textList("CATEGORIES", component.categories),
  write.optional("URL", component.url),
  write.each("RDATE", component.rdate),
  write.each("EXDATE", component.exdate),
];

/** An event's lines, from `BEGIN:VEVENT` to `END:VEVENT`. */
export const eventLines = (event: Encodable<Types.VEvent>): Lines => {
  const write = writers(event.parameters);
  return block(
    "VEVENT",
    body(
      event,
      [
        // DTSTART is required by RFC 5545.
        write.required("DTSTART", event.dtstart),
        write.optional("UID", event.uid),
        write.optional("DTSTAMP", event.dtstamp),
        write.optional("DTEND", event.dtend),
        write.optional("DURATION", event.duration),
        write.optional("SUMMARY", event.summary),
        write.optional("DESCRIPTION", event.description),
        write.optional("LOCATION", event.location),
        write.optional("ORGANIZER", event.organizer),
        write.each("ATTENDEE", event.attendee),
        write.textList("CATEGORIES", event.categories),
        write.optional("STATUS", event.status),
        write.optional("RRULE", event.rrule),
        write.each("RDATE", event.rdate),
        write.each("EXDATE", event.exdate),
        write.optional("URL", event.url),
        write.geo(event.geo),
        write.optionalNumber("PRIORITY", event.priority),
        write.optional("CLASS", event.class),
        write.optional("TRANSP", event.transp),
        write.textList("RESOURCES", event.resources),
        write.each("CONFERENCE", event.conference),
        ...revisionLines(write, event),
      ],
      [alarmsLines(event.alarms)],
    ),
  );
};

/** A to-do's lines, from `BEGIN:VTODO` to `END:VTODO`. */
export const todoLines = (todo: Encodable<Types.VTodo>): Lines => {
  const write = writers(todo.parameters);
  return block(
    "VTODO",
    body(
      todo,
      [
        write.optional("UID", todo.uid),
        write.optional("DTSTAMP", todo.dtstamp),
        write.optional("DTSTART", todo.dtstart),
        write.optional("DUE", todo.due),
        write.optional("DURATION", todo.duration),
        write.optional("SUMMARY", todo.summary),
        write.optional("DESCRIPTION", todo.description),
        write.optional("LOCATION", todo.location),
        write.optional("STATUS", todo.status),
        write.optionalNumber("PERCENT-COMPLETE", todo.percent),
        write.optional("COMPLETED", todo.completed),
        write.optionalNumber("PRIORITY", todo.priority),
        write.optional("RRULE", todo.rrule),
        ...groupLines(write, todo),
        write.optional("CLASS", todo.class),
        write.geo(todo.geo),
        write.textList("RESOURCES", todo.resources),
        write.each("CONFERENCE", todo.conference),
        ...revisionLines(write, todo),
      ],
      [alarmsLines(todo.alarms)],
    ),
  );
};

const journalLines = (journal: Encodable<Types.VJournal>): Lines => {
  const write = writers(journal.parameters);
  return block(
    "VJOURNAL",
    body(journal, [
      write.optional("UID", journal.uid),
      write.optional("DTSTAMP", journal.dtstamp),
      write.optional("DTSTART", journal.dtstart),
      write.optional("SUMMARY", journal.summary),
      write.optional("DESCRIPTION", journal.description),
      write.optional("STATUS", journal.status),
      write.optional("CLASS", journal.class),
      write.optional("RRULE", journal.rrule),
      ...groupLines(write, journal),
      ...revisionLines(write, journal),
    ]),
  );
};

const freeBusyLines = (freebusy: Encodable<Types.VFreeBusy>): Lines => {
  const write = writers(freebusy.parameters);
  return block(
    "VFREEBUSY",
    body(freebusy, [
      write.optional("UID", freebusy.uid),
      write.optional("DTSTAMP", freebusy.dtstamp),
      // DTSTART and DTEND are required by RFC 5545.
      write.required("DTSTART", freebusy.dtstart),
      write.required("DTEND", freebusy.dtend),
      write.optional("ORGANIZER", freebusy.organizer),
      write.optional("URL", freebusy.url),
      write.each("ATTENDEE", freebusy.attendee),
      write.freeBusy(freebusy.freebusy),
      write.optional("CONTACT", freebusy.contact),
      write.each("COMMENT", freebusy.comment),
      write.each("REQUEST-STATUS", freebusy.rstatus),
    ]),
  );
};

const observanceLines =
  (name: "STANDARD" | "DAYLIGHT") =>
  (observance: Encodable<Types.Observance>): Lines => {
    const write = writers(observance.parameters);
    return block(
      name,
      body(observance, [
        write.required("DTSTART", observance.dtstart),
        write.required("TZOFFSETFROM", observance.tzoffsetfrom),
        write.required("TZOFFSETTO", observance.tzoffsetto),
        write.optional("RRULE", observance.rrule),
        write.optional("TZNAME", observance.tzname),
        write.each("RDATE", observance.rdate),
        write.each("COMMENT", observance.comment),
      ]),
    );
  };

const timezoneLines = (timezone: Encodable<Types.VTimezone>): Lines => {
  const write = writers(timezone.parameters);
  return block(
    "VTIMEZONE",
    body(
      timezone,
      [
        // TZID is required by RFC 5545.
        write.required("TZID", timezone.tzid),
        write.optional("LAST-MODIFIED", timezone.lastmod),
        write.optional("TZURL", timezone.tzurl),
      ],
      [
        Arr.flatMap(timezone.standard ?? [], observanceLines("STANDARD")),
        Arr.flatMap(timezone.daylight ?? [], observanceLines("DAYLIGHT")),
      ],
    ),
  );
};

/**
 * A calendar's lines, from `BEGIN:VCALENDAR` to `END:VCALENDAR`: its
 * properties, then its timezones, events, to-dos, journals and free/busy.
 */
export const calendarLines = (calendar: Encodable<Types.VCalendar>): Lines => {
  const write = writers(calendar.parameters);
  return block(
    "VCALENDAR",
    body(
      calendar,
      [
        write.required("VERSION", calendar.version),
        write.required("PRODID", calendar.prodid),
        write.optional("CALSCALE", calendar.calscale),
        write.optional("METHOD", calendar.method),
        write.optional("NAME", calendar.name),
        write.optional("DESCRIPTION", calendar.description),
        write.optional("UID", calendar.uid),
        write.optional("URL", calendar.url),
        write.optional("LAST-MODIFIED", calendar.lastmod),
        write.textList("CATEGORIES", calendar.categories),
        write.optional("REFRESH-INTERVAL", calendar.refresh),
        write.optional("SOURCE", calendar.source),
        write.optional("COLOR", calendar.color),
        write.each("IMAGE", calendar.image),
      ],
      [
        Arr.flatMap(calendar.timezones ?? [], timezoneLines),
        Arr.flatMap(calendar.events ?? [], eventLines),
        Arr.flatMap(calendar.todos ?? [], todoLines),
        Arr.flatMap(calendar.journals ?? [], journalLines),
        Arr.flatMap(calendar.freebusys ?? [], freeBusyLines),
      ],
    ),
  );
};

/**
 * An encoder's failure: a calendar lacks its required `version` or `prodid`,
 * or a component holds a line that is not safe to write (a line break in a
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

/** Format every line, failing at the first that is not safe to write. */
export const formatLines = (lines: Lines): Result.Result<Array<string>, EncodeError> =>
  Result.mapError(
    Result.all(Arr.map(lines, ContentLine.format)),
    ({ message }) => new EncodeError({ message }),
  );

/** Lines as text, each ended with CRLF. */
export const joinLines = (lines: ReadonlyArray<string>): string => Arr.join(lines, "\r\n") + "\r\n";
