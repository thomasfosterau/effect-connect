/**
 * The WhatsApp service, the counterpart of `SmsService`.
 *
 * @module WhatsAppService
 * @since 0.1.0
 */

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { recordingContext, recordingSender } from "./internal/recording.ts";
import type { WhatsAppMessage, WhatsAppSendResult } from "./WhatsApp.ts";
import type { WhatsAppSendError } from "./Errors.ts";

/**
 * The messages recorded by {@link WhatsAppService.layerRecording}, read as an
 * Effect whenever the test needs a snapshot.
 *
 * @since 0.13.0
 */
export class Recording extends Context.Service<
  Recording,
  { readonly sent: Effect.Effect<ReadonlyArray<WhatsAppMessage>> }
>()("@thomasfosterau/effect-connect/WhatsAppService/Recording") {}

function layerRecording(): Layer.Layer<WhatsAppService | Recording>;
/**
 * @deprecated Use `layerRecording()` and read `Recording.sent` instead. This
 * array overload will be removed in the next release.
 */
function layerRecording(sent: Array<WhatsAppMessage>): Layer.Layer<WhatsAppService>;
function layerRecording(sent?: Array<WhatsAppMessage>) {
  return sent === undefined
    ? Layer.effectContext(recordingContext(WhatsAppService, Recording))
    : Layer.sync(WhatsAppService, () => recordingSender(sent));
}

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
 * Send one WhatsApp message through the {@link WhatsAppService} in context.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 * import { Sms, WhatsApp, WhatsAppService } from "@thomasfosterau/effect-connect";
 *
 * const program = Effect.gen(function* () {
 *   const result = yield* WhatsAppService.sendWhatsApp(new WhatsApp.WhatsAppTemplateMessage({
 *     to: Sms.PhoneNumber.make("+61412345678"),
 *     template: { id: "HX0123", variables: { "1": "123456" } },
 *   }));
 *   const recording = yield* WhatsAppService.Recording;
 *   return { result, sent: yield* recording.sent };
 * });
 *
 * const { result, sent } = Effect.runSync(
 *   program.pipe(Effect.provide(WhatsAppService.WhatsAppService.layerRecording())),
 * );
 *
 * assert.strictEqual(sent.length, 1);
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
