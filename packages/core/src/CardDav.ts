/**
 * CardDAV (RFC 6352) over a {@link WebDavClient.Client}: finding a user's
 * address books (RFC 5397 principal, then `addressbook-home-set`), listing
 * them, `addressbook-query` and `addressbook-multiget` reports, making
 * address books, and reading and writing contacts as {@link VCard} cards.
 * Needs the optional peer `@thomasfosterau/effect-xml`.
 *
 * @module CardDav
 * @since 0.14.0
 */
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Result from "effect/Result";
import * as String from "effect/String";
import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as Dav from "./internal/davReports.ts";
import * as VCard from "./VCard.ts";
import * as WebDav from "./WebDav.ts";
import type { Client, WebDavError, WriteOptions } from "./WebDavClient.ts";

/**
 * The CardDAV namespace URI.
 *
 * @since 0.14.0
 */
export const namespace = "urn:ietf:params:xml:ns:carddav";

/**
 * The CardDAV properties this module reads, plus `getctag`.
 *
 * @since 0.14.0
 */
export const properties = {
  addressbookHomeSet: WebDav.propertyName("addressbook-home-set", namespace),
  addressbookDescription: WebDav.propertyName("addressbook-description", namespace),
  addressData: WebDav.propertyName("address-data", namespace),
  maxResourceSize: WebDav.propertyName("max-resource-size", namespace),
  ctag: Dav.ctag,
} as const;

const xml = Dav.xmlFor(namespace, [
  [WebDav.namespace, "D"],
  [namespace, "C"],
  [Dav.ctag.namespace, "CS"],
]);
const { own, dav, document, prop } = xml;

/**
 * Where a user's address books are: their principal's path, and the
 * collections that hold their address books (`addressbook-home-set`), as
 * paths relative to the client's base URL.
 *
 * @since 0.14.0
 */
export interface Discovery {
  readonly principal: string;
  readonly homes: ReadonlyArray<string>;
}

/**
 * Finds the signed-in user's principal and address book homes, starting
 * from `path` (the base URL's root by default). Give the client a base URL
 * whose path holds every href the server answers with, such as the
 * server's origin (`https://carddav.fastmail.com`). The client refuses
 * redirects, so `/.well-known/carddav` is not followed.
 *
 * @since 0.14.0
 */
export const discover = (client: Client, path = "/"): Effect.Effect<Discovery, WebDavError> =>
  Dav.discoverHomes(client, path, properties.addressbookHomeSet, `CardDAV discovery ${path}`);

/**
 * An address book collection: its path, what it says about itself, the
 * largest contact it accepts, and the tokens that change with its contents.
 *
 * @since 0.14.0
 */
export interface AddressBook {
  readonly path: string;
  readonly displayName: Option.Option<string>;
  readonly description: Option.Option<string>;
  readonly maxResourceSize: Option.Option<number>;
  readonly syncToken: Option.Option<string>;
  readonly ctag: Option.Option<string>;
}

const addressBookProperties = [
  WebDav.properties.displayName,
  WebDav.properties.syncToken,
  properties.addressbookDescription,
  properties.maxResourceSize,
  properties.ctag,
];

const positiveInt = (text: string): Option.Option<number> =>
  /^\d+$/.test(text) ? Option.some(Number(text)) : Option.none();

/**
 * The address books in a home (`Depth: 1`), leaving out its other members.
 *
 * @since 0.14.0
 */
export const addressBooks = (
  client: Client,
  home: string,
): Effect.Effect<ReadonlyArray<AddressBook>, WebDavError> =>
  Dav.collections(
    client,
    home,
    addressBookProperties,
    WebDav.propertyName("addressbook", namespace),
    (response, path) => ({
      path,
      displayName: Dav.text(response, WebDav.properties.displayName),
      description: Dav.text(response, properties.addressbookDescription),
      maxResourceSize: Option.flatMap(Dav.text(response, properties.maxResourceSize), positiveInt),
      syncToken: Dav.text(response, WebDav.properties.syncToken),
      ctag: Dav.text(response, properties.ctag),
    }),
  );

/**
 * An address object resource: its path, entity tag, the text the server
 * sent, and that text parsed as one card. One object that is not vCard
 * fails only its own `card`, so a listing still reads the rest.
 *
 * @since 0.14.0
 */
export interface AddressObject {
  readonly path: string;
  readonly etag: Option.Option<string>;
  readonly data: string;
  readonly card: Result.Result<VCard.Card, VCard.VCardError>;
}

const toObject = ({
  path,
  etag,
  data,
  parsed,
}: Dav.DavObject<VCard.Card, VCard.VCardError>): AddressObject => ({
  path,
  etag,
  data,
  card: parsed,
});

const objectsOf = (client: Client, label: string, body: string) =>
  Effect.map(
    Dav.objectsOf(client, label, body, properties.addressData, VCard.parseCard),
    Array.map(toObject),
  );

/**
 * One condition of an `addressbook-query`: the cards with a property named
 * `property` whose value matches `text` (case-insensitive, `contains` by
 * default), or, without `text`, that have the property at all.
 *
 * @since 0.14.0
 */
export interface PropertyFilter {
  readonly property: string;
  readonly text?: string;
  readonly match?: "equals" | "contains" | "starts-with" | "ends-with";
}

/**
 * What {@link query} asks for: cards matching `anyOf` its filters (or
 * `allOf` them), every card when there are none, at most `limit` of them.
 *
 * @since 0.14.0
 */
export interface QueryOptions {
  readonly filters?: ReadonlyArray<PropertyFilter>;
  readonly test?: "anyof" | "allof";
  readonly limit?: number;
}

const propFilter = (filter: PropertyFilter) =>
  own(
    "prop-filter",
    Array.map(Array.fromNullishOr(filter.text), (value) =>
      own(
        "text-match",
        [Xml.text(value)],
        [
          Xml.attr("collation", "i;unicode-casemap"),
          Xml.attr("match-type", filter.match ?? "contains"),
        ],
      ),
    ),
    [Xml.attr("name", String.toUpperCase(filter.property))],
  );

/**
 * An `addressbook-query` report body.
 *
 * @since 0.14.0
 */
export const queryBody = (options: QueryOptions = {}): string =>
  document(
    own("addressbook-query", [
      prop([WebDav.properties.etag, properties.addressData]),
      own("filter", Array.map(options.filters ?? [], propFilter), [
        Xml.attr("test", options.test ?? "anyof"),
      ]),
      ...Array.map(Array.fromNullishOr(options.limit), (limit) =>
        own("limit", [own("nresults", [Xml.text(globalThis.String(limit))])]),
      ),
    ]),
  );

/**
 * The contacts of an address book that match `options` (an
 * `addressbook-query` report, `Depth: 1`).
 *
 * @since 0.14.0
 */
export const query = (
  client: Client,
  addressBook: string,
  options: QueryOptions = {},
): Effect.Effect<ReadonlyArray<AddressObject>, WebDavError> =>
  Effect.flatMap(client.report(addressBook, queryBody(options), "1"), (body) =>
    objectsOf(client, `CardDAV addressbook-query ${addressBook}`, body),
  );

/**
 * Several contacts of an address book by path, in one
 * `addressbook-multiget` report; a path the server does not have is left out.
 *
 * @since 0.14.0
 */
export const multiget = (
  client: Client,
  addressBook: string,
  paths: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<AddressObject>, WebDavError> =>
  Effect.gen(function* () {
    const hrefs = yield* Dav.hrefsFor(client, paths);
    const body = yield* client.report(
      addressBook,
      document(
        own("addressbook-multiget", [
          prop([WebDav.properties.etag, properties.addressData]),
          ...Array.map(hrefs, (href) => dav("href", [Xml.text(href)])),
        ]),
      ),
      "1",
    );
    return yield* objectsOf(client, `CardDAV addressbook-multiget ${addressBook}`, body);
  });

/**
 * One contact.
 *
 * @since 0.14.0
 */
export const getObject = (
  client: Client,
  path: string,
): Effect.Effect<AddressObject, WebDavError> =>
  Effect.map(Dav.getObject(client, path, VCard.parseCard), toObject);

/**
 * Writes a contact (`text/vcard`), answering its new entity tag when the
 * server gives one. Guard an update with `ifMatch` and a creation with
 * `createOnly`.
 *
 * @since 0.14.0
 */
export const putObject = (
  client: Client,
  path: string,
  card: VCard.Card,
  options: WriteOptions = {},
): Effect.Effect<Option.Option<string>, WebDavError> =>
  client.put(path, VCard.print(card), {
    ...options,
    contentType: "text/vcard; charset=utf-8",
  });

/**
 * What a new address book says about itself.
 *
 * @since 0.14.0
 */
export interface NewAddressBook {
  readonly displayName?: string;
  readonly description?: string;
}

/**
 * The extended `MKCOL` body (RFC 5689) that makes an address book.
 *
 * @since 0.14.0
 */
export const makeAddressBookBody = (addressBook: NewAddressBook): string =>
  xml.mkcol("addressbook", [
    ...Array.map(Array.fromNullishOr(addressBook.displayName), (name) =>
      dav("displayname", [Xml.text(name)]),
    ),
    ...Array.map(Array.fromNullishOr(addressBook.description), (description) =>
      own("addressbook-description", [Xml.text(description)]),
    ),
  ]);

/**
 * Creates an address book at `path`; its parent must exist.
 *
 * @since 0.14.0
 */
export const makeAddressBook = (
  client: Client,
  path: string,
  addressBook: NewAddressBook = {},
): Effect.Effect<void, WebDavError> =>
  client.mkcol(path, { method: "MKCOL", body: makeAddressBookBody(addressBook) });
