/**
 * The core `EmailService` over a Worker's Cloudflare Email Service binding
 * (`send_email`): no HTTP and no SDK, so it runs only inside a Worker (or
 * against a stand-in binding). The documented limits are checked before the
 * binding is called, and the binding's error codes become `EmailSendError`s.
 * Also the no-op transport and the Worker env resolver that picks between them.
 *
 * @module CloudflareEmail
 * @since 0.11.0
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import {
  type Attachment,
  type EmailMessage,
  type EmailSendResult,
  type Recipient,
} from "@thomasfosterau/effect-connect/Email";
import { EmailService } from "@thomasfosterau/effect-connect/EmailService";
import {
  EmailSendError,
  Rejected,
  Refused,
  TransportFailure,
} from "@thomasfosterau/effect-connect/Errors";
import {
  droppingSender,
  recordSend,
  type SendOutcome,
} from "@thomasfosterau/effect-connect/Transport";

/**
 * An address as the binding takes it: a bare address, or `{ email, name }`
 * when the recipient has a display name (the binding requires both keys).
 *
 * @since 0.11.0
 */
export type CloudflareAddress = string | { readonly email: string; readonly name: string };

/**
 * An attachment as the binding takes it. `content` is the core attachment's
 * bytes, base64-encoded.
 *
 * @since 0.11.0
 */
export interface CloudflareAttachment {
  readonly content: string;
  readonly filename: string;
  readonly type: string;
  readonly disposition: "attachment";
}

/**
 * The structured message the binding's `send` takes (Cloudflare's
 * `EmailMessageBuilder`), as {@link toCloudflarePayload} builds it.
 *
 * @since 0.11.0
 */
export interface CloudflarePayload {
  readonly from: CloudflareAddress;
  readonly to: ReadonlyArray<CloudflareAddress>;
  readonly cc?: ReadonlyArray<CloudflareAddress>;
  readonly bcc?: ReadonlyArray<CloudflareAddress>;
  readonly replyTo?: CloudflareAddress;
  readonly subject: string;
  readonly text?: string;
  readonly html?: string;
  readonly attachments?: ReadonlyArray<CloudflareAttachment>;
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * The part of a Worker's `send_email` binding this provider calls. The
 * binding Cloudflare gives a Worker (`env.EMAIL`) satisfies it, and so does
 * a stand-in in tests. `send` resolves to the id Cloudflare gave the message,
 * or rejects with an `Error` whose `code` names why ({@link errorCodes}).
 *
 * @since 0.11.0
 */
export interface SendEmailBinding {
  send(message: CloudflarePayload): Promise<{ readonly messageId: string }>;
}

/**
 * The binding's documented limits: recipients across `to`, `cc` and `bcc`,
 * attachments, the whole message's size, and the custom headers (how many
 * that aren't `X-` headers, each name and value, and all of them together).
 *
 * @since 0.11.0
 */
export const limits = {
  recipients: 50,
  attachments: 32,
  messageBytes: 25 * 1024 * 1024,
  headers: 20,
  headerNameBytes: 100,
  headerValueBytes: 2048,
  headersBytes: 16 * 1024,
} as const;

/**
 * How {@link toSendError} reads a binding error code: the message was refused
 * and resending it unchanged will fail again (`Rejected`), the account is
 * over its sending rate or daily quota (`RateLimited`), or the service failed
 * (`Transport`).
 *
 * @since 0.11.0
 */
export const ErrorKind = Schema.Literals(["Rejected", "RateLimited", "Transport"]);

/**
 * The decoded type of the {@link ErrorKind} schema.
 *
 * @since 0.11.0
 */
export type ErrorKind = typeof ErrorKind.Type;

/**
 * Every error code the binding documents, by {@link ErrorKind}. A code not
 * listed here reads as `Transport`.
 *
 * @since 0.11.0
 */
export const errorCodes: Record.ReadonlyRecord<string, ErrorKind> = {
  E_VALIDATION_ERROR: "Rejected",
  E_FIELD_MISSING: "Rejected",
  E_TOO_MANY_RECIPIENTS: "Rejected",
  E_TOO_MANY_ATTACHMENTS: "Rejected",
  E_SENDER_NOT_VERIFIED: "Rejected",
  E_SENDER_DOMAIN_NOT_AVAILABLE: "Rejected",
  E_SENDER_DOMAIN_NOT_CONFIGURED: "Rejected",
  E_RECIPIENT_NOT_ALLOWED: "Rejected",
  E_RECIPIENT_PLAN_RESTRICTED: "Rejected",
  E_RECIPIENT_SUPPRESSED: "Rejected",
  E_ACCOUNT_SUSPENDED: "Rejected",
  E_CONTENT_TOO_LARGE: "Rejected",
  E_HEADER_NOT_ALLOWED: "Rejected",
  E_HEADER_USE_API_FIELD: "Rejected",
  E_HEADER_VALUE_INVALID: "Rejected",
  E_HEADER_VALUE_TOO_LONG: "Rejected",
  E_HEADER_NAME_INVALID: "Rejected",
  E_HEADERS_TOO_LARGE: "Rejected",
  E_HEADERS_TOO_MANY: "Rejected",
  E_RATE_LIMIT_EXCEEDED: "RateLimited",
  E_DAILY_LIMIT_EXCEEDED: "RateLimited",
  E_EMAIL_SENDING_NOT_READY: "Transport",
  E_DELIVERY_FAILED: "Transport",
  E_INTERNAL_SERVER_ERROR: "Transport",
};

/**
 * The {@link ErrorKind} of a binding error code.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import { CloudflareEmail } from "@thomasfosterau/effect-connect-cloudflare-email";
 *
 * assert.strictEqual(CloudflareEmail.errorKind("E_RECIPIENT_SUPPRESSED"), "Rejected");
 * assert.strictEqual(CloudflareEmail.errorKind("E_DAILY_LIMIT_EXCEEDED"), "RateLimited");
 * assert.strictEqual(CloudflareEmail.errorKind("E_SOMETHING_NEW"), "Transport");
 * ```
 *
 * @since 0.11.0
 */
export const errorKind = (code: string): ErrorKind =>
  Option.getOrElse(Record.get(errorCodes, code), (): ErrorKind => "Transport");

const PROVIDER = "cloudflare-email";

const record = (outcome: SendOutcome): Effect.Effect<void> =>
  recordSend({ channel: "email", provider: PROVIDER, outcome });

const address = (recipient: Recipient): CloudflareAddress =>
  Predicate.isString(recipient.name) && String.isNonEmpty(recipient.name)
    ? { email: recipient.email, name: recipient.name }
    : recipient.email;

const attachment = (file: Attachment): CloudflareAttachment => ({
  content: Base64.encode(file.content),
  filename: file.filename,
  type: file.contentType,
  disposition: "attachment",
});

/**
 * Map a core message onto the binding's structured message: recipients as
 * bare addresses or `{ email, name }`, attachments with their content
 * base64-encoded. The core's `tags` and `idempotencyKey` have no counterpart and are
 * left out; a `template` is refused by `send` before this is called.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import { Email } from "@thomasfosterau/effect-connect";
 * import { CloudflareEmail } from "@thomasfosterau/effect-connect-cloudflare-email";
 *
 * const payload = CloudflareEmail.toCloudflarePayload(new Email.EmailMessage({
 *   from: { email: Email.EmailAddress.make("noreply@example.com"), name: "Example" },
 *   to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *   subject: "Welcome",
 *   text: "Welcome aboard.",
 * }));
 *
 * assert.deepStrictEqual(payload.from, { email: "noreply@example.com", name: "Example" });
 * assert.deepStrictEqual(payload.to, ["reader@example.com"]);
 * ```
 *
 * @since 0.11.0
 */
export const toCloudflarePayload = (message: EmailMessage): CloudflarePayload => {
  const { cc, bcc, replyTo, text, html, attachments, headers } = message;
  return {
    from: address(message.from),
    to: Array.map(message.to, address),
    ...(cc && { cc: Array.map(cc, address) }),
    ...(bcc && { bcc: Array.map(bcc, address) }),
    ...(replyTo && { replyTo: address(replyTo) }),
    subject: message.subject,
    ...(text !== undefined && { text }),
    ...(html !== undefined && { html }),
    ...(attachments && { attachments: Array.map(attachments, attachment) }),
    ...(headers && { headers }),
  };
};

const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).length;

/**
 * Why the binding would refuse `message` for its size, count or headers,
 * checked without calling it, or `none` when it is within every
 * {@link limits | limit}. The size is the subject, bodies and decoded
 * attachments, a little under what Cloudflare counts.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Option from "effect/Option";
 * import { Email } from "@thomasfosterau/effect-connect";
 * import { CloudflareEmail } from "@thomasfosterau/effect-connect-cloudflare-email";
 *
 * const tooMany = CloudflareEmail.limitViolation(new Email.EmailMessage({
 *   from: { email: Email.EmailAddress.make("noreply@example.com") },
 *   to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *   cc: Array.from({ length: 50 }, (_, i) => ({ email: Email.EmailAddress.make(`cc${i}@example.com`) })),
 *   subject: "Hello",
 *   text: "Hello.",
 * }));
 * assert.ok(Option.isSome(tooMany));
 * ```
 *
 * @since 0.11.0
 */
export const limitViolation = (message: EmailMessage): Option.Option<string> => {
  const recipients = message.to.length + (message.cc?.length ?? 0) + (message.bcc?.length ?? 0);
  const files = message.attachments ?? [];
  const headers = Record.toEntries(message.headers ?? {});
  const size =
    byteLength(message.subject) +
    byteLength(message.text ?? "") +
    byteLength(message.html ?? "") +
    Array.reduce(files, 0, (total, file) => total + file.content.byteLength);
  const counted = Array.filter(headers, ([name]) => !name.toLowerCase().startsWith("x-"));
  const headersSize = Array.reduce(
    headers,
    0,
    (total, [name, value]) => total + byteLength(name) + byteLength(value),
  );
  return Array.findFirst(
    [
      [recipients > limits.recipients, `more than ${limits.recipients} recipients`],
      [files.length > limits.attachments, `more than ${limits.attachments} attachments`],
      [size > limits.messageBytes, "a message larger than 25 MiB"],
      [counted.length > limits.headers, `more than ${limits.headers} custom headers`],
      [
        Array.some(headers, ([name]) => byteLength(name) > limits.headerNameBytes),
        `a header name longer than ${limits.headerNameBytes} bytes`,
      ],
      [
        Array.some(headers, ([, value]) => byteLength(value) > limits.headerValueBytes),
        `a header value longer than ${limits.headerValueBytes} bytes`,
      ],
      [headersSize > limits.headersBytes, "custom headers larger than 16 KB"],
    ] as const,
    ([violated]) => violated,
  ).pipe(Option.map(([, reason]) => `Cloudflare Email refuses ${reason}`));
};

const codeOf = (cause: unknown): Option.Option<string> =>
  Predicate.hasProperty(cause, "code") && Predicate.isString(cause.code)
    ? Option.some(cause.code)
    : Option.none();

/**
 * The `EmailSendError` for what the binding's `send` rejected with: its
 * `code` and {@link ErrorKind} in the message, and the rejection as `cause`.
 * A `Transport` code (or a rejection with no code) is a `TransportFailure`;
 * any other code is `Rejected`, with no HTTP status and `rateLimited` for the
 * rate and daily limits. A `TypeError` without a code is the binding
 * refusing the message's shape, so `Rejected` too. The binding's own message
 * is left out of `message`, since it can name the recipient.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import { isRateLimited } from "@thomasfosterau/effect-connect/Errors";
 * import { CloudflareEmail } from "@thomasfosterau/effect-connect-cloudflare-email";
 *
 * const error = CloudflareEmail.toSendError(
 *   Object.assign(new Error("Too many sends"), { code: "E_RATE_LIMIT_EXCEEDED" }),
 * );
 * assert.ok(isRateLimited(error));
 * ```
 *
 * @since 0.11.0
 */
export const toSendError = (cause: unknown): EmailSendError =>
  Option.match(codeOf(cause), {
    onNone: () =>
      cause instanceof TypeError
        ? new EmailSendError({
            provider: PROVIDER,
            message: "Cloudflare Email refused the message's shape",
            reason: new Rejected({ status: Option.none() }),
            cause,
          })
        : new EmailSendError({
            provider: PROVIDER,
            message: "Cloudflare Email failed to send",
            reason: new TransportFailure(),
            cause,
          }),
    onSome: (code) => {
      const kind = errorKind(code);
      return new EmailSendError({
        provider: PROVIDER,
        message: `Cloudflare Email ${kind === "Transport" ? "failed" : "refused"} the send (${code}, ${kind})`,
        reason:
          kind === "Transport"
            ? new TransportFailure()
            : new Rejected({ status: Option.none(), rateLimited: kind === "RateLimited" }),
        cause,
      });
    },
  });

const outcomeOf = (error: EmailSendError): "rejected" | "unreachable" =>
  error.reason._tag === "TransportFailure" ? "unreachable" : "rejected";

const refusal = (message: string): EmailSendError =>
  new EmailSendError({ provider: PROVIDER, message, reason: new Refused() });

/** What every send span carries: the provider, never a recipient, subject or body. */
const SPAN = { attributes: { "effect_connect.provider": PROVIDER } };

/**
 * The core `EmailService` over `binding`. A message with a provider
 * `template`, or over the binding's {@link limits}, fails before the binding
 * is called. The binding has no batch call, so `sendBatch` sends one message
 * at a time and stops at the first failure (a rate limit included), leaving
 * the rest unsent. The binding takes no idempotency key, so a retried send
 * can deliver twice.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 * import { Email, EmailService } from "@thomasfosterau/effect-connect";
 * import { CloudflareEmail } from "@thomasfosterau/effect-connect-cloudflare-email";
 *
 * // A stand-in for the Worker's `env.EMAIL`.
 * const binding: CloudflareEmail.SendEmailBinding = {
 *   send: () => Promise.resolve({ messageId: "msg-1" }),
 * };
 *
 * const result = await Effect.runPromise(
 *   EmailService.send(new Email.EmailMessage({
 *     from: { email: Email.EmailAddress.make("noreply@example.com") },
 *     to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *     subject: "Welcome",
 *     text: "Welcome aboard.",
 *   })).pipe(Effect.provide(CloudflareEmail.layer(binding))),
 * );
 * assert.deepStrictEqual(result.id, Option.some("msg-1"));
 * ```
 *
 * @since 0.11.0
 */
export const layer = (binding: SendEmailBinding): Layer.Layer<EmailService> => {
  const send = Effect.fn(
    "CloudflareEmail.send",
    SPAN,
  )(function* (message: EmailMessage) {
    if (message.template !== undefined) {
      yield* record("rejected");
      return yield* refusal("Cloudflare Email has no stored templates; render the message first");
    }
    const violation = limitViolation(message);
    if (Option.isSome(violation)) {
      yield* record("rejected");
      return yield* refusal(violation.value);
    }
    const payload = toCloudflarePayload(message);
    const { messageId } = yield* Effect.tryPromise({
      try: () => binding.send(payload),
      catch: toSendError,
    }).pipe(Effect.tapError((error) => record(outcomeOf(error))));
    yield* record("accepted");

    const result: EmailSendResult = { id: Option.some(messageId) };
    return result;
  });
  const sendBatch = (messages: ReadonlyArray<EmailMessage>) =>
    Effect.forEach(messages, send, { concurrency: 1 });
  return Layer.succeed(EmailService, { send, sendBatch });
};

/**
 * The sender used when the Worker has no `send_email` binding: every send
 * **succeeds** without sending, and logs the subject only. Safe only while
 * the mail is advisory.
 *
 * @since 0.11.0
 */
export const noop: Layer.Layer<EmailService> = Layer.succeed(
  EmailService,
  // Never the recipient (PII) or the body (a verification URL is the token).
  droppingSender<EmailMessage>(
    (message) =>
      `[effect-connect-cloudflare-email] no EMAIL binding; dropping "${message.subject}"`,
    { channel: "email", provider: PROVIDER },
  ),
);

/**
 * The env {@link resolveTransport} reads: the Worker's `EMAIL` `send_email`
 * binding, if any.
 *
 * @since 0.11.0
 */
export interface CloudflareEmailEnv {
  readonly EMAIL?: SendEmailBinding;
}

/**
 * Pick the transport for a Worker's environment: the live sender over
 * `env.EMAIL` when it is bound, the logging {@link noop} when it is not.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import { Email, EmailService } from "@thomasfosterau/effect-connect";
 * import { CloudflareEmail } from "@thomasfosterau/effect-connect-cloudflare-email";
 *
 * // No `EMAIL` binding: the no-op transport, which logs the subject and succeeds.
 * const result = Effect.runSync(
 *   EmailService.send(new Email.EmailMessage({
 *     from: { email: Email.EmailAddress.make("noreply@example.com") },
 *     to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *     subject: "Welcome",
 *   })).pipe(Effect.provide(CloudflareEmail.resolveTransport({}))),
 * );
 * assert.strictEqual(result.dropped, true);
 * ```
 *
 * @since 0.11.0
 */
export const resolveTransport = (env: CloudflareEmailEnv): Layer.Layer<EmailService> =>
  Option.match(Option.fromNullishOr(env.EMAIL), { onNone: () => noop, onSome: layer });
