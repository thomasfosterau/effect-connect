/**
 * The content lines each component encodes to, before they are formatted:
 * what `Encoder` and the pipeable `Calendar`, `Event` and `Todo`
 * encoders share. Internal: not re-exported from the package index.
 *
 * @module
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as ContentLine from "../ContentLine.ts";
import { isTextProperty } from "./properties.ts";
import { geoText, isFreeBusyPeriods, isGeo, periodsParameters, periodsText } from "./structures.ts";
import type * as Model from "../Model.ts";

/** Content lines still to be formatted. */
type Lines = ReadonlyArray<ContentLine.ContentLine>;

/** An optional field of a Schema class that holds no value. */
type Unset = undefined;

/**
 * A component as the encoder reads it: any field may be missing, since a
 * parsed component may lack one its type requires, and every list is
 * read-only. A property may be its bare value, so the Schema classes fit too.
 */
export type Encodable<T> = { readonly [K in keyof T]?: EncodableField<T[K]> | Unset };

type EncodableField<V> =
  V extends ReadonlyArray<infer A>
    ? | ReadonlyArray<A extends Model.Component | Model.VAlarm ? Encodable<A> : A>
      | (A extends ContentLine.ContentLine
          ? never
          : A extends Model.Property<infer B>
            ? ReadonlyArray<B extends ReadonlyArray<infer C> ? C : B>
            : never)
    : V extends Model.Property<infer B>
      ? V | B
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
const requiredValueTypes: Record.ReadonlyRecord<string, string> = {
  CONFERENCE: "URI",
  IMAGE: "URI",
  "REFRESH-INTERVAL": "DURATION",
  SOURCE: "URI",
};

const isTypeParameter = ({ name }: ContentLine.Parameter): boolean =>
  name === "VALUE" || name === "ENCODING";

/** A line's parameters, with the `VALUE` its property requires if they do not say its type. */
const withValueType = (name: string, parameters: Parameters): Parameters =>
  Array.some(parameters, isTypeParameter)
    ? parameters
    : Option.match(Record.get(requiredValueTypes, name), {
        onNone: () => parameters,
        onSome: (type) => [{ name: "VALUE", values: [type] }, ...parameters],
      });

/** The value of a property that the encoder can write. */
type Value = string | number | Model.Geo | Model.FreeBusyPeriods | ReadonlyArray<string>;

/** A property, or its value alone. */
type Written<A extends Value> = A | Model.Property<A>;

const isProperty = <A extends Value>(written: Written<A>): written is Model.Property<A> =>
  Predicate.hasProperty(written, "value");

/** A value as the text of its line. */
const valueText = (name: string, value: Value): string =>
  Predicate.isString(value)
    ? isTextProperty(name)
      ? ContentLine.escapeText(value)
      : value
    : Predicate.isNumber(value)
      ? `${value}`
      : isGeo(value)
        ? geoText(value)
        : isFreeBusyPeriods(value)
          ? periodsText(value)
          : Array.join(Array.map(value, ContentLine.escapeText), ",");

/** The line of a property, with the parameters that it has and those that it needs. */
const line = (name: string, written: Written<Value>): ContentLine.ContentLine => {
  const { value, parameters = [] } = isProperty(written) ? written : { value: written };
  return contentLine(
    name,
    valueText(name, value),
    isFreeBusyPeriods(value)
      ? periodsParameters(value, parameters)
      : withValueType(name, parameters),
  );
};

const write = {
  /**
   * A property line, written even when the value is empty: for the properties
   * a component is of little use without.
   */
  kept: (name: string, property?: Written<Value>): Lines =>
    property === undefined ? [] : [line(name, property)],
  /**
   * A property line when there is a value. An empty one is written only for a
   * TEXT property, as a parsed calendar may have one.
   */
  optional: (name: string, property?: Written<Value>): Lines =>
    property === undefined ||
    property === "" ||
    (isProperty(property) && property.value === "" && !isTextProperty(name))
      ? []
      : [line(name, property)],
  /** One property line for each value, in order. */
  each: (name: string, properties: ReadonlyArray<Written<Value>> = []): Lines =>
    Array.map(properties, (property) => line(name, property)),
  /** The lines of a TEXT list (`CATEGORIES`, `RESOURCES`): one for each list, or one for bare texts. */
  textList: (
    name: string,
    lists: ReadonlyArray<string> | ReadonlyArray<Model.Property<ReadonlyArray<string>>> = [],
  ): Lines =>
    Array.every(lists, Predicate.isString)
      ? Array.isReadonlyArrayEmpty(lists)
        ? []
        : [line(name, lists)]
      : write.each(
          name,
          Array.filter(lists, ({ value }) => Array.isReadonlyArrayNonEmpty(value)),
        ),
};

/** `BEGIN:<name>`, the body, `END:<name>`. */
const block = (name: string, body: ReadonlyArray<Lines>): Lines => [
  contentLine("BEGIN", name),
  ...Array.flatten(body),
  contentLine("END", name),
];

/** A component's untyped property lines, verbatim. */
const extraLines = (preserved: Encodable<Model.Preserved>): Lines => preserved.extra ?? [];

/** A component kept verbatim, its own sub-components included. */
const unknownLines = (component: Model.UnknownComponent): Lines =>
  block(component.component, [component.properties, unknownsLines(component)]);

/** A component's unknown sub-components, verbatim, in order. */
const unknownsLines = (preserved: Encodable<Model.Preserved>): Lines =>
  Array.flatMap(preserved.components ?? [], unknownLines);

/**
 * A component's body: its typed property lines, then its `extra` lines, its
 * typed sub-components and its unknown ones.
 */
const body = (
  preserved: Encodable<Model.Preserved>,
  properties: ReadonlyArray<Lines>,
  subComponents: ReadonlyArray<Lines> = [],
): ReadonlyArray<Lines> => [
  ...properties,
  extraLines(preserved),
  ...subComponents,
  unknownsLines(preserved),
];

const alarmLines = (alarm: Encodable<Model.VAlarm>): Lines =>
  block(
    "VALARM",
    body(alarm, [
      write.kept("ACTION", alarm.action),
      write.kept("TRIGGER", alarm.trigger),
      write.optional("DURATION", alarm.duration),
      write.optional("REPEAT", alarm.repeat),
      write.optional("DESCRIPTION", alarm.description),
      write.optional("SUMMARY", alarm.summary),
      write.each("ATTENDEE", alarm.attendee),
      write.optional("ATTACH", alarm.attach),
      write.optional("UID", alarm.uid),
      write.optional("ACKNOWLEDGED", alarm.acknowledged),
      write.each("RELATED-TO", alarm.related),
    ]),
  );

const alarmsLines = (alarms: ReadonlyArray<Encodable<Model.VAlarm>> = []): Lines =>
  Array.flatMap(alarms, alarmLines);

/** The lines of an event, a to-do or a journal entry that follow those of its own kind. */
const revisionLines = (component: Encodable<Model.SchedulingProperties>): ReadonlyArray<Lines> => [
  write.optional("SEQUENCE", component.sequence),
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
const groupLines = (component: Encodable<Model.SchedulingProperties>): ReadonlyArray<Lines> => [
  write.optional("ORGANIZER", component.organizer),
  write.each("ATTENDEE", component.attendee),
  write.textList("CATEGORIES", component.categories),
  write.optional("URL", component.url),
  write.each("RDATE", component.rdate),
  write.each("EXDATE", component.exdate),
];

/** An event's lines, from `BEGIN:VEVENT` to `END:VEVENT`. */
export const eventLines = (event: Encodable<Model.VEvent>): Lines =>
  block(
    "VEVENT",
    body(
      event,
      [
        write.kept("DTSTART", event.dtstart),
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
        write.optional("GEO", event.geo),
        write.optional("PRIORITY", event.priority),
        write.optional("CLASS", event.class),
        write.optional("TRANSP", event.transp),
        write.textList("RESOURCES", event.resources),
        write.each("CONFERENCE", event.conference),
        ...revisionLines(event),
      ],
      [alarmsLines(event.alarms)],
    ),
  );

/** A to-do's lines, from `BEGIN:VTODO` to `END:VTODO`. */
export const todoLines = (todo: Encodable<Model.VTodo>): Lines =>
  block(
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
        write.optional("PERCENT-COMPLETE", todo.percent),
        write.optional("COMPLETED", todo.completed),
        write.optional("PRIORITY", todo.priority),
        write.optional("RRULE", todo.rrule),
        ...groupLines(todo),
        write.optional("CLASS", todo.class),
        write.optional("GEO", todo.geo),
        write.textList("RESOURCES", todo.resources),
        write.each("CONFERENCE", todo.conference),
        ...revisionLines(todo),
      ],
      [alarmsLines(todo.alarms)],
    ),
  );

const journalLines = (journal: Encodable<Model.VJournal>): Lines =>
  block(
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
      ...groupLines(journal),
      ...revisionLines(journal),
    ]),
  );

const freeBusyLines = (freebusy: Encodable<Model.VFreeBusy>): Lines =>
  block(
    "VFREEBUSY",
    body(freebusy, [
      write.optional("UID", freebusy.uid),
      write.optional("DTSTAMP", freebusy.dtstamp),
      write.kept("DTSTART", freebusy.dtstart),
      write.kept("DTEND", freebusy.dtend),
      write.optional("ORGANIZER", freebusy.organizer),
      write.optional("URL", freebusy.url),
      write.each("ATTENDEE", freebusy.attendee),
      write.each("FREEBUSY", freebusy.freebusy),
      write.optional("CONTACT", freebusy.contact),
      write.each("COMMENT", freebusy.comment),
      write.each("REQUEST-STATUS", freebusy.rstatus),
    ]),
  );

const observanceLines =
  (name: "STANDARD" | "DAYLIGHT") =>
  (observance: Encodable<Model.Observance>): Lines => {
    return block(
      name,
      body(observance, [
        write.kept("DTSTART", observance.dtstart),
        write.kept("TZOFFSETFROM", observance.tzoffsetfrom),
        write.kept("TZOFFSETTO", observance.tzoffsetto),
        write.optional("RRULE", observance.rrule),
        write.optional("TZNAME", observance.tzname),
        write.each("RDATE", observance.rdate),
        write.each("COMMENT", observance.comment),
      ]),
    );
  };

const timezoneLines = (timezone: Encodable<Model.VTimezone>): Lines =>
  block(
    "VTIMEZONE",
    body(
      timezone,
      [
        write.kept("TZID", timezone.tzid),
        write.optional("LAST-MODIFIED", timezone.lastmod),
        write.optional("TZURL", timezone.tzurl),
      ],
      [
        Array.flatMap(timezone.standard ?? [], observanceLines("STANDARD")),
        Array.flatMap(timezone.daylight ?? [], observanceLines("DAYLIGHT")),
      ],
    ),
  );

/**
 * A calendar's lines, from `BEGIN:VCALENDAR` to `END:VCALENDAR`: its
 * properties, then its timezones, events, to-dos, journals and free/busy.
 */
export const calendarLines = (calendar: Encodable<Model.VCalendar>): Lines =>
  block(
    "VCALENDAR",
    body(
      calendar,
      [
        write.kept("VERSION", calendar.version),
        write.kept("PRODID", calendar.prodid),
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
        Array.flatMap(calendar.timezones ?? [], timezoneLines),
        Array.flatMap(calendar.events ?? [], eventLines),
        Array.flatMap(calendar.todos ?? [], todoLines),
        Array.flatMap(calendar.journals ?? [], journalLines),
        Array.flatMap(calendar.freebusys ?? [], freeBusyLines),
      ],
    ),
  );

/**
 * An encoder's failure: a calendar lacks its required `version` or `prodid`,
 * or a component holds a line that is not safe to write (a line break in a
 * value that is not TEXT, or a delimiter in a name). `message` says which.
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
    Result.all(Array.map(lines, ContentLine.format)),
    ({ message }) => new EncodeError({ message }),
  );

/** Lines as text, each ended with CRLF. */
export const joinLines = (lines: ReadonlyArray<string>): string =>
  Array.join(lines, "\r\n") + "\r\n";
