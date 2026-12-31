/**
 * jCal (RFC 7265): iCalendar as JSON.
 *
 * @module
 * @since 0.16.0
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import type * as ContentLine from "./ContentLine.ts";
import * as Lines from "./ContentLine.ts";
import { EncodeError, encodeResult as encodeText } from "./Encoder.ts";
import * as JsonLines from "./internal/jsonLines.ts";
import { parseTree } from "./internal/parser.ts";
import { ParseError, parseResult as parseText } from "./Parser.ts";
import type * as Model from "./Model.ts";

/**
 * A property in jCal: its name, its parameters, the type of its values, and
 * the values, of which there is at least one.
 *
 * @since 0.16.0
 */
export const Property = JsonLines.Property;

/**
 * The type of a {@link Property}.
 *
 * @since 0.16.0
 */
export type Property = JsonLines.Property;

/**
 * A component in jCal: its name, its properties and its sub-components.
 *
 * @since 0.16.0
 */
export type Component = readonly [
  name: string,
  properties: ReadonlyArray<Property>,
  components: ReadonlyArray<Component>,
];

/**
 * A component in jCal. A calendar is the component `vcalendar`.
 *
 * @since 0.16.0
 */
export const Component: Schema.Codec<Component> = /*#__PURE__*/ Schema.Tuple([
  Schema.String,
  /*#__PURE__*/ Schema.Array(Property),
  /*#__PURE__*/ Schema.Array(/*#__PURE__*/ Schema.suspend(() => Component)),
]);

const format: JsonLines.Format = {
  kinds: /*#__PURE__*/ JsonLines.kindsOf(
    {
      text: [
        "ACTION",
        "BUSYTYPE",
        "CALSCALE",
        "CATEGORIES",
        "CLASS",
        "COLOR",
        "COMMENT",
        "CONTACT",
        "DESCRIPTION",
        "LOCATION",
        "LOCATION-TYPE",
        "METHOD",
        "NAME",
        "PARTICIPANT-TYPE",
        "PRODID",
        "PROXIMITY",
        "RELATED-TO",
        "REQUEST-STATUS",
        "RESOURCE-TYPE",
        "RESOURCES",
        "STATUS",
        "SUMMARY",
        "TRANSP",
        "TZID",
        "TZID-ALIAS-OF",
        "TZNAME",
        "UID",
        "VERSION",
      ],
      "date-time": [
        "ACKNOWLEDGED",
        "COMPLETED",
        "CREATED",
        "DTEND",
        "DTSTAMP",
        "DTSTART",
        "DUE",
        "EXDATE",
        "LAST-MODIFIED",
        "RDATE",
        "RECURRENCE-ID",
        "TZUNTIL",
      ],
      duration: ["DURATION", "TRIGGER"],
      uri: ["ATTACH", "TZURL", "URL"],
      "cal-address": ["ATTENDEE", "CALENDAR-ADDRESS", "ORGANIZER"],
      integer: ["PERCENT-COMPLETE", "PRIORITY", "REPEAT", "SEQUENCE"],
      float: ["GEO"],
      "utc-offset": ["TZOFFSETFROM", "TZOFFSETTO"],
      recur: ["EXRULE", "RRULE"],
      period: ["FREEBUSY"],
    },
    {
      CATEGORIES: "list",
      EXDATE: "list",
      FREEBUSY: "list",
      GEO: "fields",
      RDATE: "list",
      "REQUEST-STATUS": "fields",
      RESOURCES: "list",
    },
  ),
  typeText: String.toUpperCase,
  nests: true,
};

const toComponent = ({
  component,
  properties,
  components = [],
}: Model.UnknownComponent): Component => [
  String.toLowerCase(component),
  Array.map(properties, (line) => JsonLines.toProperty(format, line)),
  Array.map(components, toComponent),
];

/**
 * Write a calendar as jCal, synchronously.
 *
 * It has every property, parameter and component that iCalendar text has, with
 * the values as JSON has them: `20240115T100000Z` is `"2024-01-15T10:00:00Z"`,
 * an integer is a number, and a recurrence rule is an object. A value that
 * does not fit its type is a string of the text it has.
 *
 * @example
 * ```ts
 * import { JCal } from "@thomasfosterau/effect-ical"
 *
 * JCal.encodeResult({ component: "VCALENDAR", version: "2.0", prodid: { value: "-//Example//EN" } })
 * // Result.succeed(["vcalendar", [["version", {}, "text", "2.0"], ["prodid", {}, "text", "-//Example//EN"]], []])
 * ```
 *
 * @since 0.16.0
 */
export const encodeResult = (calendar: Model.VCalendar): Result.Result<Component, EncodeError> =>
  Result.flatMap(encodeText(calendar), (text) =>
    Result.mapBoth(parseTree(text), {
      onSuccess: toComponent,
      onFailure: ({ message }) => new EncodeError({ message }),
    }),
  );

/**
 * Write a calendar as jCal. See {@link encodeResult}.
 *
 * @example
 * ```ts
 * import { JCal, Parser } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const toJson = (text: string) =>
 *   Parser.parse(text).pipe(Effect.flatMap(JCal.encode), Effect.map((jcal) => JSON.stringify(jcal)))
 * ```
 *
 * @since 0.16.0
 */
export const encode = (calendar: Model.VCalendar): Effect.Effect<Component, EncodeError> =>
  Effect.suspend(() => Effect.fromResult(encodeResult(calendar)));

const decode = Schema.decodeUnknownResult(Component);

const marker = (name: string, component: string): ContentLine.ContentLine => ({
  name,
  parameters: [],
  value: String.toUpperCase(component),
});

/** The lines of a component, or what is wrong with it. */
const linesOf = ([name, properties, components]: Component): Result.Result<
  ReadonlyArray<ContentLine.ContentLine>,
  string
> =>
  Result.gen(function* () {
    const own = yield* Result.all(
      Array.map(properties, (property) => JsonLines.fromProperty(format, name, property)),
    );
    const nested = yield* Result.all(Array.map(components, linesOf));

    return [marker("BEGIN", name), ...own, ...Array.flatten(nested), marker("END", name)];
  });

/**
 * Read jCal into a calendar, synchronously. `json` is what `JSON.parse` gives.
 *
 * It fails with a {@link ParseError} for JSON that is not jCal, and for a
 * calendar that {@link parse} would not read as text either.
 *
 * @example
 * ```ts
 * import { JCal } from "@thomasfosterau/effect-ical"
 *
 * JCal.parseResult([
 *   "vcalendar",
 *   [["version", {}, "text", "2.0"], ["prodid", {}, "text", "-//Example//EN"]],
 *   [["vevent", [["dtstart", {}, "date", "2024-01-15"]], []]],
 * ])
 * ```
 *
 * @since 0.16.0
 */
export const parseResult = (json: Schema.Json): Result.Result<Model.VCalendar, ParseError> => {
  if (!JsonLines.isShallow(json)) {
    return Result.fail(
      new ParseError({ reason: "TooDeep", message: "The JSON is nested too deeply" }),
    );
  }
  const text = Result.gen(function* () {
    const component = yield* Result.mapError(decode(json), ({ message }) => message);
    if (String.toLowerCase(component[0]) !== "vcalendar") {
      return yield* Result.fail(`it is a "${component[0]}", not a "vcalendar"`);
    }
    const lines = yield* linesOf(component);
    return yield* Result.mapError(
      Result.all(Array.map(lines, Lines.format)),
      ({ message }) => message,
    );
  });
  return Result.flatMap(
    Result.mapBoth(text, {
      onFailure: (message) =>
        new ParseError({ reason: "InvalidJson", message: `Invalid jCal: ${message}` }),
      onSuccess: Array.join("\r\n"),
    }),
    parseText,
  );
};

/**
 * Read jCal into a calendar. See {@link parseResult}.
 *
 * @example
 * ```ts
 * import { JCal } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 * import type * as Schema from "effect/Schema"
 *
 * const read = (json: Schema.Json) =>
 *   JCal.parse(json).pipe(Effect.map((calendar) => calendar.events?.length ?? 0))
 * ```
 *
 * @since 0.16.0
 */
export const parse = (json: Schema.Json): Effect.Effect<Model.VCalendar, ParseError> =>
  Effect.suspend(() => Effect.fromResult(parseResult(json)));
