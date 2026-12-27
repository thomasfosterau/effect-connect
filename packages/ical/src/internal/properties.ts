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
  "RECURRENCE-ID": "recurid",
  "RELATED-TO": "related",
  "REQUEST-STATUS": "rstatus",
  "REFRESH-INTERVAL": "refresh",
};

/**
 * The object-model field an (upper-cased) property name reads into: the
 * lower-cased name, except those in {@link propertyNameMap}, which have the
 * short names of the RFC's grammar.
 */
export const fieldName = (name: string): string =>
  Option.getOrElse(R.get(propertyNameMap, name), () => Str.toLowerCase(name));

/** How a property's value is read and written. Any type but these is kept as given. */
type ValueType = "TEXT" | "INTEGER";

interface PropertyType {
  readonly valueType?: ValueType;
  /** Whether a line's value is a list, split at its unescaped commas. */
  readonly isList?: boolean;
  /**
   * Whether the property collects into an array in a component that does not
   * type it. {@link typedProperties} says so for one that does.
   */
  readonly repeats?: boolean;
}

const text: PropertyType = { valueType: "TEXT" };
const integer: PropertyType = { valueType: "INTEGER" };
const list: PropertyType = { valueType: "TEXT", isList: true };
const repeated: PropertyType = { repeats: true };

/**
 * The value type (RFC 5545 §3.3) of each property where it matters. The value
 * of a property that is not here is kept as given.
 */
const propertyTypes: R.ReadonlyRecord<string, PropertyType> = {
  ACTION: text,
  ATTENDEE: repeated,
  CALSCALE: text,
  CATEGORIES: { ...list, repeats: true },
  CLASS: text,
  COLOR: text,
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
  "RELATED-TO": text,
  REPEAT: integer,
  RESOURCES: list,
  SEQUENCE: integer,
  STATUS: text,
  SUMMARY: text,
  TRANSP: text,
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

/** Whether an (upper-cased) property's value is a list, split at its unescaped commas. */
export const isListProperty = (name: string): boolean => propertyType(name).isList === true;

/** Whether an (upper-cased) property's value is TEXT: escaped when written, unescaped when read. */
export const isTextProperty = (name: string): boolean => propertyType(name).valueType === "TEXT";

/** Whether an (upper-cased) property's value is read as an integer. */
export const isIntegerProperty = (name: string): boolean =>
  propertyType(name).valueType === "INTEGER";

/** The properties one component type types: whether each collects into an array. */
type TypedProperties = R.ReadonlyRecord<string, boolean>;

const holds = (once: ReadonlyArray<string>, many: ReadonlyArray<string> = []): TypedProperties => ({
  ...R.fromIterableWith(once, (name) => [name, false]),
  ...R.fromIterableWith(many, (name) => [name, true]),
});

/** What events, to-dos and journal entries all type. */
const scheduling = /*#__PURE__*/ holds(
  [
    "UID",
    "DTSTAMP",
    "DTSTART",
    "SUMMARY",
    "DESCRIPTION",
    "ORGANIZER",
    "STATUS",
    "CLASS",
    "URL",
    "RRULE",
    "SEQUENCE",
    "CREATED",
    "LAST-MODIFIED",
    "RECURRENCE-ID",
    "COLOR",
  ],
  [
    "ATTENDEE",
    "CATEGORIES",
    "RDATE",
    "EXDATE",
    "RELATED-TO",
    "ATTACH",
    "COMMENT",
    "CONTACT",
    "REQUEST-STATUS",
    "IMAGE",
  ],
);

/** What events and to-dos both type. */
const action: TypedProperties = {
  ...scheduling,
  .../*#__PURE__*/ holds(["DURATION", "LOCATION", "GEO", "PRIORITY"], ["RESOURCES", "CONFERENCE"]),
};

const observance = /*#__PURE__*/ holds(
  ["DTSTART", "TZOFFSETFROM", "TZOFFSETTO", "RRULE", "TZNAME"],
  ["RDATE", "COMMENT"],
);

/**
 * The properties each component type types (and the encoder writes), by
 * component name. Any other property of that component is untyped.
 */
const typedProperties: R.ReadonlyRecord<string, TypedProperties> = {
  VCALENDAR: /*#__PURE__*/ holds(
    [
      "VERSION",
      "PRODID",
      "CALSCALE",
      "METHOD",
      "NAME",
      "DESCRIPTION",
      "UID",
      "URL",
      "LAST-MODIFIED",
      "REFRESH-INTERVAL",
      "SOURCE",
      "COLOR",
    ],
    ["CATEGORIES", "IMAGE"],
  ),
  VEVENT: { ...action, .../*#__PURE__*/ holds(["DTEND", "TRANSP"]) },
  VTODO: { ...action, .../*#__PURE__*/ holds(["DUE", "PERCENT-COMPLETE", "COMPLETED"]) },
  VJOURNAL: scheduling,
  VFREEBUSY: /*#__PURE__*/ holds(
    ["UID", "DTSTAMP", "DTSTART", "DTEND", "ORGANIZER", "URL", "CONTACT"],
    ["ATTENDEE", "COMMENT", "REQUEST-STATUS", "FREEBUSY"],
  ),
  VTIMEZONE: /*#__PURE__*/ holds(["TZID", "LAST-MODIFIED", "TZURL"]),
  STANDARD: observance,
  DAYLIGHT: observance,
  VALARM: /*#__PURE__*/ holds(
    [
      "ACTION",
      "TRIGGER",
      "DURATION",
      "REPEAT",
      "DESCRIPTION",
      "SUMMARY",
      "ATTACH",
      "UID",
      "ACKNOWLEDGED",
    ],
    ["ATTENDEE", "RELATED-TO"],
  ),
};

const typedBy = (componentType: string): TypedProperties =>
  Option.getOrElse(R.get(typedProperties, componentType), () => ({}));

/**
 * Whether a component of type `componentType` types the (upper-cased)
 * property `name`. A component type the model does not know types nothing.
 */
export const isTypedProperty = (componentType: string): ((name: string) => boolean) => {
  const typed = typedBy(componentType);
  return (name) => R.has(typed, name);
};

/**
 * Whether the (upper-cased) property `name` collects into an array in a
 * component of type `componentType`.
 */
export const isArrayProperty = (componentType: string): ((name: string) => boolean) => {
  const typed = typedBy(componentType);
  return (name) => Option.getOrElse(R.get(typed, name), () => propertyType(name).repeats === true);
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

/** The fields a component of each type fills from something other than an untyped line. */
const modelFields = /*#__PURE__*/ R.map(typedProperties, (typed, componentType): NameSet =>
  nameSet([
    "component",
    "parameters",
    "extra",
    "components",
    ...Arr.map(R.keys(typed), fieldName),
    ...Arr.map(subComponents(componentType), ([field]) => field),
  ]),
);

/**
 * Whether a field of a component of type `componentType` belongs to the model,
 * so that an untyped line whose lower-cased name happens to be that of the
 * field (`ALARMS`, `RELATED`) does not fill it.
 */
export const isModelField = (componentType: string): ((field: string) => boolean) => {
  const fields = Option.getOrElse(R.get(modelFields, componentType), () => nameSet([]));
  return (field) => R.has(fields, field);
};
