/**
 * Sign-in for WebDAV servers, as transforms of the `HttpClient` of
 * `effect/http`: Basic (RFC 7617), Bearer (RFC 6750) and Digest (RFC 7616).
 * They sign in only to the hosts you name, because a server's responses can
 * link to any other.
 *
 * Import it from `@thomasfosterau/effect-ical/DavAuth`; the package root does
 * not export it.
 *
 * @module
 * @since 0.16.0
 */

import * as Array from "effect/Array";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Headers from "effect/http/Headers";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import * as Url from "effect/http/Url";
import * as UrlParams from "effect/http/UrlParams";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as String from "effect/String";
import { Ascii, Compiler, Parser, Token } from "@thomasfosterau/effect-parse";

// ---------------------------------------------------------------------------
// Challenges
// ---------------------------------------------------------------------------

/** One way to sign in that a `WWW-Authenticate` header offers. */
interface Challenge {
  /** In lower case, as are the names of `params`. */
  readonly scheme: string;
  readonly params: Readonly<Record<string, string>>;
}

const isTokenCharacter = (character: string | number): boolean =>
  Ascii.isAlphanumeric(character) || "!#$%&'*+-.^_`|~".includes(globalThis.String(character));

const tokenText = /*#__PURE__*/ Token.takeWhile(isTokenCharacter, { min: 1 });

const spaces = /*#__PURE__*/ Token.takeWhile(" \t");

const quoted = /*#__PURE__*/ Parser.map(
  /*#__PURE__*/ Parser.delimited(
    /*#__PURE__*/ Token.literal('"'),
    /*#__PURE__*/ Parser.repeat(
      /*#__PURE__*/ Parser.alt(
        /*#__PURE__*/ Token.takeTill('"\\', { min: 1 }),
        /*#__PURE__*/ Parser.preceded(/*#__PURE__*/ Token.literal("\\"), Token.any),
      ),
    ),
    /*#__PURE__*/ Token.literal('"'),
  ),
  (parts) => Array.join(parts, ""),
);

const equals = /*#__PURE__*/ Parser.delimited(spaces, /*#__PURE__*/ Token.literal("="), spaces);

const param = /*#__PURE__*/ Parser.seqWith(
  [tokenText, equals, /*#__PURE__*/ Parser.alt(quoted, tokenText)],
  (name, _, value) => [String.toLowerCase(name), value] as const,
);

/** Lists may have empty items. */
const comma = /*#__PURE__*/ Parser.seq(
  spaces,
  /*#__PURE__*/ Token.literal(","),
  /*#__PURE__*/ Token.takeWhile(" \t,"),
);

const paramList = /*#__PURE__*/ Parser.map(
  /*#__PURE__*/ Parser.separated(param, comma, { min: 1 }),
  (entries) => Record.fromEntries(entries),
);

/** The other form of a challenge, which `Negotiate` has: one Base64 value. */
const token68 = /*#__PURE__*/ Parser.seqWith(
  [
    /*#__PURE__*/ Token.takeWhile(
      (character: string) => Ascii.isAlphanumeric(character) || "-._~+/".includes(character),
      { min: 1 },
    ),
    /*#__PURE__*/ Token.takeWhile("="),
  ],
  (): Challenge["params"] => ({}),
);

const challengeText = /*#__PURE__*/ Parser.seqWith(
  [
    tokenText,
    /*#__PURE__*/ Parser.opt(
      /*#__PURE__*/ Parser.preceded(
        /*#__PURE__*/ Token.takeWhile(" ", { min: 1 }),
        /*#__PURE__*/ Parser.alt(paramList, token68),
      ),
    ),
  ],
  (scheme, found): Challenge => ({
    scheme: String.toLowerCase(scheme),
    params: Option.getOrElse(found, () => ({})),
  }),
);

const challenges = /*#__PURE__*/ Compiler.jit(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ Parser.delimited(
      /*#__PURE__*/ Token.takeWhile(" \t,"),
      /*#__PURE__*/ Parser.separated(challengeText, comma),
      /*#__PURE__*/ Token.takeWhile(" \t,"),
    ),
  ),
);

/** What a 401 offers. A header that cannot be read offers nothing. */
const challengesOf = (
  response: HttpClientResponse,
  scheme: string,
): ReadonlyArray<Challenge["params"]> =>
  Option.match(Headers.get(response.headers, "www-authenticate"), {
    onNone: () => [],
    onSome: (header) =>
      Array.filterMap(
        Result.getOrElse(Parser.parse(challenges, header), () => []),
        (offer) => (offer.scheme === scheme ? Result.succeed(offer.params) : Result.failVoid),
      ),
  });

// ---------------------------------------------------------------------------
// Which requests to sign in
// ---------------------------------------------------------------------------

/**
 * The hosts to sign in to.
 *
 * @since 0.16.0
 */
export interface Hosts {
  /**
   * Each is a domain, which stands for itself and its subdomains over HTTPS
   * (`"icloud.com"`), or an origin, which stands for exactly that
   * (`"http://localhost:5232"`). Requests to any other host are sent without
   * credentials.
   */
  readonly hosts: ReadonlyArray<string>;
}

/**
 * A user's name and password.
 *
 * @since 0.16.0
 */
export interface Password extends Hosts {
  readonly username: string;
  /** From `Config.Redacted`, for example, so that it stays out of logs. */
  readonly password: Redacted.Redacted;
}

/**
 * Adds sign-in to a client.
 *
 * @since 0.16.0
 */
export interface SignIn {
  <E, R>(
    client: HttpClient.HttpClient.With<E, R>,
  ): HttpClient.HttpClient.With<E | HttpClientError.HttpClientError, R>;
}

interface Location {
  readonly hostname: string;
  readonly href: string;
  readonly origin: string;
  readonly pathname: string;
  readonly protocol: string;
  readonly search: string;
}

const isTrusted =
  ({ hosts }: Hosts) =>
  ({ hostname, origin, protocol }: Location): boolean =>
    Array.some(Array.map(hosts, String.toLowerCase), (host) =>
      host.includes("://")
        ? Result.match(Url.fromString(host), {
            onFailure: () => false,
            onSuccess: (url) => url.origin === origin,
          })
        : protocol === "https:" && (hostname === host || hostname.endsWith(`.${host}`)),
    );

/** Methods that can be sent again to where a redirect led. */
const safeMethods = ["GET", "HEAD", "OPTIONS", "PROPFIND", "REPORT"];

type Authorization = Effect.Effect<Option.Option<string>, HttpClientError.HttpClientError>;

interface Scheme {
  /** The `Authorization` of a request, if it is known already. */
  readonly first: (request: HttpClientRequest.HttpClientRequest, at: Location) => Authorization;
  /** The one to try once more with, after a 401. */
  readonly again: (
    response: HttpClientResponse,
    at: Location,
    /** Whether a redirect led to another host, and so dropped the first one. */
    wasDropped: boolean,
  ) => Authorization;
}

const none: Authorization = Effect.succeedNone;

const authorize = (
  request: HttpClientRequest.HttpClientRequest,
  authorization: Option.Option<string>,
): HttpClientRequest.HttpClientRequest =>
  Option.match(authorization, {
    onNone: () => request,
    onSome: (value) => HttpClientRequest.setHeader(request, "authorization", value),
  });

const moveTo = (
  { method, headers, body }: HttpClientRequest.HttpClientRequest,
  url: string,
): HttpClientRequest.HttpClientRequest =>
  HttpClientRequest.makeWith(method, url, UrlParams.empty, Option.none(), headers, body);

const send =
  <E, R>(client: HttpClient.HttpClient.With<E, R>) =>
  (request: HttpClientRequest.HttpClientRequest) =>
    client.postprocess(Effect.succeed(request));

const signIn =
  (hosts: Hosts, scheme: Scheme): SignIn =>
  (client) =>
    HttpClient.makeWith(
      Effect.flatMap((request) =>
        Effect.gen(function* () {
          const start = Option.filter(HttpClientRequest.toUrl(request), isTrusted(hosts));
          const response = yield* send(client)(
            authorize(
              request,
              Option.flatten(
                yield* Effect.transposeOption(Option.map(start, (at) => scheme.first(request, at))),
              ),
            ),
          );
          if (response.status !== 401) {
            return response;
          }
          // `fetch` follows redirects by itself, so the 401 may be from another URL.
          const end = Option.filter(
            Result.getSuccess(Url.fromString(response.url || response.request.url)),
            isTrusted(hosts),
          );
          if (Option.isNone(end)) {
            return response;
          }
          const at = end.value;
          const from = Option.map(HttpClientRequest.toUrl(request), ({ href }) => href);
          const isSameUrl = Option.contains(from, at.href);
          if (!isSameUrl && !Array.contains(safeMethods, request.method)) {
            return response;
          }
          const wasDropped = !Option.exists(start, ({ origin }) => origin === at.origin);
          const next = yield* scheme.again(response, at, wasDropped);

          return Option.isNone(next)
            ? response
            : yield* send(client)(authorize(isSameUrl ? request : moveTo(request, at.href), next));
        }),
      ),
      client.preprocess,
    );

// ---------------------------------------------------------------------------
// Basic and Bearer
// ---------------------------------------------------------------------------

/**
 * Basic sign-in, which most self-hosted servers use, and Fastmail and iCloud
 * with an app password.
 *
 * It sends the password with every request. With `isPreemptive: false` it waits
 * for the server to ask for it, so each request is sent twice.
 *
 * @example
 * ```ts
 * import * as DavAuth from "@thomasfosterau/effect-ical/DavAuth"
 * import * as WebDav from "@thomasfosterau/effect-ical/WebDav"
 * import * as Config from "effect/Config"
 * import * as Effect from "effect/Effect"
 * import * as FetchHttpClient from "effect/http/FetchHttpClient"
 * import * as HttpClient from "effect/http/HttpClient"
 * import * as Layer from "effect/Layer"
 *
 * const signedIn = Layer.effect(
 *   HttpClient.HttpClient,
 *   Effect.gen(function* () {
 *     const password = yield* Config.Redacted("DAV_PASSWORD")
 *     const signIn = DavAuth.basic({ username: "me", password, hosts: ["example.com"] })
 *     return signIn(yield* HttpClient.HttpClient)
 *   }),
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
export const basic = (options: Password & { readonly isPreemptive?: boolean }): SignIn => {
  const { username, password, isPreemptive = true } = options;
  const credentials = Effect.sync(() =>
    Option.some(`Basic ${Base64.encode(`${username}:${Redacted.value(password)}`)}`),
  );
  return signIn(options, {
    first: () => (isPreemptive ? credentials : none),
    again: (response, _, wasDropped) =>
      (isPreemptive ? wasDropped : Array.isReadonlyArrayNonEmpty(challengesOf(response, "basic")))
        ? credentials
        : none,
  });
};

const useToken = <E>(
  token: Effect.Effect<Redacted.Redacted, E>,
  request: HttpClientRequest.HttpClientRequest,
): Authorization =>
  Effect.mapBoth(token, {
    onFailure: (cause) =>
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({
          request,
          cause,
          description: "There is no access token",
        }),
      }),
    onSuccess: (value) => Option.some(`Bearer ${Redacted.value(value)}`),
  });

/**
 * Bearer sign-in, for OAuth 2 access tokens, which Google Calendar requires.
 * It does not do the OAuth flow.
 *
 * It takes a `token` for each request, so keep the current one in memory. When
 * the server refuses it, `refresh` gets a new one, which it tries once. Two
 * requests at the same time can both call `refresh`. When either fails, the
 * request fails with an `HttpClientError` that has that failure as its cause.
 *
 * @since 0.16.0
 */
export const bearer = <E1, E2>(
  options: Hosts & {
    readonly token: Effect.Effect<Redacted.Redacted, E1>;
    readonly refresh: Effect.Effect<Redacted.Redacted, E2>;
  },
): SignIn => {
  return signIn(options, {
    first: (request) => useToken(options.token, request),
    again: ({ request }, _, wasDropped) =>
      wasDropped ? useToken(options.token, request) : useToken(options.refresh, request),
  });
};

// ---------------------------------------------------------------------------
// Digest
// ---------------------------------------------------------------------------

interface DigestChallenge {
  readonly params: Challenge["params"];
  readonly algorithm: Digest.Algorithm;
  readonly isSession: boolean;
  /** RFC 2069 servers have no `qop`. */
  readonly hasQop: boolean;
}

const algorithms = {
  "sha-256": Digest.sha256,
  md5: Digest.md5,
};

const readDigest = (params: Challenge["params"]): Option.Option<DigestChallenge> => {
  const name = String.toLowerCase(params["algorithm"] ?? "md5");
  const qop = Option.map(Record.get(params, "qop"), (value) =>
    Array.map(String.split(String.toLowerCase(value), ","), String.trim),
  );
  return Option.all([
    Record.get<string, Digest.Algorithm>(algorithms, name.replace(/-sess$/, "")),
    Record.get(params, "nonce"),
    Record.get(params, "realm"),
    // `auth-int`, which also signs the body, is not supported by itself.
    Option.liftPredicate(qop, Option.match({ onNone: () => true, onSome: Array.contains("auth") })),
  ]).pipe(
    Option.map(([algorithm]) => ({
      params,
      algorithm,
      isSession: name.endsWith("-sess"),
      hasQop: Option.isSome(qop),
    })),
  );
};

const quote = (value: string): string => `"${value.replaceAll(/["\\]/g, "\\$&")}"`;

const isQuotable = (value: string): boolean => /^[\u0020-\u007E]*$/.test(value);

/** A challenge to answer, and how many requests have answered it. */
interface Session {
  readonly challenge: DigestChallenge;
  readonly count: number;
}

/**
 * Digest sign-in, which some older servers use, such as Baïkal. It never sends
 * the password. It keeps the server's last challenge in memory, so only the
 * first request to each origin is sent twice.
 *
 * It answers SHA-256. **MD5 is broken**, so it answers a server that offers
 * nothing better only with `allowMd5: true`; without that the request fails
 * with a 401. Over HTTPS, Basic is the better choice where the server has it.
 *
 * @example
 * ```ts
 * import * as DavAuth from "@thomasfosterau/effect-ical/DavAuth"
 * import * as Digest from "effect/crypto/Digest"
 * import * as SecureRandom from "effect/crypto/SecureRandom"
 * import * as Effect from "effect/Effect"
 * import * as HttpClient from "effect/http/HttpClient"
 * import * as Layer from "effect/Layer"
 * import * as Redacted from "effect/Redacted"
 *
 * const signedIn = Layer.effect(
 *   HttpClient.HttpClient,
 *   Effect.gen(function* () {
 *     const signIn = yield* DavAuth.digest({
 *       username: "me",
 *       password: Redacted.make("secret"),
 *       hosts: ["example.com"],
 *     })
 *     return signIn(yield* HttpClient.HttpClient)
 *   }),
 * ).pipe(Layer.provide([Digest.layerWebCrypto, SecureRandom.layerWebCrypto]))
 * ```
 *
 * @since 0.16.0
 */
export const digest = (
  options: Password & { readonly allowMd5?: boolean },
): Effect.Effect<SignIn, never, Digest.Digest | SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const { username, password, allowMd5 = false } = options;
    const { digestHex } = yield* Digest.Digest;
    const hashWith =
      (algorithm: Digest.Algorithm) =>
      (...parts: ReadonlyArray<string>) =>
        digestHex(algorithm, HttpBody.text(Array.join(parts, ":")).body);
    const { randomBytes } = yield* SecureRandom.SecureRandom;
    const sessions = yield* Ref.make<Readonly<Record<string, Session>>>({});

    const answer = (
      { challenge: { params, algorithm, isSession, hasQop }, count }: Session,
      method: string,
      { pathname, search }: Location,
    ) =>
      Effect.gen(function* () {
        const hash = hashWith(algorithm);
        const { nonce = "", realm = "", opaque, algorithm: name } = params;
        const uri = `${pathname}${search}`;
        const cnonce = Base64.encode(yield* randomBytes(18));
        const nc = count.toString(16).padStart(8, "0");
        const secret = yield* hash(username, realm, Redacted.value(password));
        const key = isSession ? yield* hash(secret, nonce, cnonce) : secret;
        const resource = yield* hash(method, uri);
        const response = yield* hasQop
          ? hash(key, nonce, nc, cnonce, "auth", resource)
          : hash(key, nonce, resource);
        const isHashed = String.toLowerCase(params["userhash"] ?? "") === "true";
        const user = isHashed
          ? `username=${quote(yield* hash(username, realm))}`
          : isQuotable(username)
            ? `username=${quote(username)}`
            : `username*=UTF-8''${encodeURIComponent(username)}`;

        return `Digest ${Array.join(
          [
            user,
            `realm=${quote(realm)}`,
            `nonce=${quote(nonce)}`,
            `uri=${quote(uri)}`,
            `response="${response}"`,
            ...(name === undefined ? [] : [`algorithm=${name}`]),
            ...(opaque === undefined ? [] : [`opaque=${quote(opaque)}`]),
            ...(hasQop ? ["qop=auth", `nc=${nc}`] : []),
            ...(hasQop || isSession ? [`cnonce="${cnonce}"`] : []),
            ...(isHashed ? ["userhash=true"] : []),
          ],
          ", ",
        )}`;
      });

    /** Counts one more use of the origin's challenge, if there is one. */
    const respond = (method: string, at: Location): Authorization =>
      Ref.modify(sessions, (current) => {
        const session = Option.map(Record.get(current, at.origin), ({ challenge, count }) => ({
          challenge,
          count: count + 1,
        }));
        return [
          session,
          Option.match(session, {
            onNone: () => current,
            onSome: (next) => Record.set(current, at.origin, next),
          }),
        ] as const;
      }).pipe(
        Effect.flatMap((session) =>
          Effect.transposeOption(Option.map(session, (known) => answer(known, method, at))),
        ),
      );

    return signIn(options, {
      first: ({ method }, at) => respond(method, at),
      again: (response, at) => {
        const offers = Array.getSomes(Array.map(challengesOf(response, "digest"), readDigest));
        const best = Option.orElse(
          Array.findFirst(offers, ({ algorithm }) => algorithm.name === "SHA-256"),
          () => (allowMd5 ? Array.head(offers) : Option.none()),
        );
        return Option.match(best, {
          onNone: () => none,
          onSome: (offer) =>
            Effect.andThen(
              Ref.update(sessions, Record.set(at.origin, { challenge: offer, count: 0 })),
              respond(response.request.method, at),
            ),
        });
      },
    });
  });
