/**
 * jCard (RFC 7095): a vCard as JSON.
 *
 * @module
 * @since 0.16.0
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as ContentLine from "./ContentLine.ts";
import * as JsonLines from "./internal/jsonLines.ts";
import * as VCard from "./VCard.ts";

/**
 * A property in jCard: its name, its parameters (`group` among them), the type
 * of its values, and the values, of which there is at least one.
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
 * A card in jCard: `"vcard"` and its properties. Some writers add a list of
 * sub-components, as jCal has, which is not looked at.
 *
 * @since 0.16.0
 */
export const Card = /*#__PURE__*/ Schema.TupleWithRest(
  /*#__PURE__*/ Schema.Tuple([
    /*#__PURE__*/ Schema.Literal("vcard"),
    /*#__PURE__*/ Schema.Array(Property),
  ]),
  [Schema.Json],
);

/**
 * The type of a {@link Card}.
 *
 * @since 0.16.0
 */
export type Card = typeof Card.Type;

const format: JsonLines.Format = {
  kinds: /*#__PURE__*/ JsonLines.kindsOf(
    {
      text: [
        "ADR",
        "BIRTHPLACE",
        "CATEGORIES",
        "CLIENTPIDMAP",
        "DEATHPLACE",
        "EMAIL",
        "EXPERTISE",
        "FN",
        "GENDER",
        "HOBBY",
        "INTEREST",
        "KIND",
        "N",
        "NICKNAME",
        "NOTE",
        "ORG",
        "PRODID",
        "ROLE",
        "TEL",
        "TITLE",
        "TZ",
        "VERSION",
        "XML",
      ],
      uri: [
        "CALADRURI",
        "CALURI",
        "CONTACT-URI",
        "FBURL",
        "GEO",
        "IMPP",
        "KEY",
        "LOGO",
        "MEMBER",
        "ORG-DIRECTORY",
        "PHOTO",
        "RELATED",
        "SOCIALPROFILE",
        "SOUND",
        "SOURCE",
        "UID",
        "URL",
      ],
      "date-and-or-time": ["ANNIVERSARY", "BDAY", "DEATHDATE"],
      timestamp: ["CREATED", "REV"],
      "language-tag": ["LANG", "LANGUAGE"],
    },
    {
      ADR: "lists",
      CATEGORIES: "list",
      CLIENTPIDMAP: "pair",
      GENDER: "fields",
      N: "lists",
      NICKNAME: "list",
      ORG: "fields",
    },
  ),
  typeText: (type) => type,
  nests: false,
};

/**
 * Write a card as jCard, synchronously, as vCard 4.0.
 *
 * It has every property and parameter that vCard text has, with the values as
 * JSON has them: `19850412` is `"1985-04-12"`, and a name is an array of its
 * parts. A value that does not fit its type is a string of the text it has.
 *
 * @example
 * ```ts
 * import { JCard, VCard } from "@thomasfosterau/effect-ical"
 *
 * JCard.encodeResult(VCard.make("Jane Doe"))
 * // Result.succeed(["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", "Jane Doe"]]])
 * ```
 *
 * @since 0.16.0
 */
export const encodeResult = (card: VCard.VCard): Result.Result<Card, VCard.VCardEncodeError> =>
  Result.flatMap(VCard.encodeResult(card), (text) =>
    Result.mapBoth(ContentLine.parseAll(text), {
      onSuccess: (lines): Card => [
        "vcard",
        // Without its `BEGIN` and `END`.
        Array.map(Array.dropRight(Array.drop(lines, 1), 1), (line) =>
          JsonLines.toProperty(format, line),
        ),
      ],
      onFailure: ({ message }) => new VCard.VCardEncodeError({ message }),
    }),
  );

/**
 * Write a card as jCard. See {@link encodeResult}.
 *
 * @example
 * ```ts
 * import { JCard, VCard } from "@thomasfosterau/effect-ical"
 *
 * const program = JCard.encode(VCard.make("Jane Doe"))
 * ```
 *
 * @since 0.16.0
 */
export const encode = (card: VCard.VCard): Effect.Effect<Card, VCard.VCardEncodeError> =>
  Effect.suspend(() => Effect.fromResult(encodeResult(card)));

const decode = Schema.decodeUnknownResult(Card);

/**
 * Read a jCard into a card, synchronously. `json` is what `JSON.parse` gives.
 *
 * It fails with a `VCardParseError` for JSON that is not a jCard, and for a
 * card that `VCard.parse` would not read as text either.
 *
 * @example
 * ```ts
 * import { JCard } from "@thomasfosterau/effect-ical"
 *
 * JCard.parseResult(["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", "Jane Doe"]]])
 * ```
 *
 * @since 0.16.0
 */
export const parseResult = (
  json: Schema.Json,
): Result.Result<VCard.VCard, VCard.VCardParseError> => {
  if (!JsonLines.isShallow(json)) {
    return Result.fail(new VCard.VCardParseError({ message: "The JSON is nested too deeply" }));
  }
  const text = Result.gen(function* () {
    const [, properties] = yield* Result.mapError(decode(json), ({ message }) => message);
    const lines = yield* Result.all(
      Array.map(properties, (property) => JsonLines.fromProperty(format, "VCARD", property)),
    );
    const written = yield* Result.mapError(
      Result.all(Array.map(lines, ContentLine.format)),
      ({ message }) => message,
    );

    return Array.join(["BEGIN:VCARD", ...written, "END:VCARD"], "\r\n");
  });
  return Result.flatMap(
    Result.mapError(
      text,
      (message) => new VCard.VCardParseError({ message: `Invalid jCard: ${message}` }),
    ),
    (card) =>
      Result.flatMap(VCard.parseResult(card), (cards) =>
        Result.fromOption(
          Array.head(cards),
          () => new VCard.VCardParseError({ message: "Invalid jCard: it has no card" }),
        ),
      ),
  );
};

/**
 * Read a jCard into a card. See {@link parseResult}.
 *
 * @example
 * ```ts
 * import { JCard } from "@thomasfosterau/effect-ical"
 * import * as Effect from "effect/Effect"
 * import type * as Schema from "effect/Schema"
 *
 * const nameOf = (json: Schema.Json) => JCard.parse(json).pipe(Effect.map((card) => card.fn[0].value))
 * ```
 *
 * @since 0.16.0
 */
export const parse = (json: Schema.Json): Effect.Effect<VCard.VCard, VCard.VCardParseError> =>
  Effect.suspend(() => Effect.fromResult(parseResult(json)));
