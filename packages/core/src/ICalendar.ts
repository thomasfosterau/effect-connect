/**
 * iCalendar (RFC 5545) as data: a calendar is a tree of components holding
 * properties, read and written by a total codec (line folding, parameter
 * quoting and RFC 6868 caret escapes included), with typed readers for TEXT
 * and DATE / DATE-TIME values. Needs only `effect`; recurrence is left to the
 * server (CalDAV's `expand`).
 *
 * @module ICalendar
 * @since 0.14.0
 */
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as String from "effect/String";
import * as ContentLine from "./internal/contentLine.ts";

/**
 * A text is not iCalendar: a line with no name or value, a parameter left
 * open, a component not closed, or no single `VCALENDAR`. `line` is the
 * physical line it was found on; `message` never quotes the text.
 *
 * @since 0.14.0
 */
export class ICalendarError extends Schema.TaggedError<
  ICalendarError,
  { readonly brand: unique symbol }
>()("ICalendarError", { message: Schema.String, line: Schema.Int }) {}

/**
 * A property parameter: its upper-cased name and its values, unquoted.
 *
 * @since 0.14.0
 */
export const Parameter = Schema.Struct({
  name: Schema.String,
  values: Schema.Array(Schema.String),
});

/**
 * @since 0.14.0
 */
export type Parameter = typeof Parameter.Type;

/**
 * A property: its upper-cased name, parameters and value as written (TEXT
 * still escaped: read it with {@link text}).
 *
 * @since 0.14.0
 */
export const Property = Schema.Struct({
  name: Schema.String,
  parameters: Schema.Array(Parameter),
  value: Schema.String,
});

/**
 * @since 0.14.0
 */
export type Property = typeof Property.Type;

/**
 * A component (`VCALENDAR`, `VEVENT`, `VTIMEZONE`, …): its upper-cased name,
 * its properties in order, and the components inside it.
 *
 * @since 0.14.0
 */
export type Component = typeof Component.Type;

interface ComponentTree {
  readonly name: string;
  readonly properties: ReadonlyArray<Property>;
  readonly components: ReadonlyArray<ComponentTree>;
}

/**
 * The schema of a {@link Component} tree.
 *
 * @since 0.14.0
 */
export const Component: Schema.Codec<ComponentTree> = Schema.Struct({
  name: Schema.String,
  properties: Schema.Array(Property),
  components: Schema.Array(Schema.suspend((): Schema.Codec<ComponentTree> => Component)),
});

const toComponent = (node: ContentLine.Node): Component => ({
  name: node.name,
  properties: Array.map(node.lines, (line) => ({
    name: line.name,
    parameters: line.parameters,
    value: line.value,
  })),
  components: Array.map(node.children, toComponent),
});

const toNode = (component: Component): ContentLine.Node => ({
  name: String.toUpperCase(component.name),
  lines: Array.map(component.properties, (line) => ({
    group: Option.none(),
    name: String.toUpperCase(line.name),
    parameters: Array.map(line.parameters, (param) => ({
      name: String.toUpperCase(param.name),
      values: param.values,
    })),
    value: line.value,
  })),
  children: Array.map(component.components, toNode),
});

const hasGroup = (node: ContentLine.Node): boolean =>
  Array.some(node.lines, (line) => Option.isSome(line.group)) ||
  Array.some(node.children, hasGroup);

/**
 * Parses an iCalendar object: exactly one `VCALENDAR`, answered as its
 * component. Total: any other text fails with {@link ICalendarError}.
 *
 * @since 0.14.0
 */
export const parse = (text: string): Effect.Effect<Component, ICalendarError> =>
  Result.match(ContentLine.parseDocument(text), {
    onFailure: (failure) => Effect.fail(new ICalendarError(failure)),
    onSuccess: (roots) =>
      roots.length !== 1 || roots[0]?.name !== "VCALENDAR"
        ? Effect.fail(new ICalendarError({ message: "Expected one VCALENDAR", line: 1 }))
        : hasGroup(roots[0])
          ? Effect.fail(
              new ICalendarError({ message: "iCalendar properties have no groups", line: 1 }),
            )
          : Effect.succeed(toComponent(roots[0])),
  });

/**
 * Writes a component as iCalendar text: CRLF line ends, lines folded at 75
 * octets, parameter values quoted where they must be.
 *
 * @since 0.14.0
 */
export const print = (component: Component): string => ContentLine.printNode(toNode(component));

/**
 * A {@link Component} from its iCalendar text, through {@link parse} and
 * {@link print}.
 *
 * @since 0.14.0
 */
export const ComponentFromString = Schema.String.pipe(
  Schema.decodeTo(
    Component,
    SchemaTransformation.transformEffect({
      decode: (text, options) =>
        Effect.mapError(
          parse(text),
          (error) => new SchemaIssue.InvalidValue({ message: error.message }, text, options),
        ),
      encode: (component) => Effect.succeed(print(component)),
    }),
  ),
);

/**
 * @since 0.14.0
 */
export type ComponentFromString = typeof ComponentFromString.Type;

/**
 * The first property named `name` (case-insensitive).
 *
 * @since 0.14.0
 */
export const property = (component: Component, name: string): Option.Option<Property> =>
  Array.findFirst(component.properties, (part) => part.name === String.toUpperCase(name));

/**
 * The first value of a property's parameter (case-insensitive).
 *
 * @since 0.14.0
 */
export const parameter = (of: Property, name: string): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(of.parameters, (part) => part.name === String.toUpperCase(name)),
    (part) => Array.head(part.values),
  );

/**
 * The child components named `name` (case-insensitive).
 *
 * @since 0.14.0
 */
export const components = (component: Component, name: string): ReadonlyArray<Component> =>
  Array.filter(
    component.components,
    (componentTree) => componentTree.name === String.toUpperCase(name),
  );

/**
 * A TEXT property's value, unescaped.
 *
 * @since 0.14.0
 */
export const text = (component: Component, name: string): Option.Option<string> =>
  Option.map(property(component, name), (part) => ContentLine.unescapeText(part.value));

/**
 * A multi-valued TEXT property's values (`CATEGORIES`), unescaped.
 *
 * @since 0.14.0
 */
export const textList = (component: Component, name: string): ReadonlyArray<string> =>
  Array.flatMap(
    Array.filter(component.properties, (part: Property) => part.name === String.toUpperCase(name)),
    (value: Property) =>
      Array.map(ContentLine.splitEscaped(value.value, ","), (part) =>
        ContentLine.unescapeText(part),
      ),
  );

/**
 * A TEXT property, escaped for writing.
 *
 * @since 0.14.0
 */
export const textProperty = (
  name: string,
  value: string,
  parameters: ReadonlyArray<Parameter> = [],
): Property => ({
  name: String.toUpperCase(name),
  parameters,
  value: ContentLine.escapeText(value),
});

/**
 * A calendar date.
 *
 * @since 0.14.0
 */
export interface LocalDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/**
 * A date and wall-clock time, with no zone.
 *
 * @since 0.14.0
 */
export interface LocalDateTime extends LocalDate {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

/**
 * A DATE or DATE-TIME value: an all-day `Date`, a `Utc` instant, a
 * `Floating` time (the same wall clock in every zone), or a `Zoned` time in
 * the zone its `TZID` names.
 *
 * @since 0.14.0
 */
export type Time =
  | { readonly _tag: "Date"; readonly date: LocalDate }
  | { readonly _tag: "Utc"; readonly instant: DateTime.Utc }
  | { readonly _tag: "Floating"; readonly local: LocalDateTime }
  | { readonly _tag: "Zoned"; readonly local: LocalDateTime; readonly tzid: string };

const DATE = /^(\d{4})(\d{2})(\d{2})$/;
const DATE_TIME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/;

const pad = (value: number, width: number) => `${value}`.padStart(width, "0");

const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const daysIn = (year: number, month: number) =>
  month === 2 ? (isLeapYear(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;

const isValidDate = ({ year, month, day }: LocalDate) =>
  month >= 1 && month <= 12 && day >= 1 && day <= daysIn(year, month);

const isValidTime = (local: LocalDateTime) =>
  isValidDate(local) && local.hour <= 23 && local.minute <= 59 && local.second <= 60;

/**
 * Reads a DATE or DATE-TIME property (`DTSTART`, `DUE`, `RECURRENCE-ID`, …);
 * none when the value is neither or names an impossible date.
 *
 * @since 0.14.0
 */
export const timeOf = (prop: Property): Option.Option<Time> => {
  const date = DATE.exec(prop.value);
  if (date !== null) {
    const [, year = "", month = "", day = ""] = date;
    const value = { year: +year, month: +month, day: +day };
    return isValidDate(value) ? Option.some({ _tag: "Date", date: value }) : Option.none();
  }
  const match = DATE_TIME.exec(prop.value);
  if (match === null) return Option.none();
  const [, year = "", month = "", day = "", hour = "", minute = "", second = "", zone] = match;
  const local = {
    year: +year,
    month: +month,
    day: +day,
    hour: +hour,
    minute: +minute,
    second: +second,
  };
  if (!isValidTime(local)) return Option.none();
  if (zone === "Z")
    return Option.map(
      DateTime.make({ ...local, second: Math.min(local.second, 59), millisecond: 0 }),
      (instant): Time => ({ _tag: "Utc", instant: DateTime.toUtc(instant) }),
    );
  return Option.some(
    Option.match(parameter(prop, "TZID"), {
      onNone: (): Time => ({ _tag: "Floating", local }),
      onSome: (tzid): Time => ({ _tag: "Zoned", local, tzid }),
    }),
  );
};

const dateText = (date: LocalDate) =>
  `${pad(date.year, 4)}${pad(date.month, 2)}${pad(date.day, 2)}`;
const localText = (local: LocalDateTime) =>
  `${dateText(local)}T${pad(local.hour, 2)}${pad(local.minute, 2)}${pad(local.second, 2)}`;

/**
 * A DATE or DATE-TIME property holding `time`: `VALUE=DATE` for a date,
 * `TZID` for a zoned time. A zoned time's `TZID` should be defined by a
 * `VTIMEZONE` in the calendar, unless the server accepts IANA names by
 * reference (Fastmail does).
 *
 * @since 0.14.0
 */
export const timeProperty = (name: string, time: Time): Property => {
  const upper = String.toUpperCase(name);
  return Match.valueTags(time, {
    Date: ({ date }): Property => ({
      name: upper,
      parameters: [{ name: "VALUE", values: ["DATE"] }],
      value: dateText(date),
    }),
    Utc: ({ instant }): Property => {
      const parts = DateTime.toPartsUtc(instant);
      return {
        name: upper,
        parameters: [],
        value: `${localText({
          year: parts.year,
          month: parts.month,
          day: parts.day,
          hour: parts.hour,
          minute: parts.minute,
          second: parts.second,
        })}Z`,
      };
    },
    Floating: ({ local }): Property => ({ name: upper, parameters: [], value: localText(local) }),
    Zoned: ({ local, tzid }): Property => ({
      name: upper,
      parameters: [{ name: "TZID", values: [tzid] }],
      value: localText(local),
    }),
  });
};

const zonedAt = (local: LocalDateTime, timeZone: DateTime.TimeZone) =>
  DateTime.makeZoned(
    {
      year: local.year,
      month: local.month,
      day: local.day,
      hour: local.hour,
      minute: local.minute,
      second: Math.min(local.second, 59),
      millisecond: 0,
    },
    { timeZone, adjustForTimeZone: true },
  );

/**
 * A {@link Time} as a `DateTime`: a `Utc` instant as is, a `Zoned` time in
 * its zone when the `TZID` is an IANA name, and a `Date` (at midnight) or
 * `Floating` time in `zone` when one is given. None otherwise.
 *
 * @since 0.14.0
 */
export const toDateTime = (
  time: Time,
  zone?: DateTime.TimeZone,
): Option.Option<DateTime.DateTime> =>
  Match.valueTags(time, {
    Utc: ({ instant }): Option.Option<DateTime.DateTime> => Option.some(instant),
    Zoned: ({ local, tzid }) =>
      Option.flatMap(DateTime.zoneMakeNamed(tzid), (named) => zonedAt(local, named)),
    Floating: ({ local }) =>
      Option.flatMap(Option.fromNullishOr(zone), (last) => zonedAt(local, last)),
    Date: ({ date }) =>
      Option.flatMap(Option.fromNullishOr(zone), (last) =>
        zonedAt(
          { year: date.year, month: date.month, day: date.day, hour: 0, minute: 0, second: 0 },
          last,
        ),
      ),
  });

/**
 * What {@link event} builds a `VEVENT` from. `stamp` is its `DTSTAMP`, when
 * this copy was made; `end` is exclusive.
 *
 * @since 0.14.0
 */
export interface EventInput {
  readonly uid: string;
  readonly stamp: DateTime.Utc;
  readonly start: Time;
  readonly end?: Time;
  readonly summary?: string;
  readonly description?: string;
  readonly location?: string;
}

const optionalText = (name: string, value: Option.Option<string>): ReadonlyArray<Property> =>
  Array.map(Array.fromOption(value), (innerValue) => textProperty(name, innerValue));

/**
 * A `VEVENT` component.
 *
 * @since 0.14.0
 */
export const event = (input: EventInput): Component => ({
  name: "VEVENT",
  properties: [
    textProperty("UID", input.uid),
    timeProperty("DTSTAMP", { _tag: "Utc", instant: input.stamp }),
    timeProperty("DTSTART", input.start),
    ...Array.map(Array.fromNullishOr(input.end), (end) => timeProperty("DTEND", end)),
    ...optionalText("SUMMARY", Option.fromNullishOr(input.summary)),
    ...optionalText("DESCRIPTION", Option.fromNullishOr(input.description)),
    ...optionalText("LOCATION", Option.fromNullishOr(input.location)),
  ],
  components: [],
});

/**
 * A `VCALENDAR` holding `components`, with `VERSION:2.0` and the `PRODID`
 * naming the product that wrote it (`-//Example//App//EN`).
 *
 * @since 0.14.0
 */
export const calendar = (prodId: string, children: ReadonlyArray<Component>): Component => ({
  name: "VCALENDAR",
  properties: [textProperty("VERSION", "2.0"), textProperty("PRODID", prodId)],
  components: children,
});
