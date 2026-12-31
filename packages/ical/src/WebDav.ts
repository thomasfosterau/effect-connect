/**
 * A WebDAV client (RFC 4918, and `REPORT` from RFC 3253) as an Effect service.
 * It sends its requests with the `HttpClient` of `effect/http`, so
 * authentication, retries, timeouts and tracing are that client's middleware.
 *
 * This module needs `@thomasfosterau/effect-xml`, an optional peer dependency.
 * Import it from `@thomasfosterau/effect-ical/WebDav`; the package root does
 * not export it.
 *
 * @module
 * @since 0.16.0
 */

import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import type { HttpClientError } from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import type { HttpMethod } from "effect/http/HttpMethod";
import * as Url from "effect/http/Url";
import * as UrlParams from "effect/http/UrlParams";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import type * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as DavXml from "./DavXml.ts";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** What every refusal says. */
const refusal = {
  message: Schema.String,
  method: Schema.String,
  url: Schema.String,
  status: Schema.Int,
  /**
   * The conditions the body's `DAV:error` names, as `{namespace}local`. Use
   * {@link hasCondition} to look for one.
   */
  conditions: Schema.Array(Schema.String),
  /** The body as text, whatever it holds. */
  body: Schema.String,
};

/**
 * There is no resource at that URL (404).
 *
 * @since 0.16.0
 */
export class DavNotFound extends Schema.TaggedError<
  DavNotFound,
  { readonly brand: unique symbol }
>()("DavNotFound", refusal) {}

/**
 * A condition of the request does not hold (412): the resource has changed
 * since `ifMatch` was read, or it exists although the request said
 * `ifNoneMatch: "*"` or `overwrite: false`. Read it again before you retry.
 *
 * @since 0.16.0
 */
export class DavPreconditionFailed extends Schema.TaggedError<
  DavPreconditionFailed,
  { readonly brand: unique symbol }
>()("DavPreconditionFailed", refusal) {}

/**
 * The server refuses the request (403). `conditions` may say why, such as
 * `{DAV:}valid-sync-token`.
 *
 * @since 0.16.0
 */
export class DavForbidden extends Schema.TaggedError<
  DavForbidden,
  { readonly brand: unique symbol }
>()("DavForbidden", refusal) {}

/**
 * The request conflicts with the state of the server (409), such as a `PUT`
 * into a collection that does not exist.
 *
 * @since 0.16.0
 */
export class DavConflict extends Schema.TaggedError<
  DavConflict,
  { readonly brand: unique symbol }
>()("DavConflict", refusal) {}

/**
 * Someone else has a lock on the resource (423), or this request does not say
 * that it has the lock.
 *
 * @since 0.16.0
 */
export class DavLocked extends Schema.TaggedError<DavLocked, { readonly brand: unique symbol }>()(
  "DavLocked",
  refusal,
) {}

/**
 * The server has no room for the resource (507).
 *
 * @since 0.16.0
 */
export class DavInsufficientStorage extends Schema.TaggedError<
  DavInsufficientStorage,
  { readonly brand: unique symbol }
>()("DavInsufficientStorage", refusal) {}

/**
 * The server answered with any other status that the request does not expect:
 * 401, 500, or a success that is not the one the method has.
 *
 * @since 0.16.0
 */
export class DavUnexpectedStatus extends Schema.TaggedError<
  DavUnexpectedStatus,
  { readonly brand: unique symbol }
>()("DavUnexpectedStatus", refusal) {}

/**
 * A `DELETE`, `COPY` or `MOVE` of a collection failed for some of its members
 * (207), and was done for the others. `failures` says for which.
 *
 * @since 0.16.0
 */
export class DavPartialFailure extends Schema.TaggedError<
  DavPartialFailure,
  { readonly brand: unique symbol }
>()("DavPartialFailure", {
  message: Schema.String,
  method: Schema.String,
  url: Schema.String,
  failures: Schema.Array(Schema.Struct({ url: Schema.String, status: Schema.Int })),
}) {}

/**
 * The server answered with a body that is not the XML it should be.
 *
 * @since 0.16.0
 */
export class DavMalformedResponse extends Schema.TaggedError<
  DavMalformedResponse,
  { readonly brand: unique symbol }
>()("DavMalformedResponse", {
  message: Schema.String,
  method: Schema.String,
  url: Schema.String,
  body: Schema.String,
}) {}

/**
 * A response whose status is a refusal.
 *
 * @since 0.16.0
 */
export type DavRefusal =
  | DavNotFound
  | DavPreconditionFailed
  | DavForbidden
  | DavConflict
  | DavLocked
  | DavInsufficientStorage
  | DavUnexpectedStatus;

/**
 * Any failure of a request: a refusal, or an `HttpClientError` when there was
 * no response.
 *
 * @since 0.16.0
 */
export type DavError = DavRefusal | HttpClientError;

/**
 * Whether a refusal names a condition:
 * `hasCondition(error, DavXml.dav("valid-sync-token"))`.
 *
 * @since 0.16.0
 */
export const hasCondition = (
  error: Pick<DavRefusal, "conditions">,
  name: ReturnType<Xml.Ns.Namespace>,
): boolean => Array.contains(error.conditions, name.clark);

const refusals = {
  403: DavForbidden,
  404: DavNotFound,
  409: DavConflict,
  412: DavPreconditionFailed,
  423: DavLocked,
  507: DavInsufficientStorage,
};

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

/** A path segment with one spelling for each character. */
const canonicalSegment = (segment: string): string =>
  Result.getOrElse(
    Result.try(() => encodeURIComponent(decodeURIComponent(segment))),
    // Not valid percent-encoding, so it has no other spelling.
    () => segment,
  );

/**
 * An absolute URL with one spelling for each character, for use as a key: two
 * URLs that {@link isSameUrl} takes to be the same have the same one. Send
 * requests to the URL as the server wrote it.
 *
 * @since 0.16.0
 */
export const normalizeUrl = (url: string): string =>
  Result.match(Url.fromString(url), {
    onFailure: () => url,
    onSuccess: ({ origin, pathname, search }) =>
      `${origin}${Array.join(Array.map(String.split(pathname, "/"), canonicalSegment), "/")}${search}`,
  });

/**
 * Whether two absolute URLs name the same resource, however each is
 * percent-encoded: `/caf%C3%A9` is `/caf%c3%a9` and `/café`, and `/a%40b` is
 * `/a@b`. An encoded `/` (`%2F`) stays distinct from a `/`, and `/a` from `/a/`.
 *
 * @since 0.16.0
 */
export const isSameUrl = (self: string, that: string): boolean =>
  normalizeUrl(self) === normalizeUrl(that);

/**
 * An `href` in full, resolved against the URL of the resource it came with. One
 * that is not a URL stays as it is, so that a request to it fails.
 *
 * @since 0.16.0
 */
export const resolveUrl = (href: string, base: string): string =>
  Result.match(Url.fromString(href, base), {
    onFailure: () => href,
    onSuccess: (url) => url.href,
  });

// ---------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------

/**
 * How far a request reaches: the resource, also its members, or everything
 * below it.
 *
 * @since 0.16.0
 */
export type Depth = 0 | 1 | "infinity";

/**
 * What a multistatus says about one resource, with its `href` resolved.
 *
 * @since 0.16.0
 */
export interface Resource extends DavXml.Response {
  /**
   * The `href` in full, for further requests. Compare it with
   * {@link isSameUrl}, because servers differ in what they percent-encode.
   */
  readonly url: string;
}

/**
 * A `207 Multi-Status` response. A property or a resource in it may have a
 * status of its own that is a failure; {@link DavXml.readProperty} reads only
 * those that succeeded.
 *
 * @since 0.16.0
 */
export interface Resources extends Omit<DavXml.Multistatus, "responses"> {
  readonly responses: ReadonlyArray<Resource>;
}

/**
 * A resource's content.
 *
 * @since 0.16.0
 */
export interface Content {
  readonly text: string;
  /** For a later `ifMatch`. */
  readonly etag?: string;
  readonly contentType?: string;
}

/**
 * What a server supports for a resource.
 *
 * @since 0.16.0
 */
export interface Capabilities {
  /** The compliance classes of the `DAV` header: `1`, `calendar-access`, … */
  readonly compliance: ReadonlyArray<string>;
  /** The methods of the `Allow` header. */
  readonly allow: ReadonlyArray<string>;
}

/**
 * The methods that WebDAV and its extensions add to HTTP.
 *
 * @since 0.16.0
 */
export type DavMethod =
  | "ACL"
  | "COPY"
  | "LOCK"
  | "MKCALENDAR"
  | "MKCOL"
  | "MOVE"
  | "PROPFIND"
  | "PROPPATCH"
  | "REPORT"
  | "UNLOCK";

/**
 * The operations of {@link WebDav}. Each `href` is a path or a URL, resolved
 * against the client's `baseUrl`. One that names another server is sent there,
 * with whatever credentials the `HttpClient` adds.
 *
 * @since 0.16.0
 */
export interface Service {
  /**
   * Read properties of a resource and, with a `depth`, of those below it. The
   * default `depth` is 0. Many servers refuse `"infinity"`.
   */
  readonly propfind: (
    href: string,
    request: Parameters<typeof DavXml.propfind>[0],
    options?: { readonly depth?: Depth },
  ) => Effect.Effect<Resources, DavError | DavMalformedResponse | DavXml.DavXmlError>;
  /**
   * Set some properties (made with `DavXml.propertyValue`) and remove others.
   * The server does all of it or none; the result has the status of each.
   */
  readonly proppatch: (
    href: string,
    set: ReadonlyArray<Xml.XmlElement>,
    remove?: Parameters<typeof DavXml.propertyUpdate>[1],
  ) => Effect.Effect<Resources, DavError | DavMalformedResponse | DavXml.DavXmlError>;
  /**
   * Run a report: `report("/cal/", DavXml.syncCollection({ prop }))`. For one
   * whose response is not a multistatus, such as `free-busy-query`, use
   * `execute`. The default `depth` is 0.
   */
  readonly report: <E>(
    href: string,
    body: Effect.Effect<string, E>,
    options?: { readonly depth?: Depth },
  ) => Effect.Effect<Resources, DavError | DavMalformedResponse | E>;
  /** Make a collection, with these properties if there are any (RFC 5689). */
  readonly mkcol: (
    href: string,
    set?: ReadonlyArray<Xml.XmlElement>,
  ) => Effect.Effect<void, DavError | DavXml.DavXmlError>;
  readonly get: (href: string) => Effect.Effect<Content, DavError>;
  /**
   * Write a resource. `ifMatch` replaces it only if it still has that ETag,
   * and `ifNoneMatch: "*"` only creates it.
   *
   * The result is its new ETag. It is `None` when the server does not say,
   * which means that it may have stored something else than `body`: read the
   * resource again to get both.
   */
  readonly put: (
    href: string,
    body: string,
    options: {
      readonly contentType: string;
      readonly ifMatch?: string;
      readonly ifNoneMatch?: "*";
    },
  ) => Effect.Effect<Option.Option<string>, DavError>;
  /** Delete a resource and, if it is a collection, everything below it. */
  readonly delete: (
    href: string,
    options?: { readonly ifMatch?: string },
  ) => Effect.Effect<void, DavError | DavPartialFailure | DavMalformedResponse>;
  /** Copy a resource. It replaces one at `destination` unless `overwrite` is `false`. */
  readonly copy: (
    href: string,
    destination: string,
    options?: { readonly overwrite?: boolean; readonly depth?: 0 | "infinity" },
  ) => Effect.Effect<void, DavError | DavPartialFailure | DavMalformedResponse>;
  /** Move a resource. It replaces one at `destination` unless `overwrite` is `false`. */
  readonly move: (
    href: string,
    destination: string,
    options?: { readonly overwrite?: boolean },
  ) => Effect.Effect<void, DavError | DavPartialFailure | DavMalformedResponse>;
  readonly options: (href: string) => Effect.Effect<Capabilities, DavError>;
  /**
   * Send any request, such as a `MKCALENDAR`, and get its response. It fails
   * as the other operations do when the status is not a 2xx.
   */
  readonly execute: (
    method: DavMethod | HttpMethod,
    href: string,
    options?: {
      readonly headers?: Headers.Input;
      readonly body?: string;
      /** The default is XML. */
      readonly contentType?: string;
    },
  ) => Effect.Effect<HttpClientResponse, DavError>;
}

/**
 * A lock that the program has, for {@link HeldLocks}.
 *
 * @since 0.16.0
 */
export interface HeldLock {
  /** The URL of the locked resource, in full. */
  readonly url: string;
  readonly token: string;
}

/**
 * The locks that requests say they have. `DavLock.withLock` sets it. Every
 * request that can change something on the same server names them in its `If`
 * header, and fails with {@link DavPreconditionFailed} when they have ended.
 *
 * @since 0.16.0
 */
export const HeldLocks: Context.Reference<ReadonlyArray<HeldLock>> =
  /*#__PURE__*/ Context.Reference("@thomasfosterau/effect-ical/WebDav/HeldLocks", {
    defaultValue: (): ReadonlyArray<HeldLock> => [],
  });

/** The methods that a lock has no say in, or that name it in another way. */
const lockFree: ReadonlyArray<string> = [
  "GET",
  "HEAD",
  "LOCK",
  "OPTIONS",
  "PROPFIND",
  "REPORT",
  "UNLOCK",
];

const originOf = (url: string): Option.Option<string> =>
  Option.map(Result.getSuccess(Url.fromString(url)), ({ origin }) => origin);

/**
 * The `If` header (RFC 4918 §10.4). Each token names the resource it locks, so
 * it counts also for a request on another one, such as a `MOVE` into a locked
 * collection.
 */
const ifHeader = (method: string, url: string, locks: ReadonlyArray<HeldLock>): Headers.Input => {
  const known = Array.contains(lockFree, method)
    ? []
    : Array.filter(locks, (lock) =>
        Option.exists(originOf(url), (origin) => Option.contains(originOf(lock.url), origin)),
      );
  return Array.isReadonlyArrayNonEmpty(known)
    ? {
        if: Array.join(
          Array.map(known, (lock) => `<${lock.url}> (<${lock.token}>)`),
          " ",
        ),
      }
    : {};
};

// `HttpClientRequest.make` takes only the methods of HTTP itself.
const request = (
  method: DavMethod | HttpMethod,
  url: string,
): HttpClientRequest.HttpClientRequest =>
  HttpClientRequest.makeWith(
    method,
    url,
    UrlParams.empty,
    Option.none(),
    Headers.empty,
    HttpBody.empty,
  );

const isSuccess = ({ status }: HttpClientResponse): boolean => status >= 200 && status < 300;

/** Where a response came from, after any redirect. */
const urlOf = (response: HttpClientResponse): string =>
  String.isNonEmpty(response.url) ? response.url : response.request.url;

const xmlType = "application/xml; charset=utf-8";

/** The refusal a response is. A body that cannot be read, or is no `DAV:error`, names no conditions. */
const refuse = (response: HttpClientResponse): Effect.Effect<never, DavRefusal> =>
  Effect.gen(function* () {
    const { status } = response;
    const { method } = response.request;
    const url = urlOf(response);
    const body = yield* Effect.orElseSucceed(response.text, () => "");
    const error = yield* Effect.orElseSucceed(DavXml.parseError(body), () => []);
    const conditions = Array.map(error, ({ name }) => name.clark);
    const Refusal = Option.getOrElse(
      Record.get<string, (typeof refusals)[keyof typeof refusals] | typeof DavUnexpectedStatus>(
        refusals,
        `${status}`,
      ),
      () => DavUnexpectedStatus,
    );
    return yield* new Refusal({
      message: `${method} ${url} failed with status ${status}${
        Array.isArrayNonEmpty(conditions) ? `: ${Array.join(conditions, ", ")}` : ""
      }`,
      method,
      url,
      status,
      conditions,
      body,
    });
  });

const readResources = (
  response: HttpClientResponse,
): Effect.Effect<Resources, HttpClientError | DavMalformedResponse> =>
  Effect.gen(function* () {
    const url = urlOf(response);
    const body = yield* response.text;
    const multistatus = yield* Effect.mapError(
      DavXml.parseMultistatus(body),
      ({ message }) =>
        new DavMalformedResponse({ message, method: response.request.method, url, body }),
    );

    return {
      ...multistatus,
      responses: Array.map(multistatus.responses, (resource) => ({
        ...resource,
        url: resolveUrl(resource.href, url),
      })),
    };
  });

const multistatusOf = (
  response: HttpClientResponse,
): Effect.Effect<Resources, DavError | DavMalformedResponse> =>
  response.status === 207 ? readResources(response) : refuse(response);

/** Fails when a request on a whole collection failed for some of its members. */
const checkMembers = (
  response: HttpClientResponse,
): Effect.Effect<void, HttpClientError | DavPartialFailure | DavMalformedResponse> =>
  response.status === 207
    ? Effect.flatMap(readResources(response), ({ responses }) => {
        const failures = Array.filterMap(responses, ({ url, status = 200 }) =>
          status >= 300 ? Result.succeed({ url, status }) : Result.failVoid,
        );
        const { method } = response.request;
        const url = urlOf(response);
        return Array.isArrayNonEmpty(failures)
          ? new DavPartialFailure({
              message: `${method} ${url} failed for ${failures.length} of its members`,
              method,
              url,
              failures,
            })
          : Effect.void;
      })
    : Effect.void;

/** The items of a comma-separated header, or none. */
const listHeader = (response: HttpClientResponse, name: string): ReadonlyArray<string> =>
  Option.match(Headers.get(response.headers, name), {
    onNone: () => [],
    onSome: (value) =>
      Array.filter(Array.map(String.split(value, ","), String.trim), String.isNonEmpty),
  });

const optionalHeaders = (values: {
  readonly [name: string]: Option.Option<string>;
}): Headers.Input => Record.getSomes(values);

const overwriteHeader = (overwrite = true): string => (overwrite ? "T" : "F");

/**
 * Make a client that sends its requests with the `HttpClient` in the context.
 *
 * @since 0.16.0
 */
export const make = ({
  baseUrl,
}: {
  /** What each `href` is resolved against. */
  readonly baseUrl: string;
}): Effect.Effect<Service, never, HttpClient.HttpClient> =>
  Effect.map(HttpClient.HttpClient, (httpClient): Service => {
    // `fetch` follows redirects itself; this is for a client that does not.
    const client = HttpClient.followRedirects(httpClient);

    const execute: Service["execute"] = (
      method,
      href,
      { headers = {}, body, contentType = xmlType } = {},
    ) =>
      Effect.flatMap(HeldLocks, (locks) => {
        const url = resolveUrl(href, baseUrl);
        const plain = HttpClientRequest.setHeaders(request(method, url), {
          ...Headers.fromInput(ifHeader(method, url, locks)),
          ...Headers.fromInput(headers),
        });
        return Effect.filterOrElse(
          client.execute(
            // Not `bodyText`: its bytes can be sent only once, so Node's `fetch`
            // fails when it follows a redirect.
            body === undefined
              ? plain
              : HttpClientRequest.setBody(plain, HttpBody.raw(body, { contentType })),
          ),
          isSuccess,
          refuse,
        );
      });

    const multistatus = <E>(
      method: DavMethod,
      href: string,
      body: Effect.Effect<string, E>,
      headers: Headers.Input,
    ): Effect.Effect<Resources, DavError | DavMalformedResponse | E> =>
      Effect.flatMap(body, (xml) =>
        Effect.flatMap(execute(method, href, { headers, body: xml }), multistatusOf),
      );

    const transfer =
      (method: "COPY" | "MOVE") =>
      (
        href: string,
        destination: string,
        {
          overwrite,
          depth = "infinity",
        }: { readonly overwrite?: boolean; readonly depth?: Depth } = {},
      ) =>
        Effect.flatMap(
          execute(method, href, {
            headers: {
              destination: resolveUrl(destination, baseUrl),
              overwrite: overwriteHeader(overwrite),
              depth: `${depth}`,
            },
          }),
          checkMembers,
        );

    return {
      execute,
      propfind: (href, properties, { depth = 0 } = {}) =>
        multistatus("PROPFIND", href, DavXml.propfind(properties), { depth: `${depth}` }),
      proppatch: (href, set, remove) =>
        multistatus("PROPPATCH", href, DavXml.propertyUpdate(set, remove), {}),
      report: (href, body, { depth = 0 } = {}) =>
        multistatus("REPORT", href, body, { depth: `${depth}` }),
      mkcol: (href, set = []) =>
        Effect.asVoid(
          Array.isReadonlyArrayNonEmpty(set)
            ? Effect.flatMap(DavXml.mkcol(set), (body) => execute("MKCOL", href, { body }))
            : execute("MKCOL", href),
        ),
      get: (href) =>
        Effect.flatMap(execute("GET", href), (response) =>
          Effect.map(response.text, (text) => ({
            text,
            ...Record.getSomes({
              etag: Headers.get(response.headers, "etag"),
              contentType: Headers.get(response.headers, "content-type"),
            }),
          })),
        ),
      put: (href, body, { contentType, ifMatch, ifNoneMatch }) =>
        Effect.map(
          execute("PUT", href, {
            body,
            contentType,
            headers: optionalHeaders({
              "if-match": Option.fromUndefinedOr(ifMatch),
              "if-none-match": Option.fromUndefinedOr(ifNoneMatch),
            }),
          }),
          (response) => Headers.get(response.headers, "etag"),
        ),
      delete: (href, { ifMatch } = {}) =>
        Effect.flatMap(
          execute("DELETE", href, {
            headers: optionalHeaders({ "if-match": Option.fromUndefinedOr(ifMatch) }),
          }),
          checkMembers,
        ),
      copy: transfer("COPY"),
      move: transfer("MOVE"),
      options: (href) =>
        Effect.map(execute("OPTIONS", href), (response) => ({
          compliance: listHeader(response, "dav"),
          allow: listHeader(response, "allow"),
        })),
    };
  });

/**
 * A WebDAV client, as a service.
 *
 * @example
 * ```ts
 * import * as DavXml from "@thomasfosterau/effect-ical/DavXml"
 * import * as WebDav from "@thomasfosterau/effect-ical/WebDav"
 * import * as Effect from "effect/Effect"
 *
 * const etags = Effect.gen(function* () {
 *   const dav = yield* WebDav.WebDav
 *   const { responses } = yield* dav.propfind(
 *     "/calendars/work/",
 *     { prop: [DavXml.getEtag] },
 *     { depth: 1 },
 *   )
 *   return responses.map((resource) => [resource.url, DavXml.readProperty(resource, DavXml.getEtag)])
 * })
 * ```
 *
 * @since 0.16.0
 */
export class WebDav extends Context.Service<WebDav, Service>()(
  "@thomasfosterau/effect-ical/WebDav",
) {}

/**
 * Provides {@link WebDav} with {@link make}.
 *
 * @example
 * ```ts
 * import * as WebDav from "@thomasfosterau/effect-ical/WebDav"
 * import * as Effect from "effect/Effect"
 * import * as FetchHttpClient from "effect/http/FetchHttpClient"
 * import * as HttpClient from "effect/http/HttpClient"
 * import * as HttpClientRequest from "effect/http/HttpClientRequest"
 * import * as Layer from "effect/Layer"
 *
 * const signedIn = Layer.effect(
 *   HttpClient.HttpClient,
 *   Effect.map(
 *     HttpClient.HttpClient,
 *     HttpClient.mapRequest(HttpClientRequest.basicAuth("user", "password")),
 *   ),
 * )
 *
 * const layer = WebDav.layer({ baseUrl: "https://dav.example.com" }).pipe(
 *   Layer.provide(signedIn),
 *   Layer.provide(FetchHttpClient.layer),
 * )
 * ```
 *
 * @since 0.16.0
 */
export const layer = (
  options: Parameters<typeof make>[0],
): Layer.Layer<WebDav, never, HttpClient.HttpClient> => Layer.effect(WebDav, make(options));
