/**
 * The storage a WebDAV server serves, shaped like a filesystem: collections
 * hold files and other collections, and each resource carries an entity tag,
 * dead properties and, when the store supports them, locks and a change log
 * for collection sync. Backends (R2, a database, a disk) are layers; this
 * module ships one in memory.
 *
 * @module DavStore
 * @since 0.14.0
 */
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as Layer from "effect/Layer";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as SynchronizedRef from "effect/SynchronizedRef";

/**
 * Why a store operation failed.
 *
 * - `NotFound`: nothing at the path (or no such lock).
 * - `Conflict`: the parent collection is missing, or the operation can't
 *   apply there (removing the root, copying a collection into itself).
 * - `AlreadyExists`: a collection can't be made where something is.
 * - `PreconditionFailed`: an `ifMatch` or `createOnly` guard, or an
 *   existing destination without `overwrite`.
 * - `NotACollection` / `IsACollection`: the path is the other kind.
 * - `InvalidPath`: an empty-named, `.` or `..` segment.
 * - `LockConflict`: another lock already covers part of the path.
 * - `InvalidSyncToken`: the store doesn't know the token; sync from none.
 * - `Unavailable`: the backend failed.
 *
 * @since 0.14.0
 */
export type DavStoreFailure =
  | "NotFound"
  | "Conflict"
  | "AlreadyExists"
  | "PreconditionFailed"
  | "NotACollection"
  | "IsACollection"
  | "InvalidPath"
  | "LockConflict"
  | "InvalidSyncToken"
  | "Unavailable";

/**
 * A store operation failed. `message` names the path, never content.
 *
 * @since 0.14.0
 */
export class DavStoreError extends Schema.TaggedError<
  DavStoreError,
  { readonly brand: unique symbol }
>()("DavStoreError", {
  reason: Schema.Literals([
    "NotFound",
    "Conflict",
    "AlreadyExists",
    "PreconditionFailed",
    "NotACollection",
    "IsACollection",
    "InvalidPath",
    "LockConflict",
    "InvalidSyncToken",
    "Unavailable",
  ]),
  path: Schema.String,
  message: Schema.String,
}) {}

/**
 * What a resource is and what the store knows about it. `path` is normalised
 * (see {@link normalizePath}); `etag` is quoted, ready for an `ETag` header.
 *
 * @since 0.14.0
 */
export interface Entry {
  readonly path: string;
  readonly collection: boolean;
  readonly etag: string;
  readonly contentType: Option.Option<string>;
  readonly contentLength: number;
  readonly created: DateTime.Utc;
  readonly modified: DateTime.Utc;
}

/**
 * A property a client set with `PROPPATCH`, kept as written: `value` is the
 * property element's serialised content, which the store never interprets.
 *
 * @since 0.14.0
 */
export interface DeadProperty {
  readonly namespace: string;
  readonly name: string;
  readonly value: string;
}

/**
 * A property's name, for removing one.
 *
 * @since 0.14.0
 */
export interface PropertyKey {
  readonly namespace: string;
  readonly name: string;
}

/**
 * A lock on `root`, and, with depth `infinity`, everything under it.
 *
 * @since 0.14.0
 */
export interface Lock {
  readonly token: string;
  readonly root: string;
  readonly scope: "exclusive" | "shared";
  readonly depth: "0" | "infinity";
  readonly owner: Option.Option<string>;
  readonly expires: DateTime.Utc;
}

/**
 * What a `LOCK` asks for. `owner` is the serialised owner element, kept as
 * written.
 *
 * @since 0.14.0
 */
export interface LockRequest {
  readonly scope: "exclusive" | "shared";
  readonly depth: "0" | "infinity";
  readonly owner?: string;
  readonly timeout: Duration.Input;
}

/**
 * The locks a store keeps. A lock on a path with nothing there makes an
 * empty file, as RFC 4918 asks; removing or moving a resource drops the
 * locks rooted in it. Expired locks are gone.
 *
 * @since 0.14.0
 */
export interface Locks {
  /** Locks `path`, failing `LockConflict` when it overlaps an exclusive lock, or any lock when exclusive. */
  readonly lock: (path: string, request: LockRequest) => Effect.Effect<Lock, DavStoreError>;
  /** Extends the lock `token` on `path`, failing `NotFound` when no such lock covers it. */
  readonly refresh: (
    path: string,
    token: string,
    timeout: Duration.Input,
  ) => Effect.Effect<Lock, DavStoreError>;
  /** Releases the lock `token`, which must cover `path`. */
  readonly unlock: (path: string, token: string) => Effect.Effect<void, DavStoreError>;
  /** The live locks that cover `path`: rooted there, or deep and rooted above it. */
  readonly covering: (path: string) => Effect.Effect<ReadonlyArray<Lock>, DavStoreError>;
  /** The live locks rooted at `path` or under it. */
  readonly within: (path: string) => Effect.Effect<ReadonlyArray<Lock>, DavStoreError>;
}

/**
 * One page of changes in a collection since a token: members changed (or
 * added) with their entries now, members removed, the token to ask from
 * next, and whether `limit` cut the page short.
 *
 * @since 0.14.0
 */
export interface ChangePage {
  readonly changed: ReadonlyArray<Entry>;
  readonly removed: ReadonlyArray<string>;
  readonly token: string;
  readonly truncated: boolean;
}

/**
 * A store's change log, for RFC 6578 collection sync.
 *
 * @since 0.14.0
 */
export interface Changes {
  /** The collection's current token. */
  readonly token: (path: string) => Effect.Effect<string, DavStoreError>;
  /**
   * The changes under the collection since `token` (none: everything there
   * now), its members only, or every depth with `depth: "infinity"`.
   */
  readonly since: (
    path: string,
    token: Option.Option<string>,
    options?: { readonly depth?: "1" | "infinity"; readonly limit?: number },
  ) => Effect.Effect<ChangePage, DavStoreError>;
}

/**
 * How a write is guarded and typed.
 *
 * @since 0.14.0
 */
export interface WriteOptions {
  readonly contentType?: string;
  /** Write only over the resource with this entity tag (quoted or bare). */
  readonly ifMatch?: string;
  /** Write only where nothing is. */
  readonly createOnly?: boolean;
}

/**
 * What a write, copy or move did: `created` when nothing was at the
 * destination before (a `201`, not a `204`).
 *
 * @since 0.14.0
 */
export interface Written {
  readonly entry: Entry;
  readonly created: boolean;
}

/**
 * The storage port. Every path is normalised first and fails `InvalidPath`
 * when it can't be; the root `/` is a collection that always exists.
 *
 * @since 0.14.0
 */
export interface Store {
  readonly stat: (path: string) => Effect.Effect<Entry, DavStoreError>;
  /** The members of a collection, by path. */
  readonly list: (path: string) => Effect.Effect<ReadonlyArray<Entry>, DavStoreError>;
  readonly read: (
    path: string,
  ) => Effect.Effect<
    { readonly entry: Entry; readonly body: Stream.Stream<Uint8Array, DavStoreError> },
    DavStoreError
  >;
  readonly write: <E>(
    path: string,
    body: Stream.Stream<Uint8Array, E>,
    options?: WriteOptions,
  ) => Effect.Effect<Written, DavStoreError | E>;
  readonly makeCollection: (path: string) => Effect.Effect<Entry, DavStoreError>;
  /** Removes a file, or a collection and everything in it. */
  readonly remove: (
    path: string,
    options?: { readonly ifMatch?: string },
  ) => Effect.Effect<void, DavStoreError>;
  /** Copies a resource, and a collection's members unless `depth` is `"0"`, with their properties. */
  readonly copy: (
    from: string,
    to: string,
    options?: { readonly overwrite?: boolean; readonly depth?: "0" | "infinity" },
  ) => Effect.Effect<Written, DavStoreError>;
  readonly move: (
    from: string,
    to: string,
    options?: { readonly overwrite?: boolean },
  ) => Effect.Effect<Written, DavStoreError>;
  readonly properties: (path: string) => Effect.Effect<ReadonlyArray<DeadProperty>, DavStoreError>;
  /** Sets and removes dead properties together, or not at all. */
  readonly updateProperties: (
    path: string,
    update: {
      readonly set?: ReadonlyArray<DeadProperty>;
      readonly remove?: ReadonlyArray<PropertyKey>;
    },
  ) => Effect.Effect<void, DavStoreError>;
  /** Present when the store keeps locks: a server then offers WebDAV class 2. */
  readonly locks: Option.Option<Locks>;
  /** Present when the store keeps a change log: a server then answers `sync-collection`. */
  readonly changes: Option.Option<Changes>;
}

/**
 * A path in normal form: `/` and its segments joined by `/`, with no
 * trailing slash (the root is `/`), or none when a segment is `.` or `..`.
 * Empty segments are dropped.
 *
 * @since 0.14.0
 */
export const normalizePath = (path: string): Option.Option<string> => {
  const segments = Array.filter(String.split(path, "/"), String.isNonEmpty);
  return Array.some(segments, (segment) => segment === "." || segment === "..")
    ? Option.none()
    : Option.some(`/${Array.join(segments, "/")}`);
};

/**
 * The parent collection of a normalised path, or none for the root.
 *
 * @since 0.14.0
 */
export const parentOf = (path: string): Option.Option<string> =>
  path === "/" ? Option.none() : Option.some(path.slice(0, path.lastIndexOf("/")) || "/");

/**
 * Whether normalised `path` is `ancestor` or under it.
 *
 * @since 0.14.0
 */
export const isWithin = (path: string, ancestor: string): boolean =>
  path === ancestor || ancestor === "/" || String.startsWith(`${ancestor}/`)(path);

/**
 * Whether a lock applies to `path`.
 *
 * @since 0.14.0
 */
export const covers = (lock: Lock, path: string): boolean =>
  path === lock.root || (lock.depth === "infinity" && isWithin(path, lock.root));

interface Node {
  readonly collection: boolean;
  readonly body: Uint8Array;
  readonly contentType: Option.Option<string>;
  readonly etag: string;
  readonly created: DateTime.Utc;
  readonly modified: DateTime.Utc;
  readonly properties: HashMap.HashMap<string, DeadProperty>;
}

interface Change {
  readonly seq: number;
  readonly path: string;
}

interface State {
  readonly nodes: HashMap.HashMap<string, Node>;
  readonly seq: number;
  readonly log: ReadonlyArray<Change>;
  readonly locks: ReadonlyArray<Lock>;
}

const TOKEN_PREFIX = "urn:effect-connect:sync:";

const fail = (reason: DavStoreFailure, path: string, message: string) =>
  Effect.fail(new DavStoreError({ reason, path, message }));

const normalized = (path: string) =>
  Effect.fromOption(
    normalizePath(path),
    () =>
      new DavStoreError({
        reason: "InvalidPath",
        path,
        message: `Invalid path ${path}`,
      }),
  );

const keyOf = (property: PropertyKey) => `{${property.namespace}}${property.name}`;

const bare = (etag: string) => etag.replace(/^(?:W\/)?"(.*)"$/, "$1");

const entryOf = (path: string, node: Node): Entry => ({
  path,
  collection: node.collection,
  etag: node.etag,
  contentType: node.contentType,
  contentLength: node.body.length,
  created: node.created,
  modified: node.modified,
});

const byKey = Order.mapInput(Order.String, keyOf);

const byPath = Order.mapInput(Order.String, (entry: { readonly path: string }) => entry.path);

const nodeAt = (state: State, path: string) => HashMap.get(state.nodes, path);

const subtree = (state: State, root: string) =>
  Array.filter(Array.fromIterable(state.nodes), ([path]) => isWithin(path, root));

/** `state` with `paths` logged as changed, and its sequence moved on. */
const logged = (state: State, paths: ReadonlyArray<string>): State =>
  Array.reduce(paths, state, (current, path) => ({
    ...current,
    seq: current.seq + 1,
    log: Array.append(current.log, { seq: current.seq + 1, path }),
  }));

const withoutSubtree = (state: State, root: string): State => ({
  ...state,
  nodes: HashMap.filter(state.nodes, (_, path) => !isWithin(path, root)),
  locks: Array.filter(state.locks, (lock) => !isWithin(lock.root, root)),
});

const etagFor = (seq: number) => `"${globalThis.String(seq)}"`;

const guardMatch = (path: string, node: Option.Option<Node>, ifMatch: Option.Option<string>) =>
  Option.isSome(ifMatch) &&
  !Option.exists(node, (value) => bare(value.etag) === bare(ifMatch.value))
    ? fail("PreconditionFailed", path, `${path} does not match the entity tag`)
    : Effect.void;

const requireParent = (state: State, path: string) =>
  Option.exists(
    Option.flatMap(parentOf(path), (parent) => nodeAt(state, parent)),
    (parent) => parent.collection,
  )
    ? Effect.void
    : fail("Conflict", path, `The parent collection of ${path} does not exist`);

const requireNode = (state: State, path: string) =>
  Effect.fromOption(
    nodeAt(state, path),
    () => new DavStoreError({ reason: "NotFound", path, message: `Nothing at ${path}` }),
  );

const live = (state: State, now: DateTime.Utc) =>
  Array.filter(state.locks, (lock) => DateTime.isLessThan(now, lock.expires));

const overlaps = (left: Lock, right: Lock) => covers(left, right.root) || covers(right, left.root);

const parseToken = (token: string) =>
  String.startsWith(TOKEN_PREFIX)(token)
    ? Number.parse(token.slice(TOKEN_PREFIX.length))
    : Option.none<number>();

const inScope = (path: string, collection: string, depth: "1" | "infinity") =>
  path !== collection &&
  (depth === "infinity" ? isWithin(path, collection) : Option.contains(parentOf(path), collection));

/**
 * A store in memory, with locks and a change log. Each call makes a fresh,
 * empty store holding only the root.
 *
 * @since 0.14.0
 */
export const makeMemory = Effect.fn("DavStore.makeMemory")(function* (): Effect.fn.Return<Store> {
  const created = yield* DateTime.now;
  const root: Node = {
    collection: true,
    body: new Uint8Array(),
    contentType: Option.none(),
    etag: etagFor(0),
    created,
    modified: created,
    properties: HashMap.empty(),
  };
  const ref = yield* SynchronizedRef.make<State>({
    nodes: HashMap.make(["/", root]),
    seq: 0,
    log: [],
    locks: [],
  });

  const current = SynchronizedRef.get(ref);

  /** Runs `f` on the state, atomically, with `path` normalised. */
  const update = <A>(
    path: string,
    transform: (
      state: State,
      path: string,
      now: DateTime.Utc,
    ) => Effect.Effect<readonly [A, State], DavStoreError>,
  ) =>
    Effect.flatMap(normalized(path), (at) =>
      Effect.flatMap(DateTime.now, (now) =>
        SynchronizedRef.modifyEffect(ref, (state) => transform(state, at, now)),
      ),
    );

  const view = <A>(
    path: string,
    transform: (state: State, path: string) => Effect.Effect<A, DavStoreError>,
  ) =>
    Effect.flatMap(normalized(path), (at) =>
      Effect.flatMap(current, (state) => transform(state, at)),
    );

  const stat = (path: string) =>
    view(path, (state, at) => Effect.map(requireNode(state, at), (node) => entryOf(at, node)));

  const list = (path: string) =>
    view(path, (state, at) =>
      Effect.flatMap(requireNode(state, at), (node) =>
        node.collection
          ? Effect.succeed(
              Array.sort(
                Array.map(
                  Array.filter(Array.fromIterable(state.nodes), ([member]) =>
                    Option.contains(parentOf(member), at),
                  ),
                  ([member, child]) => entryOf(member, child),
                ),
                byPath,
              ),
            )
          : fail("NotACollection", at, `${at} is not a collection`),
      ),
    );

  const read = (path: string) =>
    view(path, (state, at) =>
      Effect.flatMap(requireNode(state, at), (node) =>
        node.collection
          ? fail("IsACollection", at, `${at} is a collection`)
          : Effect.succeed({
              entry: entryOf(at, node),
              body: Stream.make(node.body),
            }),
      ),
    );

  const write = <E>(path: string, body: Stream.Stream<Uint8Array, E>, options?: WriteOptions) =>
    Effect.flatMap(Stream.mkUint8Array(body), (bytes) =>
      update(path, (state, at, now) =>
        Effect.gen(function* () {
          const existing = nodeAt(state, at);
          if (Option.exists(existing, (node) => node.collection)) {
            return yield* fail("IsACollection", at, `${at} is a collection`);
          }
          yield* requireParent(state, at);
          if (options?.createOnly === true && Option.isSome(existing)) {
            return yield* fail("PreconditionFailed", at, `${at} already exists`);
          }
          yield* guardMatch(at, existing, Option.fromUndefinedOr(options?.ifMatch));

          const next = logged(state, [at]);
          const node: Node = {
            collection: false,
            body: bytes,
            contentType: Option.orElse(Option.fromUndefinedOr(options?.contentType), () =>
              Option.flatMap(existing, (value) => value.contentType),
            ),
            etag: etagFor(next.seq),
            created: Option.match(existing, {
              onNone: () => now,
              onSome: (value) => value.created,
            }),
            modified: now,
            properties: Option.match(existing, {
              onNone: () => HashMap.empty(),
              onSome: (value) => value.properties,
            }),
          };
          return [
            { entry: entryOf(at, node), created: Option.isNone(existing) },
            { ...next, nodes: HashMap.set(next.nodes, at, node) },
          ] as const;
        }),
      ),
    );

  const makeCollection = (path: string) =>
    update(path, (state, at, now) =>
      Effect.gen(function* () {
        if (HashMap.has(state.nodes, at)) {
          return yield* fail("AlreadyExists", at, `${at} already exists`);
        }
        yield* requireParent(state, at);

        const next = logged(state, [at]);
        const node: Node = {
          ...root,
          etag: etagFor(next.seq),
          created: now,
          modified: now,
        };
        return [entryOf(at, node), { ...next, nodes: HashMap.set(next.nodes, at, node) }] as const;
      }),
    );

  const remove = (path: string, options?: { readonly ifMatch?: string }) =>
    update(path, (state, at) =>
      Effect.gen(function* () {
        if (at === "/") return yield* fail("Conflict", at, "The root can't be removed");
        const node = yield* requireNode(state, at);
        yield* guardMatch(at, Option.some(node), Option.fromUndefinedOr(options?.ifMatch));

        const gone = Array.map(subtree(state, at), ([member]) => member);
        return [undefined, logged(withoutSubtree(state, at), gone)] as const;
      }),
    );

  /** Copies `from`'s subtree to `to` within `state`, replacing what was there when `overwrite`. */
  const transfer = (
    from: string,
    to: string,
    options: {
      readonly overwrite: boolean;
      readonly depth: "0" | "infinity";
      readonly move: boolean;
    },
  ) =>
    Effect.flatMap(normalized(to), (target) =>
      update(from, (state, source, now) =>
        Effect.gen(function* () {
          const node = yield* requireNode(state, source);
          if (source === "/" || isWithin(target, source)) {
            return yield* fail("Conflict", source, `${source} can't be copied onto ${target}`);
          }
          yield* requireParent(state, target);
          const existed = HashMap.has(state.nodes, target);
          if (existed && !options.overwrite) {
            return yield* fail("PreconditionFailed", target, `${target} already exists`);
          }
          const members =
            node.collection && options.depth === "0"
              ? [[source, node] as const]
              : subtree(state, source);
          const cleared = withoutSubtree(state, target);
          const placed = Array.map(
            members,
            ([path, member]) => [`${target}${path.slice(source.length)}`, member] as const,
          );
          const base = logged(
            options.move ? withoutSubtree(cleared, source) : cleared,
            Array.appendAll(
              Array.map(placed, ([path]) => path),
              options.move ? Array.map(members, ([path]) => path) : [],
            ),
          );
          const nodes = Array.reduce(placed, base.nodes, (acc, [path, member]) =>
            HashMap.set(acc, path, {
              ...member,
              etag: options.move ? member.etag : etagFor(base.seq),
              created: options.move ? member.created : now,
              modified: options.move ? member.modified : now,
            }),
          );
          const entry = yield* requireNode({ ...base, nodes }, target);

          return [
            { entry: entryOf(target, entry), created: !existed },
            { ...base, nodes },
          ] as const;
        }),
      ),
    );

  const properties = (path: string) =>
    view(path, (state, at) =>
      Effect.map(requireNode(state, at), (node) =>
        Array.sort(Array.fromIterable(HashMap.values(node.properties)), byKey),
      ),
    );

  const updateProperties = (
    path: string,
    change: {
      readonly set?: ReadonlyArray<DeadProperty>;
      readonly remove?: ReadonlyArray<PropertyKey>;
    },
  ) =>
    update(path, (state, at) =>
      Effect.map(requireNode(state, at), (node) => {
        const removed = Array.reduce(change.remove ?? [], node.properties, (acc, key) =>
          HashMap.remove(acc, keyOf(key)),
        );
        const kept = Array.reduce(change.set ?? [], removed, (acc, property) =>
          HashMap.set(acc, keyOf(property), property),
        );
        const next = logged(state, [at]);
        return [
          undefined,
          { ...next, nodes: HashMap.set(next.nodes, at, { ...node, properties: kept }) },
        ] as const;
      }),
    );

  const lock = (path: string, request: LockRequest) =>
    Effect.flatMap(
      Effect.sync(() => crypto.randomUUID()),
      (uuid) =>
        update(path, (state, at, now) =>
          Effect.gen(function* () {
            const active = live(state, now);
            const wanted: Lock = {
              token: `urn:uuid:${uuid}`,
              root: at,
              scope: request.scope,
              depth: request.depth,
              owner: Option.fromUndefinedOr(request.owner),
              expires: DateTime.addDuration(now, request.timeout),
            };
            const clash = Array.some(
              active,
              (held) =>
                overlaps(held, wanted) &&
                (held.scope === "exclusive" || wanted.scope === "exclusive"),
            );
            if (clash) return yield* fail("LockConflict", at, `${at} is already locked`);
            const missing = !HashMap.has(state.nodes, at);
            if (missing) yield* requireParent(state, at);

            const next = missing ? logged(state, [at]) : state;
            const nodes = missing
              ? HashMap.set(next.nodes, at, {
                  ...root,
                  collection: false,
                  etag: etagFor(next.seq),
                  created: now,
                  modified: now,
                })
              : next.nodes;
            return [wanted, { ...next, nodes, locks: Array.append(active, wanted) }] as const;
          }),
        ),
    );

  const findLock = (state: State, at: string, token: string, now: DateTime.Utc) =>
    Effect.fromOption(
      Array.findFirst(live(state, now), (held) => held.token === token && covers(held, at)),
      () => new DavStoreError({ reason: "NotFound", path: at, message: `No such lock on ${at}` }),
    );

  const refresh = (path: string, token: string, timeout: Duration.Input) =>
    update(path, (state, at, now) =>
      Effect.map(findLock(state, at, token, now), (held) => {
        const renewed = { ...held, expires: DateTime.addDuration(now, timeout) };
        return [
          renewed,
          {
            ...state,
            locks: Array.map(live(state, now), (item) => (item.token === token ? renewed : item)),
          },
        ] as const;
      }),
    );

  const unlock = (path: string, token: string) =>
    update(path, (state, at, now) =>
      Effect.map(
        findLock(state, at, token, now),
        () =>
          [
            undefined,
            {
              ...state,
              locks: Array.filter(live(state, now), (candidate) => candidate.token !== token),
            },
          ] as const,
      ),
    );

  const lockQuery = (path: string, keep: (lock: Lock, at: string) => boolean) =>
    Effect.flatMap(normalized(path), (at) =>
      Effect.zipWith(DateTime.now, current, (now, state) =>
        Array.filter(live(state, now), (candidate) => keep(candidate, at)),
      ),
    );

  const token = (path: string) =>
    view(path, (state, at) =>
      Effect.flatMap(requireNode(state, at), (node) =>
        node.collection
          ? Effect.succeed(`${TOKEN_PREFIX}${globalThis.String(state.seq)}`)
          : fail("NotACollection", at, `${at} is not a collection`),
      ),
    );

  const since = (
    path: string,
    from: Option.Option<string>,
    options?: { readonly depth?: "1" | "infinity"; readonly limit?: number },
  ) =>
    view(path, (state, at) =>
      Effect.gen(function* () {
        const node = yield* requireNode(state, at);
        if (!node.collection) return yield* fail("NotACollection", at, `${at} is not a collection`);
        const start = yield* Option.match(from, {
          onNone: () => Effect.succeed(0),
          onSome: (given) =>
            Effect.fromOption(
              Option.filter(parseToken(given), (seq) => seq >= 0 && seq <= state.seq),
              () =>
                new DavStoreError({
                  reason: "InvalidSyncToken",
                  path: at,
                  message: `${at} has no such sync token`,
                }),
            ),
        });

        const depth = options?.depth ?? "1";
        const recent = Array.filter(
          state.log,
          (change) => change.seq > start && inScope(change.path, at, depth),
        );
        const latest = Array.reverse(
          Array.dedupeWith(Array.reverse(recent), (left, right) => left.path === right.path),
        );
        const limit = Math.max(1, options?.limit ?? latest.length);
        const page = Array.take(latest, limit);
        const truncated = page.length < latest.length;
        const reached = truncated
          ? Option.getOrElse(
              Option.map(Array.last(page), (change) => change.seq),
              () => start,
            )
          : state.seq;
        const now = Array.map(page, (change) =>
          Option.map(nodeAt(state, change.path), (value) => entryOf(change.path, value)),
        );
        return {
          changed: Array.getSomes(now),
          removed: Array.getSomes(
            Array.map(page, (change) =>
              HashMap.has(state.nodes, change.path) || Option.isNone(from)
                ? Option.none()
                : Option.some(change.path),
            ),
          ),
          token: `${TOKEN_PREFIX}${globalThis.String(reached)}`,
          truncated,
        };
      }),
    );

  return {
    stat,
    list,
    read,
    write,
    makeCollection,
    remove,
    copy: (from, to, options) =>
      transfer(from, to, {
        overwrite: options?.overwrite ?? false,
        depth: options?.depth ?? "infinity",
        move: false,
      }),
    move: (from, to, options) =>
      transfer(from, to, {
        overwrite: options?.overwrite ?? false,
        depth: "infinity",
        move: true,
      }),
    properties,
    updateProperties,
    locks: Option.some({
      lock,
      refresh,
      unlock,
      covering: (path) => lockQuery(path, (held, at) => covers(held, at)),
      within: (path) => lockQuery(path, (held, at) => isWithin(held.root, at)),
    }),
    changes: Option.some({ token, since }),
  } satisfies Store;
});

/**
 * The storage a WebDAV server serves.
 *
 * @since 0.14.0
 */
export class DavStore extends Context.Service<DavStore, Store>()(
  "@thomasfosterau/effect-connect/DavStore",
) {
  /** A store in memory, with locks and a change log: for tests and small servers. */
  static readonly layerMemory: Layer.Layer<DavStore> = Layer.effect(DavStore, makeMemory());
}
