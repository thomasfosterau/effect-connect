/**
 * The core `EmailMessage` mapped onto Microsoft Graph's `sendMail`, for
 * Exchange Online and Microsoft 365, sent over Effect's `HttpClient` with no
 * SDK: redirects refused, a truncated error body that never holds a
 * credential, and no retry. Also the provider's layers (over a token the
 * caller supplies, or an application's client credentials), the no-op
 * transport and the Worker env resolver that picks between them.
 *
 * @module MicrosoftGraph
 * @since 0.15.0
 */

import * as Array from "effect/Array";
import * as Config from "effect/Config";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type {
  EmailMessage,
  EmailSendResult,
  Recipient,
} from "@thomasfosterau/effect-connect/Email";
import { EmailService } from "@thomasfosterau/effect-connect/EmailService";
import { type EmailSendError, EncodeFailure, Refused } from "@thomasfosterau/effect-connect/Errors";
import { checkedBaseUrl, discardBody } from "@thomasfosterau/effect-connect/Http";
import {
  boundSecret,
  boundString,
  droppingSender,
  recordSend,
  selectTransport,
  type EnvBinding,
  type EnvSecretBinding,
  type SendOutcome,
} from "@thomasfosterau/effect-connect/Transport";
import * as ClientCredentials from "./ClientCredentials.ts";
import { exchange, failure, PROVIDER, SPAN } from "./internal/exchange.ts";

/**
 * Microsoft Graph's global host.
 *
 * @since 0.15.0
 */
export const DEFAULT_BASE_URL = "https://graph.microsoft.com";

const GraphRecipient = Schema.Struct({
  emailAddress: Schema.Struct({
    address: Schema.String,
    name: Schema.optionalKey(Schema.String),
  }),
});

const GraphAttachment = Schema.Struct({
  "@odata.type": Schema.Literal("#microsoft.graph.fileAttachment"),
  name: Schema.String,
  contentType: Schema.String,
  contentBytes: Schema.String,
  contentId: Schema.optionalKey(Schema.String),
  isInline: Schema.optionalKey(Schema.Boolean),
});

const GraphHeader = Schema.Struct({ name: Schema.String, value: Schema.String });

/**
 * The JSON body `sendMail` accepts, as {@link toGraphPayload} builds it.
 *
 * @since 0.15.0
 */
export const GraphSendPayload = Schema.Struct({
  message: Schema.Struct({
    subject: Schema.String,
    body: Schema.Struct({
      contentType: Schema.Literals(["text", "html"]),
      content: Schema.String,
    }),
    from: GraphRecipient,
    toRecipients: Schema.Array(GraphRecipient),
    ccRecipients: Schema.optionalKey(Schema.Array(GraphRecipient)),
    bccRecipients: Schema.optionalKey(Schema.Array(GraphRecipient)),
    replyTo: Schema.optionalKey(Schema.Array(GraphRecipient)),
    internetMessageHeaders: Schema.optionalKey(Schema.Array(GraphHeader)),
    attachments: Schema.optionalKey(Schema.Array(GraphAttachment)),
  }),
  saveToSentItems: Schema.optionalKey(Schema.Boolean),
});
/**
 * The decoded type of the {@link GraphSendPayload} schema.
 *
 * @since 0.15.0
 */
export type GraphSendPayload = typeof GraphSendPayload.Type;

const recipient = ({ email, name }: Recipient): typeof GraphRecipient.Type => ({
  emailAddress: {
    address: email,
    ...(Predicate.isString(name) && String.isNonEmpty(name) && { name }),
  },
});

/**
 * Map a core message onto `sendMail`'s JSON body. Graph takes one body, so a
 * message with `html` sends that and leaves its `text` out. `tags` and
 * `idempotencyKey` have no counterpart and are left out too. What Graph can't
 * send is refused by `send` first ({@link refusalOf}).
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import { Email } from "@thomasfosterau/effect-connect";
 * import { MicrosoftGraph } from "@thomasfosterau/effect-connect-microsoft-graph";
 *
 * const { message } = MicrosoftGraph.toGraphPayload(new Email.EmailMessage({
 *   from: { email: Email.EmailAddress.make("noreply@example.com"), name: "Example" },
 *   to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *   subject: "Welcome",
 *   text: "Welcome aboard.",
 * }));
 *
 * assert.deepStrictEqual(message.from, {
 *   emailAddress: { address: "noreply@example.com", name: "Example" },
 * });
 * assert.deepStrictEqual(message.body, { contentType: "text", content: "Welcome aboard." });
 * ```
 *
 * @since 0.15.0
 */
export const toGraphPayload = (
  message: EmailMessage,
  options: { readonly saveToSentItems?: boolean } = {},
): GraphSendPayload => {
  const { cc, bcc, replyTo, headers, attachments, html, text } = message;
  return {
    message: {
      subject: message.subject,
      body:
        html === undefined
          ? { contentType: "text", content: text ?? "" }
          : { contentType: "html", content: html },
      from: recipient(message.from),
      toRecipients: Array.map(message.to, recipient),
      ...(cc && { ccRecipients: Array.map(cc, recipient) }),
      ...(bcc && { bccRecipients: Array.map(bcc, recipient) }),
      ...(replyTo && { replyTo: [recipient(replyTo)] }),
      ...(headers && {
        internetMessageHeaders: Array.map(Record.toEntries(headers), ([name, value]) => ({
          name,
          value,
        })),
      }),
      ...(attachments && {
        attachments: Array.map(attachments, (file) => ({
          "@odata.type": "#microsoft.graph.fileAttachment" as const,
          name: file.filename,
          contentType: file.contentType,
          contentBytes: Base64.encode(file.content),
          ...(file.contentId !== undefined && { contentId: file.contentId, isInline: true }),
        })),
      }),
    },
    ...(options.saveToSentItems !== undefined && { saveToSentItems: options.saveToSentItems }),
  };
};

/** How many custom headers Graph takes on one message. */
const MAX_HEADERS = 5;

/**
 * Why Graph can't send `message`, checked before any request, or `none`: a
 * provider `template`, no `text` or `html`, a custom header whose name
 * doesn't start with `x-` (`List-Unsubscribe` included), or more than five
 * custom headers.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Option from "effect/Option";
 * import { Email } from "@thomasfosterau/effect-connect";
 * import { MicrosoftGraph } from "@thomasfosterau/effect-connect-microsoft-graph";
 *
 * const refusal = MicrosoftGraph.refusalOf(new Email.EmailMessage({
 *   from: { email: Email.EmailAddress.make("news@example.com") },
 *   to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *   subject: "News",
 *   text: "News.",
 *   headers: { "List-Unsubscribe": "<https://example.com/unsubscribe>" },
 * }));
 * assert.ok(Option.isSome(refusal));
 * ```
 *
 * @since 0.15.0
 */
export const refusalOf = (message: EmailMessage): Option.Option<string> => {
  const names = Record.keys(message.headers ?? {});
  const unprefixed = Array.findFirst(names, (name) => !name.toLowerCase().startsWith("x-"));
  if (message.template !== undefined) {
    return Option.some("Microsoft Graph has no stored templates; render the message first");
  }
  if (message.text === undefined && message.html === undefined) {
    return Option.some("Microsoft Graph needs a message with text or html");
  }
  if (Option.isSome(unprefixed)) {
    return Option.some(
      `Microsoft Graph only sends custom headers that start with x-, not ${unprefixed.value}`,
    );
  }
  return names.length > MAX_HEADERS
    ? Option.some(`Microsoft Graph sends at most ${MAX_HEADERS} custom headers`)
    : Option.none();
};

/**
 * How {@link layer} and {@link layerClientCredentials} send, whichever way
 * the token is found.
 *
 * @since 0.15.0
 */
export interface SendOptions {
  /**
   * Whether Exchange keeps a copy in the mailbox's Sent Items. Graph's own
   * default, when left out, is to keep one.
   */
  readonly saveToSentItems?: boolean;
  /**
   * The Graph host, without a trailing slash or version:
   * {@link DEFAULT_BASE_URL}, or a national cloud's. The token is sent there,
   * so it must never come from request input or the environment. The layer
   * dies unless it is `https:` (or `http:` on a loopback host).
   */
  readonly baseUrl?: string;
  /**
   * The maximum time for one request, its response body included. By default
   * there is no timeout. The provider never retries: use `Effect.retry`
   * around the send.
   */
  readonly timeout?: Duration.Input;
}

/**
 * What {@link layer} takes.
 *
 * @since 0.15.0
 */
export interface MicrosoftGraphInput extends SendOptions {
  /**
   * The access token, run before every send, so a refreshed token is used as
   * soon as it exists: cache it there. It needs the `Mail.Send` permission.
   */
  readonly accessToken: Effect.Effect<Redacted.Redacted, EmailSendError>;
  /**
   * The mailbox to send from, by id or user principal name
   * (`/users/{user}/sendMail`). Leave it out to send as the signed-in user of
   * a delegated token (`/me/sendMail`); an application's token needs it.
   */
  readonly user?: string;
}

/**
 * What {@link layerClientCredentials} takes: the app registration, and the
 * mailbox it sends from. `timeout` bounds the token request and the send
 * separately.
 *
 * @since 0.15.0
 */
export interface MicrosoftGraphClientCredentialsInput
  extends SendOptions, Omit<ClientCredentials.ClientCredentialsInput, "scope" | "timeout"> {
  /** The mailbox to send from, by id or user principal name. */
  readonly user: string;
}

const outcomeOf = (error: EmailSendError): SendOutcome =>
  error.reason._tag === "TransportFailure" || error.reason._tag === "UnexpectedResponse"
    ? "unreachable"
    : "rejected";

const record = (outcome: SendOutcome): Effect.Effect<void> =>
  recordSend({ channel: "email", provider: PROVIDER, outcome });

/**
 * The core `EmailService` over Microsoft Graph and the `HttpClient` in
 * context, with an access token the caller supplies: a delegated one from a
 * sign-in, or an application's own.
 *
 * Graph answers no message id, so a result's `id` is `none`. It has no
 * endpoint for a batch of messages and takes few requests at a time for one
 * mailbox, so `sendBatch` sends one message at a time and stops at the first
 * failure, leaving the rest unsent. It takes no idempotency key, so a
 * retried send can deliver twice.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 * import * as Option from "effect/Option";
 * import * as Redacted from "effect/Redacted";
 * import { HttpClient, HttpClientResponse } from "effect/http";
 * import { Email, EmailService } from "@thomasfosterau/effect-connect";
 * import { MicrosoftGraph } from "@thomasfosterau/effect-connect-microsoft-graph";
 *
 * // Stands in for Microsoft Graph, which answers 202 with no body.
 * const graph = HttpClient.make((request) =>
 *   Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }))),
 * );
 *
 * const EmailLive = MicrosoftGraph.layer({
 *   accessToken: Effect.succeed(Redacted.make("eyJ0")),
 * }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, graph)));
 *
 * const result = await Effect.runPromise(
 *   EmailService.send(new Email.EmailMessage({
 *     from: { email: Email.EmailAddress.make("ada@example.com") },
 *     to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *     subject: "Welcome",
 *     text: "Welcome aboard.",
 *   })).pipe(Effect.provide(EmailLive)),
 * );
 * assert.ok(Option.isNone(result.id));
 * ```
 *
 * @since 0.15.0
 */
export const layer = (
  input: MicrosoftGraphInput,
): Layer.Layer<EmailService, never, HttpClient.HttpClient> =>
  Layer.effect(
    EmailService,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const baseUrl = yield* checkedBaseUrl(input.baseUrl ?? DEFAULT_BASE_URL);
      const mailbox = input.user === undefined ? "me" : `users/${encodeURIComponent(input.user)}`;
      const url = `${baseUrl}/v1.0/${mailbox}/sendMail`;

      const post = Effect.fnUntraced(function* (message: EmailMessage) {
        const refusal = refusalOf(message);
        if (Option.isSome(refusal)) return yield* failure(refusal.value, new Refused());
        const unauthorized = yield* HttpClientRequest.post(url).pipe(
          HttpClientRequest.bodyJson(toGraphPayload(message, input)),
          Effect.mapError(() =>
            failure(
              "Microsoft Graph request body could not be encoded as JSON",
              new EncodeFailure(),
            ),
          ),
        );
        const token = yield* input.accessToken;
        return yield* exchange(http, HttpClientRequest.bearerToken(unauthorized, token), {
          service: "Microsoft Graph",
          rejected: "Microsoft Graph rejected the send",
          secrets: [Redacted.value(token)],
          timeout: Option.fromUndefinedOr(input.timeout),
          read: discardBody,
        });
      });

      const send = Effect.fn(
        "MicrosoftGraph.send",
        SPAN,
      )(function* (message: EmailMessage) {
        yield* Effect.tapError(post(message), (error) => record(outcomeOf(error)));
        yield* record("accepted");

        const result: EmailSendResult = { id: Option.none() };
        return result;
      });
      const sendBatch = (messages: ReadonlyArray<EmailMessage>) =>
        Effect.forEach(messages, send, { concurrency: 1 });
      return { send, sendBatch };
    }),
  );

/**
 * The {@link layer} for an application with no signed-in user: it gets its
 * own token with a client secret ({@link ClientCredentials.make}) and keeps
 * it while the layer lives. The app registration needs the `Mail.Send`
 * application permission with admin consent, which covers every mailbox in
 * the tenant unless Exchange restricts it.
 *
 * @since 0.15.0
 */
export const layerClientCredentials = (
  input: MicrosoftGraphClientCredentialsInput,
): Layer.Layer<EmailService, never, HttpClient.HttpClient> =>
  Layer.unwrap(
    Effect.map(
      ClientCredentials.make({ ...input, scope: `${input.baseUrl ?? DEFAULT_BASE_URL}/.default` }),
      (accessToken) => layer({ ...input, accessToken }),
    ),
  );

/**
 * {@link layerClientCredentials} configured through `effect/Config`:
 * `MICROSOFT_GRAPH_TENANT_ID`, `MICROSOFT_GRAPH_CLIENT_ID`,
 * `MICROSOFT_GRAPH_CLIENT_SECRET` and `MICROSOFT_GRAPH_USER`. Fails at layer
 * construction with a `ConfigError` when one is unset or empty. The hosts are
 * never read from the environment. On a Worker, {@link resolveTransport}
 * tolerates missing credentials.
 *
 * @since 0.15.0
 */
export const layerConfig = Layer.unwrap(
  Effect.gen(function* () {
    return layerClientCredentials({
      tenantId: yield* Config.String("MICROSOFT_GRAPH_TENANT_ID"),
      clientId: yield* Config.String("MICROSOFT_GRAPH_CLIENT_ID"),
      clientSecret: yield* Config.Redacted("MICROSOFT_GRAPH_CLIENT_SECRET"),
      user: yield* Config.String("MICROSOFT_GRAPH_USER"),
    });
  }),
);

/**
 * The sender used when no credentials are configured: every send **succeeds**
 * without sending, and logs the subject only. Safe only while the mail is
 * advisory; if a send gates an account, fail loudly at boot instead.
 *
 * @since 0.15.0
 */
export const noop: Layer.Layer<EmailService> = Layer.succeed(
  EmailService,
  // Never the recipient (PII) or the body (a verification URL is the token).
  droppingSender<EmailMessage>(
    (message) =>
      `[effect-connect-microsoft-graph] no MICROSOFT_GRAPH_* credentials configured; dropping "${message.subject}"`,
    { channel: "email", provider: PROVIDER },
  ),
);

/**
 * The env {@link resolveTransport} reads: the app registration and the
 * mailbox it sends from, if bound.
 *
 * @since 0.15.0
 */
export interface MicrosoftGraphEnv {
  readonly MICROSOFT_GRAPH_TENANT_ID?: EnvBinding;
  readonly MICROSOFT_GRAPH_CLIENT_ID?: EnvBinding;
  readonly MICROSOFT_GRAPH_CLIENT_SECRET?: EnvSecretBinding;
  readonly MICROSOFT_GRAPH_USER?: EnvBinding;
}

/**
 * The configuration from a Worker env: `none` unless all four bindings are
 * present and non-blank.
 *
 * @since 0.15.0
 */
export const configFromEnv = (
  env: MicrosoftGraphEnv,
): Option.Option<MicrosoftGraphClientCredentialsInput> =>
  Option.all({
    tenantId: boundString(env.MICROSOFT_GRAPH_TENANT_ID),
    clientId: boundString(env.MICROSOFT_GRAPH_CLIENT_ID),
    clientSecret: boundSecret(env.MICROSOFT_GRAPH_CLIENT_SECRET),
    user: boundString(env.MICROSOFT_GRAPH_USER),
  });

/**
 * Pick the transport for a Worker's environment: the live sender with client
 * credentials (on the platform `fetch`) when {@link configFromEnv} finds
 * them, the logging {@link noop} when it doesn't. The token is kept only as
 * long as the layer, so a layer built per request asks for one per request.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import { Email, EmailService } from "@thomasfosterau/effect-connect";
 * import { MicrosoftGraph } from "@thomasfosterau/effect-connect-microsoft-graph";
 *
 * // No client secret bound: the no-op transport, which logs the subject and succeeds.
 * const result = Effect.runSync(
 *   EmailService.send(new Email.EmailMessage({
 *     from: { email: Email.EmailAddress.make("noreply@example.com") },
 *     to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *     subject: "Welcome",
 *   })).pipe(
 *     Effect.provide(MicrosoftGraph.resolveTransport({ MICROSOFT_GRAPH_USER: "noreply@example.com" })),
 *   ),
 * );
 * assert.strictEqual(result.dropped, true);
 * ```
 *
 * @since 0.15.0
 */
export const resolveTransport = (env: MicrosoftGraphEnv): Layer.Layer<EmailService> =>
  selectTransport(configFromEnv(env), layerClientCredentials, noop);
