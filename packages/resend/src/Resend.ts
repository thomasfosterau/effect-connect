/**
 * The core `EmailMessage` mapped onto Resend's `POST /emails` (and
 * `/emails/batch`), sent over Effect's `HttpClient` with no SDK: a fixed host,
 * redirects refused (the core's `refuseRedirects`), a truncated error body
 * that never holds the key, and no retry. Also the provider's layers (from
 * literal configuration or `effect/Config`), the no-op transport and the
 * Worker env resolver that picks between them.
 *
 * @module Resend
 * @since 0.1.0
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import { identity } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Email from "@thomasfosterau/effect-connect/Email";
import {
  type EmailMessage,
  type EmailSendResult,
  type Recipient,
} from "@thomasfosterau/effect-connect/Email";
import { EmailService } from "@thomasfosterau/effect-connect/EmailService";
import {
  EmailSendError,
  EncodeFailure,
  Refused,
  type SendFailureReason,
  TransportFailure,
  UnexpectedResponse,
} from "@thomasfosterau/effect-connect/Errors";
import {
  describeHttpError,
  isSuccessStatus,
  refuseRedirects,
  rejectedReason,
  rejectionMessage,
  requestFailureReason,
  withTimeout,
} from "@thomasfosterau/effect-connect/Http";
import {
  boundSecret,
  droppingSender,
  recordSend,
  selectTransport,
  type EnvSecretBinding,
  type SendOutcome,
} from "@thomasfosterau/effect-connect/Transport";
import { ResendConfig, type ResendConfigInput } from "./ResendConfig.ts";

const ResendAttachment = Schema.Struct({
  filename: Schema.String,
  content: Schema.String,
  content_type: Schema.String,
  content_id: Schema.optional(Schema.String),
});

const ResendTemplate = Schema.Struct({
  id: Schema.String,
  variables: Schema.optional(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite])),
  ),
});

const ResendTag = Schema.Struct({
  name: Schema.String,
  value: Schema.String,
});

/**
 * The wire payload Resend's send endpoint accepts, stated once and checked
 * against what `EmailMessage` carries. Optional members are `Schema.optional`
 * rather than `optionalKey` on purpose: the mapping assigns `undefined` for
 * an absent message field and JSON encoding drops the key.
 *
 * @since 0.1.0
 */
export const ResendSendPayload = Schema.Struct({
  from: Schema.String,
  to: Schema.NonEmptyArray(Schema.String),
  cc: Schema.optional(Schema.Array(Schema.String)),
  bcc: Schema.optional(Schema.Array(Schema.String)),
  reply_to: Schema.optional(Schema.Array(Schema.String)),
  subject: Schema.String,
  text: Schema.optional(Schema.String),
  html: Schema.optional(Schema.String),
  template: Schema.optional(ResendTemplate),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  attachments: Schema.optional(Schema.Array(ResendAttachment)),
  tags: Schema.optional(Schema.Array(ResendTag)),
});
/**
 * The decoded type of the {@link ResendSendPayload} schema.
 *
 * @since 0.1.0
 */
export type ResendSendPayload = typeof ResendSendPayload.Type;

const SendResponse = Schema.Struct({ id: Schema.String });
const BatchResponse = Schema.Struct({ data: Schema.Array(SendResponse) });

/**
 * `Name <address>` when the recipient has a non-empty display name, else the
 * bare address, with a name that isn't a plain phrase quoted. The core's
 * `Email.formatAddress`, which every provider shares.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import { Email } from "@thomasfosterau/effect-connect";
 * import { Resend } from "@thomasfosterau/effect-connect-resend";
 *
 * assert.strictEqual(
 *   Resend.formatAddress({ email: Email.EmailAddress.make("ada@example.com"), name: "Lovelace, Ada" }),
 *   '"Lovelace, Ada" <ada@example.com>',
 * );
 * ```
 *
 * @since 0.1.0
 */
export const formatAddress: (recipient: Recipient) => string = Email.formatAddress;

/**
 * Map a core message onto Resend's send payload: recipients as
 * `Name <address>` strings, `replyTo` as a one-element `reply_to`, core
 * `tags` as Resend tags whose name and value are both the tag, and a
 * provider `template` as a Resend template (its id or alias, and its
 * variables), whose defaults the message's `subject` overrides.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import { Email } from "@thomasfosterau/effect-connect";
 * import { Resend } from "@thomasfosterau/effect-connect-resend";
 *
 * const payload = Resend.toResendPayload(new Email.EmailMessage({
 *   from: { email: Email.EmailAddress.make("noreply@example.com"), name: "Example" },
 *   to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *   replyTo: { email: Email.EmailAddress.make("support@example.com") },
 *   subject: "Welcome",
 *   tags: ["welcome"],
 * }));
 *
 * assert.strictEqual(payload.from, "Example <noreply@example.com>");
 * assert.deepStrictEqual(payload.to, ["reader@example.com"]);
 * assert.deepStrictEqual(payload.reply_to, ["support@example.com"]);
 * assert.deepStrictEqual(payload.tags, [{ name: "welcome", value: "welcome" }]);
 * ```
 *
 * @since 0.1.0
 */
export const toResendPayload = (message: EmailMessage): ResendSendPayload => ({
  from: formatAddress(message.from),
  to: Array.map(message.to, formatAddress),
  cc: message.cc?.map(formatAddress),
  bcc: message.bcc?.map(formatAddress),
  reply_to: Option.fromUndefinedOr(message.replyTo).pipe(
    Option.map((replyTo) => Array.of(formatAddress(replyTo))),
    Option.getOrUndefined,
  ),
  subject: message.subject,
  text: message.text,
  html: message.html,
  template: message.template,
  headers: message.headers,
  attachments: message.attachments?.map((attachment) => ({
    filename: attachment.filename,
    content: Base64.encode(attachment.content),
    content_type: attachment.contentType,
    ...(attachment.contentId !== undefined && { content_id: attachment.contentId }),
  })),
  tags: message.tags?.map((tag) => ({ name: tag, value: tag })),
});

const PROVIDER = "resend";

/** What every request span carries: the provider, never a recipient, subject or body. */
const SPAN = { attributes: { "effect_connect.provider": PROVIDER } };

const failure = (message: string, reason: SendFailureReason): EmailSendError =>
  new EmailSendError({ provider: PROVIDER, message, reason });

const failureCausedBy = (
  message: string,
  reason: SendFailureReason,
  cause: unknown,
): EmailSendError => new EmailSendError({ provider: PROVIDER, message, reason, cause });

const record = (outcome: SendOutcome, count: number): Effect.Effect<void> =>
  recordSend({ channel: "email", provider: PROVIDER, outcome }, count);

/**
 * The core `EmailService` over Resend's REST API and the `HttpClient` in
 * context. `sendBatch` uses `POST /emails/batch` (one request, up to 100
 * messages per Resend's limit — the caller chunks beyond that). A message's
 * `idempotencyKey` goes in `send`'s `Idempotency-Key` header, so Resend sends
 * a retry within 24 hours once. Resend keys a whole batch, not its messages,
 * so `sendBatch` sends `Email.batchIdempotencyKey` of its messages' keys when
 * every message has one, none when none has, and fails before any request
 * when only some do (since 0.10.0; before, it dropped them silently).
 *
 * @since 0.1.0
 */
export const layerEmailService: Layer.Layer<
  EmailService,
  never,
  ResendConfig | HttpClient.HttpClient
> = Layer.effect(
  EmailService,
  Effect.gen(function* () {
    const config = yield* ResendConfig;
    const http = yield* HttpClient.HttpClient;
    // An error body that echoes the key has it removed before the message can reach a log line.
    const secrets = [Redacted.value(config.apiKey)];

    /** One `POST` to Resend, decoded with `schema` on a 2xx. */
    const post = Effect.fn(
      "Resend.post",
      SPAN,
    )(function* <A, I>(
      path: string,
      body: ResendSendPayload | ReadonlyArray<ResendSendPayload>,
      schema: Schema.Codec<A, I>,
      idempotencyKey: Option.Option<string>,
      messageCount: number,
    ) {
      const request = yield* HttpClientRequest.post(`${config.baseUrl}${path}`, {
        acceptJson: true,
      }).pipe(
        HttpClientRequest.bearerToken(config.apiKey),
        Option.match(idempotencyKey, {
          onNone: () => identity,
          onSome: (key) => HttpClientRequest.setHeader("Idempotency-Key", key),
        }),
        HttpClientRequest.bodyJson(body),
        Effect.tapError(() => record("rejected", messageCount)),
        Effect.mapError((cause) =>
          failureCausedBy(
            "Resend request body could not be encoded as JSON",
            new EncodeFailure(),
            cause,
          ),
        ),
      );
      const exchange = Effect.fn("Resend.post.exchange")(function* () {
        const response = yield* http.execute(request).pipe(
          refuseRedirects,
          Effect.tapError(() => record("unreachable", messageCount)),
          Effect.mapError((error) =>
            failureCausedBy(
              `Resend was unreachable: ${describeHttpError(error)}`,
              requestFailureReason(error),
              error,
            ),
          ),
        );
        yield* Effect.annotateCurrentSpan("http.response.status_code", response.status);
        if (!isSuccessStatus(response.status)) {
          const message = yield* rejectionMessage(response, "Resend rejected the send", secrets);
          const reason = yield* rejectedReason(response);
          yield* record("rejected", messageCount);
          return yield* failure(message, reason);
        }
        return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
          Effect.mapError((cause) =>
            failureCausedBy(
              `Resend answered ${response.status} with an unexpected body`,
              new UnexpectedResponse({ status: response.status }),
              cause,
            ),
          ),
          Effect.tapError(() => record("accepted", messageCount)),
          Effect.tap(() => record("accepted", messageCount)),
        );
      });
      return yield* exchange().pipe(
        withTimeout(config.timeout),
        Effect.catchTag("TimeoutError", (cause) =>
          Effect.andThen(
            record("unreachable", messageCount),
            Effect.fail(
              failureCausedBy(
                `Resend was unreachable: ${cause.message}`,
                new TransportFailure(),
                cause,
              ),
            ),
          ),
        ),
      );
    });

    const send = Effect.fn("Resend.send")(function* (message: EmailMessage) {
      const { id } = yield* post(
        "/emails",
        toResendPayload(message),
        SendResponse,
        message.idempotencyKey === undefined
          ? Option.none()
          : Option.some(yield* Email.fitIdempotencyKey(message.idempotencyKey)),
        1,
      );

      const result: EmailSendResult = { id: Option.some(id) };
      return result;
    });

    const sendBatch = Effect.fn("Resend.sendBatch")(function* (
      messages: ReadonlyArray<EmailMessage>,
    ) {
      if (!Array.isReadonlyArrayNonEmpty(messages)) {
        const none: ReadonlyArray<EmailSendResult> = [];
        return none;
      }
      const keys = Array.flatMapNullishOr(messages, (message) => message.idempotencyKey);
      if (Array.isReadonlyArrayNonEmpty(keys) && keys.length !== messages.length) {
        yield* record("rejected", messages.length);
        return yield* failure(
          "Resend keys a whole batch, so every message in it needs an idempotencyKey, or none may have one",
          new Refused(),
        );
      }
      const batchKey = Array.isReadonlyArrayNonEmpty(keys)
        ? Option.some(yield* Email.batchIdempotencyKey(keys))
        : Option.none();
      const { data } = yield* post(
        "/emails/batch",
        Array.map(messages, toResendPayload),
        BatchResponse,
        batchKey,
        messages.length,
      );

      return Array.map(data, (entry): EmailSendResult => ({ id: Option.some(entry.id) }));
    });

    return { send, sendBatch };
  }),
);

/**
 * The sender used when no API key is configured: every send **succeeds**
 * without sending, and logs the subject only.
 *
 * Succeeding keeps an un-provisioned stage (or a queue consumer) working
 * rather than failing every send. That is only safe while the mail is
 * advisory; if a send gates an account, fail loudly at boot instead.
 *
 * @since 0.1.0
 */
export const noop: Layer.Layer<EmailService> = Layer.succeed(
  EmailService,
  // Never the recipient (PII) or the body (a verification URL is the token).
  droppingSender<EmailMessage>(
    (message) =>
      `[effect-connect-resend] no RESEND_API_KEY configured; dropping "${message.subject}"`,
    { channel: "email", provider: PROVIDER },
  ),
);

/**
 * The Resend provider from literal configuration, over the `HttpClient` in
 * context (provide `FetchHttpClient.layer` on Workers, browsers and Node).
 *
 * @since 0.1.0
 */
export const layer = (
  config: ResendConfigInput,
): Layer.Layer<EmailService, never, HttpClient.HttpClient> =>
  layerEmailService.pipe(Layer.provide(ResendConfig.layer(config)));

/**
 * The Resend provider configured through `effect/Config` (`RESEND_API_KEY`,
 * optional `RESEND_BASE_URL`), over the `HttpClient` in context. Fails at
 * layer construction with a `ConfigError` when `RESEND_API_KEY` is unset or
 * empty (an empty variable reads as missing); an empty `RESEND_BASE_URL`
 * falls back to the default host. On a Worker, {@link resolveTransport}
 * tolerates a missing key.
 *
 * @since 0.1.0
 */
export const layerConfig = layerEmailService.pipe(Layer.provide(ResendConfig.layerConfig));

/**
 * The env {@link resolveTransport} reads: the Worker's `RESEND_API_KEY` binding, if any.
 *
 * @since 0.1.0
 */
export interface ResendEnv {
  readonly RESEND_API_KEY?: EnvSecretBinding;
}

/**
 * The credential from a Worker env: `none` when the binding is absent,
 * `null` or blank.
 *
 * @since 0.1.0
 */
export const apiKeyFromEnv = (env: ResendEnv): Option.Option<Redacted.Redacted> =>
  boundSecret(env.RESEND_API_KEY);

/**
 * Pick the transport for a Worker's environment: the live sender (on the
 * platform `fetch`, via `FetchHttpClient`) when `RESEND_API_KEY` is present,
 * the logging {@link noop} when it is not. One call site per Worker, so the
 * fallback cannot be forgotten at one of two.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 * import { Email, EmailService } from "@thomasfosterau/effect-connect";
 * import { Resend } from "@thomasfosterau/effect-connect-resend";
 *
 * // No `RESEND_API_KEY` bound (a blank one counts as unbound): the no-op
 * // transport, which logs the subject and succeeds without a network call.
 * const result = Effect.runSync(
 *   EmailService.send(new Email.EmailMessage({
 *     from: { email: Email.EmailAddress.make("noreply@example.com") },
 *     to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *     subject: "Welcome",
 *   })).pipe(Effect.provide(Resend.resolveTransport({ RESEND_API_KEY: "  " }))),
 * );
 *
 * assert.ok(Option.isNone(result.id));
 * ```
 *
 * @since 0.1.0
 */
export const resolveTransport = (env: ResendEnv): Layer.Layer<EmailService> =>
  selectTransport(apiKeyFromEnv(env), (apiKey) => layer({ apiKey }), noop);
