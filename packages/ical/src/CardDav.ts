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
 */

import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HashSet from "effect/HashSet";
import * as Url from "effect/http/Url";
import * as Option from "effect/Option";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as DavXml from "./DavXml.js";
import * as VCard from "./VCard.js";
import * as WebDav from "./WebDav.js";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * The server refused a property, a resource does not hold one vCard, or a card
 * has no `UID` to name its resource by.
 *
 * @category errors
 */
export class CardDavError extends Schema.TaggedError<
  CardDavError,
  { readonly brand: unique symbol }
>()("CardDavError", { message: Schema.String, url: Schema.String }) {}

/**
 * The address book already has a card with that `UID`, at another URL
 * (`CARDDAV:no-uid-conflict`).
 *
 * @category errors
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
 * @category models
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
 * @category models
 */
export type Target = Pick<AddressBook, "url"> & Partial<Pick<AddressBook, "version">>;

/**
 * A card on the server.
 *
 * @category models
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
 * @category models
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
 * @category models
 */
export interface AddressBookProperties {
  readonly displayName?: string;
  readonly description?: string;
}

/** The failures of a request whose response is a multistatus. */
type ReadFailure = WebDav.DavError | WebDav.DavMalformedResponse | DavXml.DavXmlError;

type WriteFailure = WebDav.DavError | CardUidConflict | VCard.VCardEncodeError;

// ---------------------------------------------------------------------------
// Address books
// ---------------------------------------------------------------------------

/** A property, or `None` also when the server gave something that it cannot be. */
const read = <A>(response: DavXml.Response, property: DavXml.Property<A>): Option.Option<A> =>
  Result.getOrElse(DavXml.readProperty(response, property), Option.none);

const readAddressBook = (resource: WebDav.Resource): Result.Result<AddressBook, void> =>
  Option.exists(read(resource, DavXml.resourceType), ({ isAddressBook }) => isAddressBook)
    ? Result.succeed({
        url: resource.url,
        version: Option.exists(
          read(resource, DavXml.supportedAddressData),
          Arr.some(
            ({ contentType, version }) =>
              Str.toLowerCase(contentType) === "text/vcard" && version === "4.0",
          ),
        )
          ? "4.0"
          : "3.0",
        ...R.getSomes({
          displayName: read(resource, DavXml.displayName),
          description: read(resource, DavXml.addressBookDescription),
          ctag: read(resource, DavXml.getCtag),
          syncToken: read(resource, DavXml.syncToken),
        }),
        ...R.getSomes({ maxResourceSize: read(resource, DavXml.maxResourceSize) }),
      })
    : Result.failVoid;

/**
 * The address books in a collection: usually a user's address book home, one
 * of the URLs of `DavXml.addressBookHomeSet`.
 *
 * @category address books
 */
export const listAddressBooks = Effect.fn("CardDav.listAddressBooks")(function* (
  home: string,
): Effect.fn.Return<ReadonlyArray<AddressBook>, ReadFailure, WebDav.WebDav> {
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
  return Arr.filterMap(responses, readAddressBook);
});

const propertyValues = ({
  displayName,
  description,
}: AddressBookProperties): ReadonlyArray<Xml.XmlElement> => [
  ...(displayName === undefined
    ? []
    : [DavXml.propertyValue(DavXml.displayName.name, displayName)]),
  ...(description === undefined
    ? []
    : [DavXml.propertyValue(DavXml.addressBookDescription.name, description)]),
];

/**
 * Make an address book at a URL, usually one below the user's address book
 * home. It needs a server with extended `MKCOL` (RFC 5689).
 *
 * @category address books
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
 * @category address books
 */
export const updateAddressBook = Effect.fn("CardDav.updateAddressBook")(function* (
  url: string,
  properties: AddressBookProperties,
): Effect.fn.Return<void, ReadFailure | CardDavError, WebDav.WebDav> {
  const set = propertyValues(properties);
  if (Arr.isReadonlyArrayEmpty(set)) {
    return;
  }
  const dav = yield* WebDav.WebDav;
  const { responses } = yield* dav.proppatch(url, set);
  const refused = Arr.flatMap(responses, ({ propstats, status = 200 }) => [
    ...(status >= 300 ? [`status ${status}`] : []),
    ...Arr.flatMap(propstats, (propstat) =>
      propstat.status >= 300
        ? Arr.map(propstat.props, ({ name }) => `${name.local} (${propstat.status})`)
        : [],
    ),
  ]);
  yield* Arr.isReadonlyArrayNonEmpty(refused)
    ? new CardDavError({
        message: `The server refused the change: ${Arr.join(refused, ", ")}`,
        url,
      })
    : Effect.void;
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
    Arr.matchLeft(cards, {
      onEmpty: () => Result.fail(new CardDavError({ message: "It holds no vCard", url })),
      onNonEmpty: (card, others) =>
        Arr.isReadonlyArrayEmpty(others)
          ? Result.succeed(card)
          : Result.fail(
              new CardDavError({ message: `It holds ${cards.length} vCards, not one`, url }),
            ),
    }),
  );

/**
 * Read a card.
 *
 * @category cards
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
  return { url, card, ...R.getSomes({ etag: Option.fromUndefinedOr(etag) }) };
});

const readStored = (
  resource: WebDav.Resource,
): Result.Result<StoredCard, Cards["failed"][number]> => {
  const { url, status = 200 } = resource;
  if (status >= 300) {
    return Result.fail({ url, status, message: `The server answered with status ${status}` });
  }
  return Option.match(read(resource, DavXml.addressData), {
    onNone: () => Result.fail({ url, message: "The server gave no content" }),
    onSome: (text) =>
      Result.mapBoth(readCard(url, text), {
        onFailure: ({ message }) => ({ url, message }),
        onSuccess: (card) => ({
          url,
          card,
          ...R.getSomes({ etag: read(resource, DavXml.getEtag) }),
        }),
      }),
  });
};

// A 507 is for the address book itself, and says that the results are cut short.
const isLimit = ({ status }: WebDav.Resource): boolean => status === 507;

const readCards = (responses: ReadonlyArray<WebDav.Resource>): Cards => {
  const [cards, failed] = Arr.partition(
    Arr.filter(responses, (response) => !isLimit(response)),
    readStored,
  );
  return { cards, failed, isTruncated: Arr.some(responses, isLimit) };
};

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
 * @category cards
 */
export const queryCards = Effect.fn("CardDav.queryCards")(function* (
  addressBook: Target,
  query: {
    readonly filters?: ReadonlyArray<DavXml.CardPropFilter>;
    readonly test?: "anyof" | "allof";
    readonly limit?: number;
  } = {},
): Effect.fn.Return<Cards, ReadFailure, WebDav.WebDav> {
  const dav = yield* WebDav.WebDav;
  const { responses } = yield* dav.report(
    addressBook.url,
    DavXml.addressBookQuery({ filters: [], ...query, prop: cardProperties(addressBook) }),
    { depth: 1 },
  );
  return readCards(responses);
});

/** The path of a URL, which is how servers expect the members of a multiget. */
const pathOf = (url: string): string =>
  Result.match(Url.fromString(url), {
    onFailure: () => url,
    onSuccess: ({ pathname, search }) => `${pathname}${search}`,
  });

/**
 * Read several cards in one request. Give their URLs in full, as the other
 * operations return them. One that the server leaves out is in `failed`.
 *
 * @category cards
 */
export const getCards = Effect.fn("CardDav.getCards")(function* (
  addressBook: Target,
  urls: ReadonlyArray<string>,
): Effect.fn.Return<Cards, ReadFailure, WebDav.WebDav> {
  if (Arr.isReadonlyArrayEmpty(urls)) {
    return { cards: [], failed: [], isTruncated: false };
  }
  const dav = yield* WebDav.WebDav;
  const { responses } = yield* dav.report(
    addressBook.url,
    DavXml.addressBookMultiget({ prop: cardProperties(addressBook), hrefs: Arr.map(urls, pathOf) }),
  );
  const found = readCards(responses);
  const answered = HashSet.fromIterable(Arr.map(responses, ({ url }) => WebDav.normalizeUrl(url)));
  const missing = Arr.filter(urls, (url) => !HashSet.has(answered, WebDav.normalizeUrl(url)));
  return {
    ...found,
    failed: [
      ...found.failed,
      ...Arr.map(missing, (url) => ({ url, message: "The server left it out" })),
    ],
  };
});

// ---------------------------------------------------------------------------
// Writing cards
// ---------------------------------------------------------------------------

const uidConflict = /*#__PURE__*/ DavXml.carddav("no-uid-conflict");

const isUidConflict = (error: WebDav.DavError): error is WebDav.DavRefusal =>
  "conditions" in error && WebDav.hasCondition(error, uidConflict);

/** The conflict that a refusal is, with the URL it names. */
const toUidConflict = ({ body, url }: WebDav.DavRefusal): Effect.Effect<never, CardUidConflict> =>
  Effect.gen(function* () {
    const conditions = yield* Effect.orElseSucceed(DavXml.parseError(body), () => []);
    const existing = Arr.head(
      Arr.flatMap(conditions, (condition) => condition.childElements(DavXml.dav("href"))),
    );
    return yield* new CardUidConflict({
      message: "The address book already has a card with this UID",
      url,
      ...R.getSomes({
        existing: Option.map(existing, ({ textContent }) =>
          WebDav.resolveUrl(Str.trim(textContent), url),
        ),
      }),
    });
  });

const putCard = (
  { version = "3.0" }: Target,
  url: string,
  card: VCard.VCard,
  condition: { readonly ifMatch: string } | { readonly ifNoneMatch: "*" },
): Effect.Effect<Omit<StoredCard, "card">, WriteFailure, WebDav.WebDav> =>
  Effect.gen(function* () {
    const dav = yield* WebDav.WebDav;
    const text = yield* VCard.encode(card, { version });
    const etag = yield* dav
      .put(url, text, { contentType: "text/vcard; charset=utf-8", ...condition })
      .pipe(Effect.catchIf(isUidConflict, toUidConflict));
    return { url, ...R.getSomes({ etag }) };
  });

/** `None` for text that is not well-formed, which no URL can hold. */
const encodeComponent = (text: string): Option.Option<string> =>
  Result.getSuccess(Result.try({ try: () => encodeURIComponent(text), catch: () => text }));

/** A resource name for a card: its `UID`, without the prefix that a URN has. */
const nameOf = (uid: VCard.Property): Option.Option<string> => {
  const { value } = uid;
  const name = Str.startsWith("urn:uuid:")(Str.toLowerCase(value)) ? value.slice(9) : value;
  return Str.isNonEmpty(name)
    ? Option.map(encodeComponent(name), (encoded) => `${encoded}.vcf`)
    : Option.none();
};

/**
 * Add a card to an address book, at a URL made from its `UID`. It never
 * replaces one: it fails with `DavPreconditionFailed` when there is a card at
 * that URL, and with {@link CardUidConflict} when one with that `UID` is at
 * another.
 *
 * The result has no `etag` when the server may have changed the card it stored;
 * read it with {@link getCard} before you update it.
 *
 * @category cards
 */
export const createCard = Effect.fn("CardDav.createCard")(function* (
  addressBook: Target,
  card: VCard.VCard,
): Effect.fn.Return<Omit<StoredCard, "card">, WriteFailure | CardDavError, WebDav.WebDav> {
  const name = yield* Effect.fromOption(
    Option.flatMap(Option.fromUndefinedOr(card.uid), nameOf),
  ).pipe(
    Effect.mapError(
      () => new CardDavError({ message: "The card needs a UID", url: addressBook.url }),
    ),
  );
  const base = Str.endsWith("/")(addressBook.url) ? addressBook.url : `${addressBook.url}/`;
  return yield* putCard(addressBook, `${base}${name}`, card, { ifNoneMatch: "*" });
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
 * @category cards
 */
export const updateCard = Effect.fn("CardDav.updateCard")(function* (
  addressBook: Target,
  { url, card, etag }: Required<StoredCard>,
): Effect.fn.Return<Omit<StoredCard, "card">, WriteFailure, WebDav.WebDav> {
  return yield* putCard(addressBook, url, card, { ifMatch: etag });
});
