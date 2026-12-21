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
import { recordingContext, recordingSender } from "./internal/recording.ts";
import type { SmsMessage, SmsSendResult } from "./Sms.ts";
import type { SmsSendError } from "./Errors.ts";

/**
 * The messages recorded by {@link SmsService.layerRecording}, read as an
 * Effect whenever the test needs a snapshot.
 *
 * @since 0.13.0
 */
export class Recording extends Context.Service<
  Recording,
  { readonly sent: Effect.Effect<ReadonlyArray<SmsMessage>> }
>()("@thomasfosterau/effect-connect/SmsService/Recording") {}

function layerRecording(): Layer.Layer<SmsService | Recording>;
/**
 * @deprecated Use `layerRecording()` and read `Recording.sent` instead. This
 * array overload will be removed in the next release.
 */
function layerRecording(sent: Array<SmsMessage>): Layer.Layer<SmsService>;
function layerRecording(sent?: Array<SmsMessage>) {
  return sent === undefined
    ? Layer.effectContext(recordingContext(SmsService, Recording))
    : Layer.sync(SmsService, () => recordingSender(sent));
}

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
   * A recording double: every send succeeds, so a test can assert what would
   * have gone out without a network seam at all. Call without an argument to
   * provide this service and {@link Recording}; read `Recording.sent` for the
   * messages. Results carry `recorded-<n>` ids, numbered from 1 in send order.
   *
   * @since 0.1.0
   */
  static readonly layerRecording = layerRecording;
}

/**
 * Send one SMS through the {@link SmsService} in context.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 * import { Sms, SmsService } from "@thomasfosterau/effect-connect";
 *
 * const program = Effect.gen(function* () {
 *   const result = yield* SmsService.sendSms(new Sms.SmsMessage({
 *     to: Sms.PhoneNumber.make("+61412345678"),
 *     body: "Your code is 123456",
 *   }));
 *   const recording = yield* SmsService.Recording;
 *   return { result, sent: yield* recording.sent };
 * });
 *
 * const { result, sent } = Effect.runSync(
 *   program.pipe(Effect.provide(SmsService.SmsService.layerRecording())),
 * );
 *
 * assert.strictEqual(sent.length, 1);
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
