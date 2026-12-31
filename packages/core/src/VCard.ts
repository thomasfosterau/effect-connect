/**
 * vCard (RFC 6350, and the 3.0 of RFC 2426) as data: a card is a list of
 * properties, read and written by a total codec over the same content lines
 * as {@link ICalendar} (folding, groups, parameter quoting and RFC 6868 caret
 * escapes), with readers for TEXT and structured values (`N`, `ADR`) and a
 * builder for the common properties. Needs only `effect`.
 *
 * @module VCard
 * @since 0.14.0
 */
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as String from "effect/String";
import * as ICalendar from "./ICalendar.ts";
import * as ContentLine from "./internal/contentLine.ts";

/**
 * A text is not vCard: a line with no name or value, a parameter left open,
 * a card not closed, a component other than `VCARD`, or a card without a
 * `VERSION`. `line` is the physical line it was found on; `message` never
 * quotes the text.
 *
 * @since 0.14.0
 */
export class VCardError extends Schema.TaggedError<VCardError, { readonly brand: unique symbol }>()(
  "VCardError",
  { message: Schema.String, line: Schema.Int },
) {}

/**
 * A property parameter: its upper-cased name and its values, unquoted. The
 * same schema as {@link ICalendar.Parameter}.
 *
 * @since 0.14.0
 */
export const Parameter = ICalendar.Parameter;

/**
 * @since 0.14.0
 */
export type Parameter = typeof Parameter.Type;

/**
 * A property: its group (`item1` in `item1.EMAIL`, which ties it to an
 * `item1.X-ABLABEL`), upper-cased name, parameters and value as written
 * (TEXT escapes kept; read it with {@link text} or {@link structured}).
 *
 * @since 0.14.0
 */
export const Property = Schema.Struct({
  group: Schema.Option(Schema.String),
  name: Schema.String,
  parameters: Schema.Array(Parameter),
  value: Schema.String,
});

/**
 * @since 0.14.0
 */
export type Property = typeof Property.Type;

/**
 * A card: its properties in order, `BEGIN` and `END` left out.
 *
 * @since 0.14.0
 */
export const Card = Schema.Struct({ properties: Schema.Array(Property) });

/**
 * @since 0.14.0
 */
export type Card = typeof Card.Type;

const toCard = (node: ContentLine.Node): Result.Result<Card, VCardError> => {
  if (node.name !== "VCARD")
    return Result.fail(new VCardError({ message: "Expected VCARD components", line: 1 }));
  if (Array.isReadonlyArrayNonEmpty(node.children))
    return Result.fail(new VCardError({ message: "A vCard holds no components", line: 1 }));
  if (!Array.some(node.lines, (line) => line.name === "VERSION"))
    return Result.fail(new VCardError({ message: "A vCard has no VERSION", line: 1 }));
  return Result.succeed({ properties: node.lines });
};

const toNode = (card: Card): ContentLine.Node => ({
  name: "VCARD",
  lines: Array.map(card.properties, (line) => ({
    group: line.group,
    name: String.toUpperCase(line.name),
    parameters: Array.map(line.parameters, (param) => ({
      name: String.toUpperCase(param.name),
      values: param.values,
    })),
    value: line.value,
  })),
  children: [],
});

/**
 * Parses vCard text holding one or more cards (a `.vcf` file). Total: any
 * other text fails with {@link VCardError}.
 *
 * @since 0.14.0
 */
export const parse = (text: string): Effect.Effect<ReadonlyArray<Card>, VCardError> =>
  Result.match(ContentLine.parseDocument(text), {
    onFailure: (failure) => Effect.fail(new VCardError(failure)),
    onSuccess: (roots) =>
      Array.isReadonlyArrayNonEmpty(roots)
        ? Effect.forEach(roots, (root) => Effect.fromResult(toCard(root)), { concurrency: 1 })
        : Effect.fail(new VCardError({ message: "Expected a VCARD", line: 1 })),
  });

/**
 * Parses exactly one card, as a CardDAV address object holds.
 *
 * @since 0.14.0
 */
export const parseCard = (text: string): Effect.Effect<Card, VCardError> =>
  Effect.flatMap(parse(text), (cards) =>
    cards.length === 1
      ? Effect.succeed(cards[0] ?? { properties: [] })
      : Effect.fail(new VCardError({ message: "Expected one VCARD", line: 1 })),
  );

/**
 * Writes a card as vCard text: CRLF line ends, lines folded at 75 octets,
 * parameter values quoted where they must be.
 *
 * @since 0.14.0
 */
export const print = (card: Card): string => ContentLine.printNode(toNode(card));

/**
 * Writes several cards, one after another.
 *
 * @since 0.14.0
 */
export const printAll = (cards: ReadonlyArray<Card>): string =>
  Array.join(Array.map(cards, print), "");

/**
 * A {@link Card} from its vCard text (exactly one card), through
 * {@link parseCard} and {@link print}.
 *
 * @since 0.14.0
 */
export const CardFromString = Schema.String.pipe(
  Schema.decodeTo(
    Card,
    SchemaTransformation.transformEffect({
      decode: (text, options) =>
        Effect.mapError(
          parseCard(text),
          (error) => new SchemaIssue.InvalidValue({ message: error.message }, text, options),
        ),
      encode: (card) => Effect.succeed(print(card)),
    }),
  ),
);

/**
 * @since 0.14.0
 */
export type CardFromString = typeof CardFromString.Type;

/**
 * The properties named `name` (case-insensitive), in order.
 *
 * @since 0.14.0
 */
export const properties = (card: Card, name: string): ReadonlyArray<Property> =>
  Array.filter(card.properties, (part) => part.name === String.toUpperCase(name));

/**
 * The first property named `name` (case-insensitive).
 *
 * @since 0.14.0
 */
export const property = (card: Card, name: string): Option.Option<Property> =>
  Array.head(properties(card, name));

/**
 * A property's parameter values (case-insensitive name), empty without it.
 *
 * @since 0.14.0
 */
export const parameter = (of: Property, name: string): ReadonlyArray<string> =>
  Array.flatMap(
    Array.filter(of.parameters, (part) => part.name === String.toUpperCase(name)),
    (part: Parameter) => part.values,
  );

/**
 * A property's TEXT value, unescaped.
 *
 * @since 0.14.0
 */
export const textOf = (of: Property): string => ContentLine.unescapeText(of.value);

/**
 * The first TEXT property named `name`, unescaped.
 *
 * @since 0.14.0
 */
export const text = (card: Card, name: string): Option.Option<string> =>
  Option.map(property(card, name), textOf);

/**
 * A structured value (`N`, `ADR`, `ORG`, `GENDER`): its `;`-separated
 * components, each a `,`-separated list, unescaped.
 *
 * @since 0.14.0
 */
export const structuredOf = (of: Property): ReadonlyArray<ReadonlyArray<string>> =>
  Array.map(ContentLine.splitEscaped(of.value, ";"), (part) =>
    Array.map(ContentLine.splitEscaped(part, ","), (item) => ContentLine.unescapeText(item)),
  );

/**
 * The first structured property named `name`, read by {@link structuredOf}.
 *
 * @since 0.14.0
 */
export const structured = (
  card: Card,
  name: string,
): Option.Option<ReadonlyArray<ReadonlyArray<string>>> =>
  Option.map(property(card, name), structuredOf);

/**
 * A TEXT property, escaped for writing.
 *
 * @since 0.14.0
 */
export const textProperty = (
  name: string,
  value: string,
  parameters: ReadonlyArray<Parameter> = [],
  group: Option.Option<string> = Option.none(),
): Property => ({
  group,
  name: String.toUpperCase(name),
  parameters,
  value: ContentLine.escapeText(value),
});

/**
 * A structured property: each component is a list of values (usually one).
 *
 * @since 0.14.0
 */
export const structuredProperty = (
  name: string,
  components: ReadonlyArray<ReadonlyArray<string>>,
  parameters: ReadonlyArray<Parameter> = [],
): Property => ({
  group: Option.none(),
  name: String.toUpperCase(name),
  parameters,
  value: Array.join(
    Array.map(components, (component) =>
      Array.join(Array.map(component, ContentLine.escapeText), ","),
    ),
    ";",
  ),
});

/**
 * A person's name, as `N` holds it.
 *
 * @since 0.14.0
 */
export interface Name {
  readonly family?: string;
  readonly given?: string;
  readonly additional?: ReadonlyArray<string>;
  readonly prefixes?: ReadonlyArray<string>;
  readonly suffixes?: ReadonlyArray<string>;
}

/**
 * An email address or phone number, and its `TYPE`s (`work`, `home`, `cell`, …).
 *
 * @since 0.14.0
 */
export interface Typed {
  readonly value: string;
  readonly types?: ReadonlyArray<string>;
}

/**
 * What {@link card} builds a vCard 4.0 from. `fullName` is its required
 * `FN`; `uid` names it across edits.
 *
 * @since 0.14.0
 */
export interface CardInput {
  readonly uid: string;
  readonly fullName: string;
  readonly name?: Name;
  readonly emails?: ReadonlyArray<Typed>;
  readonly phones?: ReadonlyArray<Typed>;
  readonly organization?: string;
  readonly note?: string;
}

const typeParameters = (types: ReadonlyArray<string>): ReadonlyArray<Parameter> =>
  Array.isReadonlyArrayNonEmpty(types) ? [{ name: "TYPE", values: types }] : [];

const optionalText = (name: string, value: Option.Option<string>): ReadonlyArray<Property> =>
  Array.map(Array.fromOption(value), (innerValue) => textProperty(name, innerValue));

const nameProperty = (name: Name): Property =>
  structuredProperty("N", [
    [name.family ?? ""],
    [name.given ?? ""],
    name.additional ?? [],
    name.prefixes ?? [],
    name.suffixes ?? [],
  ]);

/**
 * A vCard 4.0 card. Phone numbers are written as text (`VALUE=text`).
 *
 * @since 0.14.0
 */
export const card = (input: CardInput): Card => ({
  properties: [
    textProperty("VERSION", "4.0"),
    textProperty("UID", input.uid),
    textProperty("FN", input.fullName),
    ...Array.map(Array.fromNullishOr(input.name), nameProperty),
    ...Array.map(input.emails ?? [], (email) =>
      textProperty("EMAIL", email.value, typeParameters(email.types ?? [])),
    ),
    ...Array.map(input.phones ?? [], (phone) =>
      textProperty("TEL", phone.value, [
        { name: "VALUE", values: ["text"] },
        ...typeParameters(phone.types ?? []),
      ]),
    ),
    ...optionalText("ORG", Option.fromNullishOr(input.organization)),
    ...optionalText("NOTE", Option.fromNullishOr(input.note)),
  ],
});
