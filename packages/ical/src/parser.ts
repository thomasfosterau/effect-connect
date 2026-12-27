/**
 * Parse iCalendar (RFC 5545) text into the plain {@link Types.VCalendar}
 * object model.
 *
 * The parser is a pure function returning a `Result` (`parseResult`), with an
 * `Effect` wrapper (`parse`) for use inside Effect programs. Content lines are
 * unfolded (RFC 5545 §3.1), component names are matched whatever their case,
 * property names are lower-cased into field names,
 * and the properties that may repeat (`ATTENDEE`, `CATEGORIES`, `EXDATE`, …)
 * collect into arrays.
 * TEXT values (`SUMMARY`, `UID`, `TZID`, …) are unescaped, and each
 * `CATEGORIES` and `RESOURCES` line splits at its unescaped commas. `GEO` and
 * `FREEBUSY` are read into structures. Other values are kept
 * verbatim: dates, durations and recurrence rules are not decoded. Parameters
 * of the typed fields (`DTSTART;TZID=…`, `ATTENDEE;CN=…`) are kept in each
 * component's `parameters` (see {@link Types.FieldParameters}). Properties a
 * component does not type are kept, as read, in its `extra`, and
 * sub-components of a type the model does not hold there in its
 * `components` (see {@link Types.Preserved}), so `encode(parse(text))` loses
 * nothing.
 *
 * What `parser.ts` exports beyond `ParseError`, `parse` and `parseResult` is
 * internal: the streaming parser shares it.
 *
 * @module
 * @since 0.1.0
 */

import * as Ascii from "@thomasfosterau/effect-parse/Ascii";
import * as Compiler from "@thomasfosterau/effect-parse/Compiler";
import * as Parser from "@thomasfosterau/effect-parse/Parser";
import * as Token from "@thomasfosterau/effect-parse/Token";
import * as Arr from "effect/Array";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as ContentLine from "./ContentLine.ts";
import {
  fieldName,
  isArrayProperty,
  isIntegerProperty,
  isKnownChild,
  isListProperty,
  isModelField,
  isTextProperty,
  isTypedProperty,
  subComponents,
} from "./internal/properties.ts";
import { readStructure } from "./internal/structures.ts";
import type * as Types from "./types.ts";

/**
 * The parser's failure: the input is not a well-formed `VCALENDAR` (no
 * calendar, an unclosed calendar, a line without a `:`, components nested
 * more than 100 levels deep, or a missing or wrong `VERSION` / `PRODID`).
 * `message` says which, for people, and `reason` for code:
 *
 * - `NoCalendar`: nothing opens a `VCALENDAR`.
 * - `UnclosedCalendar`: its `END` is missing.
 * - `InvalidLine`: a line is not a content line.
 * - `TooDeep`: components are nested too deeply.
 * - `MissingVersion`, `UnsupportedVersion`, `MissingProdid`: what `VERSION` and
 *   `PRODID` lack.
 * - `UnsupportedCalscale`: a `CALSCALE` that `Calendar.decode` does not take.
 * - `InvalidJson`: the JSON given to `JCal` is not jCal.
 *
 * When the failure belongs to one content line, `line` and `column` (both
 * 1-based) locate where that line starts in the input: the line without a
 * `:`, or the `BEGIN` line of a component that is never closed. Lines are
 * counted at each `\n`, as the parser splits them.
 *
 * @since 0.1.0
 */
export class ParseError extends Schema.TaggedError<ParseError, { readonly brand: unique symbol }>()(
  "ParseError",
  {
    reason: Schema.Literals([
      "NoCalendar",
      "UnclosedCalendar",
      "InvalidLine",
      "TooDeep",
      "MissingVersion",
      "UnsupportedVersion",
      "MissingProdid",
      "UnsupportedCalscale",
      "InvalidJson",
    ]),
    message: Schema.String,
    line: Schema.optional(Schema.Int),
    column: Schema.optional(Schema.Int),
  },
) {}

/** A 1-based line and column in the input. */
type Position = ContentLine.Position;

/**
 * One content line: `NAME[;PARAM=VALUE]*:VALUE`, with the name upper-cased
 * (and prefixed by its group, if it has one) and its parameters in order.
 *
 * @since 0.16.0
 */
export interface NameValue {
  readonly name: string;
  readonly parameters: ReadonlyArray<ContentLine.Parameter>;
  readonly value: string;
  /** The line as read, for `extra` and unknown components. */
  readonly content: ContentLine.ContentLine;
}

/** A property value as the parser produces it. */
type PropertyValue = Item | ReadonlyArray<Item>;

/** One value of a property. */
type Item = string | number | Types.Geo | Types.FreeBusyPeriods;

/**
 * One field of a parsed component: a property, a sub-component list, or one
 * of the {@link Types.Preserved} fields.
 */
type FieldValue =
  | PropertyValue
  | ReadonlyArray<RawComponent>
  | Types.FieldParameters
  | ReadonlyArray<ContentLine.ContentLine>
  | ReadonlyArray<Types.UnknownComponent>;

/**
 * A parsed component: its properties by field name, plus sub-component fields
 * and the {@link Types.Preserved} fields.
 */
interface RawComponent {
  readonly [field: string]: FieldValue;
}

/**
 * A parsed component (as the model's fields, and verbatim), its direct
 * children and the index of its `END` line.
 *
 * @since 0.16.0
 */
export interface ParsedComponent {
  readonly component: RawComponent;
  readonly raw: Types.UnknownComponent;
  readonly componentType: string;
  readonly children: ReadonlyArray<ParsedComponent>;
}

/**
 * One step along a component's own lines: a property, or a whole child.
 *
 * @since 0.16.0
 */
export type Step = Data.TaggedEnum<{
  Property: { readonly line: NameValue };
  Child: { readonly parsed: ParsedComponent };
}>;

/** @since 0.16.0 */
export const Step = /*#__PURE__*/ Data.taggedEnum<Step>();

/**
 * A content line as this parser read it before it kept parameters: the name
 * is the text before the first `;` or `:`, the parameters (everything up to
 * the first `:`, quoted or not) are skipped, and the value is the rest. It is
 * the fallback for a line `ContentLine.parse` rejects (an unterminated quote,
 * a name with characters RFC 5545 does not allow), so the parser accepts
 * exactly the lines it always has; such a line keeps no parameters.
 */
const nameAndValue = /*#__PURE__*/ Compiler.jit(
  /*#__PURE__*/ Parser.struct({
    name: /*#__PURE__*/ Parser.terminated(
      /*#__PURE__*/ Token.takeTill(";:"),
      /*#__PURE__*/ Token.takeTill(":"),
    ),
    value: /*#__PURE__*/ Parser.preceded(/*#__PURE__*/ Token.literal(":"), Token.rest),
  }),
);

/** A line without its parameters, read by {@link nameAndValue}. */
const parseLegacyLine = (line: string): Result.Result<NameValue, ParseError> =>
  Result.mapBoth(Parser.parse(nameAndValue, line), {
    onFailure: () =>
      new ParseError({ reason: "InvalidLine", message: `Invalid content line: ${line}` }),
    onSuccess: ({ name, value }) => {
      const upper = Str.toUpperCase(name);
      return {
        name: upper,
        parameters: [],
        value,
        content: { name: upper, parameters: [], value },
      };
    },
  });

/**
 * Parse a content line into its upper-cased name, its parameters and its
 * value: with `ContentLine.parse` (so a quoted `:` in a parameter value stays
 * in the parameter), falling back to {@link parseLegacyLine}.
 *
 * @since 0.16.0
 */
export const parseContentLine = (line: string): Result.Result<NameValue, ParseError> =>
  Result.match(ContentLine.parse(line), {
    onFailure: () => parseLegacyLine(line),
    onSuccess: (content) =>
      Result.succeed({
        name: Str.toUpperCase(
          content.group === undefined ? content.name : `${content.group}.${content.name}`,
        ),
        parameters: content.parameters,
        value: content.value,
        content,
      }),
  });

/**
 * The integer a numeric property's value starts with, read as
 * `Number.parseInt` always read it: leading whitespace skipped, an optional
 * sign, digits, and anything after them ignored.
 */
const leadingInteger = /*#__PURE__*/ Compiler.jit(
  /*#__PURE__*/ Parser.delimited(
    /*#__PURE__*/ Token.takeWhile((char: string) => char.trim() === ""),
    Ascii.decInt,
    Token.rest,
  ),
);

const propertyValue = (line: NameValue): Item =>
  isTextProperty(line.name)
    ? ContentLine.unescapeText(line.value)
    : isIntegerProperty(line.name)
      ? Result.getOrElse(Parser.parse(leadingInteger, line.value), (): Item => line.value)
      : isStructured(line)
        ? Option.getOrElse(readStructure(line), (): Item => line.value)
        : line.value;

/** Whether the model holds a line's property as a structure. */
const isStructured = ({ name }: NameValue): boolean => name === "GEO" || name === "FREEBUSY";

/**
 * Whether a component of type `componentType` types a line's property. A line
 * whose value is not the structure the model holds is untyped.
 */
const isTypedLine = (componentType: string): ((line: NameValue) => boolean) => {
  const isTyped = isTypedProperty(componentType);
  return (line) =>
    isTyped(line.name) && (!isStructured(line) || Option.isSome(readStructure(line)));
};

/**
 * The parameters of a component's typed property lines, by field (see
 * {@link Types.FieldParameters}): the held line's for a single-valued
 * property, every line's for a repeatable one, and only the fields where some
 * line carried parameters.
 */
const fieldParameters = (
  componentType: string,
  lines: ReadonlyArray<NameValue>,
): Types.FieldParameters => {
  const isArray = isArrayProperty(componentType);
  return R.filter(
    R.map(
      Arr.groupBy(Arr.filter(lines, isTypedLine(componentType)), ({ name }) => fieldName(name)),
      (group): ReadonlyArray<ReadonlyArray<ContentLine.Parameter>> =>
        isArray(group[0].name)
          ? Arr.map(group, ({ parameters }) => parameters)
          : [Arr.headNonEmpty(group).parameters],
    ),
    (lists) => Arr.some(lists, Arr.isReadonlyArrayNonEmpty),
  );
};

/**
 * Collect a component's property lines into fields; repeatable properties
 * collect into arrays in order. Untyped properties are collected too, under
 * their lower-cased names, the last occurrence winning, unless the model
 * has a field of that name; {@link preserved} keeps them as read in `extra`.
 */
const collectProperties = (componentType: string, lines: ReadonlyArray<NameValue>) => {
  const isTyped = isTypedLine(componentType);
  const isField = isModelField(componentType);
  const isArray = isArrayProperty(componentType);
  const [repeated, single] = Arr.partition(
    Arr.filter(lines, (line) => isTyped(line) || !isField(fieldName(line.name))),
    (line) => (isArray(line.name) ? Result.succeed(line) : Result.fail(line)),
  );
  const singles = R.fromEntries(
    Arr.map(single, (line) => [fieldName(line.name), propertyValue(line)] as const),
  );
  const groups = Arr.groupBy(repeated, ({ name }) => fieldName(name));
  return {
    ...singles,
    ...R.map(groups, (group) =>
      Arr.flatMap(group, (line) =>
        isListProperty(line.name)
          ? Arr.map(ContentLine.splitValue(line.value, ","), ContentLine.unescapeText)
          : [propertyValue(line)],
      ),
    ),
  };
};

/** `Some(values)` when there are any, otherwise `None`. */
const nonEmpty = <A>(values: ReadonlyArray<A>): Option.Option<ReadonlyArray<A>> =>
  Arr.isReadonlyArrayNonEmpty(values) ? Option.some(values) : Option.none();

/**
 * Whether a line repeats a property the component types but holds once. The
 * field takes the first line with a value, because the encoder leaves an empty
 * one out.
 */
const isRepeat = (
  componentType: string,
  lines: ReadonlyArray<NameValue>,
): ((line: NameValue) => boolean) => {
  const isTyped = isTypedLine(componentType);
  const isArray = isArrayProperty(componentType);
  const isHeldOnce = (line: NameValue): boolean => isTyped(line) && !isArray(line.name);
  const held = R.map(
    Arr.groupBy(Arr.filter(lines, isHeldOnce), ({ name }) => name),
    (group) =>
      Option.getOrElse(
        Arr.findFirst(group, ({ value }) => value !== ""),
        () => group[0],
      ),
  );
  return (line) => isHeldOnce(line) && held[line.name] !== line;
};

/**
 * The {@link Types.Preserved} fields of a component, each set only when
 * non-empty: its typed fields' `parameters`, the property lines that no field
 * holds, as read (`extra`), and its children of a type it does not hold in a
 * field, verbatim (`components`).
 */
const preserved = (
  componentType: string,
  held: ReadonlyArray<NameValue>,
  extra: ReadonlyArray<NameValue>,
  children: ReadonlyArray<ParsedComponent>,
): Types.Preserved => {
  const parameters = fieldParameters(componentType, held);
  // One `getSomes` per field: each record is homogeneous in its value type.
  return {
    ...R.getSomes({
      parameters: R.isEmptyRecord(parameters) ? Option.none() : Option.some(parameters),
    }),
    ...R.getSomes({ extra: nonEmpty(Arr.map(extra, ({ content }) => content)) }),
    ...R.getSomes({
      components: nonEmpty(
        Arr.filterMap(children, (child) =>
          isKnownChild(componentType)(child.componentType)
            ? Result.failVoid
            : Result.succeed(child.raw),
        ),
      ),
    }),
  };
};

/** A component kept verbatim: its property lines as read and its children, in order. */
const verbatim = (
  componentType: string,
  lines: ReadonlyArray<NameValue>,
  children: ReadonlyArray<ParsedComponent>,
): Types.UnknownComponent => ({
  component: componentType,
  properties: Arr.map(lines, ({ content }) => content),
  ...R.getSomes({ components: nonEmpty(Arr.map(children, ({ raw }) => raw)) }),
});

const ofType =
  (children: ReadonlyArray<ParsedComponent>) =>
  (componentType: string): ReadonlyArray<RawComponent> =>
    Arr.filterMap(children, (child) =>
      child.componentType === componentType ? Result.succeed(child.component) : Result.failVoid,
    );

/** The sub-component fields a component type carries, when any are present. */
const subComponentFields = (
  componentType: string,
  children: ReadonlyArray<ParsedComponent>,
): Record<string, ReadonlyArray<RawComponent>> => {
  const childrenOf = ofType(children);
  return R.fromEntries(
    Arr.filterMap(subComponents(componentType), ([field, type]) => {
      const matching = childrenOf(type);
      return Arr.isReadonlyArrayNonEmpty(matching)
        ? Result.succeed([field, matching] as const)
        : Result.failVoid;
    }),
  );
};

/** The `Child` steps' components, in order. */
const childrenOf = (steps: ReadonlyArray<Step>): ReadonlyArray<ParsedComponent> =>
  Arr.filterMap(steps, (step) =>
    Step.$is("Child")(step) ? Result.succeed(step.parsed) : Result.failVoid,
  );

/** The `Property` steps' lines, in order. */
const propertiesOf = (steps: ReadonlyArray<Step>): ReadonlyArray<NameValue> =>
  Arr.filterMap(steps, (step) =>
    Step.$is("Property")(step) ? Result.succeed(step.line) : Result.failVoid,
  );

/**
 * The input's lines, each parsed once.
 *
 * @since 0.16.0
 */
export type Contents = ReadonlyArray<ReturnType<typeof parseContentLine>>;

/**
 * The component type a `BEGIN` or `END` line names, upper-cased: names are
 * case-insensitive (RFC 5545 §2).
 *
 * @since 0.16.0
 */
export const componentName = ({ value }: NameValue): string => Str.toUpperCase(value.trim());

/**
 * Where a scan reaching a line ends: for each component type, the index of
 * the first `END:<type>` the scan meets before a line that fails or the end
 * of the input.
 */
type Ends = HashMap.HashMap<string, number>;

const noEnds: Ends = /*#__PURE__*/ HashMap.empty();

const endsAt = (ends: ReadonlyArray<Ends>, index: number): Ends => ends[index] ?? noEnds;

/** Where the component whose `BEGIN` is line `index` closes, if it does. */
const closeOf = (
  ends: ReadonlyArray<Ends>,
  index: number,
  componentType: string,
): Option.Option<number> => HashMap.get(endsAt(ends, index + 1), componentType);

/**
 * The line a scan moves to after line `index`: past the whole child a `BEGIN`
 * opens, or the next line when that child does not close.
 */
const nextIndex = (ends: ReadonlyArray<Ends>, index: number, line: NameValue): number =>
  1 +
  (line.name === "BEGIN"
    ? Option.getOrElse(closeOf(ends, index, componentName(line)), () => index)
    : index);

/**
 * The {@link Ends} of every line, found from the last line back, so a child
 * that is never closed costs its parent nothing to scan again. Trying each
 * child and then re-reading its lines would take time exponential in how
 * deeply unclosed components nest.
 */
const scanEnds = (contents: Contents): ReadonlyArray<Ends> =>
  Arr.reduceRight(
    contents,
    Arr.makeBy(contents.length, () => noEnds),
    (ends, content, index) => {
      ends[index] = Result.match(content, {
        onFailure: () => noEnds,
        onSuccess: (line) => {
          const rest = endsAt(ends, nextIndex(ends, index, line));
          return line.name === "END" ? HashMap.set(rest, componentName(line), index) : rest;
        },
      });
      return ends;
    },
  );

/** How deeply components may nest: RFC 5545 needs three levels. */
const MAX_DEPTH = 100;

/**
 * The {@link ParseError} fields that locate the line at an index.
 *
 * @since 0.16.0
 */
export type Locate = (index: number) => Partial<Position>;

/**
 * A component of these lines and children.
 *
 * @since 0.16.0
 */
export const assemble = (
  componentType: string,
  lines: ReadonlyArray<NameValue>,
  children: ReadonlyArray<ParsedComponent>,
): ParsedComponent => {
  const isTyped = isTypedLine(componentType);
  const repeats = isRepeat(componentType, lines);
  const held = Arr.filter(lines, (line) => !repeats(line));
  const extra = Arr.filter(lines, (line) => !isTyped(line) || repeats(line));
  return {
    component: {
      ...collectProperties(componentType, held),
      component: componentType,
      ...subComponentFields(componentType, children),
      ...preserved(componentType, held, extra, children),
    },
    raw: verbatim(componentType, lines, children),
    componentType,
    children,
  };
};

/**
 * Reads the components in `contents`.
 *
 * A component runs to its matching `END`. A nested `BEGIN` parses as a child;
 * a child that fails (for instance because it is never closed) is skipped and
 * its lines are read as its parent's own. A line without a `:` fails the
 * component; reaching the end of the input fails it as unclosed, and nesting
 * deeper than {@link MAX_DEPTH} fails the calendar.
 *
 * @since 0.16.0
 */
export const reader = (contents: Contents, locate: Locate) => {
  const ends = scanEnds(contents);
  const contentAt = (index: number) => Option.flatMap(Arr.get(contents, index), Result.getSuccess);

  /** The steps from line `begin` up to line `end`, in a component `depth` levels down. */
  const steps = (
    begin: number,
    end: number,
    depth: number,
  ): Result.Result<ReadonlyArray<Step>, ParseError> =>
    Result.all(
      Arr.flatten(
        Arr.unfold(begin, (index) =>
          index >= end
            ? Option.none()
            : Option.map(contentAt(index), (line) => [
                line.name === "BEGIN"
                  ? Arr.fromOption(
                      Option.map(closeOf(ends, index, componentName(line)), (close) =>
                        Result.map(build(componentName(line), index, close, depth + 1), (parsed) =>
                          Step.Child({ parsed }),
                        ),
                      ),
                    )
                  : [Result.succeed(Step.Property({ line }))],
                nextIndex(ends, index, line),
              ]),
        ),
      ),
    );

  /** The component of lines `begin` to `end`, its `BEGIN` and its matching `END`. */
  const build = (
    componentType: string,
    begin: number,
    end: number,
    depth: number,
  ): Result.Result<ParsedComponent, ParseError> =>
    depth > MAX_DEPTH
      ? Result.fail(
          new ParseError({
            reason: "TooDeep",
            message: `Components are nested more than ${MAX_DEPTH} levels deep`,
            ...locate(begin),
          }),
        )
      : Result.map(steps(begin + 1, end, depth), (own) =>
          assemble(componentType, propertiesOf(own), childrenOf(own)),
        );

  /** The `END:VCALENDAR` that closes a calendar whose own lines start at `first`. */
  const calendarEnd = (first: number): Option.Option<number> =>
    HashMap.get(endsAt(ends, first), "VCALENDAR");

  /** The line that stops a scan from `first`, if one does before the end of the input. */
  const brokenLine = (
    first: number,
  ): Option.Option<readonly [index: number, error: ParseError]> => {
    const scanned = Arr.unfold(first, (index) =>
      Option.map(contentAt(index), (line) => {
        const next = nextIndex(ends, index, line);
        return [next, next] as const;
      }),
    );
    const last = Option.getOrElse(Arr.last(scanned), () => first);
    return Option.map(
      Option.flatMap(Arr.get(contents, last), Result.getFailure),
      (error) => [last, error] as const,
    );
  };

  return { steps, build, calendarEnd, brokenLine };
};

/**
 * Why a calendar never closes: the line its scan stopped at, or else its
 * `BEGIN` line, which `begin` locates. `offset` is the index in the input of
 * the first line that `locate` knows.
 *
 * @since 0.16.0
 */
export const unclosed = (
  broken: Option.Option<readonly [index: number, error: ParseError]>,
  begin: Partial<Position>,
  locate: Locate,
  offset = 0,
): ParseError =>
  Option.match(broken, {
    onNone: () =>
      new ParseError({
        reason: "UnclosedCalendar",
        message: "Component VCALENDAR not closed",
        ...begin,
      }),
    onSome: ([index, { message }]) =>
      new ParseError({
        reason: "InvalidLine",
        message: `Error parsing content line at index ${offset + index}: ${message}`,
        ...locate(index),
      }),
  });

/** Parse the calendar whose `BEGIN:VCALENDAR` line is at `start`. */
const parseCalendar = (
  contents: Contents,
  start: number,
  locate: Locate,
): Result.Result<ParsedComponent, ParseError> => {
  const read = reader(contents, locate);
  return Option.match(read.calendarEnd(start + 1), {
    onNone: () => Result.fail(unclosed(read.brokenLine(start + 1), locate(start), locate)),
    onSome: (end) => read.build("VCALENDAR", start, end, 1),
  });
};

/**
 * Whether a line opens a calendar.
 *
 * @since 0.16.0
 */
export const isCalendarBegin = (content: Contents[number]): boolean =>
  Result.match(content, {
    onFailure: () => false,
    onSuccess: (line) => line.name === "BEGIN" && componentName(line) === "VCALENDAR",
  });

/**
 * A raw `VERSION` field as text, the way `String()` renders a property
 * value. `VERSION` is single-valued, so it is always a string or a number;
 * anything else (unreachable from parsed text) renders as a placeholder.
 */
const describeField = (value: FieldValue): string =>
  P.isString(value) || P.isNumber(value) ? String(value) : "[component]";

/**
 * The {@link Types.VCalendar} lists that hold a calendar's children, those not empty.
 *
 * @since 0.16.0
 */
export const componentLists = (
  children: ReadonlyArray<ParsedComponent>,
): Pick<Types.VCalendar, "timezones" | "events" | "todos" | "journals" | "freebusys"> => {
  const of = ofType(children);
  return {
    ...R.filter(
      {
        timezones: of("VTIMEZONE"),
        events: of("VEVENT"),
        todos: of("VTODO"),
        journals: of("VJOURNAL"),
        freebusys: of("VFREEBUSY"),
      },
      Arr.isReadonlyArrayNonEmpty,
    ),
  };
};

/**
 * Validate the parsed `VCALENDAR` and sort its children into the
 * {@link Types.VCalendar} component lists.
 *
 * @since 0.16.0
 */
export const toCalendar = ({ component: calendar, children }: ParsedComponent) => {
  const version = calendar["version"];
  const prodid = calendar["prodid"];
  if (!version) {
    return Result.fail(
      new ParseError({ reason: "MissingVersion", message: "VERSION property is required" }),
    );
  }
  if (version !== "2.0") {
    return Result.fail(
      new ParseError({
        reason: "UnsupportedVersion",
        message: `VERSION must be "2.0", got "${describeField(version)}"`,
      }),
    );
  }
  if (!prodid || !P.isString(prodid)) {
    return Result.fail(
      new ParseError({ reason: "MissingProdid", message: "PRODID property is required" }),
    );
  }
  const properties = R.filter(
    {
      calscale: calendar["calscale"],
      method: calendar["method"],
      name: calendar["name"],
      description: calendar["description"],
      uid: calendar["uid"],
      url: calendar["url"],
      lastmod: calendar["lastmod"],
      categories: calendar["categories"],
      refresh: calendar["refresh"],
      source: calendar["source"],
      color: calendar["color"],
      image: calendar["image"],
      parameters: calendar["parameters"],
      extra: calendar["extra"],
      components: calendar["components"],
    },
    P.isNotUndefined,
  );
  // The parser does not validate component contents; it keeps every property
  // value verbatim (a CALSCALE other than GREGORIAN, an event without DTSTART)
  // and sorts components by their `BEGIN` type, as it always has.
  return Result.succeed<Types.VCalendar>({
    component: "VCALENDAR",
    prodid,
    version,
    ...properties,
    ...componentLists(children),
  });
};

/** Parse the first calendar of an iCalendar string, before it is sorted into the model. */
const parseFirst = (icalString: string): Result.Result<ParsedComponent, ParseError> => {
  const lines = ContentLine.unfold(icalString);
  const contents = Arr.map(lines, ({ text }) => parseContentLine(text));
  const locate: Locate = (index) =>
    Option.match(Arr.get(lines, index), {
      onNone: () => ({}),
      onSome: ({ offset }) => ContentLine.positionOf(icalString, offset),
    });
  return Option.match(Arr.findFirstIndex(contents, isCalendarBegin), {
    onNone: () =>
      Result.fail(
        new ParseError({ reason: "NoCalendar", message: "No VCALENDAR component found" }),
      ),
    onSome: (start) => parseCalendar(contents, start, locate),
  });
};

/**
 * Parse an iCalendar string into its lines and components, as they are.
 *
 * @since 0.16.0
 */
export const parseTree = (icalString: string): Result.Result<Types.UnknownComponent, ParseError> =>
  Result.map(parseFirst(icalString), ({ raw }) => raw);

/**
 * Parse an iCalendar string into a {@link Types.VCalendar}, synchronously.
 *
 * Text before the first `BEGIN:VCALENDAR` and after its `END:VCALENDAR` is
 * ignored. Components of a type the model does not hold where they appear
 * are kept verbatim in their parent's `components`.
 *
 * @example
 * ```ts
 * import { parseResult } from "@thomasfosterau/effect-ical"
 * import * as Result from "effect/Result"
 *
 * const result = parseResult("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\nEND:VCALENDAR\r\n")
 * if (Result.isSuccess(result)) {
 *   console.log(result.success.prodid) // "-//Example//EN"
 * }
 * ```
 *
 * @since 0.1.0
 */
export const parseResult = (icalString: string): Result.Result<Types.VCalendar, ParseError> =>
  Result.flatMap(parseFirst(icalString), toCalendar);

/**
 * Parse an iCalendar string into a {@link Types.VCalendar}, failing with a
 * {@link ParseError}. The parse runs when the Effect runs.
 *
 * @example
 * ```ts
 * import { parse } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 *
 * const program = parse("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\nEND:VCALENDAR\r\n")
 * const calendar = await Effect.runPromise(program)
 * ```
 *
 * @since 0.1.0
 */
export const parse = (icalString: string): Effect.Effect<Types.VCalendar, ParseError> =>
  Effect.suspend(() => Effect.fromResult(parseResult(icalString)));
