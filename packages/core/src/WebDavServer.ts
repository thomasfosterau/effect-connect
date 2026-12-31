/**
 * A WebDAV server (RFC 4918) over a {@link DavStore.DavStore}, as routes on
 * `effect/http`'s `HttpRouter`: class 1 always, class 2 when the store keeps
 * locks, and collection sync (RFC 6578) when it keeps a change log. Needs the
 * optional peer `@thomasfosterau/effect-xml`.
 *
 * @module WebDavServer
 * @since 0.14.0
 */
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import type * as Types from "effect/Types";
import * as Headers from "effect/http/Headers";
import * as HttpRouter from "effect/http/HttpRouter";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as DavStore from "./DavStore.ts";
import * as WebDav from "./WebDav.ts";

/**
 * The application refused a request: `Unauthenticated` answers `401` (with
 * {@link Options.challenge}), `Forbidden` answers `403`.
 *
 * @since 0.14.0
 */
export class DavAccessDenied extends Schema.TaggedError<
  DavAccessDenied,
  { readonly brand: unique symbol }
>()("DavAccessDenied", { reason: Schema.Literals(["Unauthenticated", "Forbidden"]) }) {}

/**
 * Whether a request only reads (`OPTIONS`, `GET`, `HEAD`, `PROPFIND`,
 * `REPORT`) or changes the store.
 *
 * @since 0.14.0
 */
export type Access = "read" | "write";

/**
 * What {@link Options.authorize} decides on: the request, the store path it
 * names, and whether it writes. A `COPY` or `MOVE` is asked about its
 * destination too, as a write.
 *
 * @since 0.14.0
 */
export interface AccessRequest {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly method: string;
  readonly path: string;
  readonly access: Access;
}

/**
 * How the server is mounted and guarded.
 *
 * - `mount`: the path the store's root is served at, without a trailing
 *   slash (`/dav`); the router's root by default.
 * - `authorize`: called before every request touches the store; fail with
 *   {@link DavAccessDenied} to refuse it. Everything is allowed without one.
 * - `challenge`: the `WWW-Authenticate` value a `401` carries.
 * - `lockTimeout`: the timeout a `LOCK` gets when it asks for none (ten
 *   minutes), and the longest it may have (one hour; `Infinite` gets this).
 * - `maxXmlBytes`: the largest XML request body read (1 MiB).
 *
 * @since 0.14.0
 */
export interface Options<R = never> {
  readonly mount?: `/${string}`;
  readonly authorize?: (request: AccessRequest) => Effect.Effect<void, DavAccessDenied, R>;
  readonly challenge?: string;
  readonly lockTimeout?: { readonly default?: Duration.Input; readonly max?: Duration.Input };
  readonly maxXmlBytes?: number;
}

class Refusal extends Schema.TaggedError<Refusal, { readonly brand: unique symbol }>()("Refusal", {
  status: Schema.Int,
  conditions: Schema.Array(Schema.Struct({ namespace: Schema.String, name: Schema.String })),
}) {}

const refuse = (status: number, ...conditions: ReadonlyArray<string>) =>
  Effect.fail(
    new Refusal({
      status,
      conditions: Array.map(conditions, (condition) => WebDav.propertyName(condition)),
    }),
  );

const statusOfStoreError = (error: DavStore.DavStoreError): Refusal =>
  new Refusal({
    status: Match.value(error.reason).pipe(
      Match.when("NotFound", () => 404),
      Match.when("Conflict", () => 409),
      Match.when("AlreadyExists", () => 405),
      Match.when("PreconditionFailed", () => 412),
      Match.when("NotACollection", () => 409),
      Match.when("IsACollection", () => 405),
      Match.when("InvalidPath", () => 400),
      Match.when("LockConflict", () => 423),
      Match.when("InvalidSyncToken", () => 403),
      Match.when("Unavailable", () => 503),
      Match.exhaustive,
    ),
    conditions:
      error.reason === "InvalidSyncToken"
        ? [WebDav.propertyName("valid-sync-token")]
        : error.reason === "LockConflict"
          ? [WebDav.propertyName("no-conflicting-lock")]
          : [],
  });

const readMethods = ["OPTIONS", "GET", "HEAD", "PROPFIND", "REPORT"];

const methodsFor = (store: DavStore.Store) => [
  "OPTIONS",
  "GET",
  "HEAD",
  "PUT",
  "DELETE",
  "MKCOL",
  "COPY",
  "MOVE",
  "PROPFIND",
  "PROPPATCH",
  ...(Option.isSome(store.locks) ? ["LOCK", "UNLOCK"] : []),
  ...(Option.isSome(store.changes) ? ["REPORT"] : []),
];

const header = (request: HttpServerRequest.HttpServerRequest, name: string) =>
  Headers.get(request.headers, name);

const encodeSegment = (segment: string) => encodeURIComponent(segment);

const decodeSegment = Option.liftThrowable((segment: string) => decodeURIComponent(segment));

const pathOfUrl = (mount: string, url: string): Option.Option<string> => {
  const pathname = String.split(url, "?")[0] ?? "";
  return pathname === mount || String.startsWith(`${mount}/`)(pathname)
    ? Option.flatMap(
        Option.all(
          Array.map(
            Array.filter(String.split(pathname.slice(mount.length), "/"), String.isNonEmpty),
            decodeSegment,
          ),
        ),
        (segments) =>
          Array.some(segments, (segment) => String.includes("/")(segment))
            ? Option.none()
            : DavStore.normalizePath(`/${Array.join(segments, "/")}`),
      )
    : Option.none();
};

const lockEntry = (scope: "exclusive" | "shared") =>
  WebDav.davElement("lockentry", [
    WebDav.davElement("lockscope", [WebDav.davElement(scope)]),
    WebDav.davElement("locktype", [WebDav.davElement("write")]),
  ]);

const textElement = (local: string, value: string) => WebDav.davElement(local, [Xml.text(value)]);

const sameName = (left: WebDav.PropertyName, right: WebDav.PropertyName) =>
  left.namespace === right.namespace && left.name === right.name;

const nameOf = (element: Xml.XmlElement): WebDav.PropertyName =>
  WebDav.propertyName(
    element.name.local,
    Option.getOrElse(element.name.namespace, () => ""),
  );

const emptyElement = (name: WebDav.PropertyName): Xml.XmlElement =>
  name.namespace === WebDav.namespace
    ? WebDav.davElement(name.name)
    : Xml.element(name.name, [Xml.attr("xmlns", name.namespace)]);

const whenNotFound = <A, A2, E2>(
  effect: Effect.Effect<A, DavStore.DavStoreError>,
  transform: () => Effect.Effect<A2, E2>,
): Effect.Effect<A | A2, DavStore.DavStoreError | E2> =>
  effect.pipe(Effect.catchIf((error) => error.reason === "NotFound", transform));

const httpDate = (date: DateTime.Utc) => DateTime.toDateUtc(date).toUTCString();

const bare = (etag: string) => String.replace(/^W\//, "")(String.trim(etag));

const matchesEtag = (value: string, etag: string) =>
  Array.some(Array.map(String.split(value, ","), String.trim), (candidate) =>
    candidate === "*" ? true : bare(candidate) === bare(etag),
  );

const parsed = <A>(effect: Effect.Effect<A, WebDav.DavProtocolError>) =>
  Effect.mapError(effect, () => new Refusal({ status: 400, conditions: [] }));

const lockCovers = (locks: DavStore.Locks, path: string, deep: boolean) =>
  Effect.zipWith(
    Effect.zipWith(
      locks.covering(path),
      Option.match(DavStore.parentOf(path), {
        onNone: () => Effect.succeed(Array.empty<DavStore.Lock>()),
        onSome: (parent) =>
          Effect.map(locks.covering(parent), (held) =>
            Array.filter(held, (lock) => lock.root === parent),
          ),
      }),
      (held, rooted) => Array.appendAll(held, rooted),
    ),
    deep ? locks.within(path) : Effect.succeed(Array.empty<DavStore.Lock>()),
    (held, below) =>
      Array.dedupeWith(
        Array.appendAll(held, below),
        (left: DavStore.Lock, right: DavStore.Lock) => left.token === right.token,
      ),
  );

const entryHeaders = (entry: DavStore.Entry) => ({
  ETag: entry.etag,
  "Last-Modified": httpDate(entry.modified),
});

const isProtected = (name: WebDav.PropertyName) => name.namespace === WebDav.namespace;

const notAllowed = (): Effect.Effect<HttpServerResponse.HttpServerResponse, Refusal> => refuse(405);

const xmlResponse = (status: number, body: string) =>
  HttpServerResponse.text(body, { status, contentType: "application/xml; charset=utf-8" });

/**
 * The request handler: answers every WebDAV method for `request` from
 * `store`. {@link layer} mounts it on an `HttpRouter`; use this directly to
 * serve it some other way.
 *
 * @since 0.14.0
 */
export const makeHandler =
  <R = never>(store: DavStore.Store, options: Options<R> = {}) =>
  (
    request: HttpServerRequest.HttpServerRequest,
  ): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> => {
    const mount = String.replace(/\/+$/, "")(options.mount ?? "");
    const maxXmlBytes = options.maxXmlBytes ?? 1024 * 1024;
    const defaultTimeout = Duration.fromInputUnsafe(
      options.lockTimeout?.default ?? Duration.minutes(10),
    );
    const maxTimeout = Duration.fromInputUnsafe(options.lockTimeout?.max ?? Duration.hours(1));
    const methods = methodsFor(store);

    const hrefOf = (path: string, collection: boolean) =>
      path === "/"
        ? `${mount}/`
        : `${mount}/${Array.join(Array.map(Array.filter(String.split(path, "/"), String.isNonEmpty), encodeSegment), "/")}${collection ? "/" : ""}`;

    const authorize = (path: string, access: Access) =>
      options.authorize === undefined
        ? Effect.void
        : options.authorize({ request, method: request.method, path, access });

    const readXml = Effect.fn("WebDavServer.readXml")(function* () {
      const declared = Option.flatMap(header(request, "content-length"), (value) =>
        Option.liftThrowable((text: string) => globalThis.Number.parseInt(text, 10))(value),
      );
      if (Option.exists(declared, (length) => length > maxXmlBytes)) return yield* refuse(413);
      const body = yield* Effect.mapError(
        request.text,
        () => new Refusal({ status: 400, conditions: [] }),
      );

      return body.length > maxXmlBytes ? yield* refuse(413) : body;
    });

    const submitted = Option.match(header(request, "if"), {
      onNone: () => Array.empty<string>(),
      onSome: WebDav.submittedLockTokens,
    });

    const requireUnlocked = (path: string, deep: boolean) =>
      Option.match(store.locks, {
        onNone: () => Effect.void,
        onSome: (locks) =>
          Effect.flatMap(lockCovers(locks, path, deep), (held) => {
            const exclusive = Array.filter(held, (lock) => lock.scope === "exclusive");
            const shared = Array.filter(held, (lock) => lock.scope === "shared");
            const allowed =
              Array.every(exclusive, (lock) => Array.contains(submitted, lock.token)) &&
              (Array.isReadonlyArrayEmpty(shared) ||
                Array.some(shared, (lock) => Array.contains(submitted, lock.token)));
            return allowed ? Effect.void : refuse(423, "lock-token-submitted");
          }),
      });

    const activeLock = (lock: DavStore.Lock, now: DateTime.Utc) =>
      WebDav.davElement("activelock", [
        WebDav.davElement("locktype", [WebDav.davElement("write")]),
        WebDav.davElement("lockscope", [WebDav.davElement(lock.scope)]),
        textElement("depth", lock.depth),
        ...Array.map(Array.fromOption(lock.owner), (owner) => textElement("owner", owner)),
        textElement(
          "timeout",
          `Second-${Math.max(0, Math.ceil(Duration.toSeconds(DateTime.distance(now, lock.expires))))}`,
        ),
        WebDav.davElement("locktoken", [textElement("href", lock.token)]),
        WebDav.davElement("lockroot", [textElement("href", hrefOf(lock.root, false))]),
      ]);

    const lockDiscovery = (path: string) =>
      Option.match(store.locks, {
        onNone: () => Effect.succeed(Option.none<Xml.XmlElement>()),
        onSome: (locks) =>
          Effect.zipWith(locks.covering(path), DateTime.now, (held, now) =>
            Option.some(
              WebDav.davElement(
                "lockdiscovery",
                Array.map(held, (lock) => activeLock(lock, now)),
              ),
            ),
          ),
      });

    const deadProperties = (path: string) =>
      Effect.flatMap(store.properties(path), (dead) =>
        Effect.map(
          Effect.forEach(
            dead,
            (property) =>
              Effect.option(Effect.map(Xml.parse(property.value), (document) => document.root)),
            { concurrency: 1 },
          ),
          Array.getSomes,
        ),
      );

    const liveProperties = (entry: DavStore.Entry, withSyncToken: boolean) =>
      Effect.zipWith(
        lockDiscovery(entry.path),
        withSyncToken && entry.collection
          ? Option.match(store.changes, {
              onNone: () => Effect.succeed(Option.none<Xml.XmlElement>()),
              onSome: (changes) =>
                Effect.map(changes.token(entry.path), (token) =>
                  Option.some(textElement("sync-token", token)),
                ),
            })
          : Effect.succeed(Option.none<Xml.XmlElement>()),
        (discovery, syncToken): ReadonlyArray<Xml.XmlElement> => [
          WebDav.davElement(
            "resourcetype",
            entry.collection ? [WebDav.davElement("collection")] : [],
          ),
          textElement("getetag", entry.etag),
          textElement("creationdate", DateTime.formatIso(entry.created)),
          textElement("getlastmodified", httpDate(entry.modified)),
          ...(entry.collection
            ? []
            : [
                textElement(
                  "getcontenttype",
                  Option.getOrElse(entry.contentType, () => "application/octet-stream"),
                ),
                textElement("getcontentlength", `${entry.contentLength}`),
              ]),
          ...(Option.isSome(store.locks)
            ? [WebDav.davElement("supportedlock", [lockEntry("exclusive"), lockEntry("shared")])]
            : []),
          ...Array.fromOption(discovery),
          ...Array.fromOption(syncToken),
        ],
      );

    const describe = (entry: DavStore.Entry, wanted: WebDav.PropfindRequest) =>
      Effect.gen(function* () {
        const named =
          wanted === "allprop" || wanted === "propname"
            ? Option.none<ReadonlyArray<WebDav.PropertyName>>()
            : Option.some(wanted);
        const live = yield* liveProperties(
          entry,
          Option.exists(named, (names) =>
            Array.some(names, (name) => sameName(name, WebDav.properties.syncToken)),
          ),
        );
        const all = Array.appendAll(live, yield* deadProperties(entry.path));

        const propstats: ReadonlyArray<WebDav.PropStat> = Option.match(named, {
          onNone: () => [
            {
              status: 200,
              properties:
                wanted === "propname"
                  ? Array.map(all, (xmlElement) => emptyElement(nameOf(xmlElement)))
                  : all,
            },
          ],
          onSome: (names) => {
            const found = Array.getSomes(
              Array.map(names, (name) =>
                Array.findFirst(all, (xmlElement) => sameName(nameOf(xmlElement), name)),
              ),
            );
            const missing = Array.filter(
              names,
              (name) => !Array.some(found, (xmlElement) => sameName(nameOf(xmlElement), name)),
            );
            return [
              ...(Array.isReadonlyArrayNonEmpty(found) ? [{ status: 200, properties: found }] : []),
              ...(Array.isReadonlyArrayNonEmpty(missing)
                ? [{ status: 404, properties: Array.map(missing, emptyElement) }]
                : []),
            ];
          },
        });
        return {
          href: hrefOf(entry.path, entry.collection),
          status: Option.none(),
          propstats,
          conditions: [],
          description: Option.none(),
        } satisfies WebDav.DavResponse;
      });

    const answerOptions = () =>
      Effect.succeed(
        HttpServerResponse.empty({
          status: 200,
          headers: {
            Allow: Array.join(methods, ", "),
            DAV: Option.isSome(store.locks) ? "1, 2, 3" : "1, 3",
            "MS-Author-Via": "DAV",
          },
        }),
      );

    const get = (path: string, head: boolean) =>
      Effect.gen(function* () {
        const entry = yield* store.stat(path);
        if (entry.collection) return yield* refuse(405);
        if (
          Option.exists(header(request, "if-none-match"), (value) => matchesEtag(value, entry.etag))
        )
          return HttpServerResponse.empty({ status: 304, headers: entryHeaders(entry) });
        const contentType = Option.getOrElse(entry.contentType, () => "application/octet-stream");
        if (head)
          return HttpServerResponse.empty({
            status: 200,
            headers: {
              ...entryHeaders(entry),
              "Content-Type": contentType,
              "Content-Length": `${entry.contentLength}`,
            },
          });
        const file = yield* store.read(path);

        return HttpServerResponse.stream(file.body, {
          status: 200,
          contentType,
          contentLength: file.entry.contentLength,
          headers: entryHeaders(file.entry),
        });
      });

    const ifMatchOf = (entry: Option.Option<DavStore.Entry>) =>
      Option.match(header(request, "if-match"), {
        onNone: () => Effect.succeed(Option.none<string>()),
        onSome: (value) =>
          Option.match(entry, {
            onNone: () => refuse(412),
            onSome: (current) =>
              matchesEtag(value, current.etag) ? Effect.succeedSome(current.etag) : refuse(412),
          }),
      });

    const put = (path: string) =>
      Effect.gen(function* () {
        yield* requireUnlocked(path, false);
        const existing = yield* whenNotFound(
          Effect.asSome(store.stat(path)),
          () => Effect.succeedNone,
        );
        const ifMatch = yield* ifMatchOf(existing);
        const createOnly = Option.exists(
          header(request, "if-none-match"),
          (value) => String.trim(value) === "*",
        );
        if (createOnly && Option.isSome(existing)) return yield* refuse(412);
        const contentType = header(request, "content-type");
        const writeOptions: Types.Mutable<DavStore.WriteOptions> = { createOnly };
        if (Option.isSome(contentType)) writeOptions.contentType = contentType.value;
        if (Option.isSome(ifMatch)) writeOptions.ifMatch = ifMatch.value;
        const written = yield* store.write(
          path,
          Stream.mapError(request.stream, () => new Refusal({ status: 400, conditions: [] })),
          writeOptions,
        );

        return HttpServerResponse.empty({
          status: written.created ? 201 : 204,
          headers: entryHeaders(written.entry),
        });
      });

    const remove = (path: string) =>
      Effect.gen(function* () {
        yield* requireUnlocked(path, true);
        const ifMatch = Option.isSome(header(request, "if-match"))
          ? yield* ifMatchOf(Option.some(yield* store.stat(path)))
          : Option.none<string>();
        yield* Option.match(ifMatch, {
          onNone: () => store.remove(path),
          onSome: (etag) => store.remove(path, { ifMatch: etag }),
        });

        return HttpServerResponse.empty({ status: 204 });
      });

    const mkcol = (path: string) =>
      Effect.gen(function* () {
        if (!String.isEmpty(String.trim(yield* readXml()))) return yield* refuse(415);
        yield* requireUnlocked(path, false);
        yield* store.makeCollection(path);

        return HttpServerResponse.empty({ status: 201 });
      });

    const destination = Effect.fn("WebDavServer.destination")(function* () {
      const value = yield* Option.match(header(request, "destination"), {
        onNone: () => refuse(400),
        onSome: Effect.succeed,
      });
      const url = yield* Option.match(
        Option.liftThrowable((text: string) => new URL(text, "http://localhost"))(value),
        { onNone: () => refuse(400), onSome: Effect.succeed },
      );
      const absolute = /^[a-z][a-z0-9+.-]*:/i.test(String.trim(value));
      const host = Option.orElse(header(request, "host"), () =>
        Option.map(
          Option.liftThrowable((text: string) => new URL(text))(request.originalUrl),
          (original) => original.host,
        ),
      );
      if (absolute && !Option.contains(host, url.host)) return yield* refuse(502);
      return yield* Option.match(pathOfUrl(mount, url.pathname), {
        onNone: () => refuse(502),
        onSome: Effect.succeed,
      });
    });

    const overwrite = !Option.exists(
      header(request, "overwrite"),
      (value) => String.toUpperCase(String.trim(value)) === "F",
    );

    const transfer = (path: string, move: boolean) =>
      Effect.gen(function* () {
        const target = yield* destination();
        yield* authorize(target, "write");
        if (target === path) return yield* refuse(403);
        const depth = Option.getOrElse(header(request, "depth"), () => "infinity");
        if (!move && depth !== "0" && depth !== "infinity") return yield* refuse(400);
        if (move) yield* requireUnlocked(path, true);
        yield* requireUnlocked(target, true);
        const written = move
          ? yield* store.move(path, target, { overwrite })
          : yield* store.copy(path, target, {
              overwrite,
              depth: depth === "0" ? "0" : "infinity",
            });

        return HttpServerResponse.empty({ status: written.created ? 201 : 204 });
      });

    const propfind = (path: string) =>
      Effect.gen(function* () {
        const depth = Option.getOrElse(header(request, "depth"), () => "infinity");
        if (depth !== "0" && depth !== "1") return yield* refuse(403, "propfind-finite-depth");
        const wanted = yield* parsed(WebDav.parsePropfind(yield* readXml()));
        const entry = yield* store.stat(path);
        const members = depth === "1" && entry.collection ? yield* store.list(path) : [];
        const responses = yield* Effect.forEach(
          [entry, ...members],
          (value) => describe(value, wanted),
          {
            concurrency: 1,
          },
        );

        return xmlResponse(207, WebDav.multistatusBody({ responses, syncToken: Option.none() }));
      });

    const proppatch = (path: string) =>
      Effect.gen(function* () {
        const changes = yield* parsed(WebDav.parsePropertyUpdate(yield* readXml()));
        yield* requireUnlocked(path, false);
        yield* store.stat(path);
        const names = Array.appendAll(Array.map(changes.set, nameOf), changes.remove);
        const response = (propstats: ReadonlyArray<WebDav.PropStat>): WebDav.DavResponse => ({
          href: hrefOf(path, false),
          status: Option.none(),
          propstats,
          conditions: [],
          description: Option.none(),
        });
        if (Array.some(names, isProtected)) {
          const refused = Array.filter(names, isProtected);
          const allowed = Array.filter(names, (name) => !isProtected(name));
          return xmlResponse(
            207,
            WebDav.multistatusBody({
              responses: [
                {
                  ...response([
                    { status: 403, properties: Array.map(refused, emptyElement) },
                    ...(Array.isReadonlyArrayNonEmpty(allowed)
                      ? [{ status: 424, properties: Array.map(allowed, emptyElement) }]
                      : []),
                  ]),
                  conditions: [WebDav.propertyName("cannot-modify-protected-property")],
                },
              ],
              syncToken: Option.none(),
            }),
          );
        }
        yield* store.updateProperties(path, {
          set: Array.map(changes.set, (element) => ({
            ...nameOf(element),
            value: Xml.C14n.exclusive(element),
          })),
          remove: changes.remove,
        });

        return xmlResponse(
          207,
          WebDav.multistatusBody({
            responses: [response([{ status: 200, properties: Array.map(names, emptyElement) }])],
            syncToken: Option.none(),
          }),
        );
      });

    const timeoutOf = Option.match(
      Option.flatMap(header(request, "timeout"), WebDav.parseTimeoutHeader),
      {
        onNone: () => defaultTimeout,
        onSome: (timeout) =>
          timeout === "infinite" ? maxTimeout : Duration.min(timeout, maxTimeout),
      },
    );

    const lockAnswer = (lock: DavStore.Lock, status: number) =>
      Effect.map(DateTime.now, (now) =>
        HttpServerResponse.text(
          WebDav.propBody([WebDav.davElement("lockdiscovery", [activeLock(lock, now)])]),
          {
            status,
            contentType: "application/xml; charset=utf-8",
            headers: { "Lock-Token": `<${lock.token}>` },
          },
        ),
      );

    const lock = (locks: DavStore.Locks, path: string) =>
      Effect.gen(function* () {
        const info = yield* parsed(WebDav.parseLockInfo(yield* readXml()));
        if (Option.isNone(info)) {
          const token = yield* Option.match(Array.head(submitted), {
            onNone: () => refuse(400),
            onSome: Effect.succeed,
          });
          const refreshed = yield* whenNotFound(locks.refresh(path, token, timeoutOf), () =>
            refuse(412, "lock-token-matches-request-uri"),
          );
          return yield* lockAnswer(refreshed, 200);
        }
        const depth = Option.getOrElse(header(request, "depth"), () => "infinity");
        if (depth !== "0" && depth !== "infinity") return yield* refuse(400);
        const existed = yield* Effect.isSuccess(store.stat(path));
        const lockRequest = { scope: info.value.scope, depth, timeout: timeoutOf } as const;
        const taken = yield* Option.match(Option.fromUndefinedOr(info.value.owner), {
          onNone: () => locks.lock(path, lockRequest),
          onSome: (owner) => locks.lock(path, { ...lockRequest, owner }),
        });
        return yield* lockAnswer(taken, existed ? 200 : 201);
      });

    const unlock = (locks: DavStore.Locks, path: string) =>
      Effect.gen(function* () {
        const token = yield* Option.match(
          Option.flatMap(header(request, "lock-token"), WebDav.parseLockTokenHeader),
          { onNone: () => refuse(400), onSome: Effect.succeed },
        );
        yield* whenNotFound(locks.unlock(path, token), () =>
          refuse(409, "lock-token-matches-request-uri"),
        );

        return HttpServerResponse.empty({ status: 204 });
      });

    const report = (changes: DavStore.Changes, path: string) =>
      Effect.gen(function* () {
        const sync = yield* Effect.mapError(
          WebDav.parseSyncCollection(yield* readXml()),
          () => new Refusal({ status: 403, conditions: [WebDav.propertyName("supported-report")] }),
        );
        const depth = sync.depth ?? "1";
        const page = yield* Option.match(Option.fromUndefinedOr(sync.limit), {
          onNone: () => changes.since(path, sync.token, { depth }),
          onSome: (limit) => changes.since(path, sync.token, { depth, limit }),
        });
        const wanted = Array.isReadonlyArrayNonEmpty(sync.properties)
          ? sync.properties
          : [WebDav.properties.etag];
        const changed = yield* Effect.forEach(page.changed, (entry) => describe(entry, wanted), {
          concurrency: 1,
        });

        const removed = Array.map(page.removed, (removedPath): WebDav.DavResponse => ({
          href: hrefOf(removedPath, false),
          status: Option.some(404),
          propstats: [],
          conditions: [],
          description: Option.none(),
        }));
        const truncated: ReadonlyArray<WebDav.DavResponse> = page.truncated
          ? [
              {
                href: hrefOf(path, true),
                status: Option.some(507),
                propstats: [],
                conditions: [WebDav.propertyName("number-of-matches-within-limits")],
                description: Option.none(),
              },
            ]
          : [];
        return xmlResponse(
          207,
          WebDav.multistatusBody({
            responses: [...changed, ...removed, ...truncated],
            syncToken: Option.some(page.token),
          }),
        );
      });

    const route = (path: string) =>
      Match.value(request.method).pipe(
        Match.when("OPTIONS", answerOptions),
        Match.when("GET", () => get(path, false)),
        Match.when("HEAD", () => get(path, true)),
        Match.when("PUT", () => put(path)),
        Match.when("DELETE", () => remove(path)),
        Match.when("MKCOL", () => mkcol(path)),
        Match.when("COPY", () => transfer(path, false)),
        Match.when("MOVE", () => transfer(path, true)),
        Match.when("PROPFIND", () => propfind(path)),
        Match.when("PROPPATCH", () => proppatch(path)),
        Match.when("LOCK", () =>
          Option.match(store.locks, { onNone: notAllowed, onSome: (locks) => lock(locks, path) }),
        ),
        Match.when("UNLOCK", () =>
          Option.match(store.locks, {
            onNone: notAllowed,
            onSome: (locks) => unlock(locks, path),
          }),
        ),
        Match.when("REPORT", () =>
          Option.match(store.changes, {
            onNone: () => refuse(403, "supported-report"),
            onSome: (changes) => report(changes, path),
          }),
        ),
        Match.orElse(notAllowed),
      );

    const answer = (refusal: Refusal) =>
      Array.isReadonlyArrayNonEmpty(refusal.conditions)
        ? xmlResponse(refusal.status, WebDav.errorBody(refusal.conditions))
        : HttpServerResponse.empty({
            status: refusal.status,
            headers: refusal.status === 405 ? { Allow: Array.join(methods, ", ") } : {},
          });

    const denied = (error: DavAccessDenied) =>
      error.reason === "Unauthenticated"
        ? HttpServerResponse.empty({
            status: 401,
            headers:
              options.challenge === undefined ? {} : { "WWW-Authenticate": options.challenge },
          })
        : HttpServerResponse.empty({ status: 403 });

    return Option.match(pathOfUrl(mount, request.url), {
      onNone: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      onSome: (path) =>
        authorize(path, Array.contains(readMethods, request.method) ? "read" : "write").pipe(
          Effect.andThen(() => route(path)),
          Effect.catchTags({
            DavStoreError: (error) => Effect.succeed(answer(statusOfStoreError(error))),
            Refusal: (refusal) => Effect.succeed(answer(refusal)),
            DavAccessDenied: (error) => Effect.succeed(denied(error)),
          }),
        ),
    });
  };

/**
 * Serves the {@link DavStore.DavStore} in the environment on the router, at
 * `options.mount` and everything under it, for every method.
 *
 * @since 0.14.0
 */
export const layer = <R = never>(
  options: Options<R> = {},
): Layer.Layer<never, never, HttpRouter.HttpRouter | DavStore.DavStore | R> =>
  HttpRouter.use((router) =>
    Effect.gen(function* () {
      const store = yield* DavStore.DavStore;
      const context = yield* Effect.context<R>();
      const handle = makeHandler(store, options);
      const serve = (
        request: HttpServerRequest.HttpServerRequest,
      ): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
        Effect.provideContext(handle(request), context);
      const mount = options.mount;
      if (mount === undefined || mount === "/") {
        yield* router.add("*", "*", serve);
      } else {
        yield* router.add("*", mount, serve);
        yield* router.add("*", `${mount}/*`, serve);
      }
    }),
  );
