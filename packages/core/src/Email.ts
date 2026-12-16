/**
 * The email message model, provider-agnostic: a provider maps it onto its
 * wire format and never leaks its own vocabulary back into it.
 *
 * @module Email
 * @since 0.1.0
 */

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { EmailValidationError } from "./Errors.ts";
import { issueLines } from "./internal/issues.ts";

/**
 * An email address: a syntactic check only (`local@domain.tld`).
 * Deliverability is the provider's verdict.
 *
 * @since 0.1.0
 */
export const EmailAddress = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, {
      title: "EmailAddress",
      description: "an email address of the form local@domain.tld",
    }),
  ),
);
/**
 * The decoded type of the {@link EmailAddress} schema.
 *
 * @since 0.1.0
 */
export type EmailAddress = typeof EmailAddress.Type;

/**
 * A display name: any text without control characters (CR, LF, tab and the
 * rest of Unicode's `Cc`) or line and paragraph separators, so it can't start
 * a new header line. A provider still quotes it when it writes an address.
 *
 * @since 0.8.0
 */
export const DisplayName = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[^\p{Cc}\u2028\u2029]*$/u, {
      title: "DisplayName",
      description: "a display name without control characters or line breaks",
    }),
  ),
);
/**
 * The decoded type of the {@link DisplayName} schema.
 *
 * @since 0.8.0
 */
export type DisplayName = typeof DisplayName.Type;

/**
 * A recipient (or sender): an address with an optional display name.
 *
 * @since 0.1.0
 */
export const Recipient = Schema.Struct({
  email: EmailAddress,
  name: Schema.optionalKey(DisplayName),
});
/**
 * The decoded type of the {@link Recipient} schema.
 *
 * @since 0.1.0
 */
export type Recipient = typeof Recipient.Type;

/**
 * An attachment. `content` is the file's bytes, base64-encoded.
 *
 * @since 0.1.0
 */
export const Attachment = Schema.Struct({
  filename: Schema.String,
  content: Schema.String,
  contentType: Schema.String,
});
/**
 * The decoded type of the {@link Attachment} schema.
 *
 * @since 0.1.0
 */
export type Attachment = typeof Attachment.Type;

/**
 * A template stored and rendered at the provider (a Resend or SendGrid
 * template), referenced by `id` (or a provider alias), with the values for
 * its variables.
 *
 * @since 0.4.0
 */
export const EmailProviderTemplate = Schema.Struct({
  id: Schema.NonEmptyString,
  variables: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite])),
  ),
});
/**
 * The decoded type of the {@link EmailProviderTemplate} schema.
 *
 * @since 0.4.0
 */
export type EmailProviderTemplate = typeof EmailProviderTemplate.Type;

/**
 * One message to send: rendered (`text` and / or `html`), or a reference to
 * a `template` the provider renders, which excludes `text` and `html`.
 *
 * Every provider expects one of `text`, `html` or `template`; the schema does
 * not require one, but it does reject a `template` alongside a body. A
 * provider that cannot send provider-side templates fails the send before any
 * request. `headers` are custom headers to set on the outgoing message;
 * `tags` are provider-side labels for analytics (SendGrid categories, Resend
 * tags). With a `template`, `subject` overrides the template's own default
 * where the provider has one. `idempotencyKey` (since 0.7.0) names the send:
 * a provider that supports keys (Resend, for 24 hours, up to 256 characters)
 * sends a retried message with the same key once; one that doesn't ignores it.
 *
 * @since 0.1.0
 */
export const EmailMessage = Schema.Struct({
  from: Recipient,
  to: Schema.NonEmptyArray(Recipient),
  cc: Schema.optionalKey(Schema.Array(Recipient)),
  bcc: Schema.optionalKey(Schema.Array(Recipient)),
  replyTo: Schema.optionalKey(Recipient),
  subject: Schema.String,
  text: Schema.optionalKey(Schema.String),
  html: Schema.optionalKey(Schema.String),
  template: Schema.optionalKey(EmailProviderTemplate),
  attachments: Schema.optionalKey(Schema.Array(Attachment)),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  idempotencyKey: Schema.optionalKey(Schema.NonEmptyString),
}).pipe(
  Schema.check(
    Schema.makeFilter(
      (message) =>
        message.template === undefined ||
        (message.text === undefined && message.html === undefined),
      {
        identifier: "EmailMessageTemplateWithoutBody",
        title: "EmailMessage",
        description: "a message with a provider template carries no text or html",
      },
    ),
  ),
);
/**
 * The decoded type of the {@link EmailMessage} schema.
 *
 * @since 0.1.0
 */
export type EmailMessage = typeof EmailMessage.Type;

/**
 * What a provider answers for one accepted message: the provider's message
 * id when it gives one (Resend always does; SendGrid's `X-Message-Id` header
 * is present on real responses but nothing guarantees it). Encodes as an
 * optional `id` key, so a result serialises as plain JSON.
 *
 * @since 0.1.0
 */
export const EmailSendResult = Schema.Struct({
  id: Schema.OptionFromOptionalKey(Schema.String),
});
/**
 * The decoded type of the {@link EmailSendResult} schema.
 *
 * @since 0.1.0
 */
export type EmailSendResult = typeof EmailSendResult.Type;

/**
 * Decode an untrusted value into an {@link EmailMessage}, failing with an
 * {@link EmailValidationError} that lists each issue as one line.
 *
 * The typed `send` needs no validation — the type is the contract — so this
 * is for the boundary where a message is assembled from request input,
 * queue payloads or configuration.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Exit from "effect/Exit";
 * import { Email } from "@thomasfosterau/effect-connect";
 *
 * const valid = Effect.runSyncExit(
 *   Email.decodeEmailMessage({
 *     from: { email: "noreply@example.com" },
 *     to: [{ email: "reader@example.com" }],
 *     subject: "Welcome",
 *   }),
 * );
 * assert.ok(Exit.isSuccess(valid));
 *
 * const invalid = Effect.runSyncExit(
 *   Email.decodeEmailMessage({ from: { email: "not-an-address" }, to: [], subject: "Welcome" }),
 * );
 * assert.ok(Exit.isFailure(invalid));
 * ```
 *
 * @since 0.1.0
 */
export const decodeEmailMessage = (
  input: unknown,
): Effect.Effect<EmailMessage, EmailValidationError> =>
  Schema.decodeUnknownEffect(EmailMessage, { errors: "all" })(input).pipe(
    Effect.mapError(
      (error) =>
        new EmailValidationError({
          message: "The email message is invalid",
          issues: issueLines(error),
        }),
    ),
  );

/**
 * Every address a message is delivered to: `to`, `cc` and `bcc`, in that order.
 *
 * @since 0.1.0
 */
export const recipientAddresses = (message: EmailMessage): ReadonlyArray<EmailAddress> =>
  [...message.to, ...(message.cc ?? []), ...(message.bcc ?? [])].map(
    (recipient) => recipient.email,
  );
