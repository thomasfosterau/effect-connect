/**
 * A CardDAV client (RFC 6352) on top of `WebDav`: finds, makes and changes
 * address books, and reads, searches and writes the vCards in them.
 *
 * To delete a card or an address book, use the `delete` of `WebDav`.
 *
 * This module needs `@thomasfosterau/effect-xml`, an optional peer dependency.
 * Import it from `@thomasfosterau/effect-ical/CardDav`; the package root does
 * not export it.
 *
 * @module
 * @since 0.16.0
 */

import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Objects from "./internal/davObjects.ts";
import * as DavXml from "./DavXml.ts";
import * as VCard from "./VCard.ts";
import * as WebDav from "./WebDav.ts";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * The server refused a property, a resource does not hold one vCard, or a card
 * has no `UID` to name its resource by.
 *
 * @since 0.16.0
 */
export class CardDavError extends Schema.TaggedError<
  CardDavError,
  { readonly brand: unique symbol }
>()("CardDavError", { message: Schema.String, url: Schema.String }) {}

/**
 * The address book already has a card with that `UID`, at another URL
 * (`CARDDAV:no-uid-conflict`).
 *
 * @since 0.16.0
 */
export class CardUidConflict extends Schema.TaggedError<
  CardUidConflict,
  { readonly brand: unique symbol }
>()("CardUidConflict", {
  message: Schema.String,
  url: Schema.String,
  /** The URL of the card that has the `UID`, if the server says. */
  existing: Schema.optional(Schema.String),
}) {}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

/**
 * An address book.
 *
 * @since 0.16.0
 */
export interface AddressBook {
  readonly url: string;
  /** The newest vCard version it takes that this package writes. */
  readonly version: "3.0" | "4.0";
  readonly displayName?: string;
  readonly description?: string;
  /** The size of the largest card it takes, in octets. */
  readonly maxResourceSize?: number;
  /** Changes whenever something in the address book does. */
  readonly ctag?: string;
  readonly syncToken?: string;
}

/**
 * The address book that a request is for: an {@link AddressBook}, or only its
 * URL. Without a `version` cards are 3.0, which every server takes.
 *
 * @since 0.16.0
 */
export type Target = Pick<AddressBook, "url"> & Partial<Pick<AddressBook, "version">>;

/**
 * A card on the server.
 *
 * @since 0.16.0
 */
export interface StoredCard {
  readonly url: string;
  readonly card: VCard.VCard;
  /** Its version, for {@link updateCard}. */
  readonly etag?: string;
}

/**
 * What a search or a multiget found.
 *
 * @since 0.16.0
 */
export interface Cards {
  readonly cards: ReadonlyArray<StoredCard>;
  /**
   * What could not be read: the server refused it (`status`, such as 404), or
   * it does not hold one vCard.
   */
  readonly failed: ReadonlyArray<{
    readonly url: string;
    readonly message: string;
    readonly status?: number;
  }>;
  /** Whether the server left out some that match, because of a limit. */
  readonly isTruncated: boolean;
}

/**
 * What {@link makeAddressBook} and {@link updateAddressBook} set.
 *
 * @since 0.16.0
 */
export interface AddressBookProperties {
  readonly displayName?: string;
  readonly description?: string;
}

type WriteFailure = WebDav.DavError | CardUidConflict | VCard.VCardEncodeError;

// ---------------------------------------------------------------------------
// Address books
// ---------------------------------------------------------------------------

const readAddressBook = (resource: WebDav.Resource): Result.Result<AddressBook, void> =>
  Option.exists(Objects.read(resource, DavXml.resourceType), ({ isAddressBook }) => isAddressBook)
    ? Result.succeed({
        url: resource.url,
        version: Option.exists(
          Objects.read(resource, DavXml.supportedAddressData),
          Array.some(
            ({ contentType, version }) =>
              String.toLowerCase(contentType) === "text/vcard" && version === "4.0",
          ),
        )
          ? "4.0"
          : "3.0",
        ...Record.getSomes({
          displayName: Objects.read(resource, DavXml.displayName),
          description: Objects.read(resource, DavXml.addressBookDescription),
          ctag: Objects.read(resource, DavXml.getCtag),
          syncToken: Objects.read(resource, DavXml.syncToken),
        }),
        ...Record.getSomes({ maxResourceSize: Objects.read(resource, DavXml.maxResourceSize) }),
      })
    : Result.failVoid;

/**
 * The address books in a collection: usually a user's address book home, one
 * of the URLs of `DavXml.addressBookHomeSet`.
 *
 * @since 0.16.0
 */
export const listAddressBooks = Effect.fn("CardDav.listAddressBooks")(function* (
  home: string,
): Effect.fn.Return<ReadonlyArray<AddressBook>, Objects.ReadFailure, WebDav.WebDav> {
  const dav = yield* WebDav.WebDav;
  const { responses } = yield* dav.propfind(
    home,
    {
      prop: [
        DavXml.resourceType,
        DavXml.displayName,
        DavXml.addressBookDescription,
        DavXml.supportedAddressData,
        DavXml.maxResourceSize,
        DavXml.getCtag,
        DavXml.syncToken,
      ],
    },
    { depth: 1 },
  );

  return Array.filterMap(responses, readAddressBook);
});

const propertyValues = ({ displayName, description }: AddressBookProperties) => [
  ...Objects.setValue(DavXml.displayName, displayName),
  ...Objects.setValue(DavXml.addressBookDescription, description),
];

/**
 * Make an address book at a URL, usually one below the user's address book
 * home. It needs a server with extended `MKCOL` (RFC 5689).
 *
 * @since 0.16.0
 */
export const makeAddressBook = Effect.fn("CardDav.makeAddressBook")(function* (
  url: string,
  properties: AddressBookProperties = {},
): Effect.fn.Return<void, WebDav.DavError | DavXml.DavXmlError, WebDav.WebDav> {
  const dav = yield* WebDav.WebDav;
  yield* dav.mkcol(url, [
    DavXml.propertyValue(DavXml.resourceType.name, [
      DavXml.dav("collection"),
      DavXml.carddav("addressbook"),
    ]),
    ...propertyValues(properties),
  ]);
});

/**
 * Change the properties given and keep the others. When the server refuses
 * one, it changes none.
 *
 * @since 0.16.0
 */
export const updateAddressBook = Effect.fn("CardDav.updateAddressBook")(function* (
  url: string,
  properties: AddressBookProperties,
): Effect.fn.Return<void, Objects.ReadFailure | CardDavError, WebDav.WebDav> {
  yield* Objects.setProperties(
    url,
    propertyValues(properties),
    (message) => new CardDavError({ message, url }),
  );
});

// ---------------------------------------------------------------------------
// Reading cards
// ---------------------------------------------------------------------------

/** The card in a resource, which holds exactly one (RFC 6352 §5.1). */
const readCard = (
  url: string,
  text: string,
): Result.Result<VCard.VCard, CardDavError | VCard.VCardParseError> =>
  Result.flatMap(VCard.parseResult(text), (cards) =>
    Array.matchLeft(cards, {
      onEmpty: () => Result.fail(new CardDavError({ message: "It holds no vCard", url })),
      onNonEmpty: (card, others) =>
        Array.isReadonlyArrayEmpty(others)
          ? Result.succeed(card)
          : Result.fail(
              new CardDavError({ message: `It holds ${cards.length} vCards, not one`, url }),
            ),
    }),
  );

/**
 * Read a card.
 *
 * @since 0.16.0
 */
export const getCard = Effect.fn("CardDav.getCard")(function* (
  url: string,
): Effect.fn.Return<
  StoredCard,
  WebDav.DavError | CardDavError | VCard.VCardParseError,
  WebDav.WebDav
> {
  const dav = yield* WebDav.WebDav;
  const { text, etag } = yield* dav.get(url);
  const card = yield* Effect.fromResult(readCard(url, text));

  return { url, card, ...Objects.withEtag(Option.fromUndefinedOr(etag)) };
});

const reader: Objects.Reader<VCard.VCard> = { property: DavXml.addressData, parse: readCard };

const toCards = ({ objects, ...rest }: Objects.Found<VCard.VCard>): Cards => ({
  cards: Array.map(objects, ({ value, ...stored }) => ({ ...stored, card: value })),
  ...rest,
});

/** Asks for cards in the newest version, or a server may turn them into 3.0. */
const cardProperties = ({ version = "3.0" }: Target): ReadonlyArray<DavXml.Requested> => [
  DavXml.getEtag,
  version === "3.0"
    ? DavXml.addressData
    : Xml.element(
        DavXml.addressData.name,
        [Xml.attr("content-type", "text/vcard"), Xml.attr("version", version)],
        [],
      ),
];

/**
 * Search an address book on the server: the cards that match `anyof` (the
 * default) or `allof` the filters, or every card when there are none.
 * Some servers ignore `limit`.
 *
 * @example
 * ```ts
 * import * as CardDav from "@thomasfosterau/effect-ical/CardDav"
 *
 * const find = (addressBook: CardDav.AddressBook, text: string) =>
 *   CardDav.queryCards(addressBook, {
 *     filters: [
 *       { name: "FN", textMatches: [{ text }] },
 *       { name: "EMAIL", textMatches: [{ text, matchType: "starts-with" }] },
 *     ],
 *     limit: 20,
 *   })
 * ```
 *
 * @since 0.16.0
 */
export const queryCards = Effect.fn("CardDav.queryCards")(function* (
  addressBook: Target,
  query: {
    readonly filters?: ReadonlyArray<DavXml.CardPropFilter>;
    readonly test?: "anyof" | "allof";
    readonly limit?: number;
  } = {},
): Effect.fn.Return<Cards, Objects.ReadFailure, WebDav.WebDav> {
  const dav = yield* WebDav.WebDav;
  const { responses } = yield* dav.report(
    addressBook.url,
    DavXml.addressBookQuery({ filters: [], ...query, prop: cardProperties(addressBook) }),
    { depth: 1 },
  );

  return toCards(Objects.readObjects(responses, reader));
});

/**
 * Read several cards in one request. Give their URLs in full, as the other
 * operations return them. One that the server leaves out is in `failed`.
 *
 * @since 0.16.0
 */
export const getCards = Effect.fn("CardDav.getCards")(function* (
  addressBook: Target,
  urls: ReadonlyArray<string>,
): Effect.fn.Return<Cards, Objects.ReadFailure, WebDav.WebDav> {
  const found = yield* Objects.multiget(
    addressBook.url,
    urls,
    (hrefs) => DavXml.addressBookMultiget({ prop: cardProperties(addressBook), hrefs }),
    reader,
  );

  return toCards(found);
});

// ---------------------------------------------------------------------------
// Writing cards
// ---------------------------------------------------------------------------

const conflict = {
  name: /*#__PURE__*/ DavXml.carddav("no-uid-conflict"),
  toError: (fields: { readonly url: string; readonly existing?: string }) =>
    new CardUidConflict({
      message: "The address book already has a card with this UID",
      ...fields,
    }),
};

const putCard = (
  { version = "3.0" }: Target,
  url: string,
  card: VCard.VCard,
  condition: { readonly ifMatch: string } | { readonly ifNoneMatch: "*" },
): Effect.Effect<Omit<StoredCard, "card">, WriteFailure, WebDav.WebDav> =>
  Effect.flatMap(VCard.encode(card, { version }), (text) =>
    Objects.putObject(
      url,
      text,
      { contentType: "text/vcard; charset=utf-8", ...condition },
      conflict,
    ),
  );

/**
 * Add a card to an address book, at a URL made from its `UID`. It never
 * replaces one: it fails with `DavPreconditionFailed` when there is a card at
 * that URL, and with {@link CardUidConflict} when one with that `UID` is at
 * another.
 *
 * The result has no `etag` when the server may have changed the card it stored;
 * read it with {@link getCard} before you update it.
 *
 * @since 0.16.0
 */
export const createCard = Effect.fn("CardDav.createCard")(function* (
  addressBook: Target,
  card: VCard.VCard,
): Effect.fn.Return<Omit<StoredCard, "card">, WriteFailure | CardDavError, WebDav.WebDav> {
  const url = yield* Effect.fromOption(
    Option.flatMap(Option.fromUndefinedOr(card.uid), ({ value }) =>
      Objects.memberUrl(addressBook.url, value, ".vcf"),
    ),
  ).pipe(
    Effect.mapError(
      () => new CardDavError({ message: "The card needs a UID", url: addressBook.url }),
    ),
  );
  return yield* putCard(addressBook, url, card, { ifNoneMatch: "*" });
});

/**
 * Replace a card, only if it still has the `etag` that you read. Otherwise it
 * fails with `DavPreconditionFailed`: read the card again and redo the change.
 * Change the `card` that you read rather than make a new one, so that
 * properties of other clients are kept.
 *
 * The result has no `etag` when the server may have changed the card it stored.
 *
 * @example
 * ```ts
 * import * as CardDav from "@thomasfosterau/effect-ical/CardDav"
 *
 * const addNote = (
 *   addressBook: CardDav.AddressBook,
 *   { url, card, etag }: Required<CardDav.StoredCard>,
 *   note: string,
 * ) => CardDav.updateCard(addressBook, { url, etag, card: { ...card, note: [{ value: note }] } })
 * ```
 *
 * @since 0.16.0
 */
export const updateCard = Effect.fn("CardDav.updateCard")(function* (
  addressBook: Target,
  { url, card, etag }: Required<StoredCard>,
): Effect.fn.Return<Omit<StoredCard, "card">, WriteFailure, WebDav.WebDav> {
  return yield* putCard(addressBook, url, card, { ifMatch: etag });
});
