/**
 * JMAP core (RFC 8620): the session resource, batched method calls with
 * result references, and blob upload and download. Capabilities such as
 * Mail sit on top of a {@link Client}.
 *
 * @since 0.14.0
 */
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as R from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import { truncateUpstreamBody } from "./Errors.ts";
import { checkedBaseUrl, describeHttpError, refuseRedirects } from "./Http.ts";

/**
 * Why a JMAP request failed:
 *
 * - `Unreachable`: no answer, or a body that could not be read.
 * - `Unauthorized`: the server answered 401 or 403.
 * - `Rejected`: the server refused the whole request (another non-2xx); `type`
 *   is its problem type, such as `urn:ietf:params:jmap:error:limit`.
 * - `Method`: one method call failed; `type` is the JMAP error type, such as
 *   `unknownMethod` or `stateMismatch`.
 * - `Protocol`: an answer this client could not use, or a URL in the session
 *   on another origin than the session's own.
 * - `NotFound`: a response the caller asked for is missing, or a download
 *   answered 404.
 *
 * @since 0.14.0
 */
export type JmapFailure =
  | "Unreachable"
  | "Unauthorized"
  | "Rejected"
  | "Method"
  | "Protocol"
  | "NotFound";

/**
 * A JMAP request failed. `message` names the request, never the credential
 * or a response body; `status` is the HTTP status when the server answered,
 * and `type` the JMAP error type when it gave one.
 *
 * @since 0.14.0
 */
export class JmapError extends Schema.TaggedError<JmapError, { readonly brand: unique symbol }>()(
  "JmapError",
  {
    reason: Schema.Literals([
      "Unreachable",
      "Unauthorized",
      "Rejected",
      "Method",
      "Protocol",
      "NotFound",
    ]),
    message: Schema.String,
    status: Schema.OptionFromOptionalKey(Schema.Int),
    type: Schema.OptionFromOptionalKey(Schema.String),
  },
) {}

/**
 * The capability URNs this module and `JmapMail` use.
 *
 * @since 0.14.0
 */
export const capabilities = {
  core: "urn:ietf:params:jmap:core",
  mail: "urn:ietf:params:jmap:mail",
  submission: "urn:ietf:params:jmap:submission",
} as const;

/**
 * An account the session gives access to.
 *
 * @since 0.14.0
 */
export const Account = Schema.Struct({
  name: Schema.String,
  isPersonal: Schema.Boolean,
  isReadOnly: Schema.Boolean,
  accountCapabilities: Schema.Record(Schema.String, Schema.Unknown),
});
/**
 * The decoded type of the {@link Account} schema.
 *
 * @since 0.14.0
 */
export type Account = typeof Account.Type;

/**
 * The session resource (RFC 8620 §2): the server's capabilities, the
 * accounts, and the URLs requests go to.
 *
 * @since 0.14.0
 */
export const Session = Schema.Struct({
  capabilities: Schema.Record(Schema.String, Schema.Unknown),
  accounts: Schema.Record(Schema.String, Account),
  primaryAccounts: Schema.Record(Schema.String, Schema.String),
  username: Schema.String,
  apiUrl: Schema.String,
  downloadUrl: Schema.String,
  uploadUrl: Schema.String,
  eventSourceUrl: Schema.String,
  state: Schema.String,
});
/**
 * The decoded type of the {@link Session} schema.
 *
 * @since 0.14.0
 */
export type Session = typeof Session.Type;

/**
 * One method call or response: the method's `name`, its `arguments`, and the
 * client's `id` for the call, which every response to it repeats.
 *
 * @since 0.14.0
 */
export interface Invocation {
  readonly name: string;
  readonly arguments: Schema.JsonObject;
  readonly id: string;
}

/**
 * A method call.
 *
 * @since 0.14.0
 */
export const invocation = (name: string, args: Schema.JsonObject, id: string): Invocation => ({
  name,
  arguments: args,
  id,
});

/**
 * A result reference (RFC 8620 §3.7): the value at `path` in the response to
 * an earlier call in the same request. Pass it under a `#`-prefixed argument
 * name, as `{ "#ids": Jmap.ref("q", "Email/query", "/ids") }`.
 *
 * @since 0.14.0
 */
export const ref = (resultOf: string, name: string, path: string) => ({ resultOf, name, path });

/**
 * An uploaded blob.
 *
 * @since 0.14.0
 */
export const Blob = Schema.Struct({
  accountId: Schema.String,
  blobId: Schema.String,
  type: Schema.String,
  size: Schema.Int,
});
/**
 * The decoded type of the {@link Blob} schema.
 *
 * @since 0.14.0
 */
export type Blob = typeof Blob.Type;

/**
 * A JMAP client for one session.
 *
 * - `session`: the session resource, read when the client was made.
 * - `accountFor`: the primary account for a capability, failing `NotFound`
 *   when the session has none.
 * - `call`: one request of method calls; the responses in order. A failed
 *   call answers an `error` response under its id; read responses with
 *   {@link response}, which turns that into a `Method` failure.
 * - `upload` / `download`: blobs, by the session's URL templates.
 *
 * @since 0.14.0
 */
export interface Client {
  readonly session: Session;
  readonly accountFor: (capability: string) => Effect.Effect<string, JmapError>;
  readonly call: (
    using: ReadonlyArray<string>,
    calls: ReadonlyArray<Invocation>,
  ) => Effect.Effect<ReadonlyArray<Invocation>, JmapError>;
  readonly upload: (
    accountId: string,
    bytes: Uint8Array,
    contentType: string,
  ) => Effect.Effect<Blob, JmapError>;
  readonly download: (
    accountId: string,
    blobId: string,
    name: string,
    contentType: string,
  ) => Effect.Effect<Uint8Array, JmapError>;
}

/**
 * How a client reaches its server: `sessionUrl` is the session resource
 * (for Fastmail, `https://api.fastmail.com/jmap/session`), checked like a
 * provider's base URL; redirects are refused, so a `.well-known/jmap` URL
 * doesn't do. `authorization` produces the whole `Authorization` value per
 * request, as `WebDavClient`'s does; {@link bearer} builds the usual one.
 *
 * @since 0.14.0
 */
export interface Options {
  readonly sessionUrl: string;
  readonly authorization: Effect.Effect<Redacted.Redacted>;
}

/**
 * A bearer token from an effect run per request (an API token or an OAuth
 * access token).
 *
 * @since 0.14.0
 */
export const bearer = (token: Effect.Effect<Redacted.Redacted>): Effect.Effect<Redacted.Redacted> =>
  Effect.map(token, (value) => Redacted.make(`Bearer ${Redacted.value(value)}`));

const failure = (
  reason: JmapFailure,
  message: string,
  status: Option.Option<number> = Option.none(),
  type: Option.Option<string> = Option.none(),
): JmapError => new JmapError({ reason, message, status, type });

/** RFC 7807 problem details, which JMAP uses for request-level errors. */
const Problem = Schema.Struct({ type: Schema.String });

const InvocationTuple = Schema.Tuple([
  Schema.String,
  Schema.Record(Schema.String, Schema.Json),
  Schema.String,
]);

const Response = Schema.Struct({
  methodResponses: Schema.Array(InvocationTuple),
  sessionState: Schema.String,
});

const decodeJson = <A, I>(schema: Schema.Codec<A, I>) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema));

const reasonOf = (status: number): JmapFailure =>
  Match.value(status).pipe(
    Match.when(401, () => "Unauthorized" as const),
    Match.when(403, () => "Unauthorized" as const),
    Match.when(404, () => "NotFound" as const),
    Match.orElse(() => "Rejected" as const),
  );

/** A URL from the session, if it is on the session's own origin. */
const sameOrigin = (session: string, url: string): Option.Option<string> =>
  Option.flatMap(Option.liftThrowable((value: string) => new URL(value))(url), (parsed) =>
    Option.liftThrowable((value: string) => new URL(value))(session).pipe(
      Option.filter((base) => base.origin === parsed.origin),
      Option.map(() => parsed.href),
    ),
  );

/** Fill an RFC 6570 level-1 template's variables, percent-encoded. */
const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  Arr.reduce(R.toEntries(values), template, (url, [name, value]) =>
    Str.replaceAll(`{${name}}`, encodeURIComponent(value))(url),
  );

/**
 * Exchange one request: the response on a 2xx, else a failure naming the
 * status and, when the body is problem details, its type.
 */
const exchange = (
  http: HttpClient.HttpClient,
  authorization: Effect.Effect<Redacted.Redacted>,
  label: string,
  request: HttpClientRequest.HttpClientRequest,
): Effect.Effect<HttpClientResponse.HttpClientResponse, JmapError> =>
  Effect.gen(function* () {
    const credential = yield* authorization;
    const response = yield* http
      .execute(HttpClientRequest.setHeader(request, "Authorization", Redacted.value(credential)))
      .pipe(
        refuseRedirects,
        Effect.mapError((error: HttpClientError.HttpClientError) =>
          failure("Unreachable", `${label} was unreachable: ${describeHttpError(error)}`),
        ),
      );
    if (response.status >= 200 && response.status < 300) return response;
    const type = yield* response.text.pipe(
      Effect.flatMap(decodeJson(Problem)),
      Effect.map((problem) => Option.some(truncateUpstreamBody(problem.type))),
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    return yield* failure(
      reasonOf(response.status),
      `${label} failed: ${response.status}${Option.match(type, { onNone: () => "", onSome: (value) => ` (${value})` })}`,
      Option.some(response.status),
      type,
    );
  });

const bodyOf = <A, I>(
  label: string,
  response: HttpClientResponse.HttpClientResponse,
  schema: Schema.Codec<A, I>,
): Effect.Effect<A, JmapError> =>
  response.text.pipe(
    Effect.mapError(() => failure("Unreachable", `${label}: the body could not be read`)),
    Effect.flatMap((text) =>
      Effect.mapError(decodeJson(schema)(text), () =>
        failure("Protocol", `${label}: the answer is not what JMAP specifies`),
      ),
    ),
  );

const sessionUrl = (session: string, url: string, name: string) =>
  Effect.fromOption(sameOrigin(session, url), () =>
    failure("Protocol", `JMAP session: its ${name} is not on the session's origin`),
  );

/**
 * A client over the `HttpClient` in context: reads the session, and checks
 * that its API, upload and download URLs are on the session's origin, so the
 * credential never goes elsewhere. An unsafe `sessionUrl` is a defect.
 *
 * @since 0.14.0
 */
export const makeClient = (
  options: Options,
): Effect.Effect<Client, JmapError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const base = yield* checkedBaseUrl(options.sessionUrl.replace(/\/+$/, ""));
    const http = yield* HttpClient.HttpClient;
    const send = (label: string, request: HttpClientRequest.HttpClientRequest) =>
      exchange(http, options.authorization, label, request);
    const session = yield* send(
      "JMAP session",
      HttpClientRequest.get(base, { acceptJson: true }),
    ).pipe(Effect.flatMap((response) => bodyOf("JMAP session", response, Session)));
    const apiUrl = yield* sessionUrl(base, session.apiUrl, "apiUrl");
    yield* sessionUrl(base, fill(session.uploadUrl, { accountId: "a" }), "uploadUrl");
    yield* sessionUrl(
      base,
      fill(session.downloadUrl, { accountId: "a", blobId: "b", name: "n", type: "t" }),
      "downloadUrl",
    );

    const accountFor: Client["accountFor"] = (capability) =>
      Effect.fromOption(R.get(session.primaryAccounts, capability), () =>
        failure("NotFound", `JMAP session: no primary account for ${capability}`),
      );

    const call: Client["call"] = (using, calls) =>
      Effect.gen(function* () {
        const request = yield* HttpClientRequest.post(apiUrl, { acceptJson: true }).pipe(
          HttpClientRequest.bodyJson({
            using,
            methodCalls: Arr.map(calls, (entry) => [entry.name, entry.arguments, entry.id]),
          }),
          Effect.mapError(() => failure("Protocol", "JMAP request: the body would not encode")),
        );
        const response = yield* send("JMAP request", request);
        const body = yield* bodyOf("JMAP request", response, Response);
        return Arr.map(body.methodResponses, ([name, args, id]) => invocation(name, args, id));
      });

    const upload: Client["upload"] = (accountId, bytes, contentType) =>
      Effect.flatMap(
        send(
          "JMAP upload",
          HttpClientRequest.post(fill(session.uploadUrl, { accountId }), { acceptJson: true }).pipe(
            HttpClientRequest.bodyUint8Array(bytes, contentType),
          ),
        ),
        (response) => bodyOf("JMAP upload", response, Blob),
      );

    const download: Client["download"] = (accountId, blobId, name, contentType) =>
      Effect.flatMap(
        send(
          "JMAP download",
          HttpClientRequest.get(
            fill(session.downloadUrl, { accountId, blobId, name, type: contentType }),
          ),
        ),
        (response) =>
          Effect.mapError(
            Effect.map(response.arrayBuffer, (buffer) => new Uint8Array(buffer)),
            () => failure("Unreachable", "JMAP download: the body could not be read"),
          ),
      );

    return { session, accountFor, call, upload, download } satisfies Client;
  });

const MethodError = Schema.Struct({ type: Schema.String });

/**
 * The response named `name` to the call `id`, decoded with `schema`. A call
 * answered with `error` fails `Method` with its type; a missing response
 * fails `NotFound`.
 *
 * @since 0.14.0
 */
export const response = <A, I>(
  responses: ReadonlyArray<Invocation>,
  id: string,
  name: string,
  schema: Schema.Codec<A, I>,
): Effect.Effect<A, JmapError> => {
  const ofCall = Arr.filter(responses, (entry) => entry.id === id);
  return Option.match(
    Arr.findFirst(ofCall, (entry) => entry.name === "error"),
    {
      onSome: (error) =>
        Effect.flatMap(
          Effect.orElseSucceed(
            Effect.map(Schema.decodeUnknownEffect(MethodError)(error.arguments), (decoded) =>
              Option.some(truncateUpstreamBody(decoded.type)),
            ),
            () => Option.none<string>(),
          ),
          (type) =>
            Effect.fail(
              failure(
                "Method",
                `JMAP ${name} failed${Option.match(type, { onNone: () => "", onSome: (value) => `: ${value}` })}`,
                Option.none(),
                type,
              ),
            ),
        ),
      onNone: () =>
        Option.match(
          Arr.findFirst(ofCall, (entry) => entry.name === name),
          {
            onNone: () => Effect.fail(failure("NotFound", `JMAP ${name}: no response to ${id}`)),
            onSome: (entry) =>
              Effect.mapError(Schema.decodeUnknownEffect(schema)(entry.arguments), () =>
                failure("Protocol", `JMAP ${name}: the response is not what JMAP specifies`),
              ),
          },
        ),
    },
  );
};

/**
 * A JMAP client, provided by {@link JmapClient.layer} over the `HttpClient`
 * in context.
 *
 * @since 0.14.0
 */
export class JmapClient extends Context.Service<JmapClient, Client>()(
  "@thomasfosterau/effect-connect/JmapClient",
) {
  /** A client for one session, read when the layer is built. */
  static readonly layer = (
    options: Options,
  ): Layer.Layer<JmapClient, JmapError, HttpClient.HttpClient> =>
    Layer.effect(JmapClient, makeClient(options));
}
