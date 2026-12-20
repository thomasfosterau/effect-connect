/**
 * The SMS service, the counterpart of `EmailService`. Each channel is its
 * own service, so a missing provider is a type error at the edge rather than
 * a failure at the first send.
 *
 * @module SmsService
 * @since 0.1.0
 */

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { recordingLayer, recordingSender } from "./internal/recording.ts";
import type { SmsMessage, SmsSendResult } from "./Sms.ts";
import type { SmsSendError } from "./Errors.ts";

/**
 * The messages captured by an {@link SmsService.layerRecording} layer.
 *
 * @since 0.13.0
 */
export class SmsRecording extends Context.Service<
  SmsRecording,
  { readonly sent: Effect.Effect<ReadonlyArray<SmsMessage>> }
>()("@thomasfosterau/effect-connect/SmsRecording") {}

/**
 * The SMS sender as an Effect service: the operations a provider implements.
 *
 * - `send` — send one message. Fails `SmsSendError`; never throws.
 * - `sendBatch` — send several messages, one result per message, in order.
 *   A provider with a real batch endpoint uses it; one without sends
 *   concurrently. The whole batch fails on the first failure — a caller that
 *   wants per-message outcomes calls `send` once per message.
 *
 * @since 0.1.0
 */
export class SmsService extends Context.Service<
  SmsService,
  {
    readonly send: (message: SmsMessage) => Effect.Effect<SmsSendResult, SmsSendError>;
    readonly sendBatch: (
      messages: ReadonlyArray<SmsMessage>,
    ) => Effect.Effect<ReadonlyArray<SmsSendResult>, SmsSendError>;
  }
>()("@thomasfosterau/effect-connect/SmsService") {
  /**
   * A Ref-backed recording double: every send succeeds and results carry
   * `recorded-<n>` ids, numbered from 1 in send order. Read the messages with
   * {@link sent}; each layer build has independent state.
   *
   * @since 0.13.0
   */
  static layerRecording(): Layer.Layer<SmsService | SmsRecording>;
  /**
   * A recording double that appends every send to a caller-owned array.
   *
   * @deprecated Use `layerRecording()` and {@link sent} instead. This overload
   * remains for one release to ease migration.
   * @since 0.1.0
   */
  static layerRecording(messages: Array<SmsMessage>): Layer.Layer<SmsService>;
  static layerRecording(messages?: Array<SmsMessage>) {
    return messages === undefined
      ? recordingLayer(SmsRecording, (sender) => Layer.succeed(SmsService, sender))
      : Layer.sync(SmsService, () => recordingSender(messages));
  }
}

/**
 * The messages recorded by the current {@link SmsService.layerRecording}
 * layer, in send order.
 *
 * @since 0.13.0
 */
export const sent: Effect.Effect<ReadonlyArray<SmsMessage>, never, SmsRecording> = SmsRecording.use(
  (recording) => recording.sent,
);

/**
 * Send one SMS through the {@link SmsService} in context.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 * import { SmsService } from "@thomasfosterau/effect-connect";
 *
 * const result = Effect.runSync(
 *   Effect.gen(function* () {
 *     const result = yield* SmsService.sendSms({
 *       to: "+61412345678",
 *       body: "Your code is 123456",
 *     });
 *     const sent = yield* SmsService.sent;
 *     assert.strictEqual(sent.length, 1);
 *     return result;
 *   }).pipe(Effect.provide(SmsService.SmsService.layerRecording())),
 * );
 *
 * assert.ok(Option.isSome(result.id));
 * ```
 *
 * @since 0.1.0
 */
export const sendSms = (
  message: SmsMessage,
): Effect.Effect<SmsSendResult, SmsSendError, SmsService> =>
  SmsService.use((service) => service.send(message));

/**
 * Send several SMS through the {@link SmsService} in context.
 *
 * @since 0.1.0
 */
export const sendSmsBatch = (
  messages: ReadonlyArray<SmsMessage>,
): Effect.Effect<ReadonlyArray<SmsSendResult>, SmsSendError, SmsService> =>
  SmsService.use((service) => service.sendBatch(messages));
