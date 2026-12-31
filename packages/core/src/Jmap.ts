/**
 * JMAP core (RFC 8620): the session resource, batched method calls with
 * result references, blob upload and download, and push over an event
 * source. Capabilities such as Mail and Contacts sit on top of a
 * {@link Client}.
 *
 * @since 0.14.0
 */
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as Sse from "effect/encoding/Sse";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import { truncateUpstreamBody } from "./Errors.ts";
import {
  checkedBaseUrl,
  describeHttpError,
  discardBody,
  httpErrorStatus,
  refuseRedirects,
} from "./Http.ts";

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
 * The capability URNs this module, `JmapMail` and `JmapContacts` use.
 *
 * @since 0.14.0
 */
export const capabilities = {
  core: "urn:ietf:params:jmap:core",
  mail: "urn:ietf:params:jmap:mail",
  submission: "urn:ietf:params:jmap:submission",
  contacts: "urn:ietf:params:jmap:contacts",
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
 * What changed since a state, as every `/changes` method answers (RFC 8620
 * §5.2): ids created, updated and destroyed, the `newState` to ask from next,
 * and `hasMoreChanges` when the server stopped early.
 *
 * @since 0.15.0
 */
export const Changes = Schema.Struct({
  oldState: Schema.String,
  newState: Schema.String,
  hasMoreChanges: Schema.Boolean,
  created: Schema.Array(Schema.String),
  updated: Schema.Array(Schema.String),
  destroyed: Schema.Array(Schema.String),
});
/**
 * The decoded type of the {@link Changes} schema.
 *
 * @since 0.15.0
 */
export type Changes = typeof Changes.Type;

/**
 * A pushed change (RFC 8620 §7.1): under each account id in `changed`, the
 * new state of every type that changed, such as `{ Email: "s42" }`. A state
 * equal to the one the application holds is no change.
 *
 * @since 0.15.0
 */
export const StateChange = Schema.Struct({
  changed: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.String)),
});
/**
 * The decoded type of the {@link StateChange} schema.
 *
 * @since 0.15.0
 */
export type StateChange = typeof StateChange.Type;

/**
 * One connection to the session's event source: the `eventSourceUrl`
 * variables (RFC 8620 §7.3), and the id of the last event seen, which the
 * server resumes from.
 *
 * @since 0.15.0
 */
export interface EventSourceRequest {
  readonly types: string;
  readonly closeAfter: "state" | "no";
  readonly pingSeconds: number;
  readonly lastEventId: Option.Option<string>;
}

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
 * - `eventSource`: the bytes of one event source connection, ending when the
 *   server closes it; {@link events} reads and reconnects it.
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
  readonly eventSource: (request: EventSourceRequest) => Stream.Stream<Uint8Array, JmapError>;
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
  Array.reduce(Record.toEntries(values), template, (url, [name, value]) =>
    String.replaceAll(`{${name}}`, encodeURIComponent(value))(url),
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
          failure(
            "Unreachable",
            `${label} was unreachable: ${describeHttpError(error)}`,
            httpErrorStatus(error),
          ),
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

const isEventStream = (response: HttpClientResponse.HttpClientResponse): boolean =>
  Option.exists(Option.fromUndefinedOr(response.headers["content-type"]), (value) =>
    /^text\/event-stream\s*(;|$)/i.test(value),
  );

/**
 * A client over the `HttpClient` in context: reads the session, and checks
 * that its API, upload and download URLs are on the session's origin, so the
 * credential never goes elsewhere. The event source URL is held to the same
 * rule when it is opened. An unsafe `sessionUrl` is a defect.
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
      Effect.fromOption(Record.get(session.primaryAccounts, capability), () =>
        failure("NotFound", `JMAP session: no primary account for ${capability}`),
      );

    const call: Client["call"] = (using, calls) =>
      Effect.gen(function* () {
        const request = yield* HttpClientRequest.post(apiUrl, { acceptJson: true }).pipe(
          HttpClientRequest.bodyJson({
            using,
            methodCalls: Array.map(calls, (entry) => [entry.name, entry.arguments, entry.id]),
          }),
          Effect.mapError(() => failure("Protocol", "JMAP request: the body would not encode")),
        );
        const response = yield* send("JMAP request", request);
        const body = yield* bodyOf("JMAP request", response, Response);

        return Array.map(body.methodResponses, ([name, args, id]) => invocation(name, args, id));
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

    const eventSource: Client["eventSource"] = (request) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const url = yield* sessionUrl(
            base,
            fill(session.eventSourceUrl, {
              types: request.types,
              closeafter: request.closeAfter,
              ping: globalThis.String(request.pingSeconds),
            }),
            "eventSourceUrl",
          );
          const response = yield* send(
            "JMAP event source",
            HttpClientRequest.get(url, {
              headers: {
                accept: "text/event-stream",
                ...Record.getSomes({ "last-event-id": request.lastEventId }),
              },
            }),
          );
          if (!isEventStream(response)) {
            yield* discardBody(response);
            return yield* failure(
              "Protocol",
              "JMAP event source: the answer is not an event stream",
              Option.some(response.status),
            );
          }

          return Stream.mapError(response.stream, () =>
            failure("Unreachable", "JMAP event source: the connection was lost"),
          );
        }),
      );

    return { session, accountFor, call, upload, download, eventSource } satisfies Client;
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
  const ofCall = Array.filter(responses, (entry) => entry.id === id);
  return Option.match(
    Array.findFirst(ofCall, (entry) => entry.name === "error"),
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
          Array.findFirst(ofCall, (entry) => entry.name === name),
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
 * {@link events}'s options.
 *
 * - `types`: the types to hear about, such as `["Email", "ContactCard"]`;
 *   every type when left out.
 * - `closeAfter`: `state` asks the server to close the connection after each
 *   change, for a proxy that buffers a response until it ends. The stream
 *   reconnects either way.
 * - `ping`: how often the server should show the connection is alive, 5
 *   minutes unless given. A connection silent for twice as long (a minute at
 *   least) is taken for dead and replaced. Zero turns both off.
 *
 * @since 0.15.0
 */
export interface EventsOptions {
  readonly types?: Array.NonEmptyReadonlyArray<string>;
  readonly closeAfter?: "state" | "no";
  readonly ping?: Duration.Input;
}

/** A server may raise a shorter ping interval, but to no more than this (RFC 8620 §7.3). */
const MIN_PING_SECONDS = 30;

/** Whether connecting again may help: no answer at all, or one that says "later". */
const isTransient = (error: JmapError): boolean =>
  Option.match(error.status, {
    onNone: () => error.reason === "Unreachable",
    onSome: (status) => status === 408 || status === 429 || status >= 500,
  });

/** An event id that can go in a header; any other is forgotten. */
const headerId = (event: Sse.Event): Option.Option<string> =>
  Option.filter(Option.fromUndefinedOr(event.id), (id) => /^[\x21-\x7e]+$/.test(id));

const isStateEvent = (event: Sse.AnyEvent): event is Sse.Event =>
  !Sse.Retry.is(event) && event.event === "state";

/** The events in one connection's bytes, with its `retry` lines kept as values. */
const parseEvents = (bytes: Stream.Stream<Uint8Array, JmapError>) =>
  Stream.suspend(() => {
    // `Sse.decode` ends the stream at a `retry` line, so feed the parser itself.
    const parsed: Array<Sse.AnyEvent> = [];
    const parser = Sse.makeParser((event) => {
      parsed.push(event);
    });
    return bytes.pipe(
      Stream.decodeText,
      Stream.mapEffect((text) =>
        Effect.suspend(() =>
          parser.feed(text) === undefined
            ? Effect.succeed(parsed.splice(0))
            : Effect.fail(failure("Protocol", "JMAP event source: an event is too large")),
        ),
      ),
      Stream.flattenIterable,
    );
  });

/**
 * The changes the server pushes (RFC 8620 §7.3), over a connection that is
 * replaced whenever it ends, resuming from the last event seen. It waits a
 * second before reconnecting (or what the server's `retry` asks), doubling up
 * to a minute while no event arrives. The stream never ends by itself; it
 * fails when connecting again would not help: `Unauthorized`, `Protocol` (an
 * answer that is not an event stream of JMAP changes, or an `eventSourceUrl`
 * off the session's origin), or a refusal other than 408, 429 or a 5xx.
 *
 * It says what changes from now on, not the current states: fetch first, keep
 * the `state` each response carries, and pass that to `JmapMail.changes` or
 * `JmapContacts.changes` when a new one arrives. A server that keeps no event
 * ids can miss changes between connections, so ask for changes now and then
 * as well.
 *
 * @since 0.15.0
 */
export const events = (
  client: Client,
  options: EventsOptions = {},
): Stream.Stream<StateChange, JmapError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const lastEventId = yield* Ref.make(Option.none<string>());
      const minimumDelay = yield* Ref.make(Duration.zero);
      const pingSeconds = Math.ceil(Duration.toSeconds(options.ping ?? "5 minutes"));
      const request = {
        types: Option.match(Option.fromUndefinedOr(options.types), {
          onNone: () => "*",
          onSome: Array.join(","),
        }),
        closeAfter: options.closeAfter ?? "no",
        pingSeconds,
      };
      const whileAlive =
        pingSeconds === 0
          ? <A, E>(self: Stream.Stream<A, E>) => self
          : Stream.timeout(Duration.seconds(2 * Math.max(pingSeconds, MIN_PING_SECONDS)));

      const connection = Stream.unwrap(
        Effect.map(Ref.get(lastEventId), (id) =>
          client.eventSource({ ...request, lastEventId: id }),
        ),
      ).pipe(
        whileAlive,
        parseEvents,
        Stream.concat(
          Stream.fail(failure("Unreachable", "JMAP event source: the connection ended")),
        ),
        Stream.tap((event) =>
          Sse.Retry.is(event)
            ? Ref.set(minimumDelay, event.duration)
            : Ref.set(lastEventId, headerId(event)),
        ),
        Stream.tapError((error) => Effect.logDebug(error.message)),
      );

      const reconnecting = Schedule.min([
        Schedule.exponential("1 second"),
        Schedule.spaced("1 minute"),
      ]).pipe(
        Schedule.jittered,
        Schedule.modifyDelay(({ duration }) =>
          Effect.map(Ref.get(minimumDelay), (minimum) => Duration.max(duration, minimum)),
        ),
      );

      return connection.pipe(
        Stream.retry(($) =>
          $(reconnecting).pipe(Schedule.while(({ input }) => isTransient(input))),
        ),
        Stream.filter(isStateEvent),
        Stream.mapEffect((event) =>
          Effect.mapError(decodeJson(StateChange)(event.data), () =>
            failure("Protocol", "JMAP event source: a state event is not what JMAP specifies"),
          ),
        ),
      );
    }),
  );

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
