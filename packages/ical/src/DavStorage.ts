/**
 * Where a CalDAV and CardDAV server (`DavServer`) keeps calendars, address
 * books and what is in them. Provide your own `DavStorage` to keep them in a
 * database, or `layerMemory` for tests and prototypes.
 *
 * The server checks names, content and permissions before it writes; the
 * storage only keeps text, and makes sure that no write is lost: see
 * {@link DavStorageConflict}.
 *
 * Import it from `@thomasfosterau/effect-ical/DavStorage`; the package root
 * does not export it, because it is only for `DavServer`.
 *
 * @module
 * @since 0.16.0
 */

import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as Layer from "effect/Layer";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * The storage does not work: the database is down, or holds something that it
 * should not.
 *
 * @since 0.16.0
 */
export class DavStorageError extends Schema.TaggedError<
  DavStorageError,
  { readonly brand: unique symbol }
>()("DavStorageError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

/**
 * Something is not as the server read it just before: the object has another
 * version, or the collection is gone or already there. The server then reads
 * it again.
 *
 * @since 0.16.0
 */
export class DavStorageConflict extends Schema.TaggedError<
  DavStorageConflict,
  { readonly brand: unique symbol }
>()("DavStorageConflict", { message: Schema.String }) {}

/**
 * Another object in the collection, `existing`, has that `UID`.
 *
 * @since 0.16.0
 */
export class DavStorageUidConflict extends Schema.TaggedError<
  DavStorageUidConflict,
  { readonly brand: unique symbol }
>()("DavStorageUidConflict", { message: Schema.String, existing: Schema.String }) {}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

/**
 * Which calendar or address book of which user. `owner` is the `id` that the
 * server was given for the user, and `name` is the last part of the URL.
 *
 * @since 0.16.0
 */
export interface CollectionId {
  readonly owner: string;
  readonly kind: "calendar" | "addressBook";
  readonly name: string;
}

/**
 * A property that a client gave a collection, such as its colour.
 *
 * @since 0.16.0
 */
export interface StoredProperty {
  /** The namespace and the name: `{http://apple.com/ns/ical/}calendar-color`. */
  readonly name: string;
  /** The whole element, as XML. */
  readonly xml: string;
}

/**
 * A calendar or an address book.
 *
 * @since 0.16.0
 */
export interface StoredCollection {
  readonly name: string;
  readonly properties: ReadonlyArray<StoredProperty>;
  /**
   * Where its history has got to: another text after each change to its
   * objects, and never one that it had before, also not after the collection
   * was deleted and made again.
   */
  readonly revision: string;
}

/**
 * What the storage knows about an object without its text.
 *
 * @since 0.16.0
 */
export interface ObjectInfo {
  /** The last part of its URL, not encoded. */
  readonly name: string;
  /**
   * Another text after each write, and never one that this name had before.
   * It may hold visible ASCII characters except `"`.
   */
  readonly version: string;
  /** The length of the text in UTF-8, in octets. */
  readonly size: number;
  readonly modified: DateTime.Utc;
}

/**
 * An iCalendar object or a vCard, as the client wrote it.
 *
 * @since 0.16.0
 */
export interface StoredObject extends ObjectInfo {
  readonly text: string;
  readonly uid: string;
}

/**
 * An object to write.
 *
 * @since 0.16.0
 */
export interface NewObject {
  readonly name: string;
  readonly text: string;
  readonly uid: string;
  readonly size: number;
}

/**
 * What has changed in a collection since a revision.
 *
 * @since 0.16.0
 */
export interface Changes {
  /** The objects that are new or have changed, as they are now. */
  readonly changed: ReadonlyArray<ObjectInfo>;
  /** The names of the objects that are gone. */
  readonly deleted: ReadonlyArray<string>;
  /** The revision up to which these are all the changes. */
  readonly revision: string;
  /** Whether there are more, after `revision`, because of the limit. */
  readonly isTruncated: boolean;
}

/**
 * What a storage does. Each write happens as a whole or not at all, and the
 * conditions it names hold at the moment of the write: use a transaction, or a
 * unique index for the `UID`s.
 *
 * @since 0.16.0
 */
export interface Service {
  /** The calendars or the address books of a user. */
  readonly collections: (
    owner: string,
    kind: CollectionId["kind"],
  ) => Effect.Effect<ReadonlyArray<StoredCollection>, DavStorageError>;
  readonly collection: (
    id: CollectionId,
  ) => Effect.Effect<Option.Option<StoredCollection>, DavStorageError>;
  /** Fails with a conflict when it already exists. */
  readonly makeCollection: (
    id: CollectionId,
    properties: ReadonlyArray<StoredProperty>,
  ) => Effect.Effect<void, DavStorageError | DavStorageConflict>;
  /**
   * Sets some properties and removes others, by name. Fails with a conflict
   * when there is no such collection.
   */
  readonly updateProperties: (
    id: CollectionId,
    update: {
      readonly set: ReadonlyArray<StoredProperty>;
      readonly remove: ReadonlyArray<string>;
    },
  ) => Effect.Effect<void, DavStorageError | DavStorageConflict>;
  /** Deletes a collection and all that is in it, if it exists. */
  readonly deleteCollection: (id: CollectionId) => Effect.Effect<void, DavStorageError>;
  /** All the objects in a collection: none when it does not exist. */
  readonly list: (id: CollectionId) => Effect.Effect<ReadonlyArray<ObjectInfo>, DavStorageError>;
  /** The objects with these names, without those that do not exist. */
  readonly read: (
    id: CollectionId,
    names: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<StoredObject>, DavStorageError>;
  /**
   * Writes an object over the one with the version `replaces`, or a new one
   * without it, and gives the new version. Fails with a conflict when the
   * object now has another version, exists, or has no collection.
   */
  readonly write: (
    id: CollectionId,
    object: NewObject,
    replaces: Option.Option<string>,
  ) => Effect.Effect<string, DavStorageError | DavStorageConflict | DavStorageUidConflict>;
  /** Deletes the object if it has this version, and fails with a conflict if not. */
  readonly remove: (
    id: CollectionId,
    name: string,
    version: string,
  ) => Effect.Effect<void, DavStorageError | DavStorageConflict>;
  /**
   * What has changed since a revision, oldest first and at most `limit` of
   * them, or with `None` everything there is. An object that changed more than
   * once is there once. `None` when the collection never had that revision, or
   * its history no longer goes back that far.
   */
  readonly changes: (
    id: CollectionId,
    since: Option.Option<string>,
    limit?: number,
  ) => Effect.Effect<Option.Option<Changes>, DavStorageError>;
}

/**
 * The storage of a `DavServer`.
 *
 * @since 0.16.0
 */
export class DavStorage extends Context.Service<DavStorage, Service>()(
  "@thomasfosterau/effect-ical/DavStorage",
) {}

// ---------------------------------------------------------------------------
// In memory
// ---------------------------------------------------------------------------

/** An object, or that there was one, and when that changed last. */
interface Member {
  readonly at: number;
  readonly object: Option.Option<StoredObject>;
}

interface Collection {
  readonly id: CollectionId;
  readonly properties: HashMap.HashMap<string, StoredProperty>;
  readonly members: HashMap.HashMap<string, Member>;
  /** When it was made, and when an object in it changed last. */
  readonly since: number;
  readonly at: number;
}

interface State {
  /** Counts every change, so that no number comes twice. */
  readonly clock: number;
  readonly collections: HashMap.HashMap<string, Collection>;
}

const keyOf = ({ owner, kind, name }: CollectionId): string =>
  // The length says where the owner ends, whatever is in it.
  `${owner.length} ${owner} ${kind} ${name}`;

const keyed = (properties: ReadonlyArray<StoredProperty>) =>
  Array.map(properties, (property) => [property.name, property] as const);

const byChange: Order.Order<readonly [string, Member]> = /*#__PURE__*/ Order.mapInput(
  Order.Number,
  ([, { at }]) => at,
);

const conflict = (message: string) => Result.fail(new DavStorageConflict({ message }));

const objectsIn = (collection: Option.Option<Collection>): ReadonlyArray<StoredObject> =>
  Option.match(collection, {
    onNone: () => [],
    onSome: ({ members }) =>
      Array.getSomes(
        Array.map(Array.fromIterable(HashMap.values(members)), ({ object }) => object),
      ),
  });

const objectAt = (collection: Collection, name: string): Option.Option<StoredObject> =>
  Option.flatMap(HashMap.get(collection.members, name), ({ object }) => object);

const makeMemory: () => Effect.Effect<Service> = /*#__PURE__*/ Effect.fn("DavStorage.makeMemory")(
  function* () {
    // Tells the versions of this storage from those of one before it.
    const run = yield* Random.nextIntBetween(0, globalThis.Number.MAX_SAFE_INTEGER);
    const state = yield* Ref.make<State>({ clock: 0, collections: HashMap.empty() });

    const stamp = (at: number): string => `${run.toString(36)}-${at}`;
    const readStamp = (revision: string): Option.Option<number> =>
      String.startsWith(stamp(0).slice(0, -1))(revision)
        ? Number.parse(revision.slice(stamp(0).length - 1))
        : Option.none();

    const find = (id: CollectionId) =>
      Effect.map(Ref.get(state), ({ collections }) => HashMap.get(collections, keyOf(id)));

    const toStored = ({ id, properties, at }: Collection): StoredCollection => ({
      name: id.name,
      properties: Array.fromIterable(HashMap.values(properties)),
      revision: stamp(at),
    });

    /** Changes a collection as one step, which has a number of its own. */
    const change = <A, E>(
      id: CollectionId,
      transform: (
        collection: Option.Option<Collection>,
        at: number,
      ) => Result.Result<readonly [A, Option.Option<Collection>], E>,
    ): Effect.Effect<A, E> =>
      Effect.flatMap(
        Ref.modify(state, (current): readonly [Result.Result<A, E>, State] => {
          const clock = current.clock + 1;
          return Result.match(transform(HashMap.get(current.collections, keyOf(id)), clock), {
            onFailure: (error) => [Result.fail(error), current],
            onSuccess: ([value, collection]) => [
              Result.succeed(value),
              {
                clock,
                collections: Option.match(collection, {
                  onNone: () => HashMap.remove(current.collections, keyOf(id)),
                  onSome: (changed) => HashMap.set(current.collections, keyOf(id), changed),
                }),
              },
            ],
          });
        }),
        Effect.fromResult,
      );

    return {
      collections: (owner, kind) =>
        Effect.map(Ref.get(state), ({ collections }) =>
          Array.map(
            Array.filter(
              Array.fromIterable(HashMap.values(collections)),
              ({ id }) => id.owner === owner && id.kind === kind,
            ),
            toStored,
          ),
        ),
      collection: (id) => Effect.map(find(id), Option.map(toStored)),
      makeCollection: (id, properties) =>
        change(id, (existing, at) =>
          Option.isSome(existing)
            ? conflict("The collection already exists")
            : Result.succeed([
                undefined,
                Option.some({
                  id,
                  properties: HashMap.fromIterable(keyed(properties)),
                  members: HashMap.empty(),
                  since: at,
                  at,
                }),
              ]),
        ),
      updateProperties: (id, { set, remove }) =>
        change(id, (existing) =>
          Option.match(existing, {
            onNone: () => conflict("There is no such collection"),
            onSome: (collection) =>
              Result.succeed([
                undefined,
                Option.some({
                  ...collection,
                  properties: HashMap.setMany(
                    HashMap.removeMany(collection.properties, remove),
                    keyed(set),
                  ),
                }),
              ]),
          }),
        ),
      deleteCollection: (id) => change(id, () => Result.succeed([undefined, Option.none()])),
      list: (id) => Effect.map(find(id), objectsIn),
      read: (id, names) =>
        Effect.map(find(id), (collection) =>
          Array.getSomes(
            Array.map(names, (name) =>
              Option.flatMap(collection, (found) => objectAt(found, name)),
            ),
          ),
        ),
      write: (id, object, replaces) =>
        Effect.flatMap(DateTime.now, (modified) =>
          change<string, DavStorageConflict | DavStorageUidConflict>(id, (existing, at) => {
            if (Option.isNone(existing)) {
              return conflict("There is no such collection");
            }
            const objects = objectsIn(existing);
            const current = objectAt(existing.value, object.name);
            if (
              Option.getOrUndefined(replaces) !==
              Option.getOrUndefined(Option.map(current, ({ version }) => version))
            ) {
              return conflict("The object has changed");
            }
            const other = Array.findFirst(
              objects,
              ({ name, uid }) => uid === object.uid && name !== object.name,
            );
            if (Option.isSome(other)) {
              return Result.fail(
                new DavStorageUidConflict({
                  message: "Another object has the UID",
                  existing: other.value.name,
                }),
              );
            }
            const version = stamp(at);
            return Result.succeed([
              version,
              Option.some({
                ...existing.value,
                at,
                members: HashMap.set(existing.value.members, object.name, {
                  at,
                  object: Option.some({ ...object, version, modified }),
                }),
              }),
            ]);
          }),
        ),
      remove: (id, name, version) =>
        change(id, (existing, at) =>
          Option.match(
            Option.filter(existing, (collection) =>
              Option.exists(objectAt(collection, name), (object) => object.version === version),
            ),
            {
              onNone: () => conflict("The object has changed"),
              onSome: (collection) =>
                Result.succeed([
                  undefined,
                  Option.some({
                    ...collection,
                    at,
                    members: HashMap.set(collection.members, name, { at, object: Option.none() }),
                  }),
                ]),
            },
          ),
        ),
      changes: (id, since, limit = globalThis.Number.POSITIVE_INFINITY) =>
        Effect.map(find(id), (existing) =>
          Option.flatMap(existing, (collection) => {
            const from = Option.match(since, {
              onNone: () => Option.some(0),
              onSome: (revision) =>
                Option.filter(
                  readStamp(revision),
                  Number.between({ minimum: collection.since, maximum: collection.at }),
                ),
            });
            return Option.map(from, (start) => {
              const all = Array.sort(
                Array.filter(
                  HashMap.toEntries(collection.members),
                  ([, { at, object }]) =>
                    at > start && (Option.isSome(since) || Option.isSome(object)),
                ),
                byChange,
              );
              const some = Array.take(all, limit);
              const isTruncated = some.length < all.length;
              const [changed, deleted] = Array.partition(some, ([name, { object }]) =>
                Result.fromOption(object, () => name),
              );
              const last = Option.map(Array.last(some), ([, { at }]) => at);
              return {
                changed,
                deleted,
                revision: stamp(isTruncated ? Option.getOrElse(last, () => start) : collection.at),
                isTruncated,
              };
            });
          }),
        ),
    };
  },
);

/**
 * A storage in memory, for tests and prototypes: it is gone when the program
 * ends.
 *
 * @since 0.16.0
 */
export const layerMemory: Layer.Layer<DavStorage> = /*#__PURE__*/ Layer.effect(
  DavStorage,
  /*#__PURE__*/ makeMemory(),
);
