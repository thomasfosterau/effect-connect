/**
 * Cloudflare Email Service's sending events, which arrive on a Cloudflare
 * Queue through an event subscription rather than on a signed webhook,
 * decoded into the core's `DeliveryEvent`s.
 *
 * @module Events
 * @since 0.11.0
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  type DeliveryEvent as Event,
  DeliveryEvent,
} from "@thomasfosterau/effect-connect/Delivery";
import { EmailAddress } from "@thomasfosterau/effect-connect/Email";

const Reason = Schema.Struct({ reason: Schema.String });

/**
 * One sending event as a queue message's `body` holds it: its `type`
 * (`cf.email.sending.message.delivered`, `…bounced`, `…complained`,
 * `…deferred`, `…failed` or `…rejected`), the message it is about, and when
 * it happened. Only the fields this module reads are declared.
 *
 * @since 0.11.0
 */
export const SendingEvent = Schema.Struct({
  type: Schema.String,
  payload: Schema.Struct({
    messageId: Schema.String,
    recipient: EmailAddress,
    bounce: Schema.optionalKey(Reason),
    failure: Schema.optionalKey(Reason),
    rejection: Schema.optionalKey(
      Schema.Struct({ reason: Schema.String, detail: Schema.optionalKey(Schema.String) }),
    ),
  }),
  metadata: Schema.Struct({ eventTimestamp: Schema.DateTimeUtcFromString }),
});

/**
 * The decoded type of the {@link SendingEvent} schema.
 *
 * @since 0.11.0
 */
export type SendingEvent = typeof SendingEvent.Type;

const PREFIX = "cf.email.sending.message.";

/**
 * The `DeliveryEvent` a sending event reports, or `none` for one that
 * reports nothing final: `deferred` (Cloudflare is still retrying) and any
 * type this version does not know. `bounced` is permanent (Cloudflare sends
 * it once its retries are exhausted too), and `rejected` (refused before
 * delivery, such as for a suppressed recipient) is `Failed`.
 *
 * @since 0.11.0
 */
export const toDeliveryEvent = (event: SendingEvent): Option.Option<Event> => {
  const providerMessageId = event.payload.messageId;
  const at = event.metadata.eventTimestamp;
  const recipients = [event.payload.recipient];
  const kind = event.type.startsWith(PREFIX) ? event.type.slice(PREFIX.length) : event.type;
  return Match.value(kind).pipe(
    Match.when("delivered", () =>
      Option.some(DeliveryEvent.cases.Delivered.make({ providerMessageId, at })),
    ),
    Match.when("bounced", () =>
      Option.some(
        DeliveryEvent.cases.Bounced.make({
          providerMessageId,
          at,
          permanent: true,
          recipients,
          reason: event.payload.bounce?.reason ?? "bounced",
        }),
      ),
    ),
    Match.when("complained", () =>
      Option.some(DeliveryEvent.cases.Complained.make({ providerMessageId, at, recipients })),
    ),
    Match.when("failed", () =>
      Option.some(
        DeliveryEvent.cases.Failed.make({
          providerMessageId,
          at,
          reason: event.payload.failure?.reason ?? "failed",
        }),
      ),
    ),
    Match.when("rejected", () =>
      Option.some(
        DeliveryEvent.cases.Failed.make({
          providerMessageId,
          at,
          reason: `rejected: ${event.payload.rejection?.reason ?? "unknown"}`,
        }),
      ),
    ),
    Match.orElse(() => Option.none<Event>()),
  );
};

/**
 * Decode one queue message's `body` into the `DeliveryEvent` it reports
 * (`none` for `deferred` and unknown types). A body that is not a sending
 * event fails with the `SchemaError`; retry or dead-letter that message alone.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 * import { Events } from "@thomasfosterau/effect-connect-cloudflare-email";
 *
 * const event = Effect.runSync(
 *   Events.decodeEvent({
 *     type: "cf.email.sending.message.delivered",
 *     payload: { messageId: "msg-1", recipient: "reader@example.com" },
 *     metadata: { eventTimestamp: "2026-06-01T02:48:57.132Z" },
 *   }),
 * );
 * assert.strictEqual(Option.map(event, (e) => e._tag).pipe(Option.getOrNull), "Delivered");
 * ```
 *
 * @since 0.11.0
 */
export const decodeEvent = (
  body: unknown,
): Effect.Effect<Option.Option<Event>, Schema.SchemaError> =>
  Effect.map(Schema.decodeUnknownEffect(SendingEvent)(body), toDeliveryEvent);

/**
 * Decode every message of a queue batch (`MessageBatch` in a Worker's
 * `queue` handler) into the `DeliveryEvent`s they report, in order, failing
 * on the first body that is not a sending event. To retry malformed messages
 * one by one instead, call {@link decodeEvent} per message.
 *
 * @since 0.11.0
 */
export const decodeEvents = (batch: {
  readonly messages: ReadonlyArray<{ readonly body: unknown }>;
}): Effect.Effect<ReadonlyArray<Event>, Schema.SchemaError> =>
  Effect.map(
    Effect.forEach(batch.messages, (message) => decodeEvent(message.body), { concurrency: 1 }),
    Array.getSomes,
  );
