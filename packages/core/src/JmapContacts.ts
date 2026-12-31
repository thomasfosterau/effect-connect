/**
 * JMAP for Contacts (RFC 9610) over a `Jmap.Client`: address books, and
 * contact cards (a subset of JSContact, RFC 9553) to query, get, follow and
 * change.
 *
 * @since 0.15.0
 */
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  accountIdOf,
  changesSince,
  listOf,
  optional,
  queryPage,
  statedListOf,
} from "./internal/jmapMethods.ts";
import * as Jmap from "./Jmap.ts";

/**
 * What the user may do with an address book: read its cards, write them,
 * share the book, and delete it.
 *
 * @since 0.15.0
 */
export const AddressBookRights = Schema.Struct({
  mayRead: Schema.Boolean,
  mayWrite: Schema.Boolean,
  mayShare: Schema.Boolean,
  mayDelete: Schema.Boolean,
});
/**
 * The decoded type of the {@link AddressBookRights} schema.
 *
 * @since 0.15.0
 */
export type AddressBookRights = typeof AddressBookRights.Type;

/**
 * An address book. At most one per account is the default.
 *
 * @since 0.15.0
 */
export const AddressBook = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  sortOrder: Schema.Int,
  isDefault: Schema.Boolean,
  isSubscribed: Schema.Boolean,
  myRights: AddressBookRights,
});
/**
 * The decoded type of the {@link AddressBook} schema.
 *
 * @since 0.15.0
 */
export type AddressBook = typeof AddressBook.Type;

/** A JSContact set: each member a key, its value always `true`. */
const Flags = Schema.Record(Schema.String, Schema.Boolean);

/** Where a detail applies (`work`, `private`), and its preference from 1, the most preferred, to 100. */
const usage = {
  contexts: Schema.optionalKey(Flags),
  pref: Schema.optionalKey(Schema.Int),
};
const labelled = { ...usage, label: Schema.optionalKey(Schema.String) };

/** A part of a name or address: its kind, such as `given` or `locality`, and value. */
const Component = Schema.Struct({ kind: Schema.String, value: Schema.String });

/** What names and addresses share: the whole as text, as components, or both. */
const composed = {
  full: Schema.optionalKey(Schema.String),
  components: Schema.optionalKey(Schema.Array(Component)),
  isOrdered: Schema.optionalKey(Schema.Boolean),
  defaultSeparator: Schema.optionalKey(Schema.String),
};

const Timestamp = Schema.Struct({ "@type": Schema.Literal("Timestamp"), utc: Schema.String });
const PartialDate = Schema.Struct({
  year: Schema.optionalKey(Schema.Int),
  month: Schema.optionalKey(Schema.Int),
  day: Schema.optionalKey(Schema.Int),
  calendarScale: Schema.optionalKey(Schema.String),
});

const byId = <A, I>(entry: Schema.Codec<A, I>) =>
  Schema.optionalKey(Schema.Record(Schema.String, entry));

const cardFields = {
  addressBookIds: Flags,
  uid: Schema.String,
  kind: Schema.optionalKey(Schema.String),
  created: Schema.optionalKey(Schema.String),
  updated: Schema.optionalKey(Schema.String),
  language: Schema.optionalKey(Schema.String),
  members: Schema.optionalKey(Flags),
  name: Schema.optionalKey(Schema.Struct(composed)),
  nicknames: byId(Schema.Struct({ name: Schema.String, ...usage })),
  organizations: byId(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      units: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String }))),
      contexts: usage.contexts,
    }),
  ),
  titles: byId(
    Schema.Struct({
      name: Schema.String,
      kind: Schema.optionalKey(Schema.String),
      organizationId: Schema.optionalKey(Schema.String),
    }),
  ),
  emails: byId(Schema.Struct({ address: Schema.String, ...labelled })),
  phones: byId(
    Schema.Struct({ number: Schema.String, features: Schema.optionalKey(Flags), ...labelled }),
  ),
  onlineServices: byId(
    Schema.Struct({
      service: Schema.optionalKey(Schema.String),
      uri: Schema.optionalKey(Schema.String),
      user: Schema.optionalKey(Schema.String),
      ...labelled,
    }),
  ),
  addresses: byId(
    Schema.Struct({
      ...composed,
      countryCode: Schema.optionalKey(Schema.String),
      coordinates: Schema.optionalKey(Schema.String),
      timeZone: Schema.optionalKey(Schema.String),
      ...usage,
    }),
  ),
  anniversaries: byId(
    Schema.Struct({ kind: Schema.String, date: Schema.Union([Timestamp, PartialDate]) }),
  ),
  links: byId(
    Schema.Struct({
      uri: Schema.String,
      kind: Schema.optionalKey(Schema.String),
      mediaType: Schema.optionalKey(Schema.String),
      ...labelled,
    }),
  ),
  media: byId(
    Schema.Struct({
      kind: Schema.String,
      uri: Schema.optionalKey(Schema.String),
      blobId: Schema.optionalKey(Schema.String),
      mediaType: Schema.optionalKey(Schema.String),
      ...labelled,
    }),
  ),
  notes: byId(Schema.Struct({ note: Schema.String })),
  keywords: Schema.optionalKey(Flags),
};

/**
 * A contact card: the JSContact properties this module reads, plus the
 * server's `id` and the address books the card is in. `uid` is the card's own
 * identity, unique in the account; a card of kind `group` lists its members'
 * uids in `members`. Properties keyed by id (`emails`, `phones`, …) keep
 * those ids between reads, so a {@link Patch} can name one entry. A medium's
 * content is at its `uri`, or in the blob `blobId`.
 *
 * A property outside the subset is dropped when read, and left as it is by a
 * patch that doesn't name it or its parent.
 *
 * @since 0.15.0
 */
export const ContactCard = Schema.Struct({ id: Schema.String, ...cardFields });
/**
 * The decoded type of the {@link ContactCard} schema.
 *
 * @since 0.15.0
 */
export type ContactCard = typeof ContactCard.Type;

const NewContactCard = Schema.Struct(cardFields);
/**
 * A card to create: a {@link ContactCard} the server hasn't given an `id`.
 * It needs at least one address book and a `uid`, preferably a `urn:uuid:`.
 *
 * @since 0.15.0
 */
export type NewContactCard = typeof NewContactCard.Type;

const cardProperties = Record.keys(ContactCard.fields);

/**
 * A filter condition for {@link query} (RFC 9610 §3.3.1); every property
 * given must match. Dates are UTC RFC 3339 text, and `hasMember` is a uid.
 *
 * @since 0.15.0
 */
export type FilterCondition = {
  readonly inAddressBook?: string;
  readonly uid?: string;
  readonly hasMember?: string;
  readonly kind?: string;
  readonly createdBefore?: string;
  readonly createdAfter?: string;
  readonly updatedBefore?: string;
  readonly updatedAfter?: string;
  readonly text?: string;
  readonly name?: string;
  readonly "name/given"?: string;
  readonly "name/surname"?: string;
  readonly "name/surname2"?: string;
  readonly nickname?: string;
  readonly organization?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly onlineService?: string;
  readonly address?: string;
  readonly note?: string;
};

/**
 * Conditions combined with `AND`, `OR` or `NOT`.
 *
 * @since 0.15.0
 */
export type FilterOperator = {
  readonly operator: "AND" | "OR" | "NOT";
  readonly conditions: ReadonlyArray<Filter>;
};

/**
 * A {@link query} filter.
 *
 * @since 0.15.0
 */
export type Filter = FilterCondition | FilterOperator;

/**
 * One sort key, ascending unless `isAscending` is `false`. A server need not
 * support the `name/` keys.
 *
 * @since 0.15.0
 */
export type Comparator = {
  readonly property: "created" | "updated" | "name/given" | "name/surname" | "name/surname2";
  readonly isAscending?: boolean;
};

/**
 * Which account a call reads or changes: the session's primary contacts
 * account unless `accountId` names another.
 *
 * @since 0.15.0
 */
export interface AccountOptions {
  readonly accountId?: string;
}

/**
 * {@link query}'s options. `limit` is the page size and `position` its
 * offset.
 *
 * @since 0.15.0
 */
export interface QueryOptions extends AccountOptions {
  readonly filter?: Filter;
  readonly sort?: ReadonlyArray<Comparator>;
  readonly position?: number;
  readonly limit?: number;
}

/**
 * A page of {@link query} results: the cards in order, the `queryState` for
 * `ContactCard/queryChanges`, the cards' `state` for {@link changes}, and
 * `total` when the server counted.
 *
 * @since 0.15.0
 */
export interface QueryResult {
  readonly cards: ReadonlyArray<ContactCard>;
  readonly queryState: string;
  readonly state: string;
  readonly position: number;
  readonly total: Option.Option<number>;
}

const CONTACTS = [Jmap.capabilities.core, Jmap.capabilities.contacts];

const accountOf = (client: Jmap.Client, options: AccountOptions) =>
  accountIdOf(client, options, Jmap.capabilities.contacts);

/**
 * Every address book of the account.
 *
 * @since 0.15.0
 */
export const addressBooks = Effect.fn("JmapContacts.addressBooks")(function* (
  client: Jmap.Client,
  options: AccountOptions = {},
) {
  const accountId = yield* accountOf(client, options);
  const responses = yield* client.call(CONTACTS, [
    Jmap.invocation("AddressBook/get", { accountId, ids: null }, "a"),
  ]);
  const { list } = yield* Jmap.response(responses, "a", "AddressBook/get", listOf(AddressBook));

  return list;
});

/**
 * One page of cards matching a filter, fetched in one request
 * (`ContactCard/query`, then `ContactCard/get` on its ids by result
 * reference).
 *
 * @since 0.15.0
 */
export const query = Effect.fn("JmapContacts.query")(function* (
  client: Jmap.Client,
  options: QueryOptions = {},
) {
  const accountId = yield* accountOf(client, options);
  const { items, ...page } = yield* queryPage(client, {
    using: CONTACTS,
    type: "ContactCard",
    accountId,
    item: ContactCard,
    properties: cardProperties,
    query: {
      filter: optional(options.filter),
      sort: optional(options.sort),
      position: optional(options.position),
      limit: optional(options.limit),
    },
  });

  return { ...page, cards: items } satisfies QueryResult;
});

/**
 * Cards by id, with the `state` they are at, for {@link changes}. Ids the
 * server doesn't know are left out.
 *
 * @since 0.15.0
 */
export const get = Effect.fn("JmapContacts.get")(function* (
  client: Jmap.Client,
  ids: ReadonlyArray<string>,
  options: AccountOptions = {},
) {
  const accountId = yield* accountOf(client, options);
  const responses = yield* client.call(CONTACTS, [
    Jmap.invocation("ContactCard/get", { accountId, ids, properties: cardProperties }, "g"),
  ]);
  const { list, state } = yield* Jmap.response(
    responses,
    "g",
    "ContactCard/get",
    statedListOf(ContactCard),
  );

  return { cards: list, state };
});

/**
 * What changed in the account's cards since `sinceState` (the `state` of a
 * {@link query}, {@link get} or {@link set}, or a previous `newState`). A
 * state the server no longer knows fails `Method` with type
 * `cannotCalculateChanges`: fetch afresh.
 *
 * @since 0.15.0
 */
export const changes = Effect.fn("JmapContacts.changes")(function* (
  client: Jmap.Client,
  sinceState: string,
  options: AccountOptions & { readonly maxChanges?: number } = {},
) {
  const accountId = yield* accountOf(client, options);
  return yield* changesSince(client, {
    using: CONTACTS,
    type: "ContactCard",
    accountId,
    sinceState,
    maxChanges: optional(options.maxChanges),
  });
});

/**
 * A change to one card (RFC 8620 §5.3): each key is a path into the card and
 * its value what to put there, `null` to remove it, such as
 * `{ "emails/e1/address": "ada@example.com", "phones/p2": null }`. In a path,
 * `~` is written `~0`, and a `/` inside a key `~1`.
 *
 * @since 0.15.0
 */
export type Patch = Schema.JsonObject;

/**
 * {@link set}'s changes. `create` is keyed by ids of the caller's choosing,
 * which the result repeats; `update` and `destroy` name cards by id. With
 * `ifInState`, nothing changes unless the cards are still at that state: the
 * call fails `Method` with type `stateMismatch`.
 *
 * @since 0.15.0
 */
export interface SetOptions extends AccountOptions {
  readonly create?: Readonly<Record<string, NewContactCard>>;
  readonly update?: Readonly<Record<string, Patch>>;
  readonly destroy?: ReadonlyArray<string>;
  readonly ifInState?: string;
}

/**
 * Why the server refused one change: a JMAP error type such as
 * `invalidProperties` or `notFound`, with the `properties` at fault when it
 * named them.
 *
 * @since 0.15.0
 */
export const SetError = Schema.Struct({
  type: Schema.String,
  properties: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
});
/**
 * The decoded type of the {@link SetError} schema.
 *
 * @since 0.15.0
 */
export type SetError = typeof SetError.Type;

/**
 * What {@link set} did. `created` gives each new card's id under its creation
 * id. Each change stands or falls alone, so look in `notCreated`,
 * `notUpdated` and `notDestroyed` for those refused. `state` is the cards'
 * state afterwards, for {@link changes}.
 *
 * @since 0.15.0
 */
export interface SetResult {
  readonly state: string;
  readonly created: Readonly<Record<string, string>>;
  readonly updated: ReadonlyArray<string>;
  readonly destroyed: ReadonlyArray<string>;
  readonly notCreated: Readonly<Record<string, SetError>>;
  readonly notUpdated: Readonly<Record<string, SetError>>;
  readonly notDestroyed: Readonly<Record<string, SetError>>;
}

const nullable = <A, I>(schema: Schema.Codec<A, I>) => Schema.optionalKey(Schema.NullOr(schema));
const Refusals = nullable(Schema.Record(Schema.String, SetError));
const SetResponse = Schema.Struct({
  newState: Schema.String,
  created: nullable(Schema.Record(Schema.String, Schema.Struct({ id: Schema.String }))),
  updated: nullable(Schema.Record(Schema.String, Schema.Unknown)),
  destroyed: nullable(Schema.Array(Schema.String)),
  notCreated: Refusals,
  notUpdated: Refusals,
  notDestroyed: Refusals,
});

const orEmpty = <A>(
  record: Option.Option<Readonly<Record<string, A>>>,
): Readonly<Record<string, A>> => Option.getOrElse(record, () => ({}));

/**
 * Create, update and destroy cards in one request. The call succeeds even
 * when the server refuses some of the changes: see {@link SetResult}.
 *
 * @since 0.15.0
 */
export const set = Effect.fn("JmapContacts.set")(function* (
  client: Jmap.Client,
  options: SetOptions,
) {
  const accountId = yield* accountOf(client, options);
  const create = Option.map(
    Option.fromUndefinedOr(options.create),
    Record.map((card): Schema.Json => ({ "@type": "Card", version: "1.0", ...card })),
  );
  const responses = yield* client.call(CONTACTS, [
    Jmap.invocation(
      "ContactCard/set",
      {
        accountId,
        ...Record.getSomes({
          create,
          update: optional(options.update),
          destroy: optional(options.destroy),
          ifInState: optional(options.ifInState),
        }),
      },
      "s",
    ),
  ]);
  const done = yield* Jmap.response(responses, "s", "ContactCard/set", SetResponse);

  return {
    state: done.newState,
    created: Record.map(orEmpty(Option.fromNullishOr(done.created)), (card) => card.id),
    updated: Record.keys(orEmpty(Option.fromNullishOr(done.updated))),
    destroyed: Option.getOrElse(Option.fromNullishOr(done.destroyed), () => Array.empty<string>()),
    notCreated: orEmpty(Option.fromNullishOr(done.notCreated)),
    notUpdated: orEmpty(Option.fromNullishOr(done.notUpdated)),
    notDestroyed: orEmpty(Option.fromNullishOr(done.notDestroyed)),
  } satisfies SetResult;
});
