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
import { recordingLayer, recordingSender } from "./internal/recording.ts";
import type { PushMessage, PushSendResult } from "./Push.ts";
import type { PushSendError } from "./Errors.ts";

/**
 * The messages captured by a {@link PushService.layerRecording} layer.
 *
 * @since 0.13.0
 */
export class PushRecording extends Context.Service<
  PushRecording,
  { readonly sent: Effect.Effect<ReadonlyArray<PushMessage>> }
>()("@thomasfosterau/effect-connect/PushRecording") {}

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
   * A Ref-backed recording double: every send succeeds and results carry
   * `recorded-<n>` ids, numbered from 1 in send order. Read the messages with
   * {@link sent}; each layer build has independent state.
   *
   * @since 0.13.0
   */
  static layerRecording(): Layer.Layer<PushService | PushRecording>;
  /**
   * A recording double that appends every send to a caller-owned array.
   *
   * @deprecated Use `layerRecording()` and {@link sent} instead. This overload
   * remains for one release to ease migration.
   * @since 0.11.0
   */
  static layerRecording(messages: Array<PushMessage>): Layer.Layer<PushService>;
  static layerRecording(messages?: Array<PushMessage>) {
    return messages === undefined
      ? recordingLayer(PushRecording, (sender) => Layer.succeed(PushService, sender))
      : Layer.sync(PushService, () => recordingSender(messages));
  }
}

/**
 * The messages recorded by the current {@link PushService.layerRecording}
 * layer, in send order.
 *
 * @since 0.13.0
 */
export const sent: Effect.Effect<
  ReadonlyArray<PushMessage>,
  never,
  PushRecording
> = PushRecording.use((recording) => recording.sent);

/**
 * Send one push message through the {@link PushService} in context.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import { PushService } from "@thomasfosterau/effect-connect";
 *
 * const subscription = {
 *   endpoint: "https://push.example.net/send/abc",
 *   keys: { p256dh: "BCVxsr7N", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
 * };
 *
 * Effect.runSync(
 *   Effect.gen(function* () {
 *     yield* PushService.sendPush({ subscription, payload: '{"title":"Hello"}' });
 *     const sent = yield* PushService.sent;
 *     assert.strictEqual(sent.length, 1);
 *   }).pipe(Effect.provide(PushService.PushService.layerRecording())),
 * );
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
