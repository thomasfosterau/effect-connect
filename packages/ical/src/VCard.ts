/**
 * vCard 4.0 (RFC 6350): a plain object model for contact cards, a parser
 * and an encoder, built on the shared {@link ContentLine} layer.
 *
 * Every property instance keeps its group (`item1.EMAIL`) and its
 * parameters (`TYPE`, `PREF`, `LABEL`, …). TEXT values are unescaped when
 * parsed and escaped when encoded; structured values (`N`, `ADR`, `ORG`,
 * `GENDER`) are split into their components; URI, date and other values are
 * kept verbatim. Properties the model does not type, extra occurrences of an
 * at-most-once property, and values that do not fit their structure are
 * kept in order in `extra` and written back, so a parse → encode
 * round-trip loses nothing.
 *
 * vCard 3.0 (RFC 2426) and 2.1 cards are read into the same model, with their
 * version in `sourceVersion`. vCard 4.0 is written unless vCard 3.0 is asked for.
 *
 * @module
 * @since 0.1.0
 */

import * as Ascii from "@thomasfosterau/effect-parse/Ascii";
import * as Compiler from "@thomasfosterau/effect-parse/Compiler";
import * as Parser from "@thomasfosterau/effect-parse/Parser";
import * as Token from "@thomasfosterau/effect-parse/Token";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import { type Block, blocks, positionIn } from "./internal/blocks.ts";
import * as ContentLine from "./ContentLine.ts";
import * as Legacy from "./internal/vcardLegacy.ts";

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

/**
 * One property instance: its value, plus its parameters and group when it
 * has any.
 *
 * @since 0.1.0
 */
export interface Property<A = string> {
  readonly value: A;
  readonly parameters?: ReadonlyArray<ContentLine.Parameter>;
  readonly group?: string;
}

/**
 * The structured value of `N` (RFC 6350 §6.2.2): each component is a list.
 *
 * @since 0.1.0
 */
export interface Name {
  readonly familyNames: ReadonlyArray<string>;
  readonly givenNames: ReadonlyArray<string>;
  readonly additionalNames: ReadonlyArray<string>;
  readonly honorificPrefixes: ReadonlyArray<string>;
  readonly honorificSuffixes: ReadonlyArray<string>;
}

/**
 * The structured value of `ADR` (RFC 6350 §6.3.1): each component is a list.
 * RFC 6350 asks writers to leave `poBox` and `extendedAddress` empty.
 *
 * @since 0.1.0
 */
export interface Address {
  readonly poBox: ReadonlyArray<string>;
  readonly extendedAddress: ReadonlyArray<string>;
  readonly streetAddress: ReadonlyArray<string>;
  readonly locality: ReadonlyArray<string>;
  readonly region: ReadonlyArray<string>;
  readonly postalCode: ReadonlyArray<string>;
  readonly countryName: ReadonlyArray<string>;
}

/**
 * The structured value of `GENDER` (RFC 6350 §6.2.7): a sex (`M`, `F`, `O`,
 * `N`, `U` or empty) and an optional free-form identity.
 *
 * @since 0.1.0
 */
export interface Gender {
  readonly sex: string;
  readonly identity?: string;
}

/**
 * A vCard 4.0 card.
 *
 * Fields are named after their properties, lower-cased. `fn` is required
 * and may repeat (one per language, via `ALTID`); the other at-most-once
 * properties (`n`, `bday`, `anniversary`, `gender`, `prodid`, `rev`, `uid`,
 * `kind`) are single, and the rest are lists. TEXT values are unescaped;
 * `nickname` and `categories` are comma lists; `org` lists the organisation
 * name then its units. Empty lists are omitted.
 *
 * @since 0.1.0
 */
export interface VCard {
  readonly version: "4.0";
  /** The version the card was read from, when that was not 4.0. The encoder ignores it. */
  readonly sourceVersion?: "2.1" | "3.0";
  readonly fn: Array.NonEmptyReadonlyArray<Property>;
  readonly n?: Property<Name>;
  readonly nickname?: ReadonlyArray<Property<ReadonlyArray<string>>>;
  readonly photo?: ReadonlyArray<Property>;
  readonly bday?: Property;
  readonly anniversary?: Property;
  readonly gender?: Property<Gender>;
  readonly adr?: ReadonlyArray<Property<Address>>;
  readonly tel?: ReadonlyArray<Property>;
  readonly email?: ReadonlyArray<Property>;
  readonly impp?: ReadonlyArray<Property>;
  readonly lang?: ReadonlyArray<Property>;
  readonly tz?: ReadonlyArray<Property>;
  readonly geo?: ReadonlyArray<Property>;
  readonly title?: ReadonlyArray<Property>;
  readonly role?: ReadonlyArray<Property>;
  readonly logo?: ReadonlyArray<Property>;
  readonly org?: ReadonlyArray<Property<ReadonlyArray<string>>>;
  readonly member?: ReadonlyArray<Property>;
  readonly related?: ReadonlyArray<Property>;
  readonly categories?: ReadonlyArray<Property<ReadonlyArray<string>>>;
  readonly note?: ReadonlyArray<Property>;
  readonly prodid?: Property;
  readonly rev?: Property;
  readonly sound?: ReadonlyArray<Property>;
  readonly uid?: Property;
  readonly clientpidmap?: ReadonlyArray<Property>;
  readonly url?: ReadonlyArray<Property>;
  readonly key?: ReadonlyArray<Property>;
  readonly fburl?: ReadonlyArray<Property>;
  readonly caladruri?: ReadonlyArray<Property>;
  readonly caluri?: ReadonlyArray<Property>;
  readonly kind?: Property;
  readonly xml?: ReadonlyArray<Property>;
  readonly source?: ReadonlyArray<Property>;
  /** Properties the model does not type, in their original order. */
  readonly extra?: ReadonlyArray<ContentLine.ContentLine>;
}

/**
 * The parser's failure: a line is not a valid content line, a card is never
 * closed or is nested, or a card has no known `VERSION` or no `FN`.
 *
 * `line` and `column` (both 1-based) locate the failing line, or the card's
 * `BEGIN` line for a card-level failure.
 *
 * @since 0.1.0
 */
export class VCardParseError extends Schema.TaggedError<
  VCardParseError,
  { readonly brand: unique symbol }
>()("VCardParseError", {
  message: Schema.String,
  line: Schema.optional(Schema.Int),
  column: Schema.optional(Schema.Int),
}) {}

/**
 * The encoder's failure: a card has no `FN` (possible only for a value that
 * bypassed the types), or holds a line that is not safe to write (a line break
 * in a value that is not TEXT, or a delimiter in a name).
 *
 * @since 0.1.0
 */
export class VCardEncodeError extends Schema.TaggedError<
  VCardEncodeError,
  { readonly brand: unique symbol }
>()("VCardEncodeError", {
  message: Schema.String,
}) {}

/**
 * A minimal card with one formatted name.
 *
 * @example
 * ```ts
 * import { VCard } from "@thomasfosterau/effect-ical"
 *
 * const card: VCard.VCard = { ...VCard.make("Jane Doe"), email: [{ value: "jane@example.com" }] }
 * ```
 *
 * @since 0.1.0
 */
export const make = (fn: string): VCard => ({ version: "4.0", fn: [{ value: fn }] });

/** A property's parameters (none when it has no `parameters`). */
const parametersOf = (property: Property<unknown>): ReadonlyArray<ContentLine.Parameter> =>
  property.parameters ?? [];

/** `{ [key]: value }` when the value is present, otherwise nothing. */
const entry = <K extends string, V>(key: K, value: Option.Option<V>): { readonly [P in K]?: V } =>
  Option.match(value, {
    onNone: () => ({}),
    onSome: (innerValue) => Record.singleton(key, innerValue),
  });

/** A comma-separated list of parameter text (one quoted `TYPE` value). */
const commaList = /*#__PURE__*/ Compiler.jit(
  /*#__PURE__*/ Parser.separated(
    /*#__PURE__*/ Token.takeTill(","),
    /*#__PURE__*/ Token.literal(","),
    { min: 1 },
  ),
);

/** A `PREF` value: an unsigned integer (RFC 6350 §5.3 allows 1 to 100). */
const preference = /*#__PURE__*/ Compiler.jit(/*#__PURE__*/ Parser.allConsuming(Ascii.decUint));

/**
 * The `TYPE` values of a property, lower-cased, with comma lists inside one
 * quoted value (`TYPE="work,voice"`) split.
 *
 * @since 0.1.0
 */
export const types = (property: Property<unknown>): ReadonlyArray<string> =>
  Array.flatMap(
    Array.filter(parametersOf(property), (parameter) => parameter.name === "TYPE"),
    (parameter: ContentLine.Parameter) =>
      Array.flatMap(parameter.values, (value: string) =>
        Array.map(
          Result.getOrElse(Parser.parse(commaList, value), () => [value]),
          String.toLowerCase,
        ),
      ),
  );

/**
 * The property with the lowest `PREF` (1 is most preferred); properties
 * without a `PREF` that is an unsigned integer rank last, and ties keep
 * their order.
 *
 * @since 0.1.0
 */
export const preferred = <A>(properties: ReadonlyArray<Property<A>>): Option.Option<Property<A>> =>
  Array.head(
    Array.sortWith(
      properties,
      (property) =>
        Option.getOrElse(
          Option.flatMap(
            Array.findFirst(parametersOf(property), (parameter) => parameter.name === "PREF"),
            (parameter) => Option.fromNullishOr(parameter.values[0]),
          ).pipe(Option.flatMap((value) => Result.getSuccess(Parser.parse(preference, value)))),
          () => 101,
        ),
      Order.Number,
    ),
  );

// ---------------------------------------------------------------------------
// Decoding values
// ---------------------------------------------------------------------------

/** Whether the parameters say `VALUE=uri`. */
const isUri = (parameters: ReadonlyArray<ContentLine.Parameter>): boolean =>
  Array.some(
    parameters,
    ({ name: parameter, values }) =>
      parameter === "VALUE" && Array.some(values, (value) => String.toLowerCase(value) === "uri"),
  );

/** The line's parameters and group, as a property carries them. */
const propertyOf = <A>(line: ContentLine.ContentLine, value: A): Property<A> => ({
  value,
  ...entry(
    "parameters",
    Option.liftPredicate(line.parameters, Array.isReadonlyArrayNonEmpty<ContentLine.Parameter>),
  ),
  ...entry("group", Option.fromUndefinedOr(line.group)),
});

type Decoder<A> = (line: ContentLine.ContentLine) => Option.Option<A>;

/** A TEXT value, unescaped (verbatim when the line says `VALUE=uri`). */
const textValue: Decoder<string> = (line) =>
  Option.some(isUri(line.parameters) ? line.value : ContentLine.unescapeText(line.value));

/** A value kept verbatim: URIs, dates, language tags. */
const raw: Decoder<string> = (line) => Option.some(line.value);

/** A comma-separated TEXT list. */
const textList: Decoder<ReadonlyArray<string>> = (line) =>
  Option.some(Array.map(ContentLine.splitValue(line.value, ","), ContentLine.unescapeText));

/** A component list: empty when the component is empty. */
const componentList = (component: string): ReadonlyArray<string> =>
  component === ""
    ? []
    : Array.map(ContentLine.splitValue(component, ","), ContentLine.unescapeText);

/**
 * A `;`-structured value of at most `size` components (missing trailing
 * components are empty). More components than that do not fit: the line is
 * kept in `extra`.
 */
const structured =
  <A>(
    size: number,
    build: (component: (index: number) => ReadonlyArray<string>) => A,
  ): Decoder<A> =>
  (line) => {
    const components = ContentLine.splitValue(line.value, ";");
    return components.length > size
      ? Option.none()
      : Option.some(build((index) => componentList(components[index] ?? "")));
  };

const name: Decoder<Name> = structured(5, (component) => ({
  familyNames: component(0),
  givenNames: component(1),
  additionalNames: component(2),
  honorificPrefixes: component(3),
  honorificSuffixes: component(4),
}));

const address: Decoder<Address> = structured(7, (component) => ({
  poBox: component(0),
  extendedAddress: component(1),
  streetAddress: component(2),
  locality: component(3),
  region: component(4),
  postalCode: component(5),
  countryName: component(6),
}));

/** `ORG`: the organisation name, then its units, each unescaped. */
const organization: Decoder<ReadonlyArray<string>> = (line) =>
  Option.some(Array.map(ContentLine.splitValue(line.value, ";"), ContentLine.unescapeText));

const gender: Decoder<Gender> = (line) => {
  const [sex, identity, ...rest] = Array.map(
    ContentLine.splitValue(line.value, ";"),
    ContentLine.unescapeText,
  );
  return Array.isReadonlyArrayNonEmpty(rest)
    ? Option.none()
    : Option.some({ sex: sex ?? "", ...entry("identity", Option.fromUndefinedOr(identity)) });
};

/** The lines a field takes, and the decoded properties. */
interface Taken<A> {
  readonly used: ReadonlyArray<number>;
  readonly properties: ReadonlyArray<Property<A>>;
}

/** A card's line and its index among the card's lines. */
interface Indexed {
  readonly line: ContentLine.ContentLine;
  readonly index: number;
}

const take =
  (byName: Readonly<Record<string, ReadonlyArray<Indexed>>>) =>
  <A>(propertyName: string, decode: Decoder<A>, limit: number = Infinity): Taken<A> => {
    const decoded = Array.filterMap(byName[propertyName] ?? [], ({ line, index }) =>
      Option.match(decode(line), {
        onNone: () => Result.failVoid,
        onSome: (value) => Result.succeed([index, propertyOf(line, value)] as const),
      }),
    );
    const kept = Array.take(decoded, limit);
    return {
      used: Array.map(kept, ([index]) => index),
      properties: Array.map(kept, ([, property]) => property),
    };
  };

/** `{ [field]: properties }` when there are any, otherwise nothing. */
const many = <K extends string, A>(
  field: K,
  taken: Taken<A>,
): { readonly [P in K]?: ReadonlyArray<Property<A>> } =>
  Array.isReadonlyArrayNonEmpty(taken.properties) ? Record.singleton(field, taken.properties) : {};

/** `{ [field]: property }` when there is one, otherwise nothing. */
const one = <K extends string, A>(field: K, taken: Taken<A>): { readonly [P in K]?: Property<A> } =>
  Option.match(Array.head(taken.properties), {
    onNone: () => ({}),
    onSome: (property) => Record.singleton(field, property),
  });

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** One unfolded line, parsed or not, and its offset in the input. */
interface Located {
  readonly text: string;
  readonly parsed: Result.Result<ContentLine.ContentLine, ContentLine.ContentLineError>;
  readonly offset: number;
}

const locate =
  (start: number) =>
  ({ text, offset }: ContentLine.UnfoldedLine): Located => ({
    text,
    parsed: ContentLine.parse(text),
    offset: start + offset,
  });

const isMarker =
  (marker: "BEGIN" | "END") =>
  ({ parsed }: Located): boolean =>
    Result.isSuccess(parsed) &&
    parsed.success.name === marker &&
    String.toUpperCase(parsed.success.value) === "VCARD";

const isBegin = /*#__PURE__*/ isMarker("BEGIN");

const isEnd = /*#__PURE__*/ isMarker("END");

/** A `BEGIN:VCARD` or `END:VCARD` line. */
interface Marker {
  readonly begin: boolean;
  readonly index: number;
  readonly offset: number;
  /** How many cards are open after it. */
  readonly depth: number;
  /** Which outermost card it belongs to. */
  readonly card: number;
}

interface OpenCards {
  readonly depth: number;
  readonly card: number;
}

/** The markers of each outermost card, in order; an `END` with no card open stands alone. */
const markersByCard = (
  lines: ReadonlyArray<Located>,
): ReadonlyArray<Array.NonEmptyReadonlyArray<Marker>> => {
  const markers = Array.filterMap(lines, (located, index) =>
    isBegin(located) || isEnd(located)
      ? Result.succeed({ begin: isBegin(located), index, offset: located.offset })
      : Result.failVoid,
  );
  const [, placed] = Array.mapAccum(markers, { depth: 0, card: 0 }, (state: OpenCards, marker) => {
    const next: OpenCards = {
      depth: marker.begin ? state.depth + 1 : Math.max(0, state.depth - 1),
      card: state.depth === 0 ? state.card + 1 : state.card,
    };
    return [next, { ...marker, ...next }];
  });
  return Record.values(Array.groupBy(placed, ({ card }) => globalThis.String(card)));
};

/** The version of the card these lines start, when it is one that `Legacy` reads. */
const legacyVersion = (lines: ReadonlyArray<Located>): Option.Option<Legacy.LegacyVersion> =>
  Array.findFirst(lines, ({ parsed }) =>
    Option.filter(Result.getSuccess(parsed), (line) => line.name === "VERSION"),
  ).pipe(
    Option.map((line) => String.trim(line.value)),
    Option.filter((version) => version === "2.1" || version === "3.0"),
  );

/**
 * The card's own lines, with each card nested in it (a vCard 2.1 `AGENT`) as
 * one `AGENT` line that holds the card as text, as vCard 3.0 writes it.
 */
const withNestedAsText = (lines: ReadonlyArray<Located>): ReadonlyArray<Located> => {
  const [, nested] = Array.mapAccum(lines, 0, (depth: number, located) => [
    isBegin(located) ? depth + 1 : isEnd(located) ? depth - 1 : depth,
    { located, inner: depth > 0 || isBegin(located) },
  ]);
  const runs = Array.isReadonlyArrayNonEmpty(nested)
    ? Array.groupWith(nested, (left, right) => left.inner === right.inner)
    : [];
  return Array.flatMap(runs, (run) => {
    const located = Array.map(run, (line) => line.located);
    const text = Array.join(
      Array.map(located, (line) => line.text),
      "\n",
    );
    return run[0].inner
      ? [
          locate(run[0].located.offset)({
            text: `AGENT:${ContentLine.escapeText(text)}`,
            offset: 0,
          }),
        ]
      : Array.filter(located, (line) => !isEmptyAgent(line));
  });
};

/** The `AGENT:` line before a nested card. */
const isEmptyAgent = ({ parsed }: Located): boolean =>
  Result.isSuccess(parsed) && parsed.success.name === "AGENT" && parsed.success.value === "";

/** Build one card from the lines between its `BEGIN` and `END`. */
const toCard = (
  lines: ReadonlyArray<ContentLine.ContentLine>,
  fail: (message: string) => VCardParseError,
): Result.Result<VCard, VCardParseError> => {
  const versions = Array.filter(lines, (line) => line.name === "VERSION");
  if (!Array.some(versions, (line) => line.value === "4.0")) {
    return Result.fail(
      fail(
        Array.isReadonlyArrayNonEmpty(versions)
          ? `VERSION must be "4.0", "3.0" or "2.1", got "${versions[0].value}"`
          : "VERSION property is required",
      ),
    );
  }
  const indexed = Array.map(lines, (line, index): Indexed => ({ line, index }));
  const byName = Array.groupBy(indexed, ({ line }) => line.name);
  const takeOf = take(byName);
  const fields = {
    fn: takeOf("FN", textValue),
    n: takeOf("N", name, 1),
    nickname: takeOf("NICKNAME", textList),
    photo: takeOf("PHOTO", raw),
    bday: takeOf("BDAY", raw, 1),
    anniversary: takeOf("ANNIVERSARY", raw, 1),
    gender: takeOf("GENDER", gender, 1),
    adr: takeOf("ADR", address),
    tel: takeOf("TEL", raw),
    email: takeOf("EMAIL", textValue),
    impp: takeOf("IMPP", raw),
    lang: takeOf("LANG", raw),
    tz: takeOf("TZ", raw),
    geo: takeOf("GEO", raw),
    title: takeOf("TITLE", textValue),
    role: takeOf("ROLE", textValue),
    logo: takeOf("LOGO", raw),
    org: takeOf("ORG", organization),
    member: takeOf("MEMBER", raw),
    related: takeOf("RELATED", raw),
    categories: takeOf("CATEGORIES", textList),
    note: takeOf("NOTE", textValue),
    prodid: takeOf("PRODID", textValue, 1),
    rev: takeOf("REV", raw, 1),
    sound: takeOf("SOUND", raw),
    uid: takeOf("UID", raw, 1),
    clientpidmap: takeOf("CLIENTPIDMAP", raw),
    url: takeOf("URL", raw),
    key: takeOf("KEY", raw),
    fburl: takeOf("FBURL", raw),
    caladruri: takeOf("CALADRURI", raw),
    caluri: takeOf("CALURI", raw),
    kind: takeOf("KIND", textValue, 1),
    xml: takeOf("XML", textValue),
    source: takeOf("SOURCE", raw),
  };
  const fn = fields.fn.properties;
  if (!Array.isReadonlyArrayNonEmpty(fn)) {
    return Result.fail(fail("FN property is required"));
  }
  const used = HashSet.fromIterable([
    ...Array.flatMap(Record.values(fields), (field: Taken<unknown>) => field.used),
    ...Array.take(
      Array.filterMap(indexed, ({ line, index }) =>
        line.name === "VERSION" ? Result.succeed(index) : Result.failVoid,
      ),
      1,
    ),
  ]);
  const extra = Array.filterMap(indexed, ({ line, index }) =>
    HashSet.has(used, index) ? Result.failVoid : Result.succeed(line),
  );
  return Result.succeed({
    version: "4.0",
    fn,
    ...one("n", fields.n),
    ...many("nickname", fields.nickname),
    ...many("photo", fields.photo),
    ...one("bday", fields.bday),
    ...one("anniversary", fields.anniversary),
    ...one("gender", fields.gender),
    ...many("adr", fields.adr),
    ...many("tel", fields.tel),
    ...many("email", fields.email),
    ...many("impp", fields.impp),
    ...many("lang", fields.lang),
    ...many("tz", fields.tz),
    ...many("geo", fields.geo),
    ...many("title", fields.title),
    ...many("role", fields.role),
    ...many("logo", fields.logo),
    ...many("org", fields.org),
    ...many("member", fields.member),
    ...many("related", fields.related),
    ...many("categories", fields.categories),
    ...many("note", fields.note),
    ...one("prodid", fields.prodid),
    ...one("rev", fields.rev),
    ...many("sound", fields.sound),
    ...one("uid", fields.uid),
    ...many("clientpidmap", fields.clientpidmap),
    ...many("url", fields.url),
    ...many("key", fields.key),
    ...many("fburl", fields.fburl),
    ...many("caladruri", fields.caladruri),
    ...many("caluri", fields.caluri),
    ...one("kind", fields.kind),
    ...many("xml", fields.xml),
    ...many("source", fields.source),
    ...entry(
      "extra",
      Option.liftPredicate(extra, Array.isReadonlyArrayNonEmpty<ContentLine.ContentLine>),
    ),
  });
};

/**
 * Parse vCard text into its cards, synchronously.
 *
 * The input may hold any number of cards; lines outside a card are ignored,
 * even malformed ones. It fails on a line inside a card that is not a valid
 * content line, a card that is never closed, a card nested in another (except
 * a vCard 2.1 `AGENT`), and a card without a known `VERSION` or an `FN`.
 *
 * A vCard 3.0 or 2.1 card is rewritten as the vCard 4.0 that says the same:
 * `TYPE=PREF` is `PREF=1`, an inline photo is a `data:` URI, `LABEL` is a
 * parameter of its `ADR`, and a missing `FN` is made from `N` or `ORG`. What
 * 4.0 has no place for stays in `extra`.
 *
 * @example
 * ```ts
 * import { VCard } from "@thomasfosterau/effect-ical"
 * import * as Result from "effect/Result"
 *
 * const cards = Result.getOrThrow(
 *   VCard.parseResult("BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Jane Doe\r\nN:Doe;Jane;;;\r\nEND:VCARD\r\n"),
 * )
 * cards[0]?.n?.value.givenNames // ["Jane"]
 * ```
 *
 * @since 0.1.0
 */
export const parseResult = (text: string): Result.Result<ReadonlyArray<VCard>, VCardParseError> =>
  readBlock({ text, newlines: 0 });

/** The cards in a part of the input. */
const readBlock = (block: Block): Result.Result<ReadonlyArray<VCard>, VCardParseError> => {
  const { text } = block;
  const failure = (message: string, offset: number) =>
    new VCardParseError({ message, ...positionIn(block, offset) });
  const lines = Array.map(ContentLine.unfold(text), locate(0));

  /**
   * Unfolded again as its version folds, with its nested cards as text. A
   * soft line break may join a marker to the line before it, so the markers
   * are matched again.
   */
  const legacyLines = (
    version: Legacy.LegacyVersion,
    open: Marker,
    close: Marker,
  ): Result.Result<ReadonlyArray<Located>, VCardParseError> => {
    const own = Array.drop(
      Array.map(Legacy.unfold(version, text.slice(open.offset, close.offset)), locate(open.offset)),
      1,
    );
    return Array.every(
      markersByCard(own),
      (markers) => Array.headNonEmpty(markers).begin && Array.lastNonEmpty(markers).depth === 0,
    )
      ? Result.succeed(withNestedAsText(own))
      : Result.fail(failure("VCARD not closed", open.offset));
  };

  const readCard = (
    markers: Array.NonEmptyReadonlyArray<Marker>,
  ): Result.Result<VCard, VCardParseError> => {
    const open = Array.headNonEmpty(markers);
    const fail = (message: string) => failure(message, open.offset);
    const close = Array.lastNonEmpty(markers);
    if (!open.begin) {
      return Result.fail(fail("END:VCARD without BEGIN:VCARD"));
    }
    const nested = Array.findFirst(Array.tailNonEmpty(markers), ({ begin }) => begin);
    const firstLines = lines.slice(open.index + 1, Option.getOrElse(nested, () => close).index);
    const version = legacyVersion(firstLines);
    if (Option.isSome(nested) && !Option.contains(version, "2.1")) {
      return Result.fail(failure("Nested VCARD is not supported", nested.value.offset));
    }
    if (close.depth > 0) {
      return Result.fail(fail("VCARD not closed"));
    }
    const ownLines = Option.isSome(version)
      ? legacyLines(version.value, open, close)
      : Result.succeed(firstLines);
    return Result.flatMap(
      Result.flatMap(ownLines, (own) =>
        Result.all(
          Array.map(own, ({ parsed, offset }) =>
            Result.mapError(parsed, (error) => failure(error.message, offset)),
          ),
        ),
      ),
      (cardLines) =>
        Option.match(version, {
          onNone: () => toCard(cardLines, fail),
          onSome: (sourceVersion) =>
            Result.map(toCard(Legacy.toVersion4(sourceVersion, cardLines), fail), (card) => ({
              ...card,
              sourceVersion,
            })),
        }),
    );
  };

  return Result.all(Array.map(markersByCard(lines), readCard));
};

/**
 * Parse vCard text into its cards, failing with a {@link VCardParseError}.
 * The parse runs when the Effect runs.
 *
 * @example
 * ```ts
 * import { VCard } from "@thomasfosterau/effect-ical"
 *
 * const program = VCard.parse("BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Jane Doe\r\nEND:VCARD\r\n")
 * ```
 *
 * @since 0.1.0
 */
export const parse = (text: string): Effect.Effect<ReadonlyArray<VCard>, VCardParseError> =>
  Effect.suspend(() => Effect.fromResult(parseResult(text)));

/** The card being read from a stream. */
interface Unread {
  /** How many cards are open, nested ones included. */
  readonly depth: number;
  /** The text since the outermost card's `BEGIN`. */
  readonly card: Block;
}

const noCard: Unread = { depth: 0, card: { text: "", newlines: 0 } };

type ReadCards = Result.Result<ReadonlyArray<VCard>, VCardParseError>;

/** Where a block's text goes from one marker line to the next. */
interface Section {
  /** 1 for a `BEGIN`, -1 for an `END`, 0 for the text before the first marker. */
  readonly step: 1 | 0 | -1;
  readonly from: number;
}

const sections = (text: string): ReadonlyArray<Section> => [
  { step: 0, from: 0 },
  ...Array.filterMap(ContentLine.unfold(text), (line) => {
    if (!String.toUpperCase(line.text).includes("VCARD")) {
      return Result.failVoid;
    }
    const located = locate(0)(line);
    return isBegin(located)
      ? Result.succeed<Section>({ step: 1, from: line.offset })
      : isEnd(located)
        ? Result.succeed<Section>({ step: -1, from: line.offset })
        : Result.failVoid;
  }),
];

/**
 * The cards that a block of lines closes; at the end of the input, `None`, a
 * card still open is one that fails.
 */
const readCards = (
  unread: Unread,
  input: Option.Option<Block>,
): readonly [Unread, ReadonlyArray<ReadCards>] => {
  if (Option.isNone(input)) {
    return [noCard, unread.depth > 0 ? [readBlock(unread.card)] : []];
  }
  const block = input.value;
  const all = sections(block.text);
  const [last, read] = Array.mapAccum(
    all,
    unread,
    ({ depth, card }: Unread, { step, from }, index) => {
      const text = block.text.slice(from, all[index + 1]?.from);
      const opened: Block =
        depth === 0
          ? { text, newlines: positionIn(block, from).line - 1 }
          : { ...card, text: card.text + text };
      const open = depth + step;
      return step === -1 && open <= 0
        ? [noCard, Option.some(readBlock(opened))]
        : [open === 0 ? noCard : { depth: open, card: opened }, Option.none()];
    },
  );
  return [last, Array.getSomes(read)];
};

/**
 * Parse vCards from a stream of text, emitting each card as soon as its `END`
 * line arrives.
 *
 * It emits the cards that {@link parse} returns for the whole text. An error
 * comes after the cards that were read before it. Only the card being read is
 * held in memory.
 *
 * Chunks may split the text anywhere. Decode bytes with `Stream.decodeText`
 * first.
 *
 * @example
 * ```ts
 * import { VCard } from "@thomasfosterau/effect-ical"
 * import * as Console from "effect/Console"
 * import * as Stream from "effect/Stream"
 *
 * const program = Stream.make(
 *   "BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Jane",
 *   " Doe\r\nEND:VCARD\r\n"
 * ).pipe(
 *   VCard.parseStream,
 *   Stream.runForEach((card) => Console.log(card.fn[0]?.value)) // "Jane Doe"
 * )
 * ```
 *
 * @since 0.16.0
 */
export const parseStream = <E, R>(
  text: Stream.Stream<string, E, R>,
): Stream.Stream<VCard, VCardParseError | E, R> =>
  text.pipe(
    blocks,
    Stream.mapAccum(() => noCard, readCards),
    Stream.flatMap(
      Result.match({
        onFailure: (error): Stream.Stream<VCard, VCardParseError> => Stream.fail(error),
        onSuccess: (cards) => Stream.fromIterable(cards),
      }),
    ),
  );

// ---------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------

type Encoder<A> = (property: Property<A>) => string;

const encodeText: Encoder<string> = (property) =>
  isUri(parametersOf(property)) ? property.value : ContentLine.escapeText(property.value);

const encodeRaw: Encoder<string> = (property) => property.value;

const joinList = (values: ReadonlyArray<string>): string =>
  Array.join(Array.map(values, ContentLine.escapeText), ",");

const encodeTextList: Encoder<ReadonlyArray<string>> = (property) => joinList(property.value);

const encodeName: Encoder<Name> = ({ value }) =>
  Array.join(
    Array.map(
      [
        value.familyNames,
        value.givenNames,
        value.additionalNames,
        value.honorificPrefixes,
        value.honorificSuffixes,
      ],
      joinList,
    ),
    ";",
  );

const encodeAddress: Encoder<Address> = ({ value }) =>
  Array.join(
    Array.map(
      [
        value.poBox,
        value.extendedAddress,
        value.streetAddress,
        value.locality,
        value.region,
        value.postalCode,
        value.countryName,
      ],
      joinList,
    ),
    ";",
  );

const encodeOrganization: Encoder<ReadonlyArray<string>> = ({ value }) =>
  Array.join(Array.map(value, ContentLine.escapeText), ";");

const encodeGender: Encoder<Gender> = ({ value }) =>
  ContentLine.escapeText(value.sex) +
  (value.identity === undefined ? "" : `;${ContentLine.escapeText(value.identity)}`);

const isProperty = <A>(value: ReadonlyArray<Property<A>> | Property<A>): value is Property<A> =>
  "value" in value;

/** The content lines of one field, in order. */
const lines =
  <A>(propertyName: string, encode: Encoder<A>) =>
  (properties?: ReadonlyArray<Property<A>> | Property<A>): ReadonlyArray<ContentLine.ContentLine> =>
    Array.map(
      properties === undefined ? [] : isProperty(properties) ? [properties] : properties,
      (property) => ({
        ...entry("group", Option.fromUndefinedOr(property.group)),
        name: propertyName,
        parameters: parametersOf(property),
        value: encode(property),
      }),
    );

/** The vCard 4.0 lines of a card, without its `VERSION`. */
const cardLines = (card: VCard): ReadonlyArray<ContentLine.ContentLine> =>
  Array.flatten([
    lines("FN", encodeText)(card.fn),
    lines("N", encodeName)(card.n),
    lines("NICKNAME", encodeTextList)(card.nickname),
    lines("PHOTO", encodeRaw)(card.photo),
    lines("BDAY", encodeRaw)(card.bday),
    lines("ANNIVERSARY", encodeRaw)(card.anniversary),
    lines("GENDER", encodeGender)(card.gender),
    lines("ADR", encodeAddress)(card.adr),
    lines("TEL", encodeRaw)(card.tel),
    lines("EMAIL", encodeText)(card.email),
    lines("IMPP", encodeRaw)(card.impp),
    lines("LANG", encodeRaw)(card.lang),
    lines("TZ", encodeRaw)(card.tz),
    lines("GEO", encodeRaw)(card.geo),
    lines("TITLE", encodeText)(card.title),
    lines("ROLE", encodeText)(card.role),
    lines("LOGO", encodeRaw)(card.logo),
    lines("ORG", encodeOrganization)(card.org),
    lines("MEMBER", encodeRaw)(card.member),
    lines("RELATED", encodeRaw)(card.related),
    lines("CATEGORIES", encodeTextList)(card.categories),
    lines("NOTE", encodeText)(card.note),
    lines("PRODID", encodeText)(card.prodid),
    lines("REV", encodeRaw)(card.rev),
    lines("SOUND", encodeRaw)(card.sound),
    lines("UID", encodeRaw)(card.uid),
    lines("CLIENTPIDMAP", encodeRaw)(card.clientpidmap),
    lines("URL", encodeRaw)(card.url),
    lines("KEY", encodeRaw)(card.key),
    lines("FBURL", encodeRaw)(card.fburl),
    lines("CALADRURI", encodeRaw)(card.caladruri),
    lines("CALURI", encodeRaw)(card.caluri),
    lines("KIND", encodeText)(card.kind),
    lines("XML", encodeText)(card.xml),
    lines("SOURCE", encodeRaw)(card.source),
    card.extra ?? [],
  ]);

/**
 * How to write a card.
 *
 * @since 0.16.0
 */
export interface EncodeOptions {
  /** The vCard version to write: `"4.0"` unless given. */
  readonly version?: "3.0" | "4.0";
}

/**
 * An encoder of one card or a list of cards. The overload without options
 * comes last, so that `Array.map(cards, VCard.encodeResult)` type-checks.
 *
 * @since 0.16.0
 */
export interface EncodeCards<A> {
  (cards: VCard | ReadonlyArray<VCard>, options: EncodeOptions): A;
  (cards: VCard | ReadonlyArray<VCard>): A;
}

const encodeCard = (
  card: VCard,
  version: "3.0" | "4.0",
): Result.Result<ReadonlyArray<string>, VCardEncodeError> =>
  !Array.isReadonlyArrayNonEmpty(card.fn ?? [])
    ? Result.fail(new VCardEncodeError({ message: "FN property is required" }))
    : Result.mapBoth(
        Result.all(
          Array.map(
            version === "3.0" ? Legacy.toVersion3(cardLines(card)) : cardLines(card),
            ContentLine.format,
          ),
        ),
        {
          onFailure: ({ message }) => new VCardEncodeError({ message }),
          onSuccess: (body) => ["BEGIN:VCARD", `VERSION:${version}`, ...body, "END:VCARD"],
        },
      );

const isCardList = (value: VCard | ReadonlyArray<VCard>): value is ReadonlyArray<VCard> =>
  Array.isArray(value);

/**
 * Encode one card or a list of cards as vCard text, synchronously: vCard 4.0
 * unless `options` says otherwise.
 *
 * Each card is written `BEGIN:VCARD`, `VERSION:4.0`, its typed properties
 * in a fixed order, its `extra` properties in their order, `END:VCARD`;
 * lines are folded at 75 octets and end with CRLF. Fails when a card has no
 * `FN` (possible only for a value that bypassed the types), or when a value
 * that is not TEXT (`TEL`, `URL`, …) contains a line break.
 *
 * `{ version: "3.0" }` writes vCard 3.0, for servers and clients that accept
 * nothing newer. It has one degree of preference, so only the most preferred
 * of several properties stays marked; a card without `N` gets an empty one.
 *
 * @example
 * ```ts
 * import { VCard } from "@thomasfosterau/effect-ical"
 * import * as Result from "effect/Result"
 *
 * const text = Result.getOrThrow(VCard.encodeResult(VCard.make("Jane Doe")))
 * // "BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Jane Doe\r\nEND:VCARD\r\n"
 * ```
 *
 * @since 0.1.0
 */
export const encodeResult: EncodeCards<Result.Result<string, VCardEncodeError>> = (
  cards: VCard | ReadonlyArray<VCard>,
  options?: EncodeOptions,
) =>
  Result.map(
    Result.all(
      Array.map(isCardList(cards) ? cards : [cards], (card) =>
        encodeCard(card, options?.version ?? "4.0"),
      ),
    ),
    (encoded) => Array.join(Array.flatten(encoded), "\r\n") + "\r\n",
  );

/**
 * Encode one card or a list of cards as vCard text, failing with a
 * {@link VCardEncodeError}. The encoding runs when the Effect runs. The
 * options are those of {@link encodeResult}.
 *
 * @example
 * ```ts
 * import { VCard } from "@thomasfosterau/effect-ical"
 *
 * const program = VCard.encode([VCard.make("Jane Doe"), VCard.make("John Doe")])
 * ```
 *
 * @since 0.1.0
 */
export const encode: EncodeCards<Effect.Effect<string, VCardEncodeError>> = (
  cards: VCard | ReadonlyArray<VCard>,
  options?: EncodeOptions,
) =>
  Effect.suspend(() =>
    Effect.fromResult(options === undefined ? encodeResult(cards) : encodeResult(cards, options)),
  );
