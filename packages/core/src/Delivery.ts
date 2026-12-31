/**
 * What a provider reports about a message after it accepted it, normalised
 * across providers, and the request and error types its webhook verifiers
 * share. Each provider package verifies and decodes its own callbacks
 * (`Resend`'s `Webhook`, `Twilio`'s `Webhook`) into a {@link DeliveryEvent};
 * `Dispatch.recordDelivery` applies one to its `Message`.
 *
 * @module Delivery
 * @since 0.11.0
 */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { EmailAddress } from "./Email.ts";

/**
 * A provider's report on one message, keyed by the id the provider gave it
 * when it accepted the send (`providerMessageId`, the `id` of a send result):
 *
 * - `Delivered`: the recipient's server accepted it.
 * - `Bounced`: the recipient's server refused it. `permanent` bounces (an
 *   address that does not exist) should never be retried, and suppress the
 *   recipients.
 * - `Complained`: delivered, but the recipient marked it as spam.
 * - `Failed`: the provider gave up on it before or during delivery.
 *
 * Never carries a message body; `reason` is the provider's own summary.
 *
 * @example
 * ```ts
 * import * as DateTime from "effect/DateTime"
 * import * as Delivery from "@thomasfosterau/effect-connect/Delivery"
 * import { strictEqual } from "node:assert"
 *
 * const event = Delivery.DeliveryEvent.cases.Delivered.make({
 *   providerMessageId: "msg-1",
 *   at: DateTime.makeUnsafe(0),
 * })
 * strictEqual(event._tag, "Delivered")
 * ```
 *
 * @since 0.11.0
 */
export const DeliveryEvent = Schema.Union([
  Schema.TaggedStruct("Delivered", {
    providerMessageId: Schema.String,
    at: Schema.DateTimeUtc,
  }),
  Schema.TaggedStruct("Bounced", {
    providerMessageId: Schema.String,
    at: Schema.DateTimeUtc,
    permanent: Schema.Boolean,
    recipients: Schema.Array(EmailAddress),
    reason: Schema.String,
  }),
  Schema.TaggedStruct("Complained", {
    providerMessageId: Schema.String,
    at: Schema.DateTimeUtc,
    recipients: Schema.Array(EmailAddress),
  }),
  Schema.TaggedStruct("Failed", {
    providerMessageId: Schema.String,
    at: Schema.DateTimeUtc,
    reason: Schema.String,
  }),
]).pipe(Schema.toTaggedUnion("_tag"));

/**
 * The decoded type of the {@link DeliveryEvent} schema.
 *
 * @since 0.11.0
 */
export type DeliveryEvent = typeof DeliveryEvent.Type;

/**
 * Why a webhook request was refused: a signature header was missing, no
 * signature matched, the signed timestamp was outside the tolerance, or the
 * signed body did not decode.
 *
 * @since 0.11.0
 */
export const VerificationFailure = Schema.Literals([
  "MissingHeader",
  "BadSignature",
  "StaleTimestamp",
  "Malformed",
]);

/**
 * The decoded type of the {@link VerificationFailure} schema.
 *
 * @since 0.11.0
 */
export type VerificationFailure = typeof VerificationFailure.Type;

/**
 * A webhook request that did not verify. Answer it with a 4xx and nothing
 * else: `reason` is safe to log, and never holds the body or the secret.
 *
 * @since 0.11.0
 */
export class WebhookVerificationError extends Schema.TaggedError<
  WebhookVerificationError,
  { readonly brand: unique symbol }
>()("WebhookVerificationError", {
  provider: Schema.String,
  reason: VerificationFailure,
}) {}

/**
 * A webhook request as its verifier reads it: `url`, the exact absolute URL
 * the provider called (scheme, host, path and query as sent, with no
 * re-encoding); `headers`, keyed by lowercase name; and `body`, the raw body
 * text, read once and never re-serialised.
 *
 * @since 0.11.0
 */
export interface WebhookRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/**
 * The header `name` (any case) of `request`, when present and non-empty.
 *
 * @example
 * ```ts
 * import * as Option from "effect/Option"
 * import * as Delivery from "@thomasfosterau/effect-connect/Delivery"
 * import { deepStrictEqual } from "node:assert"
 *
 * const request = { url: "https://example.com/hook", headers: { "svix-id": "msg_1" }, body: "{}" }
 * deepStrictEqual(Delivery.header(request, "Svix-Id"), Option.some("msg_1"))
 * ```
 *
 * @since 0.11.0
 */
export const header = (request: WebhookRequest, name: string): Option.Option<string> =>
  Option.filter(Option.fromNullishOr(request.headers[name.toLowerCase()]), String.isNonEmpty);

// Web runtimes give the absolute URL, Node the request target; keep the target's bytes as sent.
const requestTarget = (url: string): string => {
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(url);
  return scheme === null ? url : url.slice(scheme[0].length);
};

/**
 * Read the {@link WebhookRequest} out of the server request in context: its
 * body text, its headers, and `origin` (the scheme and host the provider
 * calls, such as `https://example.com`) joined to the request target exactly
 * as received. Behind a proxy that rewrites paths, pass the public origin and
 * prefix the provider called, not the internal one. A body that cannot be
 * read fails `Malformed`.
 *
 * @since 0.11.0
 */
export const fromServerRequest = (options: {
  readonly provider: string;
  readonly origin: string;
}): Effect.Effect<WebhookRequest, WebhookVerificationError, HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.text.pipe(
      Effect.mapError(
        () => new WebhookVerificationError({ provider: options.provider, reason: "Malformed" }),
      ),
    );

    const webhook: WebhookRequest = {
      url: `${options.origin.replace(/\/+$/, "")}${requestTarget(request.originalUrl)}`,
      headers: request.headers,
      body,
    };
    return webhook;
  });

/**
 * Answer a webhook from the outcome of verifying it: `204` once `record` has
 * taken the events, `400` for a `Malformed` request and `401` for any other
 * verification failure, which never reaches `record`. A failure of `record`
 * fails the response, so the server answers 5xx and the provider retries.
 *
 * @since 0.11.0
 */
export const respond = <R, E, R2>(
  verified: Effect.Effect<ReadonlyArray<DeliveryEvent>, WebhookVerificationError, R>,
  record: (events: ReadonlyArray<DeliveryEvent>) => Effect.Effect<unknown, E, R2>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, E, R | R2> =>
  Effect.matchEffect(verified, {
    onFailure: (error) =>
      Effect.succeed(
        HttpServerResponse.empty({ status: error.reason === "Malformed" ? 400 : 401 }),
      ),
    onSuccess: (events) => Effect.as(record(events), HttpServerResponse.empty({ status: 204 })),
  });
