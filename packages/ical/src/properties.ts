/**
 * The property-name table the parser and the encoder share: how an RFC 5545
 * property name maps to its field in the object model, what type its value has
 * and which properties repeat. Internal: not re-exported from the package index.
 *
 * @module
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as R from "effect/Record";
import * as Str from "effect/String";

/** A set of names, as a record: one own-property lookup, which every parsed line does several of. */
type NameSet = R.ReadonlyRecord<string, boolean>;

const nameSet = (names: ReadonlyArray<string>): NameSet =>
  R.fromIterableWith(names, (name) => [name, true]);

/** RFC property names whose field name is not simply the lower-cased name. */
const propertyNameMap: R.ReadonlyRecord<string, string> = {
  "PERCENT-COMPLETE": "percent",
  "LAST-MODIFIED": "lastmod",
};

/**
 * The object-model field an (upper-cased) property name reads into: the
 * lower-cased name, except `PERCENT-COMPLETE` (`percent`) and `LAST-MODIFIED`
 * (`lastmod`).
 */
export const fieldName = (name: string): string =>
  Option.getOrElse(R.get(propertyNameMap, name), () => Str.toLowerCase(name));

/** How a property's value is read and written. Any type but these is kept as given. */
type ValueType = "TEXT" | "INTEGER";

interface PropertyType {
  readonly valueType?: ValueType;
  /** Whether the property may repeat, and so collects into an array. */
  readonly repeats?: boolean;
}

const text: PropertyType = { valueType: "TEXT" };
const integer: PropertyType = { valueType: "INTEGER" };
const repeated: PropertyType = { repeats: true };

/**
 * The value type (RFC 5545 §3.3) and cardinality of each property where they
 * matter. A property that is not here holds one value, kept as given.
 * A TEXT property that repeats is a list, split at its unescaped commas.
 */
const propertyTypes: R.ReadonlyRecord<string, PropertyType> = {
  ACTION: text,
  ATTENDEE: repeated,
  CALSCALE: text,
  CATEGORIES: { valueType: "TEXT", repeats: true },
  CLASS: text,
  COMMENT: text,
  CONTACT: text,
  DESCRIPTION: text,
  EXDATE: repeated,
  LOCATION: text,
  METHOD: text,
  NAME: text,
  PERCENT: integer,
  "PERCENT-COMPLETE": integer,
  PRIORITY: integer,
  PRODID: text,
  RDATE: repeated,
  REPEAT: integer,
  SEQUENCE: integer,
  STATUS: text,
  SUMMARY: text,
  TZID: text,
  TZNAME: text,
  UID: text,
  VERSION: text,
  "X-WR-CALDESC": text,
  "X-WR-CALNAME": text,
};

const noType: PropertyType = {};

const propertyType = (name: string): PropertyType =>
  Option.getOrElse(R.get(propertyTypes, name), () => noType);

/** Whether an (upper-cased) property name repeats into an array field. */
export const isArrayProperty = (name: string): boolean => propertyType(name).repeats === true;

/** Whether an (upper-cased) property's value is TEXT: escaped when written, unescaped when read. */
export const isTextProperty = (name: string): boolean => propertyType(name).valueType === "TEXT";

/** Whether an (upper-cased) property's value is read as an integer. */
export const isIntegerProperty = (name: string): boolean =>
  propertyType(name).valueType === "INTEGER";

/**
 * The properties each component type types (and the encoder writes), by
 * component name. Any other property of that component is untyped. `GEO`
 * and `FREEBUSY` are not in the table: the model types them as structures
 * the parser does not decode.
 */
const typedProperties: R.ReadonlyRecord<string, NameSet> = {
  VCALENDAR: /*#__PURE__*/ nameSet([
    "VERSION",
    "PRODID",
    "CALSCALE",
    "METHOD",
    "NAME",
    "DESCRIPTION",
  ]),
  VEVENT: /*#__PURE__*/ nameSet([
    "UID",
    "DTSTAMP",
    "DTSTART",
    "DTEND",
    "DURATION",
    "SUMMARY",
    "DESCRIPTION",
    "LOCATION",
    "ORGANIZER",
    "ATTENDEE",
    "CATEGORIES",
    "STATUS",
    "RRULE",
    "RDATE",
    "EXDATE",
    "URL",
    "PRIORITY",
    "CLASS",
  ]),
  VTODO: /*#__PURE__*/ nameSet([
    "UID",
    "DTSTAMP",
    "DTSTART",
    "DUE",
    "DURATION",
    "SUMMARY",
    "DESCRIPTION",
    "LOCATION",
    "STATUS",
    "PERCENT-COMPLETE",
    "COMPLETED",
    "PRIORITY",
    "RRULE",
  ]),
  VJOURNAL: /*#__PURE__*/ nameSet([
    "UID",
    "DTSTAMP",
    "DTSTART",
    "SUMMARY",
    "DESCRIPTION",
    "STATUS",
    "CLASS",
  ]),
  VFREEBUSY: /*#__PURE__*/ nameSet([
    "UID",
    "DTSTAMP",
    "DTSTART",
    "DTEND",
    "ORGANIZER",
    "URL",
    "ATTENDEE",
  ]),
  VTIMEZONE: /*#__PURE__*/ nameSet(["TZID", "LAST-MODIFIED", "TZURL"]),
  STANDARD: /*#__PURE__*/ nameSet(["DTSTART", "TZOFFSETFROM", "TZOFFSETTO", "RRULE", "TZNAME"]),
  DAYLIGHT: /*#__PURE__*/ nameSet(["DTSTART", "TZOFFSETFROM", "TZOFFSETTO", "RRULE", "TZNAME"]),
  VALARM: /*#__PURE__*/ nameSet([
    "ACTION",
    "TRIGGER",
    "DURATION",
    "REPEAT",
    "DESCRIPTION",
    "SUMMARY",
    "ATTENDEE",
    "ATTACH",
  ]),
};

const noProperties: NameSet = /*#__PURE__*/ nameSet([]);

/**
 * Whether a component of type `componentType` types the (upper-cased)
 * property `name`. A component type the model does not know types nothing.
 */
export const isTypedProperty = (componentType: string): ((name: string) => boolean) => {
  const names = Option.getOrElse(R.get(typedProperties, componentType), () => noProperties);
  return (name) => R.has(names, name);
};

/**
 * The sub-components each component type holds in a field, as `[field,
 * component type]` pairs, by parent component name. Any other child is
 * unknown there and kept verbatim. The `VCALENDAR`'s own lists
 * (`timezones`, `events`, …) are sorted out by the parser's `toCalendar`.
 */
const knownComponents: R.ReadonlyRecord<
  string,
  ReadonlyArray<readonly [field: string, componentType: string]>
> = {
  VCALENDAR: [
    ["timezones", "VTIMEZONE"],
    ["events", "VEVENT"],
    ["todos", "VTODO"],
    ["journals", "VJOURNAL"],
    ["freebusys", "VFREEBUSY"],
  ],
  VEVENT: [["alarms", "VALARM"]],
  VTODO: [["alarms", "VALARM"]],
  VTIMEZONE: [
    ["standard", "STANDARD"],
    ["daylight", "DAYLIGHT"],
  ],
};

/** The `[field, component type]` pairs a component type holds sub-components in. */
export const subComponents = (
  componentType: string,
): ReadonlyArray<readonly [field: string, componentType: string]> =>
  Option.getOrElse(R.get(knownComponents, componentType), () => []);

/** Whether a component of type `componentType` holds `childType` children in a field. */
export const isKnownChild =
  (componentType: string) =>
  (childType: string): boolean =>
    Arr.some(subComponents(componentType), ([, type]) => type === childType);
