/**
 * A WebDAV client over `effect/http`: list, read and write files on a WebDAV
 * server (Fastmail's file storage, Nextcloud, a CalDAV/CardDAV home), and
 * follow a collection's changes with sync tokens. Paths are relative to the
 * base URL, and the client never follows an href off its origin.
 *
 * @module WebDavClient
 * @since 0.14.0
 */
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as Base64 from "effect/encoding/Base64";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import { checkedBaseUrl, describeHttpError, discardBody, refuseRedirects } from "./Http.ts";
import { davMethod } from "./internal/davMethod.ts";
import * as WebDav from "./WebDav.ts";

/**
 * Why a WebDAV request failed.
 *
 * - `Unreachable`: the request never got an answer (network, TLS, a refused
 *   redirect).
 * - `NotFound` (404, 410), `Conflict` (409: a missing parent collection),
 *   `PreconditionFailed` (412: `If-Match` or `Overwrite: F` refused),
 *   `Locked` (423), `Unauthorized` (401, 403).
 * - `InvalidSyncToken`: the server no longer knows the token; sync again
 *   from none.
 * - `Rejected`: any other non-2xx answer.
 * - `Protocol`: a 2xx answer that is not the WebDAV the request expects, or
 *   an href on another origin.
 * - `InvalidPath`: the path has an empty, `.` or `..` segment.
 *
 * @since 0.14.0
 */
export type WebDavFailure =
  | "Unreachable"
  | "NotFound"
  | "Conflict"
  | "PreconditionFailed"
  | "Locked"
  | "Unauthorized"
  | "InvalidSyncToken"
  | "Rejected"
  | "Protocol"
  | "InvalidPath";

/**
 * A WebDAV request failed. `message` names the method and path, never the
 * credential or a response body.
 *
 * @since 0.14.0
 */
export class WebDavError extends Schema.TaggedError<
  WebDavError,
  { readonly brand: unique symbol }
>()("WebDavError", {
  reason: Schema.Literals([
    "Unreachable",
    "NotFound",
    "Conflict",
    "PreconditionFailed",
    "Locked",
    "Unauthorized",
    "InvalidSyncToken",
    "Rejected",
    "Protocol",
    "InvalidPath",
  ]),
  status: Schema.OptionFromOptionalKey(Schema.Int),
  message: Schema.String,
}) {}

/**
 * A resource in a listing: {@link WebDav.Resource} with `path`, its decoded
 * path relative to the base URL (a collection's ends in `/`).
 *
 * @since 0.14.0
 */
export interface Entry extends WebDav.Resource {
  readonly path: string;
}

/**
 * A file's content and what the server said about it.
 *
 * @since 0.14.0
 */
export interface File {
  readonly body: Uint8Array;
  readonly etag: Option.Option<string>;
  readonly contentType: Option.Option<string>;
}

/**
 * One page of a collection's changes: members added or changed since the
 * token, members removed, the token to ask from next, and whether the server
 * cut the page short (ask again with `token` for the rest).
 *
 * @since 0.14.0
 */
export interface SyncPage {
  readonly changed: ReadonlyArray<Entry>;
  readonly removed: ReadonlyArray<string>;
  readonly token: string;
  readonly truncated: boolean;
}

/**
 * How a write is guarded: `ifMatch` applies it only to that version, and
 * `createOnly` only when nothing is there yet.
 *
 * @since 0.14.0
 */
export interface WriteOptions {
  readonly ifMatch?: string;
  readonly createOnly?: boolean;
  readonly lockToken?: string;
}

/**
 * How {@link Client.mkcol} creates a collection: with an XML `body` (an
 * extended `MKCOL`'s `mkcol`, or a `MKCALENDAR`'s `mkcalendar`), and by
 * `method`.
 *
 * @since 0.14.0
 */
export interface MkcolOptions {
  readonly method?: "MKCOL" | "MKCALENDAR";
  readonly body?: string;
}

/**
 * The operations of a {@link WebDavClient}. Every path is relative to the
 * base URL; a collection's path ends in `/`.
 *
 * @since 0.14.0
 */
export interface Client {
  /** The members of a collection (`Depth: 1`), without the collection itself. */
  readonly list: (path: string) => Effect.Effect<ReadonlyArray<Entry>, WebDavError>;
  /** One resource's properties (`Depth: 0`). */
  readonly stat: (path: string) => Effect.Effect<Entry, WebDavError>;
  /** A `PROPFIND` for any properties, answered as parsed. */
  readonly propfind: (
    path: string,
    request: WebDav.PropfindRequest,
    depth: WebDav.Depth,
  ) => Effect.Effect<WebDav.Multistatus, WebDavError>;
  readonly get: (path: string) => Effect.Effect<File, WebDavError>;
  /** Writes a file, answering its new entity tag when the server gives one. */
  readonly put: (
    path: string,
    body: Uint8Array | string,
    options?: WriteOptions & { readonly contentType?: string },
  ) => Effect.Effect<Option.Option<string>, WebDavError>;
  readonly delete: (path: string, options?: WriteOptions) => Effect.Effect<void, WebDavError>;
  /**
   * Creates a collection; its parent must exist. `body` makes it an extended
   * `MKCOL` (RFC 5689), and `method` sends another method that creates one,
   * such as CalDAV's `MKCALENDAR`.
   */
  readonly mkcol: (path: string, options?: MkcolOptions) => Effect.Effect<void, WebDavError>;
  /**
   * A `REPORT` with an XML `body`, answering the response body as text: a
   * multistatus for most reports (read it with `WebDav.parseMultistatus`),
   * or another type, such as CalDAV's free-busy iCalendar.
   */
  readonly report: (
    path: string,
    body: string,
    depth: WebDav.Depth,
  ) => Effect.Effect<string, WebDavError>;
  /**
   * A server's href as a path relative to the base URL, decoded; none for one
   * on another origin or outside the base URL.
   */
  readonly resolve: (href: string) => Option.Option<string>;
  /** The absolute URL of a path, as a request body names a resource (a multiget's `href`). */
  readonly url: (path: string) => Effect.Effect<string, WebDavError>;
  readonly copy: (
    from: string,
    to: string,
    options?: { readonly overwrite?: boolean },
  ) => Effect.Effect<void, WebDavError>;
  readonly move: (
    from: string,
    to: string,
    options?: { readonly overwrite?: boolean },
  ) => Effect.Effect<void, WebDavError>;
  /** Takes a write lock, answering its token. */
  readonly lock: (
    path: string,
    request: WebDav.LockRequest & { readonly timeout?: Parameters<typeof WebDav.timeoutHeader>[0] },
  ) => Effect.Effect<string, WebDavError>;
  readonly unlock: (path: string, token: string) => Effect.Effect<void, WebDavError>;
  /** One page of a collection's changes since `token` (or all of it from none). */
  readonly sync: (
    path: string,
    token: Option.Option<string>,
    options?: { readonly limit?: number },
  ) => Effect.Effect<SyncPage, WebDavError>;
  /** Every page of a collection's changes since `token`, until one is not truncated. */
  readonly changes: (
    path: string,
    token: Option.Option<string>,
    options?: { readonly limit?: number },
  ) => Stream.Stream<SyncPage, WebDavError>;
}

/**
 * How a {@link WebDavClient} reaches its server. `baseUrl` is the root the
 * paths are relative to, checked like a provider's (https, or http on
 * loopback; a trailing slash is dropped). `authorization` produces the whole
 * `Authorization` value per request, so a token can be refreshed:
 * {@link basic} and {@link bearer} build the usual ones.
 *
 * @since 0.14.0
 */
export interface Options {
  readonly baseUrl: string;
  readonly authorization: Effect.Effect<Redacted.Redacted>;
}

/**
 * HTTP Basic credentials (an app password, for Fastmail).
 *
 * @since 0.14.0
 */
export const basic = (
  username: string,
  password: Redacted.Redacted,
): Effect.Effect<Redacted.Redacted> =>
  Effect.sync(() =>
    Redacted.make(`Basic ${Base64.encode(`${username}:${Redacted.value(password)}`)}`),
  );

/**
 * A bearer token from an effect run per request (an OAuth access token).
 *
 * @since 0.14.0
 */
export const bearer = (token: Effect.Effect<Redacted.Redacted>): Effect.Effect<Redacted.Redacted> =>
  Effect.map(token, (value) => Redacted.make(`Bearer ${Redacted.value(value)}`));

const segmentsOf = (path: string): Option.Option<ReadonlyArray<string>> => {
  const segments = Array.filter(String.split(path, "/"), String.isNonEmpty);
  return Array.some(segments, (segment) => segment === "." || segment === "..")
    ? Option.none()
    : Option.some(segments);
};

const failure = (
  reason: WebDavFailure,
  message: string,
  status: Option.Option<number> = Option.none(),
): WebDavError => new WebDavError({ reason, message, status });

/** The URL of `path` under `base`, each segment percent-encoded. */
const urlOf = (base: string, path: string): Effect.Effect<string, WebDavError> =>
  Effect.map(
    Effect.fromOption(segmentsOf(path), () =>
      failure("InvalidPath", `Invalid WebDAV path ${path}`),
    ),
    (segments) =>
      `${base}/${Array.join(Array.map(segments, encodeURIComponent), "/")}${
        String.endsWith("/")(path) && Array.isReadonlyArrayNonEmpty(segments) ? "/" : ""
      }`,
  );

/** A server's href as a decoded path under `base`, or none off it. */
const pathOf = (base: string, href: string): Option.Option<string> =>
  Option.flatMap(WebDav.resolveHref(`${base}/`, href), (url) => {
    const root = new URL(`${base}/`).pathname;
    const pathname = new URL(url).pathname;
    return String.startsWith(root)(pathname)
      ? Option.liftThrowable(decodeURIComponent)(pathname.slice(root.length))
      : Option.none();
  });

/** A path without its leading, trailing and repeated slashes, for comparing. */
const normalised = (path: string): string =>
  Array.join(Array.filter(String.split(path, "/"), String.isNonEmpty), "/");

const reasonOf = (status: number): WebDavFailure =>
  Match.value(status).pipe(
    Match.when(404, () => "NotFound" as const),
    Match.when(410, () => "NotFound" as const),
    Match.when(409, () => "Conflict" as const),
    Match.when(412, () => "PreconditionFailed" as const),
    Match.when(423, () => "Locked" as const),
    Match.when(401, () => "Unauthorized" as const),
    Match.when(403, () => "Unauthorized" as const),
    Match.orElse(() => "Rejected" as const),
  );

/** The precondition headers of a guarded write. */
const guards = (options: WriteOptions = {}): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.getSomes([
      Option.map(
        Option.fromNullishOr(options.ifMatch),
        (etag) => ["If-Match", WebDav.quoteEtag(etag)] as const,
      ),
      options.createOnly === true ? Option.some(["If-None-Match", "*"] as const) : Option.none(),
      Option.map(
        Option.fromNullishOr(options.lockToken),
        (token) => ["If", `(<${token}>)`] as const,
      ),
    ]),
  );

const readBody = (
  label: string,
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<string, WebDavError> =>
  Effect.mapError(response.text, () =>
    failure("Unreachable", `${label}: the body could not be read`),
  );

const multistatus = (
  label: string,
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<WebDav.Multistatus, WebDavError> =>
  Effect.flatMap(readBody(label, response), (body) =>
    Effect.mapError(WebDav.parseMultistatus(body), (error) =>
      failure("Protocol", `${label}: ${error.message}`),
    ),
  );

const isRemoved = (response: WebDav.DavResponse): boolean => Option.contains(response.status, 404);

const XML = "application/xml; charset=utf-8";

/** The properties a listing asks for: what {@link WebDav.resourceOf} reads. */
const listing = [
  WebDav.properties.resourceType,
  WebDav.properties.etag,
  WebDav.properties.contentType,
  WebDav.properties.contentLength,
  WebDav.properties.lastModified,
  WebDav.properties.displayName,
];

const make = (http: HttpClient.HttpClient, config: Options, base: string): Client => {
  const execute = (
    name: string,
    path: string,
    build: (request: HttpClientRequest.HttpClientRequest) => HttpClientRequest.HttpClientRequest,
  ): Effect.Effect<HttpClientResponse.HttpClientResponse, WebDavError> =>
    Effect.gen(function* () {
      const url = yield* urlOf(base, path);
      const authorization = yield* config.authorization;
      const label = `WebDAV ${name} ${path}`;
      const response = yield* http
        .execute(
          build(
            HttpClientRequest.make(davMethod(name))(url).pipe(
              HttpClientRequest.setHeader("Authorization", Redacted.value(authorization)),
            ),
          ),
        )
        .pipe(
          refuseRedirects,
          Effect.mapError((error: HttpClientError.HttpClientError) =>
            failure("Unreachable", `${label} was unreachable: ${describeHttpError(error)}`),
          ),
        );
      if (response.status >= 200 && response.status < 300) return response;
      const conditions = yield* response.text.pipe(
        Effect.flatMap(WebDav.parseErrorConditions),
        Effect.orElseSucceed(Array.empty<WebDav.PropertyName>),
      );
      return yield* failure(
        WebDav.hasCondition(conditions, "valid-sync-token")
          ? "InvalidSyncToken"
          : reasonOf(response.status),
        `${label} failed: ${response.status}`,
        Option.some(response.status),
      );
    });

  const entryOf = (
    label: string,
    response: WebDav.DavResponse,
  ): Effect.Effect<Entry, WebDavError> =>
    Effect.map(
      Effect.fromOption(pathOf(base, response.href), () =>
        failure("Protocol", `${label}: an href is outside the base URL`),
      ),
      (path) => ({ ...WebDav.resourceOf(response), path }),
    );

  const propfind: Client["propfind"] = (path, request, depth) =>
    Effect.flatMap(
      execute("PROPFIND", path, (httpClientRequest) =>
        httpClientRequest.pipe(
          HttpClientRequest.setHeaders(WebDav.depthHeader(depth)),
          HttpClientRequest.bodyText(WebDav.propfindBody(request), XML),
        ),
      ),
      (response) => multistatus(`WebDAV PROPFIND ${path}`, response),
    );

  const entries = (path: string, depth: WebDav.Depth) =>
    Effect.flatMap(propfind(path, listing, depth), (status) =>
      Effect.forEach(
        Array.filter(status.responses, (response) => Option.isNone(response.status)),
        (response) => entryOf(`WebDAV PROPFIND ${path}`, response),
        { concurrency: 1 },
      ),
    );

  const transfer =
    (name: "COPY" | "MOVE") =>
    (from: string, to: string, transferOptions?: { readonly overwrite?: boolean }) =>
      Effect.flatMap(urlOf(base, to), (destination) =>
        Effect.flatMap(
          execute(name, from, (httpClientRequest) =>
            HttpClientRequest.setHeaders(
              httpClientRequest,
              WebDav.destinationHeaders(destination, transferOptions?.overwrite ?? false),
            ),
          ),
          discardBody,
        ),
      );

  const sync: Client["sync"] = (path, token, syncOptions) =>
    Effect.gen(function* () {
      const label = `WebDAV REPORT ${path}`;
      const request =
        syncOptions?.limit === undefined
          ? { token, properties: listing }
          : { token, properties: listing, limit: syncOptions.limit };
      const response = yield* execute("REPORT", path, (httpClientRequest) =>
        httpClientRequest.pipe(
          HttpClientRequest.setHeaders(WebDav.depthHeader("0")),
          HttpClientRequest.bodyText(WebDav.syncCollectionBody(request), XML),
        ),
      );
      const status = yield* multistatus(label, response);
      const next = yield* Effect.fromOption(status.syncToken, () =>
        failure("Protocol", `${label}: the answer has no sync-token`),
      );
      const own = normalised(path);
      const isTruncation = (davResponse: WebDav.DavResponse) =>
        Option.contains(davResponse.status, 507) &&
        Option.exists(pathOf(base, davResponse.href), (text) => normalised(text) === own);
      const members = Array.filter(status.responses, (davResponse) => !isTruncation(davResponse));
      const changed = yield* Effect.forEach(
        Array.filter(members, (member) => !isRemoved(member)),
        (member) => entryOf(label, member),
        { concurrency: 1 },
      );
      const removed = yield* Effect.forEach(
        Array.filter(members, isRemoved),
        (member) => Effect.map(entryOf(label, member), (entry) => entry.path),
        { concurrency: 1 },
      );

      return {
        changed,
        removed,
        token: next,
        truncated: Array.some(status.responses, isTruncation),
      };
    });

  return {
    propfind,
    list: (path) =>
      Effect.map(entries(path, "1"), (all) =>
        Array.filter(all, (entry) => normalised(entry.path) !== normalised(path)),
      ),
    stat: (path) =>
      Effect.flatMap(entries(path, "0"), (all) =>
        Effect.fromOption(Array.head(all), () =>
          failure("Protocol", `WebDAV PROPFIND ${path}: the answer is empty`),
        ),
      ),
    get: (path) =>
      Effect.flatMap(
        execute("GET", path, (httpClientRequest) => httpClientRequest),
        (response) =>
          Effect.map(
            Effect.mapError(response.arrayBuffer, () =>
              failure("Unreachable", `WebDAV GET ${path}: the body could not be read`),
            ),
            (buffer) => ({
              body: new Uint8Array(buffer),
              etag: Option.fromNullishOr(response.headers.etag),
              contentType: Option.fromNullishOr(response.headers["content-type"]),
            }),
          ),
      ),
    put: (path, body, putOptions) =>
      Effect.flatMap(
        execute("PUT", path, (httpClientRequest) =>
          httpClientRequest.pipe(
            HttpClientRequest.setHeaders(guards(putOptions)),
            Predicate.isString(body)
              ? HttpClientRequest.bodyText(
                  body,
                  putOptions?.contentType ?? "text/plain; charset=utf-8",
                )
              : HttpClientRequest.bodyUint8Array(
                  body,
                  putOptions?.contentType ?? "application/octet-stream",
                ),
          ),
        ),
        (response) => Effect.as(discardBody(response), Option.fromNullishOr(response.headers.etag)),
      ),
    delete: (path, deleteOptions) =>
      Effect.flatMap(
        execute("DELETE", path, (httpClientRequest) =>
          HttpClientRequest.setHeaders(httpClientRequest, guards(deleteOptions)),
        ),
        discardBody,
      ),
    mkcol: (path, mkcolOptions) =>
      Effect.flatMap(
        execute(mkcolOptions?.method ?? "MKCOL", path, (httpClientRequest) =>
          mkcolOptions?.body === undefined
            ? httpClientRequest
            : HttpClientRequest.bodyText(httpClientRequest, mkcolOptions.body, XML),
        ),
        discardBody,
      ),
    report: (path, body, depth) =>
      Effect.flatMap(
        execute("REPORT", path, (httpClientRequest) =>
          httpClientRequest.pipe(
            HttpClientRequest.setHeaders(WebDav.depthHeader(depth)),
            HttpClientRequest.bodyText(body, XML),
          ),
        ),
        (response) => readBody(`WebDAV REPORT ${path}`, response),
      ),
    resolve: (href) => pathOf(base, href),
    url: (path) => urlOf(base, path),
    copy: transfer("COPY"),
    move: transfer("MOVE"),
    lock: (path, request) =>
      Effect.gen(function* () {
        const response = yield* execute("LOCK", path, (httpClientRequest) =>
          httpClientRequest.pipe(
            HttpClientRequest.setHeaders({
              ...WebDav.depthHeader("0"),
              ...WebDav.timeoutHeader(request.timeout ?? "infinite"),
            }),
            HttpClientRequest.bodyText(WebDav.lockInfoBody(request), XML),
          ),
        );
        const fromHeader = Option.flatMap(
          Option.fromNullishOr(response.headers["lock-token"]),
          WebDav.parseLockTokenHeader,
        );
        const body = yield* readBody(`WebDAV LOCK ${path}`, response);
        const fromBody = yield* WebDav.parseLockDiscovery(body).pipe(
          Effect.map(Array.head),
          Effect.orElseSucceed(Option.none<string>),
        );
        return yield* Effect.fromOption(
          Option.orElse(fromHeader, () => fromBody),
          () => failure("Protocol", `WebDAV LOCK ${path}: the answer has no lock token`),
        );
      }),
    unlock: (path, token) =>
      Effect.flatMap(
        execute("UNLOCK", path, (httpClientRequest) =>
          HttpClientRequest.setHeader(httpClientRequest, "Lock-Token", `<${token}>`),
        ),
        discardBody,
      ),
    sync,
    changes: (path, token, syncOptions) =>
      Stream.paginate(token, (from) =>
        Effect.map(
          sync(path, from, syncOptions),
          (page) =>
            [
              [page],
              page.truncated ? Option.some(Option.some(page.token)) : Option.none(),
            ] as const,
        ),
      ),
  };
};

/** A collection's URL as a base URL: WebDAV writes collections with a trailing slash, which `checkedBaseUrl` refuses. */
const collectionUrl = (url: string) => url.replace(/\/+$/, "");

/**
 * A WebDAV client, provided by {@link WebDavClient.layer} over the
 * `HttpClient` in context.
 *
 * @since 0.14.0
 */
export class WebDavClient extends Context.Service<WebDavClient, Client>()(
  "@thomasfosterau/effect-connect/WebDavClient",
) {
  /**
   * A client for one server. The base URL is checked when the layer is
   * built, and an unsafe one is a defect.
   */
  static readonly layer = (
    options: Options,
  ): Layer.Layer<WebDavClient, never, HttpClient.HttpClient> =>
    Layer.effect(
      WebDavClient,
      Effect.gen(function* () {
        const base = yield* checkedBaseUrl(collectionUrl(options.baseUrl));
        const http = yield* HttpClient.HttpClient;

        return make(http, options, base);
      }),
    );
}

/**
 * A client value over an `HttpClient`, for code that holds several servers.
 *
 * @since 0.14.0
 */
export const makeClient = (options: Options): Effect.Effect<Client, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const base = yield* checkedBaseUrl(collectionUrl(options.baseUrl));
    const http = yield* HttpClient.HttpClient;

    return make(http, options, base);
  });
