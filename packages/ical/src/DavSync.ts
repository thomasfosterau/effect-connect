/**
 * Keeps a local copy of a WebDAV collection, such as a calendar or an address
 * book, up to date: it finds out what changed on the server since the last
 * time and fetches only that. It uses `sync-collection` (RFC 6578), or compares
 * ETags where the server does not have it.
 *
 * This module needs `@thomasfosterau/effect-xml`, an optional peer dependency.
 * Import it from `@thomasfosterau/effect-ical/DavSync`; the package root does
 * not export it.
 *
 * @module
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Url from "effect/http/Url";
import * as Option from "effect/Option";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as DavXml from "./DavXml.js";
import * as WebDav from "./WebDav.js";

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

/**
 * What the local copy holds, and up to where on the server. It is a schema, so
 * that you can store it. Start with {@link empty}.
 *
 * @category models
 */
export const SyncState = Schema.Struct({
  /** Where the server's changes were read up to, if it has `sync-collection`. */
  syncToken: Schema.optionalKey(Schema.String),
  /** The collection's `getctag`, if the server has only that. */
  ctag: Schema.optionalKey(Schema.String),
  /** The ETag of each member, by its URL. */
  etags: Schema.Record(Schema.String, Schema.String),
});

/**
 * What the local copy holds, and up to where on the server.
 *
 * @category models
 */
export type SyncState = typeof SyncState.Type;

/**
 * The state of a copy that holds nothing yet.
 *
 * @category models
 */
export const empty: SyncState = { etags: {} };

/**
 * A member that is new or has changed.
 *
 * @category models
 */
export interface Changed {
  readonly url: string;
  /** `""` when the server gives none; the member then counts as changed each time. */
  readonly etag: string;
  /** The iCalendar or vCard text, when the options ask for it. */
  readonly data?: string;
}

/**
 * Some changes, and the state once they are applied. Store the changes and
 * `state` together. If you stop between two batches, the next sync carries on
 * from the last `state` you stored.
 *
 * @category models
 */
export interface Batch {
  readonly changed: ReadonlyArray<Changed>;
  /** The URLs of the members that are gone, as `changed` had them. */
  readonly deleted: ReadonlyArray<string>;
  /**
   * Members that the server listed but did not give, with its status if it
   * gave one. The next sync tries them again.
   */
  readonly failed: ReadonlyArray<{ readonly url: string; readonly status?: number }>;
  /**
   * Whether the server no longer knew the sync token, so that this sync read the
   * whole list. The batches still hold only what differs from the copy.
   */
  readonly hasExpiredToken: boolean;
  readonly state: SyncState;
}

/**
 * How to sync a collection.
 *
 * @category models
 */
export interface Options {
  /** Also fetch the content of what changed: iCalendar objects or vCards. */
  readonly data?: "calendar" | "addressBook";
  /** How many members to fetch at a time, 50 by default. */
  readonly batchSize?: number;
}

/**
 * The server's `sync-collection` cannot be followed: a response has no new
 * token, or says that there is more but does not get further.
 *
 * @category errors
 */
export class DavSyncError extends Schema.TaggedError<
  DavSyncError,
  { readonly brand: unique symbol }
>()("DavSyncError", { message: Schema.String, url: Schema.String }) {}

/**
 * Any failure of a sync.
 *
 * @category errors
 */
export type SyncFailure =
  | DavSyncError
  | DavXml.DavXmlError
  | WebDav.DavError
  | WebDav.DavMalformedResponse;

// ---------------------------------------------------------------------------
// Listing what changed
// ---------------------------------------------------------------------------

type Position = Omit<SyncState, "etags">;

/** The members of the copy, by their normalised URL. */
type Members = HashMap.HashMap<string, { readonly url: string; readonly etag: string }>;

type Failed = Batch["failed"][number];

/** Some members to look at. After the last ones of a page, `position` is reached. */
interface Work {
  readonly changed: ReadonlyArray<Changed>;
  readonly deleted: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<Failed>;
  readonly position: Option.Option<Position>;
}

/** The next page to ask the server for. */
type Cursor =
  | { readonly kind: "etags"; readonly position: Position }
  | {
      readonly kind: "report";
      readonly token: Option.Option<string>;
      /** In a list of everything, the members so far: what is not there at the end is gone. */
      readonly seen: Option.Option<HashSet.HashSet<string>>;
    };

interface Page extends Work {
  readonly hasExpiredToken: boolean;
  readonly next: Option.Option<Cursor>;
}

const read = <A>(resource: WebDav.Resource, property: DavXml.Property<A>) =>
  Effect.fromResult(DavXml.readProperty(resource, property));

const isGone = (status: number): boolean => status === 404 || status === 410;

type Listed = Omit<Work, "position">;

const memberKeys = ({ changed, failed }: Listed): ReadonlyArray<string> =>
  Arr.map([...changed, ...failed], ({ url }) => WebDav.normalizeUrl(url));

const listProperties = [DavXml.getEtag, DavXml.resourceType];

const readMember = (
  resource: WebDav.Resource,
): Effect.Effect<Partial<Listed>, DavXml.DavXmlError> =>
  Effect.gen(function* () {
    const { url, status = 200 } = resource;
    if (isGone(status)) {
      return { deleted: [url] };
    }
    if (status >= 300) {
      return { failed: [{ url, status }] };
    }
    const type = yield* read(resource, DavXml.resourceType);
    if (Option.exists(type, ({ isCollection }) => isCollection)) {
      return {};
    }
    const etag = Option.getOrElse(yield* read(resource, DavXml.getEtag), () => "");
    return { changed: [{ url, etag }] };
  });

/** Joins what each response says into one list. */
const joinMembers = (members: ReadonlyArray<Partial<Listed>>): Listed => ({
  changed: Arr.flatMap(members, ({ changed = [] }) => changed),
  deleted: Arr.flatMap(members, ({ deleted = [] }) => deleted),
  failed: Arr.flatMap(members, ({ failed = [] }) => failed),
});

/** Sorts the members in a multistatus, leaving out the collection and any in it. */
const listMembers = (
  collection: string,
  responses: ReadonlyArray<WebDav.Resource>,
): Effect.Effect<Listed, DavXml.DavXmlError> =>
  Effect.map(
    Effect.forEach(
      Arr.filter(responses, ({ url }) => !WebDav.isSameUrl(url, collection)),
      readMember,
      { concurrency: 1 },
    ),
    joinMembers,
  );

/** The members of the copy that a list of everything does not have. */
const missingFrom = (known: Members, seen: HashSet.HashSet<string>): ReadonlyArray<string> =>
  Arr.filterMap(HashMap.toEntries(known), ([key, { url }]) =>
    HashSet.has(seen, key) ? Result.failVoid : Result.succeed(url),
  );

const addAll = (
  seen: HashSet.HashSet<string>,
  keys: ReadonlyArray<string>,
): HashSet.HashSet<string> => HashSet.union(seen, HashSet.fromIterable(keys));

const listByEtag = (
  dav: WebDav.Service,
  collection: string,
  known: Members,
  position: Position,
): Effect.Effect<Page, SyncFailure> =>
  Effect.gen(function* () {
    const { responses } = yield* dav.propfind(collection, { prop: listProperties }, { depth: 1 });
    const listed = yield* listMembers(collection, responses);
    return {
      ...listed,
      deleted: missingFrom(known, HashSet.fromIterable(memberKeys(listed))),
      position: Option.some(position),
      next: Option.none(),
      hasExpiredToken: false,
    };
  });

const everything: Cursor = {
  kind: "report",
  token: /*#__PURE__*/ Option.none(),
  seen: /*#__PURE__*/ Option.some(/*#__PURE__*/ HashSet.empty()),
};

const listByReport = (
  dav: WebDav.Service,
  collection: string,
  known: Members,
  { token, seen }: Extract<Cursor, { readonly kind: "report" }>,
): Effect.Effect<Page, SyncFailure> =>
  Effect.gen(function* () {
    const { responses, syncToken } = yield* dav.report(
      collection,
      DavXml.syncCollection({
        prop: listProperties,
        ...R.getSomes({ syncToken: token }),
      }),
    );
    if (syncToken === undefined) {
      return yield* new DavSyncError({ message: "The server gave no sync token", url: collection });
    }
    // The server marks a list that it cut short with a 507 for the collection.
    const [cut, members] = Arr.partition(responses, (response) =>
      response.status === 507 ? Result.succeed(response) : Result.fail(response),
    );
    const isCut = Arr.isReadonlyArrayNonEmpty(cut);
    if (isCut && Option.contains(token, syncToken)) {
      return yield* new DavSyncError({
        message: "The server has more changes, but gave the same sync token again",
        url: collection,
      });
    }
    const listed = yield* listMembers(collection, members);
    const seenSoFar = Option.map(seen, (keys) => addAll(keys, memberKeys(listed)));
    return {
      ...listed,
      deleted: isCut
        ? listed.deleted
        : [
            ...listed.deleted,
            ...Option.match(seenSoFar, {
              onNone: () => [],
              onSome: (keys) => missingFrom(known, keys),
            }),
          ],
      // A list of everything counts only once it is complete: a sync that
      // carried on from the middle could not tell what is gone.
      position: isCut && Option.isSome(seen) ? Option.none() : Option.some({ syncToken }),
      next: isCut
        ? Option.some<Cursor>({ kind: "report", token: Option.some(syncToken), seen: seenSoFar })
        : Option.none(),
      hasExpiredToken: false,
    };
  });

const invalidToken = /*#__PURE__*/ DavXml.dav("valid-sync-token");
const unsupportedReport = /*#__PURE__*/ DavXml.dav("supported-report");

/** Lists a page, falling back when the server refuses the token or the report. */
const listPage = (
  dav: WebDav.Service,
  collection: string,
  known: Members,
  cursor: Cursor,
  ctag: Position,
): Effect.Effect<Page, SyncFailure> => {
  if (cursor.kind === "etags") {
    return listByEtag(dav, collection, known, cursor.position);
  }
  const refusedToken = (error: SyncFailure): boolean =>
    "conditions" in error && WebDav.hasCondition(error, invalidToken) && Option.isNone(cursor.seen);
  const refusedReport = (error: SyncFailure): boolean =>
    "conditions" in error &&
    (error.status === 405 || error.status === 501 || WebDav.hasCondition(error, unsupportedReport));
  return listByReport(dav, collection, known, cursor).pipe(
    Effect.catchIf(refusedToken, () =>
      Effect.map(listByReport(dav, collection, known, everything), (page) => ({
        ...page,
        hasExpiredToken: true,
      })),
    ),
    Effect.catchIf(refusedReport, () => listByEtag(dav, collection, known, ctag)),
  );
};

// ---------------------------------------------------------------------------
// Applying it
// ---------------------------------------------------------------------------

const contents = {
  calendar: { property: DavXml.calendarData, multiget: DavXml.calendarMultiget },
  addressBook: { property: DavXml.addressData, multiget: DavXml.addressBookMultiget },
};

/** The path of a URL, which is how servers expect the members of a multiget. */
const pathOf = (url: string): string =>
  Result.match(Url.fromString(url), {
    onFailure: () => url,
    onSuccess: ({ pathname, search }) => `${pathname}${search}`,
  });

/** Fetches the content of members. One that the response leaves out has failed. */
const fetchContent = (
  dav: WebDav.Service,
  collection: string,
  changed: ReadonlyArray<Changed>,
  kind: keyof typeof contents,
): Effect.Effect<Listed, SyncFailure> =>
  Effect.gen(function* () {
    const { property, multiget } = contents[kind];
    const { responses } = yield* dav.report(
      collection,
      multiget({
        prop: [DavXml.getEtag, property],
        hrefs: Arr.map(changed, ({ url }) => pathOf(url)),
      }),
    );
    const byKey = HashMap.fromIterable(
      Arr.map(responses, (response) => [WebDav.normalizeUrl(response.url), response] as const),
    );
    const members = yield* Effect.forEach(
      changed,
      ({ url, etag }) =>
        Option.match(HashMap.get(byKey, WebDav.normalizeUrl(url)), {
          onNone: () => Effect.succeed<Partial<Listed>>({ failed: [{ url }] }),
          onSome: (resource) =>
            Effect.gen(function* (): Effect.fn.Return<Partial<Listed>, DavXml.DavXmlError> {
              const { status = 200 } = resource;
              if (isGone(status)) {
                return { deleted: [url] };
              }
              const data = yield* read(resource, property);
              if (Option.isNone(data)) {
                return { failed: [status < 300 ? { url } : { url, status }] };
              }
              // It may have changed again since it was listed.
              const latest = Option.getOrElse(yield* read(resource, DavXml.getEtag), () => etag);
              return { changed: [{ url, etag: latest, data: data.value }] };
            }),
        }),
      { concurrency: 1 },
    );
    return joinMembers(members);
  });

/** Where a sync has got to. */
interface Progress {
  readonly works: ReadonlyArray<Work>;
  readonly next: Option.Option<Cursor>;
  readonly members: Members;
  /** The last position that everything up to has been applied. */
  readonly position: Position;
  /** After a failure `position` stays put, so that the next sync tries again. */
  readonly hasFailed: boolean;
  readonly hasExpiredToken: boolean;
}

const stateOf = ({ members, position }: Progress): SyncState => ({
  ...position,
  etags: R.fromIterableWith(HashMap.values(members), ({ url, etag }) => [url, etag]),
});

const isSamePosition = (self: Position, that: Position): boolean =>
  self.syncToken === that.syncToken && self.ctag === that.ctag;

const applyWork = (
  dav: WebDav.Service,
  collection: string,
  progress: Progress,
  work: Work,
  { data }: Options,
): Effect.Effect<readonly [ReadonlyArray<Batch>, Progress], SyncFailure> =>
  Effect.gen(function* () {
    const fetched =
      data === undefined || Arr.isReadonlyArrayEmpty(work.changed)
        ? { changed: work.changed, deleted: [], failed: [] }
        : yield* fetchContent(dav, collection, work.changed, data);
    const { changed } = fetched;
    const failed = [...work.failed, ...fetched.failed];
    // Under the URL that the copy has, which may be spelled differently.
    // A list of everything may also name what is gone, so that it is here twice.
    const goneKeys = Arr.dedupe(
      Arr.map([...work.deleted, ...fetched.deleted], WebDav.normalizeUrl),
    );
    const gone = Arr.filterMap(goneKeys, (key) =>
      Result.fromOption(
        Option.map(HashMap.get(progress.members, key), (member) => ({ key, url: member.url })),
        () => undefined,
      ),
    );
    const kept = HashMap.removeMany(
      progress.members,
      Arr.map(gone, ({ key }) => key),
    );
    const members = HashMap.setMany(
      kept,
      Arr.map(changed, ({ url, etag }) => [WebDav.normalizeUrl(url), { url, etag }] as const),
    );
    const hasFailed = progress.hasFailed || Arr.isReadonlyArrayNonEmpty(failed);
    const reached = hasFailed ? Option.none() : work.position;
    const after: Progress = {
      ...progress,
      members,
      hasFailed,
      position: Option.getOrElse(reached, () => progress.position),
    };
    const isEmpty =
      Arr.isReadonlyArrayEmpty([...changed, ...gone, ...failed]) &&
      isSamePosition(after.position, progress.position);
    const batch: Batch = {
      changed,
      deleted: Arr.map(gone, ({ url }) => url),
      failed,
      hasExpiredToken: after.hasExpiredToken,
      state: stateOf(after),
    };
    return [isEmpty ? [] : [batch], after];
  });

/** Splits a page into works of at most `batchSize` members to fetch. */
const splitPage = (page: Page, members: Members, batchSize: number): ReadonlyArray<Work> => {
  const { deleted, failed, position } = page;
  const changed = Arr.filter(
    page.changed,
    ({ url, etag }) =>
      etag === "" ||
      !Option.exists(
        HashMap.get(members, WebDav.normalizeUrl(url)),
        (member) => member.etag === etag,
      ),
  );
  // At least one work, to carry what is gone and the position.
  const chunks = Arr.isReadonlyArrayNonEmpty(changed) ? Arr.chunksOf(changed, batchSize) : [[]];
  return Arr.map(chunks, (chunk, index) => ({
    changed: chunk,
    deleted: index === 0 ? deleted : [],
    failed: index === 0 ? failed : [],
    position: index === chunks.length - 1 ? position : Option.none(),
  }));
};

/** What to ask first, or `None` when the copy is up to date. */
const firstCursor = (
  state: SyncState,
  token: Option.Option<string>,
  ctag: Option.Option<string>,
): Option.Option<Cursor> => {
  const known = Option.fromUndefinedOr(state.syncToken);
  if (Option.isSome(token)) {
    return Option.contains(known, token.value)
      ? Option.none()
      : Option.some(
          Option.isNone(known) ? everything : { kind: "report", token: known, seen: Option.none() },
        );
  }
  return Option.isSome(ctag) && ctag.value === state.ctag
    ? Option.none()
    : Option.some({ kind: "etags", position: R.getSomes({ ctag }) });
};

/**
 * What changed in a collection since `state`, in batches. The stream is empty
 * when nothing did, and a batch may bring only a new `state`. It fetches a batch only when you ask for it, so store each
 * one, with its `state`, before you take the next.
 *
 * When the server no longer knows the sync token it reads the whole list, and
 * still reports only what differs from `state`.
 *
 * @example
 * ```ts
 * import * as DavSync from "@thomasfosterau/effect-ical/DavSync"
 * import * as Effect from "effect/Effect"
 * import * as Stream from "effect/Stream"
 *
 * const pull = (
 *   calendar: string,
 *   state: DavSync.SyncState,
 *   store: (batch: DavSync.Batch) => Effect.Effect<void>,
 * ) => DavSync.sync(calendar, state, { data: "calendar" }).pipe(Stream.runForEach(store))
 * ```
 *
 * @category sync
 */
export const sync = (
  href: string,
  state: SyncState,
  options: Options = {},
): Stream.Stream<Batch, SyncFailure, WebDav.WebDav> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const { batchSize = 50 } = options;
      const dav = yield* WebDav.WebDav;
      const { responses } = yield* dav.propfind(href, { prop: [DavXml.syncToken, DavXml.getCtag] });
      const collection = yield* Effect.fromOption(Arr.head(responses)).pipe(
        Effect.mapError(
          () => new DavSyncError({ message: "The server says nothing about it", url: href }),
        ),
      );
      const { url } = collection;
      const ctag = yield* read(collection, DavXml.getCtag);
      const start: Progress = {
        works: [],
        next: firstCursor(state, yield* read(collection, DavXml.syncToken), ctag),
        members: HashMap.fromIterable(
          Arr.map(
            R.toEntries(state.etags),
            ([member, etag]) => [WebDav.normalizeUrl(member), { url: member, etag }] as const,
          ),
        ),
        position: R.filter(
          { syncToken: state.syncToken, ctag: state.ctag },
          (value) => value !== undefined,
        ),
        hasFailed: false,
        hasExpiredToken: false,
      };
      return Stream.paginate(start, (progress) =>
        Arr.matchLeft(progress.works, {
          onNonEmpty: (work, works) =>
            Effect.map(
              applyWork(dav, url, progress, work, options),
              ([batches, after]) => [batches, Option.some({ ...after, works })] as const,
            ),
          onEmpty: () =>
            Option.match(progress.next, {
              onNone: () => Effect.succeed([[], Option.none<Progress>()] as const),
              onSome: (cursor) =>
                Effect.map(
                  listPage(dav, url, progress.members, cursor, R.getSomes({ ctag })),
                  (page) =>
                    [
                      [],
                      Option.some({
                        ...progress,
                        next: page.next,
                        hasExpiredToken: progress.hasExpiredToken || page.hasExpiredToken,
                        works: splitPage(page, progress.members, batchSize),
                      }),
                    ] as const,
                ),
            }),
        }),
      );
    }),
  );
