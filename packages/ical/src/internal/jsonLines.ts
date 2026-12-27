/**
 * Content lines as JSON properties and back (RFC 7265 for iCalendar, RFC 7095
 * for vCard). Internal: `JCal` and `JCard` are the API.
 *
 * A value that does not fit its type is kept as a string of the text it has,
 * so that nothing is lost.
 *
 * @module
 */

import * as Ascii from "@thomasfosterau/effect-parse/Ascii";
import * as Compiler from "@thomasfosterau/effect-parse/Compiler";
import * as Parser from "@thomasfosterau/effect-parse/Parser";
import * as Token from "@thomasfosterau/effect-parse/Token";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as ContentLine from "../ContentLine.ts";
import * as Value from "../Value.ts";
import { digits, pad } from "./valueText.ts";

// ---------------------------------------------------------------------------
// The JSON
// ---------------------------------------------------------------------------

/** A property: its name, parameters, type, and one or more values. */
export const Property = Schema.TupleWithRest(
  Schema.Tuple([
    Schema.String,
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Array(Schema.String)])),
    Schema.String,
    Schema.Json,
  ]),
  [Schema.Json],
);

export type Property = typeof Property.Type;

const isArray = (value: Schema.Json): value is Schema.JsonArray => Arr.isArray(value);

const isObject = (value: Schema.Json): value is Schema.JsonObject =>
  P.isObjectOrArray(value) && !Arr.isArray(value);

const maximumDepth = 200;

const inner = (value: Schema.Json): Schema.JsonArray =>
  isArray(value) ? value : isObject(value) ? R.values(value) : [];

/** Whether arrays and objects nest no deeper than any calendar needs. */
export const isShallow = (json: Schema.Json, depth = 0): boolean =>
  depth <= maximumDepth && Arr.every(inner(json), (value) => isShallow(value, depth + 1));

// ---------------------------------------------------------------------------
// Dates and times
// ---------------------------------------------------------------------------

/** What is between the numbers of a date, and of a time. */
interface Separators {
  readonly date: string;
  readonly time: string;
}

const plain: Separators = { date: "", time: "" };
const extended: Separators = { date: "-", time: ":" };

const two = /*#__PURE__*/ Parser.map(/*#__PURE__*/ digits(2), (value) => pad(value));
const four = /*#__PURE__*/ Parser.map(/*#__PURE__*/ digits(4), (value) => pad(value, 4));

const orEmpty = Parser.map((text: Option.Option<string>) => Option.getOrElse(text, () => ""));

const literalOrNothing = (text: string) => (text === "" ? Parser.succeed("") : Token.literal(text));

const joined = (parts: ReadonlyArray<string>) => Arr.join(parts, "");

/** Changes a text that the parser matches as a whole, and no other. */
const whole = (parser: Parser.Parser<string>) => {
  const compiled = Compiler.jit(Parser.allConsuming(parser));
  return (text: string): string => Result.getOrElse(Parser.parse(compiled, text), () => text);
};

/** Rewrites dates and times with other separators. Only their shape counts, not whether they exist. */
const rewriter = (from: Separators, to: Separators) => {
  const between = { date: literalOrNothing(from.date), time: literalOrNothing(from.time) };
  const day = Parser.map(Parser.preceded(between.date, two), (text) => `${to.date}${text}`);
  const smaller = Parser.map(Parser.preceded(between.time, two), (text) => `${to.time}${text}`);

  const date = Parser.alt(
    Parser.map(Parser.seq(four, day, day), joined),
    // A month without a day has its `-` in both forms.
    Parser.map(Parser.seq(four, Token.literal("-"), two), joined),
    four,
    Parser.map(Parser.seq(Token.literal("---"), two), joined),
    Parser.map(Parser.seq(Token.literal("--"), two, orEmpty(Parser.opt(day))), joined),
  );
  const minutes = Parser.map(Parser.seq(two, orEmpty(Parser.opt(smaller))), joined);
  const afterHour = Parser.map(Parser.seq(smaller, orEmpty(Parser.opt(smaller))), joined);
  const offset = Parser.map(
    Parser.seq(Token.oneOf("+-"), two, orEmpty(Parser.opt(afterHour))),
    joined,
  );
  const zone = Parser.alt(Parser.as(Ascii.caseless("Z"), "Z"), offset);
  const time = Parser.map(
    Parser.seq(
      Parser.alt(
        Parser.map(Parser.seq(two, orEmpty(Parser.opt(afterHour))), joined),
        Parser.map(Parser.seq(Token.literal("--"), two), joined),
        Parser.map(Parser.seq(Token.literal("-"), minutes), joined),
      ),
      orEmpty(Parser.opt(zone)),
    ),
    joined,
  );
  const afterT = Parser.map(Parser.preceded(Ascii.caseless("T"), time), (text) => `T${text}`);
  const dateTime = Parser.map(Parser.seq(date, afterT), joined);

  return {
    date: whole(date),
    "date-time": whole(dateTime),
    time: whole(time),
    timestamp: whole(dateTime),
    "date-and-or-time": whole(Parser.alt(dateTime, afterT, date)),
    "utc-offset": whole(offset),
  };
};

/** Types whose values differ only in their separators. */
type Rewriter = R.ReadonlyRecord<string, (text: string) => string>;

const toExtended: Rewriter = /*#__PURE__*/ rewriter(plain, extended);
const toPlain: Rewriter = /*#__PURE__*/ rewriter(extended, plain);

/** Rewrite a date or time; text of another type stays as it is. */
const rewrite = (rewriters: Rewriter, type: string, text: string): string =>
  Option.match(R.get(rewriters, type), { onNone: () => text, onSome: (change) => change(text) });

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

/**
 * How a value is divided: a `list` at its commas, `fields` at its semicolons,
 * and `lists` at both. A `pair` is `fields` whose text has no escapes.
 */
type Division = "list" | "fields" | "lists" | "pair";

/** The type a property has without a `VALUE`, and how its values are divided. */
interface Kind {
  readonly type: string;
  readonly division?: Division;
}

/** The properties of a format, by upper-cased name, how it writes a `VALUE`, and what it holds. */
export interface Format {
  readonly kinds: R.ReadonlyRecord<string, Kind>;
  readonly typeText: (type: string) => string;
  /** Whether a `BEGIN` of any name opens a component. */
  readonly nests: boolean;
}

export const kindsOf = (
  names: R.ReadonlyRecord<string, ReadonlyArray<string>>,
  divisions: R.ReadonlyRecord<string, Division>,
): R.ReadonlyRecord<string, Kind> =>
  R.fromEntries(
    Arr.flatMap(R.toEntries(names), ([type, properties]) =>
      Arr.map(properties, (name): [string, Kind] => [
        name,
        { type, ...R.getSomes({ division: R.get(divisions, name) }) },
      ]),
    ),
  );

const unknownKind: Kind = { type: "unknown" };

const kindOf = ({ kinds }: Format, name: string): Kind =>
  Option.getOrElse(R.get(kinds, name), () => unknownKind);

const integerOf = Schema.decodeOption(Value.IntegerFromString);
const floatOf = Schema.decodeOption(Value.FloatFromString);
const floatText = Schema.encodeOption(Value.FloatFromString);

const orText = (value: Option.Option<Schema.Json>, text: string): Schema.Json =>
  Option.getOrElse(value, () => text);

const numericParts = [
  "BYHOUR",
  "BYMINUTE",
  "BYMONTH",
  "BYMONTHDAY",
  "BYSECOND",
  "BYSETPOS",
  "BYWEEKNO",
  "BYYEARDAY",
  "COUNT",
  "INTERVAL",
];

/** A recurrence rule as an object (RFC 7265 §3.6.10), if each of its parts has a name of its own. */
const recurrenceJson = (text: string): Schema.Json => {
  const parts = Arr.map(Arr.filter(Str.split(text, ";"), Str.isNonEmpty), Str.split("="));
  const names = Arr.map(parts, ([name]) => Str.toLowerCase(name));
  if (!Arr.every(parts, (part) => part.length === 2) || Arr.dedupe(names).length !== parts.length) {
    return text;
  }
  return R.fromEntries(
    Arr.map(parts, ([name, value = ""]): [string, Schema.Json] => {
      const values = Arr.map(Str.split(value, ","), (each) =>
        Str.toUpperCase(name) === "UNTIL"
          ? (toExtended["date-and-or-time"]?.(each) ?? each)
          : Arr.contains(numericParts, Str.toUpperCase(name))
            ? orText(integerOf(each), each)
            : each,
      );
      return [Str.toLowerCase(name), values.length === 1 ? values[0] : values];
    }),
  );
};

const booleans: R.ReadonlyRecord<string, boolean> = { TRUE: true, FALSE: false };

/** How the types that are more than a string are read. */
const readers: R.ReadonlyRecord<string, (text: string) => Schema.Json> = {
  text: ContentLine.unescapeText,
  integer: (text) => orText(integerOf(text), text),
  float: (text) => orText(floatOf(text), text),
  boolean: (text) => orText(R.get(booleans, Str.toUpperCase(text)), text),
  period: (text) => Arr.map(Str.split(text, "/"), (each) => rewrite(toExtended, "date-time", each)),
  recur: recurrenceJson,
};

/** One value, not divided any more, as JSON. */
const scalarJson = (type: string, text: string): Schema.Json =>
  Option.match(R.get(readers, type), {
    onNone: () => rewrite(toExtended, type, text),
    onSome: (read) => read(text),
  });

/** A single field on its own is not an array. */
const oneOrAll = (values: Arr.NonEmptyReadonlyArray<Schema.Json>): Schema.Json =>
  values.length === 1 ? values[0] : values;

const split = (text: string, separator: "," | ";"): Arr.NonEmptyReadonlyArray<string> => {
  const parts = ContentLine.splitValue(text, separator);
  return Arr.isReadonlyArrayNonEmpty(parts) ? parts : [text];
};

/** How a divided value is read, given how one part of it is. */
const dividers: Record<
  Division,
  (text: string, scalar: (part: string) => Schema.Json) => Arr.NonEmptyReadonlyArray<Schema.Json>
> = {
  list: (text, scalar) => Arr.map(split(text, ","), scalar),
  fields: (text, scalar) => [oneOrAll(Arr.map(split(text, ";"), scalar))],
  lists: (text, scalar) => [
    oneOrAll(Arr.map(split(text, ";"), (field) => oneOrAll(Arr.map(split(field, ","), scalar)))),
  ],
  pair: (text) => [oneOrAll(Str.split(text, ";"))],
};

const valuesJson = (
  { division }: Kind,
  type: string,
  text: string,
): Arr.NonEmptyReadonlyArray<Schema.Json> => {
  const scalar = (each: string) => scalarJson(type, each);
  return division === undefined ? [scalar(text)] : dividers[division](text, scalar);
};

const isValueParameter = ({ name }: ContentLine.Parameter): boolean => name === "VALUE";

/** A content line as a JSON property. */
export const toProperty = (
  format: Format,
  { group, name, parameters, value }: ContentLine.ContentLine,
): Property => {
  const kind = kindOf(format, name);
  const type = Option.match(
    Option.flatMap(Arr.findFirst(parameters, isValueParameter), ({ values }) => Arr.head(values)),
    { onNone: () => kind.type, onSome: Str.toLowerCase },
  );
  const others = Arr.groupBy(
    Arr.filter(parameters, (parameter) => !isValueParameter(parameter)),
    (parameter) => Str.toLowerCase(parameter.name),
  );
  const [first, ...rest] = valuesJson(kind, type, value);
  return [
    Str.toLowerCase(name),
    {
      ...R.map(others, (same) => {
        const values = Arr.flatMap(same, (parameter) => parameter.values);
        return values.length === 1 ? (values[0] ?? "") : values;
      }),
      ...R.getSomes({ group: Option.fromUndefinedOr(group) }),
    },
    type,
    first,
    ...rest,
  ];
};

type Text = Result.Result<string, string>;

const together = (parts: ReadonlyArray<Text>, separator: string): Text =>
  Result.map(Result.all(parts), Arr.join(separator));

/** One value that is not an array or an object, as the text of a line. */
const scalarText = (type: string, value: Schema.Json, division?: Division): Text => {
  if (P.isNumber(value)) {
    return Result.fromOption(
      floatText(value),
      () => `${value} cannot be written without an exponent`,
    );
  }
  if (P.isBoolean(value)) {
    return Result.succeed(value ? "TRUE" : "FALSE");
  }
  if (value === null) {
    return Result.fail("a value is null");
  }
  if (!P.isString(value)) {
    return Result.fail("a value has too many levels");
  }
  return Result.succeed(
    type === "text" && division !== "pair"
      ? ContentLine.escapeText(value)
      : rewrite(toPlain, type, value),
  );
};

/** A value, or the values of an array. */
const each = (value: Schema.Json): Schema.JsonArray => (isArray(value) ? value : [value]);

const recurrenceText = (rule: Schema.JsonObject): Text =>
  together(
    Arr.map(R.toEntries(rule), ([name, part]) => {
      const type = Str.toLowerCase(name) === "until" ? "date-and-or-time" : "unknown";
      return Result.map(
        together(
          Arr.map(each(part), (value) => scalarText(type, value)),
          ",",
        ),
        (text) => `${Str.toUpperCase(name)}=${text}`,
      );
    }),
    ";",
  );

const valueText = (type: string, value: Schema.Json, division?: Division): Text => {
  if (type === "recur" && isObject(value)) {
    return recurrenceText(value);
  }
  if (type === "period" && isArray(value)) {
    return together(
      Arr.map(value, (time) => scalarText("date-time", time)),
      "/",
    );
  }
  return together(
    Arr.map(each(value), (field) =>
      together(
        Arr.map(each(field), (part) => scalarText(type, part, division)),
        ",",
      ),
    ),
    ";",
  );
};

const componentName = (text: string): string => Str.toUpperCase(Str.trim(text));

/** Whether a line opens a component, or closes the one it is in. */
const isMarker = (
  { nests }: Format,
  component: string,
  { name, value }: ContentLine.ContentLine,
): boolean =>
  name === "BEGIN"
    ? nests || componentName(value) === componentName(component)
    : name === "END" && componentName(value) === componentName(component);

/** A JSON property of a component as a content line, or what is wrong with it. */
export const fromProperty = (
  format: Format,
  component: string,
  [jsonName, jsonParameters, jsonType, ...values]: Property,
): Result.Result<ContentLine.ContentLine, string> => {
  const name = Str.toUpperCase(jsonName);
  const type = Str.toLowerCase(jsonType);
  const kind = kindOf(format, name);
  const { group, ...others } = R.mapKeys(jsonParameters, Str.toLowerCase);
  const parameters = Arr.map(
    // The type says what a VALUE would, and may not come with one.
    R.toEntries(R.filter(others, (_, parameter) => parameter !== "value")),
    ([parameter, value]): ContentLine.Parameter => ({
      name: Str.toUpperCase(parameter),
      values: P.isString(value) ? [value] : value,
    }),
  );
  const isStated = type !== kind.type && type !== "unknown";
  const line = Result.map(
    together(
      Arr.map(values, (value) => valueText(type, value, kind.division)),
      ",",
    ),
    (value): ContentLine.ContentLine => ({
      ...R.getSomes({ group: Option.liftPredicate(group, P.isString) }),
      name,
      parameters: isStated
        ? [{ name: "VALUE", values: [format.typeText(type)] }, ...parameters]
        : parameters,
      value,
    }),
  );
  return line.pipe(
    Result.filterOrFail(
      (read) => !isMarker(format, component, read),
      () => "it is not a property",
    ),
    Result.mapError((message) => `Cannot read the property "${jsonName}": ${message}`),
  );
};
