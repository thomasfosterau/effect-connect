/**
 * The Web Push message model, provider-agnostic: a browser's push
 * subscription, as `PushSubscription.toJSON()` gives it, and what to deliver
 * to it.
 *
 * @module Push
 * @since 0.11.0
 */

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { PushValidationError } from "./Errors.ts";
import { issueLines } from "./internal/issues.ts";

/** An absolute `https:` URL with no credentials or fragment. */
const isPushEndpoint = (value: string): boolean => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && url.username === "" && url.password === "" && url.hash === "";
};

/**
 * A push service's endpoint for one subscription: an absolute `https:` URL
 * with no credentials or fragment. The URL is itself a capability (anyone
 * holding it can send to the subscription), so treat it like a token.
 *
 * It comes from the browser, so it names whatever host the client chose: an
 * application that accepts subscriptions from untrusted clients and must
 * not reach its own network checks the host against the push services it
 * expects.
 *
 * @since 0.11.0
 */
export const PushEndpoint = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter(isPushEndpoint, {
      identifier: "PushEndpoint",
      title: "PushEndpoint",
      description: "an https URL with no credentials or fragment",
    }),
  ),
);
/**
 * The decoded type of the {@link PushEndpoint} schema.
 *
 * @since 0.11.0
 */
export type PushEndpoint = typeof PushEndpoint.Type;

/** Unpadded base64url, as the browser encodes a subscription's keys. */
const Base64Url = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[A-Za-z0-9_-]+$/, {
      title: "Base64Url",
      description: "unpadded base64url text",
    }),
  ),
);

/**
 * A browser's push subscription, the JSON its `PushSubscription.toJSON()`
 * returns: the endpoint, the user agent's P-256 public key (`p256dh`, a
 * 65-byte uncompressed point) and its 16-byte authentication secret
 * (`auth`), both base64url. `expirationTime` is kept as the browser sends it
 * (`null` or epoch milliseconds). The keys' lengths are the provider's to
 * check, since only it decodes them.
 *
 * @since 0.11.0
 */
export const PushSubscription = Schema.Struct({
  endpoint: PushEndpoint,
  expirationTime: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  keys: Schema.Struct({ p256dh: Base64Url, auth: Base64Url }),
});
/**
 * The decoded type of the {@link PushSubscription} schema.
 *
 * @since 0.11.0
 */
export type PushSubscription = typeof PushSubscription.Type;

/**
 * How soon the push service should deliver (RFC 8030 §5.3): a device on
 * battery may hold back `very-low` and `low` messages.
 *
 * @since 0.11.0
 */
export const PushUrgency = Schema.Literals(["very-low", "low", "normal", "high"]);
/**
 * The decoded type of the {@link PushUrgency} schema.
 *
 * @since 0.11.0
 */
export type PushUrgency = typeof PushUrgency.Type;

/**
 * A topic (RFC 8030 §5.4): a later message with the same topic replaces one
 * the push service still holds. At most 32 base64url characters.
 *
 * @since 0.11.0
 */
export const PushTopic = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[A-Za-z0-9_-]{1,32}$/, {
      title: "PushTopic",
      description: "1 to 32 base64url characters",
    }),
  ),
);
/**
 * The decoded type of the {@link PushTopic} schema.
 *
 * @since 0.11.0
 */
export type PushTopic = typeof PushTopic.Type;

/**
 * One push message: the subscription to deliver to and, optionally, a text
 * payload (usually JSON the service worker reads). A message with no
 * payload is a bare wake-up: the service worker's `push` event fires with
 * no data.
 *
 * - `ttl` — how many seconds the push service keeps an undelivered message
 *   (RFC 8030 §5.2). `0` delivers only to a device that is online now. A
 *   provider picks a default when it is absent.
 * - `urgency` and `topic` — RFC 8030's delivery hints.
 *
 * A payload is encrypted for the subscription, and must fit one record:
 * at most 3993 bytes of UTF-8 (RFC 8291 §4). The provider refuses a longer
 * one before any request.
 *
 * A class (since 0.14.0): build one with `new PushMessage({ ... })`, or
 * decode one. It encodes to the same JSON as before.
 *
 * @since 0.11.0
 */
export class PushMessage extends Schema.Class<PushMessage, { readonly brand: unique symbol }>(
  "PushMessage",
)({
  subscription: PushSubscription,
  payload: Schema.optionalKey(Schema.String),
  ttl: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  urgency: Schema.optionalKey(PushUrgency),
  topic: Schema.optionalKey(PushTopic),
}) {}

/**
 * What a provider answers for one accepted push: the push service's
 * message id when it gives one (the `Location` of RFC 8030's `201
 * Created`). Encodes as an optional `id` key, so a result serialises as
 * plain JSON. `dropped` marks a send a no-op transport dropped: nothing was
 * sent.
 *
 * @since 0.11.0
 */
export const PushSendResult = Schema.Struct({
  id: Schema.OptionFromOptionalKey(Schema.String),
  dropped: Schema.optionalKey(Schema.Literal(true)),
});
/**
 * The decoded type of the {@link PushSendResult} schema.
 *
 * @since 0.11.0
 */
export type PushSendResult = typeof PushSendResult.Type;

/**
 * Decode an untrusted value, such as the JSON a browser posted after it
 * subscribed, into a {@link PushMessage}, failing with a
 * {@link PushValidationError} that lists each issue as one line.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Exit from "effect/Exit";
 * import { Push } from "@thomasfosterau/effect-connect";
 *
 * const subscription = {
 *   endpoint: "https://push.example.net/send/abc",
 *   expirationTime: null,
 *   keys: { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcx", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
 * };
 *
 * const valid = Effect.runSyncExit(
 *   Push.decodePushMessage({ subscription, payload: '{"title":"Hello"}', ttl: 3600 }),
 * );
 * assert.ok(Exit.isSuccess(valid));
 *
 * const invalid = Effect.runSyncExit(
 *   Push.decodePushMessage({ subscription: { ...subscription, endpoint: "http://push.example.net/x" } }),
 * );
 * assert.ok(Exit.isFailure(invalid));
 * ```
 *
 * @since 0.11.0
 */
export const decodePushMessage = (
  input: unknown,
): Effect.Effect<PushMessage, PushValidationError> =>
  Schema.decodeUnknownEffect(PushMessage, { errors: "all" })(input).pipe(
    Effect.mapError(
      (error) =>
        new PushValidationError({
          message: "The push message is invalid",
          issues: issueLines(error),
        }),
    ),
  );
