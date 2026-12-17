/**
 * The failures the channel contracts (`EmailService`, `SmsService`,
 * `WhatsAppService`, `PushService`) admit, and the vendor-body bound every provider applies
 * to them.
 *
 * All are schema-backed (`Schema.TaggedError`), so they serialise across a
 * queue or a Worker binding and pattern-match on `_tag`.
 *
 * @module Errors
 * @since 0.1.0
 */

import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

/**
 * How many characters of a vendor's error body a send error carries. A vendor
 * error can echo request context back, so a provider never embeds one
 * unbounded ({@link truncateUpstreamBody}).
 *
 * @since 0.1.0
 */
export const UPSTREAM_BODY_LIMIT = 200;

/**
 * Bound a vendor error body before it can reach a log line: its first
 * {@link UPSTREAM_BODY_LIMIT} characters, counted by code point so the cut
 * never splits a surrogate pair (since 0.11.0; before, by UTF-16 unit).
 *
 * @since 0.1.0
 */
export const truncateUpstreamBody = (body: string): string =>
  Arr.take(Arr.fromIterable(body), UPSTREAM_BODY_LIMIT).join("");

/** A send error's `retryAfter`: optional when constructed, `none` by default. */
const RetryAfter = Schema.OptionFromOptionalKey(Schema.DurationFromMillis).pipe(
  Schema.withConstructorDefault(Effect.succeed(Option.none<Duration.Duration>())),
);

/**
 * The fields every channel's send error carries. Each channel keeps its own
 * tag, so a caller can branch on it; the shape is shared, and serialises the
 * same for every channel.
 */
const sendErrorFields = {
  provider: Schema.String,
  message: Schema.String,
  status: Schema.OptionFromOptionalKey(Schema.Int),
  rateLimited: Schema.optionalKey(Schema.Boolean),
  retryAfter: RetryAfter,
  cause: Schema.optionalKey(Schema.Defect()),
};

/** The fields every boundary decoder's validation error carries. */
const issuesFields = {
  message: Schema.String,
  issues: Schema.Array(Schema.String),
};

/**
 * A provider failed to send. `provider` names which one; `status` is the
 * vendor's HTTP status when it answered at all (transport failures carry
 * `none`; it encodes as an optional key, so the error serialises as plain
 * JSON); `message` is a one-line summary safe to log; `cause` is the
 * underlying error for diagnostics. The vendor refused for rate: `rateLimited` (also implied by a 429; read
 * it with {@link isRateLimited}), and `retryAfter` is the wait its
 * `Retry-After` asked for, when it sent one.
 *
 * @since 0.1.0
 */
export class EmailSendError extends Schema.TaggedError<
  EmailSendError,
  { readonly brand: unique symbol }
>()("EmailSendError", sendErrorFields) {}

/**
 * An untrusted value did not decode as an `EmailMessage`
 * (`decodeEmailMessage`). `issues` lists each schema issue as one line.
 *
 * @since 0.1.0
 */
export class EmailValidationError extends Schema.TaggedError<
  EmailValidationError,
  { readonly brand: unique symbol }
>()("EmailValidationError", issuesFields) {}

/**
 * An SMS provider failed to send. The same shape as {@link EmailSendError}:
 * `provider` names which one; `status` is the vendor's HTTP status when it
 * answered at all (`none` for transport failures, and for a send refused
 * before any request was made); `message` is a one-line summary safe to log
 * (never the message body, which is often a one-time code); `cause` is the
 * underlying error for diagnostics. The vendor refused for rate: `rateLimited` (also implied by a 429; read
 * it with {@link isRateLimited}), and `retryAfter` is the wait its
 * `Retry-After` asked for, when it sent one.
 *
 * @since 0.1.0
 */
export class SmsSendError extends Schema.TaggedError<
  SmsSendError,
  { readonly brand: unique symbol }
>()("SmsSendError", sendErrorFields) {}

/**
 * An untrusted value did not decode as an `SmsMessage`
 * (`decodeSmsMessage`). `issues` lists each schema issue as one line.
 *
 * @since 0.1.0
 */
export class SmsValidationError extends Schema.TaggedError<
  SmsValidationError,
  { readonly brand: unique symbol }
>()("SmsValidationError", issuesFields) {}

/**
 * A WhatsApp provider failed to send. The same shape as {@link SmsSendError}:
 * `provider` names which one; `status` is the vendor's HTTP status when it
 * answered at all (`none` for transport failures, and for a send refused
 * before any request was made); `message` is a one-line summary safe to log
 * (never the message body nor a template's variables, either of which can
 * carry a one-time code); `cause` is the underlying error for diagnostics. The vendor refused for rate: `rateLimited` (also implied by a 429; read
 * it with {@link isRateLimited}), and `retryAfter` is the wait its
 * `Retry-After` asked for, when it sent one.
 *
 * @since 0.1.0
 */
export class WhatsAppSendError extends Schema.TaggedError<
  WhatsAppSendError,
  { readonly brand: unique symbol }
>()("WhatsAppSendError", sendErrorFields) {}

/**
 * An untrusted value did not decode as a `WhatsAppMessage`
 * (`decodeWhatsAppMessage`). `issues` lists each schema issue as one line.
 *
 * @since 0.1.0
 */
export class WhatsAppValidationError extends Schema.TaggedError<
  WhatsAppValidationError,
  { readonly brand: unique symbol }
>()("WhatsAppValidationError", issuesFields) {}

/**
 * A Web Push provider failed to send. The same shape as {@link SmsSendError}
 * (never naming the endpoint, which is a capability, nor the payload), plus
 * `gone`: the push service answered 404 or 410, so the subscription has
 * expired or been unsubscribed and should be deleted. Read it with
 * {@link isGone}.
 *
 * @since 0.11.0
 */
export class PushSendError extends Schema.TaggedError<
  PushSendError,
  { readonly brand: unique symbol }
>()("PushSendError", { ...sendErrorFields, gone: Schema.optionalKey(Schema.Boolean) }) {}

/**
 * An untrusted value did not decode as a `PushMessage`
 * (`decodePushMessage`). `issues` lists each schema issue as one line.
 *
 * @since 0.11.0
 */
export class PushValidationError extends Schema.TaggedError<
  PushValidationError,
  { readonly brand: unique symbol }
>()("PushValidationError", issuesFields) {}

/**
 * Whether a push failed because its subscription is gone (a 404 or 410
 * from the push service): delete the subscription rather than retry.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Option from "effect/Option";
 * import { PushSendError, isGone } from "@thomasfosterau/effect-connect/Errors";
 *
 * const error = new PushSendError({ provider: "x", message: "gone", status: Option.some(410) });
 * assert.strictEqual(isGone(error), true);
 * ```
 *
 * @since 0.11.0
 */
export const isGone = (error: PushSendError): boolean =>
  error.gone === true || Option.contains(error.status, 404) || Option.contains(error.status, 410);

/**
 * An email template could not render: its data did not decode against the
 * template's schema, or no locale it supports matches the one asked for.
 * `issues` lists each problem as one line.
 *
 * @since 0.4.0
 */
export class EmailTemplateError extends Schema.TaggedError<
  EmailTemplateError,
  { readonly brand: unique symbol }
>()("EmailTemplateError", issuesFields) {}

/**
 * A failure of any channel's `send`.
 *
 * @since 0.11.0
 */
export type SendError = EmailSendError | SmsSendError | WhatsAppSendError | PushSendError;

/**
 * Whether a provider refused a send for rate: a 429, or a provider's own
 * rate-limit code (`rateLimited`).
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Option from "effect/Option";
 * import { EmailSendError, isRateLimited } from "@thomasfosterau/effect-connect/Errors";
 *
 * const error = new EmailSendError({ provider: "x", message: "slow down", status: Option.some(429) });
 * assert.strictEqual(isRateLimited(error), true);
 * ```
 *
 * @since 0.11.0
 */
export const isRateLimited = (error: SendError): boolean =>
  error.rateLimited === true || Option.contains(error.status, 429);

/**
 * `fallback`, except that after a send error that names a wait
 * (`retryAfter`, from the vendor's `Retry-After`) the next attempt waits that
 * long instead. Providers never retry; this is for the caller who does.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 * import * as Schedule from "effect/Schedule";
 * import { EmailService } from "@thomasfosterau/effect-connect";
 * import { isRateLimited, retryAfterSchedule } from "@thomasfosterau/effect-connect/Errors";
 *
 * const send = Effect.gen(function* () {
 *   const email = yield* EmailService.EmailService;
 *   return yield* email.send({
 *     from: { email: "noreply@example.com" },
 *     to: [{ email: "reader@example.com" }],
 *     subject: "Hello",
 *     text: "Hello.",
 *   });
 * }).pipe(
 *   Effect.retry({
 *     schedule: retryAfterSchedule(Schedule.exponential("1 second")),
 *     times: 3,
 *     while: isRateLimited,
 *   }),
 * );
 * void send;
 * ```
 *
 * @since 0.11.0
 */
export const retryAfterSchedule = <Output, Error, Env>(
  fallback: Schedule.Schedule<Output, unknown, Error, Env>,
): Schedule.Schedule<Output, SendError, Error, Env> => {
  const schedule: Schedule.Schedule<Output, SendError, Error, Env> = fallback;
  return schedule.pipe(
    Schedule.modifyDelay(({ input, duration }) =>
      Effect.succeed(Option.getOrElse(input.retryAfter, (): Duration.Duration => duration)),
    ),
  );
};
