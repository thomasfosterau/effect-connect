/**
 * The email message model, provider-agnostic: a provider maps it onto its
 * wire format and never leaks its own vocabulary back into it.
 *
 * @module Email
 * @since 0.1.0
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { EmailValidationError } from "./Errors.ts";
import { issueLines } from "./internal/issues.ts";

// RFC 5322 `atext` (RFC 6531 adds non-ASCII, less controls and spaces).
const atext = globalThis.String
  .raw`(?:[\w!#$%&'*+\-/=?^\x60{|}~]|[^\x00-\x7F\p{Cc}\p{Z}\u2028\u2029])`;
// A letter or digit of a domain label, ASCII or an IDN U-label's.
const labelChar = globalThis.String.raw`(?:[A-Za-z0-9]|[^\x00-\x7F\p{Cc}\p{Z}\u2028\u2029])`;
const label = `${labelChar}(?:(?:${labelChar}|-)*${labelChar})?`;
const addressPattern = new RegExp(`^${atext}+(?:\\.${atext}+)*@${label}(?:\\.${label})+$`, "u");

/**
 * An email address: a syntactic check only, `local@domain.tld`.
 * Deliverability is the provider's verdict.
 *
 * The local part is an unquoted RFC 5321 dot-string (`atext` words joined by
 * single dots, non-ASCII allowed as in RFC 6531), and the domain is dotted
 * labels of letters, digits and inner hyphens (IDN labels in Unicode
 * allowed). Quoted local parts, domain literals, whitespace, control
 * characters and the address-list specials (`<`, `>`, `,`, `;`, `:`, `"`,
 * `(`, `)`, `[`, `]`, `\`) are rejected, so a decoded address is always a
 * single address when a provider writes it into a header.
 *
 * Branded (since 0.14.0): a plain `string` is not an `EmailAddress`. Decode
 * one, or make one with `EmailAddress.make("ada@example.com")`, which throws
 * on an invalid address.
 *
 * @since 0.1.0
 */
export const EmailAddress = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(addressPattern, {
      title: "EmailAddress",
      description: "an email address of the form local@domain.tld",
    }),
  ),
  Schema.brand("EmailAddress"),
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

// An RFC 5322 phrase of `atext` words (RFC 6532 adds non-ASCII), single-spaced.
const plainPhrase =
  /^[\w!#$%&'*+\-/=?^`{|}~\u0080-\u{10FFFF}]+(?: [\w!#$%&'*+\-/=?^`{|}~\u0080-\u{10FFFF}]+)*$/u;
const controlCharacters = /[\p{Cc}\u2028\u2029]/gu;

const formatDisplayName = (name: string): string => {
  const flat = name.replace(controlCharacters, " ");
  return plainPhrase.test(flat) ? flat : `"${flat.replace(/[\\"]/g, "\\$&")}"`;
};

/**
 * A recipient as one RFC 5322 address, for a provider to write into a
 * header or an API field: `Name <address>` when it has a non-empty display
 * name, else the bare address. A name that isn't a plain phrase (`atext`
 * words, single-spaced) is written as a quoted-string, with `\` and `"`
 * escaped, so `,`, `<` or `;` in it can't add an address. Control
 * characters become spaces.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import { Email } from "@thomasfosterau/effect-connect";
 *
 * assert.strictEqual(
 *   Email.formatAddress({ email: Email.EmailAddress.make("ada@example.com"), name: "Lovelace, Ada" }),
 *   '"Lovelace, Ada" <ada@example.com>',
 * );
 * assert.strictEqual(Email.formatAddress({ email: Email.EmailAddress.make("ada@example.com") }), "ada@example.com");
 * ```
 *
 * @since 0.9.0
 */
export const formatAddress = (recipient: Recipient): string =>
  Option.match(Option.filter(Option.fromUndefinedOr(recipient.name), String.isNonEmpty), {
    onNone: () => recipient.email,
    onSome: (name) => `${formatDisplayName(name)} <${recipient.email}>`,
  });

/**
 * Text written into a single header line (a subject, a custom header's value,
 * an attachment's filename or content type): no control characters or line
 * and paragraph separators, so it can't start a new header line, and at most
 * 998 characters, RFC 5322's line limit.
 *
 * @since 0.10.0
 */
export const HeaderText = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[^\p{Cc}\u2028\u2029]*$/u, {
      title: "HeaderText",
      description: "single-line text without control characters or line breaks",
    }),
    Schema.isMaxLength(998),
  ),
);
/**
 * The decoded type of the {@link HeaderText} schema.
 *
 * @since 0.10.0
 */
export type HeaderText = typeof HeaderText.Type;

/**
 * The headers the structured fields of an {@link EmailMessage} own, lower-cased.
 * A custom header may not set one, so `bcc` and the rest stay the only way to
 * address a message, and {@link recipientAddresses} names every recipient.
 *
 * @since 0.10.0
 */
export const reservedHeaderNames: HashSet.HashSet<string> = HashSet.make(
  "from",
  "to",
  "cc",
  "bcc",
  "reply-to",
  "sender",
  "subject",
  "date",
  "message-id",
  "return-path",
  "content-type",
  "content-transfer-encoding",
  "mime-version",
);

const headerNamePattern = /^[!-9;-~]+$/;

/**
 * Whether `name` may name a custom header: RFC 5322 `ftext` (printable ASCII
 * but `:`), and none of the {@link reservedHeaderNames}, compared
 * case-insensitively.
 *
 * @since 0.10.0
 */
export const isHeaderName = (name: string): boolean =>
  headerNamePattern.test(name) && !HashSet.has(reservedHeaderNames, name.toLowerCase());

/**
 * A custom header's name, as {@link isHeaderName} allows.
 *
 * @since 0.10.0
 */
export const HeaderName = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter(isHeaderName, {
      identifier: "HeaderName",
      title: "HeaderName",
      description: "a header name of printable ASCII without a colon, not one the message sets",
    }),
  ),
);
/**
 * The decoded type of the {@link HeaderName} schema.
 *
 * @since 0.10.0
 */
export type HeaderName = typeof HeaderName.Type;

/**
 * A content id (RFC 2392) without its angle brackets: printable ASCII but
 * `<`, `>` and space, at most 250 characters. An HTML body refers to an
 * inline attachment as `cid:<contentId>`.
 *
 * @since 0.11.0
 */
export const ContentId = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[!-;=?-~]+$/, {
      title: "ContentId",
      description: "a content id of printable ASCII without angle brackets or spaces",
    }),
    Schema.isMaxLength(250),
  ),
);
/**
 * The decoded type of the {@link ContentId} schema.
 *
 * @since 0.11.0
 */
export type ContentId = typeof ContentId.Type;

/**
 * An attachment. `content` is the file's bytes (since 0.14.0; before, a
 * base64 string), which encode as base64 on the wire; `filename`
 * and `contentType` are {@link HeaderText} (since 0.10.0). With a
 * `contentId` (since 0.11.0) it is inline: an image the HTML body shows as
 * `<img src="cid:<contentId>">` rather than a file to download.
 *
 * @since 0.1.0
 */
export const Attachment = Schema.Struct({
  filename: HeaderText,
  content: Schema.Uint8ArrayFromBase64,
  contentType: HeaderText,
  contentId: Schema.optionalKey(ContentId),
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
 * An idempotency key: non-empty and at most 256 characters, Resend's limit.
 *
 * @since 0.10.0
 */
export const IdempotencyKey = Schema.NonEmptyString.pipe(Schema.check(Schema.isMaxLength(256)));
/**
 * The decoded type of the {@link IdempotencyKey} schema.
 *
 * @since 0.10.0
 */
export type IdempotencyKey = typeof IdempotencyKey.Type;

const MAX_IDEMPOTENCY_KEY = 256;

class DigestFailed extends Schema.TaggedError<DigestFailed, { readonly brand: unique symbol }>()(
  "DigestFailed",
  { cause: Schema.Defect() },
) {}

const sha256Hex = (text: string): Effect.Effect<string> =>
  Effect.map(
    // WebCrypto's SHA-256 does not reject on a string's bytes.
    Effect.orDie(
      Effect.tryPromise({
        try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
        catch: (cause) => new DigestFailed({ cause }),
      }),
    ),
    (digest) => Hex.encode(new Uint8Array(digest)),
  );

/**
 * `key` as an {@link IdempotencyKey}: unchanged when it fits in 256
 * characters, else `sha256:` and the hex SHA-256 of it, so a long key stays
 * stable and distinct instead of failing the send.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import { Email } from "@thomasfosterau/effect-connect";
 *
 * void Effect.runPromise(Email.fitIdempotencyKey("x".repeat(300))).then((key) => {
 *   assert.strictEqual(key.length, "sha256:".length + 64);
 * });
 * ```
 *
 * @since 0.10.0
 */
export const fitIdempotencyKey = (key: string): Effect.Effect<IdempotencyKey> =>
  String.isNonEmpty(key) && key.length <= MAX_IDEMPOTENCY_KEY
    ? Effect.succeed(key)
    : Effect.map(sha256Hex(key), (hex) => `sha256:${hex}`);

/**
 * One idempotency key for a batch whose messages each carry one: `batch:`
 * and the hex SHA-256 of the keys in order, so a retried batch of the same
 * messages has the same key and any change to it a different one.
 *
 * @since 0.10.0
 */
export const batchIdempotencyKey = (
  keys: Array.NonEmptyReadonlyArray<string>,
): Effect.Effect<IdempotencyKey> =>
  Effect.map(
    sha256Hex(Array.map(keys, (key) => `${key.length}:${key}`).join("")),
    (hex) => `batch:${hex}`,
  );

/**
 * One message to send: rendered (`text` and / or `html`), or a reference to
 * a `template` the provider renders, which excludes `text` and `html`.
 *
 * Every provider expects one of `text`, `html` or `template`; the schema does
 * not require one, but it does reject a `template` alongside a body. A
 * provider that cannot send provider-side templates fails the send before any
 * request. `headers` are custom headers to set on the outgoing message,
 * named by a {@link HeaderName} (so none sets an address) with a
 * {@link HeaderText} value, as is `subject`;
 * `tags` are provider-side labels for analytics (SendGrid categories, Resend
 * tags). With a `template`, `subject` overrides the template's own default
 * where the provider has one. `idempotencyKey` (since 0.7.0) names the send:
 * a provider that supports keys (Resend, for 24 hours, up to 256 characters)
 * sends a retried message with the same key once; one that doesn't ignores it.
 * A key is at most 256 characters (since 0.10.0).
 *
 * A class (since 0.14.0): build one with `new EmailMessage({ ... })` or
 * `EmailMessage.make`, which check it, or decode one with
 * {@link decodeEmailMessage}. It encodes to the same JSON as before.
 *
 * @since 0.1.0
 */
export class EmailMessage extends Schema.Class<EmailMessage, { readonly brand: unique symbol }>(
  "EmailMessage",
)(
  Schema.Struct({
    from: Recipient,
    to: Schema.NonEmptyArray(Recipient),
    cc: Schema.optionalKey(Schema.Array(Recipient)),
    bcc: Schema.optionalKey(Schema.Array(Recipient)),
    replyTo: Schema.optionalKey(Recipient),
    subject: HeaderText,
    text: Schema.optionalKey(Schema.String),
    html: Schema.optionalKey(Schema.String),
    template: Schema.optionalKey(EmailProviderTemplate),
    attachments: Schema.optionalKey(Schema.Array(Attachment)),
    // Checked on the whole record: a `Record` keyed by `HeaderName` would drop a
    // refused key silently rather than fail.
    headers: Schema.optionalKey(
      Schema.Record(Schema.String, HeaderText).pipe(
        Schema.check(
          Schema.makeFilter((headers) => Array.every(Record.keys(headers), isHeaderName), {
            identifier: "EmailHeaders",
            title: "EmailHeaders",
            description: "custom headers named by HeaderName",
          }),
        ),
      ),
    ),
    tags: Schema.optionalKey(Schema.Array(Schema.String)),
    idempotencyKey: Schema.optionalKey(IdempotencyKey),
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
  ),
) {}

/**
 * What a provider answers for one accepted message: the provider's message
 * id when it gives one (Resend always does; SendGrid's `X-Message-Id` header
 * is present on real responses but nothing guarantees it). Encodes as an
 * optional `id` key, so a result serialises as plain JSON.
 *
 * `dropped` (since 0.10.0) marks a send that a no-op transport dropped for
 * want of a credential: nothing was sent, so a caller that records sends
 * must not record it as accepted. *
 * @since 0.1.0
 */
export const EmailSendResult = Schema.Struct({
  id: Schema.OptionFromOptionalKey(Schema.String),
  dropped: Schema.optionalKey(Schema.Literal(true)),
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
  Array.map(
    Array.flatten([message.to, message.cc ?? [], message.bcc ?? []]),
    (recipient) => recipient.email,
  );
