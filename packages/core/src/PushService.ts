/**
 * The Web Push service, the counterpart of `SmsService`: one service per
 * channel, so a missing provider is a type error at the edge.
 *
 * @module PushService
 * @since 0.11.0
 */

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { recordingContext, recordingSender } from "./internal/recording.ts";
import type { PushMessage, PushSendResult } from "./Push.ts";
import type { PushSendError } from "./Errors.ts";

/**
 * The messages recorded by {@link PushService.layerRecording}, read as an
 * Effect whenever the test needs a snapshot.
 *
 * @since 0.13.0
 */
export class Recording extends Context.Service<
  Recording,
  { readonly sent: Effect.Effect<ReadonlyArray<PushMessage>> }
>()("@thomasfosterau/effect-connect/PushService/Recording") {}

function layerRecording(): Layer.Layer<PushService | Recording>;
/**
 * @deprecated Use `layerRecording()` and read `Recording.sent` instead. This
 * array overload will be removed in the next release.
 */
function layerRecording(sent: Array<PushMessage>): Layer.Layer<PushService>;
function layerRecording(sent?: Array<PushMessage>) {
  return sent === undefined
    ? Layer.effectContext(recordingContext(PushService, Recording))
    : Layer.sync(PushService, () => recordingSender(sent));
}

/**
 * The push sender as an Effect service: the operations a provider implements.
 *
 * - `send` — deliver one message to its subscription. Fails `PushSendError`;
 *   a subscription the push service no longer knows fails with `gone` set
 *   (read it with `isGone`), and the application should delete it.
 * - `sendBatch` — send several messages, one result per message, in order.
 *   The whole batch fails on the first failure; a caller that wants
 *   per-subscription outcomes (to prune the gone ones) calls `send` once
 *   per message.
 *
 * @since 0.11.0
 */
export class PushService extends Context.Service<
  PushService,
  {
    readonly send: (message: PushMessage) => Effect.Effect<PushSendResult, PushSendError>;
    readonly sendBatch: (
      messages: ReadonlyArray<PushMessage>,
    ) => Effect.Effect<ReadonlyArray<PushSendResult>, PushSendError>;
  }
>()("@thomasfosterau/effect-connect/PushService") {
  /**
   * A recording double: every send succeeds. Call without an argument to
   * provide this service and {@link Recording}; read `Recording.sent` for the
   * messages. Results carry `recorded-<n>` ids, numbered from 1 in send order.
   *
   * @since 0.11.0
   */
  static readonly layerRecording = layerRecording;
}

/**
 * Send one push message through the {@link PushService} in context.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import { Push, PushService } from "@thomasfosterau/effect-connect";
 *
 * const subscription = {
 *   endpoint: "https://push.example.net/send/abc",
 *   keys: { p256dh: "BCVxsr7N", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
 * };
 *
 * const sent = Effect.runSync(
 *   Effect.gen(function* () {
 *     yield* PushService.sendPush(new Push.PushMessage({ subscription, payload: '{"title":"Hello"}' }));
 *     const recording = yield* PushService.Recording;
 *     return yield* recording.sent;
 *   }).pipe(Effect.provide(PushService.PushService.layerRecording())),
 * );
 *
 * assert.strictEqual(sent.length, 1);
 * ```
 *
 * @since 0.11.0
 */
export const sendPush = (
  message: PushMessage,
): Effect.Effect<PushSendResult, PushSendError, PushService> =>
  PushService.use((service) => service.send(message));

/**
 * Send several push messages through the {@link PushService} in context.
 *
 * @since 0.11.0
 */
export const sendPushBatch = (
  messages: ReadonlyArray<PushMessage>,
): Effect.Effect<ReadonlyArray<PushSendResult>, PushSendError, PushService> =>
  PushService.use((service) => service.sendBatch(messages));
