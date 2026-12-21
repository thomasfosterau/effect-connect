/**
 * The SMS message model, provider-agnostic: provider-only concepts stay in
 * that provider's configuration.
 *
 * @module Sms
 * @since 0.1.0
 */

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SmsValidationError } from "./Errors.ts";
import { issueLines } from "./internal/issues.ts";

/**
 * A phone number in E.164 form: `+`, a country code and the subscriber
 * number, 15 digits at most, no spaces or punctuation. A syntactic check
 * only; whether the number can receive SMS is the provider's verdict.
 *
 * Branded (since 0.14.0): decode one, or make one with
 * `PhoneNumber.make("+61412345678")`, which throws on an invalid number.
 *
 * @since 0.1.0
 */
export const PhoneNumber = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\+[1-9]\d{1,14}$/, {
      title: "PhoneNumber",
      description: "an E.164 phone number such as +61412345678",
    }),
  ),
  Schema.brand("PhoneNumber"),
);
/**
 * The decoded type of the {@link PhoneNumber} schema.
 *
 * @since 0.1.0
 */
export type PhoneNumber = typeof PhoneNumber.Type;

/**
 * Who an SMS is from: an E.164 number, a short code (digits only) or an
 * alphanumeric sender ID (at most 11 letters, digits and spaces). Which of
 * these a destination country accepts is the provider's and carrier's
 * verdict, not the schema's.
 *
 * Branded (since 0.14.0): make one with `SmsSender.make("Example")`.
 *
 * @since 0.1.0
 */
export const SmsSender = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^(?:\+[1-9]\d{1,14}|[A-Za-z0-9 ]{1,11})$/, {
      title: "SmsSender",
      description: "an E.164 phone number, a short code or an alphanumeric sender ID",
    }),
  ),
  Schema.brand("SmsSender"),
);
/**
 * The decoded type of the {@link SmsSender} schema.
 *
 * @since 0.1.0
 */
export type SmsSender = typeof SmsSender.Type;

/**
 * One SMS to send: one recipient, a non-empty body.
 *
 * `from` is optional: a provider configured with a default sender (Twilio's
 * `from` or Messaging Service) fills it in, and a message's own `from` wins
 * over that default.
 *
 * A class (since 0.14.0): build one with `new SmsMessage({ ... })`, or
 * decode one. It encodes to the same JSON as before.
 *
 * @since 0.1.0
 */
export class SmsMessage extends Schema.Class<SmsMessage, { readonly brand: unique symbol }>(
  "SmsMessage",
)({
  to: PhoneNumber,
  from: Schema.optionalKey(SmsSender),
  body: Schema.NonEmptyString,
}) {}

/**
 * What a provider answers for one accepted SMS: the provider's message id
 * when it gives one (Twilio's `SM…` SID). Encodes as an optional `id` key,
 * so a result serialises as plain JSON.
 *
 * `dropped` (since 0.10.0) marks a send that a no-op transport dropped for
 * want of a credential: nothing was sent, so a caller that records sends
 * must not record it as accepted. *
 * @since 0.1.0
 */
export const SmsSendResult = Schema.Struct({
  id: Schema.OptionFromOptionalKey(Schema.String),
  dropped: Schema.optionalKey(Schema.Literal(true)),
});
/**
 * The decoded type of the {@link SmsSendResult} schema.
 *
 * @since 0.1.0
 */
export type SmsSendResult = typeof SmsSendResult.Type;

/**
 * Decode an untrusted value into an {@link SmsMessage}, failing with an
 * {@link SmsValidationError} that lists each issue as one line.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Exit from "effect/Exit";
 * import { Sms } from "@thomasfosterau/effect-connect";
 *
 * const valid = Effect.runSyncExit(
 *   Sms.decodeSmsMessage({ to: "+61412345678", from: "Example", body: "Your code is 123456" }),
 * );
 * assert.ok(Exit.isSuccess(valid));
 *
 * const invalid = Effect.runSyncExit(Sms.decodeSmsMessage({ to: "0412 345 678", body: "" }));
 * assert.ok(Exit.isFailure(invalid));
 * ```
 *
 * @since 0.1.0
 */
export const decodeSmsMessage = (input: unknown): Effect.Effect<SmsMessage, SmsValidationError> =>
  Schema.decodeUnknownEffect(SmsMessage, { errors: "all" })(input).pipe(
    Effect.mapError(
      (error) =>
        new SmsValidationError({
          message: "The SMS message is invalid",
          issues: issueLines(error),
        }),
    ),
  );
