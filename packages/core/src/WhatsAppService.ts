/**
 * The WhatsApp service, the counterpart of `SmsService`.
 *
 * @module WhatsAppService
 * @since 0.1.0
 */

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { recordingLayer, recordingSender } from "./internal/recording.ts";
import type { WhatsAppMessage, WhatsAppSendResult } from "./WhatsApp.ts";
import type { WhatsAppSendError } from "./Errors.ts";

/**
 * The messages captured by a {@link WhatsAppService.layerRecording} layer.
 *
 * @since 0.13.0
 */
export class WhatsAppRecording extends Context.Service<
  WhatsAppRecording,
  { readonly sent: Effect.Effect<ReadonlyArray<WhatsAppMessage>> }
>()("@thomasfosterau/effect-connect/WhatsAppRecording") {}

/**
 * The WhatsApp sender as an Effect service: the operations a provider
 * implements.
 *
 * - `send` — send one message (text or template). Fails
 *   `WhatsAppSendError`; never throws.
 * - `sendBatch` — send several messages, one result per message, in order.
 *   The whole batch fails on the first failure — a caller that wants
 *   per-message outcomes calls `send` once per message.
 *
 * @since 0.1.0
 */
export class WhatsAppService extends Context.Service<
  WhatsAppService,
  {
    readonly send: (
      message: WhatsAppMessage,
    ) => Effect.Effect<WhatsAppSendResult, WhatsAppSendError>;
    readonly sendBatch: (
      messages: ReadonlyArray<WhatsAppMessage>,
    ) => Effect.Effect<ReadonlyArray<WhatsAppSendResult>, WhatsAppSendError>;
  }
>()("@thomasfosterau/effect-connect/WhatsAppService") {
  /**
   * A Ref-backed recording double: every send succeeds and results carry
   * `recorded-<n>` ids, numbered from 1 in send order. Read the messages with
   * {@link sent}; each layer build has independent state.
   *
   * @since 0.13.0
   */
  static layerRecording(): Layer.Layer<WhatsAppService | WhatsAppRecording>;
  /**
   * A recording double that appends every send to a caller-owned array.
   *
   * @deprecated Use `layerRecording()` and {@link sent} instead. This overload
   * remains for one release to ease migration.
   * @since 0.1.0
   */
  static layerRecording(messages: Array<WhatsAppMessage>): Layer.Layer<WhatsAppService>;
  static layerRecording(messages?: Array<WhatsAppMessage>) {
    return messages === undefined
      ? recordingLayer(WhatsAppRecording, (sender) => Layer.succeed(WhatsAppService, sender))
      : Layer.sync(WhatsAppService, () => recordingSender(messages));
  }
}

/**
 * The messages recorded by the current {@link WhatsAppService.layerRecording}
 * layer, in send order.
 *
 * @since 0.13.0
 */
export const sent: Effect.Effect<
  ReadonlyArray<WhatsAppMessage>,
  never,
  WhatsAppRecording
> = WhatsAppRecording.use((recording) => recording.sent);

/**
 * Send one WhatsApp message through the {@link WhatsAppService} in context.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 * import { WhatsAppService } from "@thomasfosterau/effect-connect";
 *
 * const result = Effect.runSync(
 *   Effect.gen(function* () {
 *     const result = yield* WhatsAppService.sendWhatsApp({
 *       _tag: "Template",
 *       to: "+61412345678",
 *       template: { id: "HX0123", variables: { "1": "123456" } },
 *     });
 *     const sent = yield* WhatsAppService.sent;
 *     assert.strictEqual(sent.length, 1);
 *     return result;
 *   }).pipe(Effect.provide(WhatsAppService.WhatsAppService.layerRecording())),
 * );
 *
 * assert.ok(Option.isSome(result.id));
 * ```
 *
 * @since 0.1.0
 */
export const sendWhatsApp = (
  message: WhatsAppMessage,
): Effect.Effect<WhatsAppSendResult, WhatsAppSendError, WhatsAppService> =>
  WhatsAppService.use((service) => service.send(message));

/**
 * Send several WhatsApp messages through the {@link WhatsAppService} in
 * context.
 *
 * @since 0.1.0
 */
export const sendWhatsAppBatch = (
  messages: ReadonlyArray<WhatsAppMessage>,
): Effect.Effect<ReadonlyArray<WhatsAppSendResult>, WhatsAppSendError, WhatsAppService> =>
  WhatsAppService.use((service) => service.sendBatch(messages));
