/**
 * The email service every provider implements and every consumer sends
 * through, with its accessors and recording test double.
 *
 * @module EmailService
 * @since 0.1.0
 */

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { recordingLayer, recordingSender } from "./internal/recording.ts";
import type { EmailMessage, EmailSendResult } from "./Email.ts";
import type { EmailSendError } from "./Errors.ts";

/**
 * The messages captured by an {@link EmailService.layerRecording} layer.
 *
 * @since 0.13.0
 */
export class EmailRecording extends Context.Service<
  EmailRecording,
  { readonly sent: Effect.Effect<ReadonlyArray<EmailMessage>> }
>()("@thomasfosterau/effect-connect/EmailRecording") {}

/**
 * The transactional-email sender as an Effect service: the operations a
 * provider implements.
 *
 * - `send` — send one message. Fails `EmailSendError`; never throws.
 * - `sendBatch` — send several messages, one result per message, in order. A
 *   provider with a real batch endpoint uses it; one without sends
 *   concurrently. The whole batch fails on the first failure — a caller that
 *   wants per-message outcomes calls `send` once per message.
 *
 * @since 0.1.0
 */
export class EmailService extends Context.Service<
  EmailService,
  {
    readonly send: (message: EmailMessage) => Effect.Effect<EmailSendResult, EmailSendError>;
    readonly sendBatch: (
      messages: ReadonlyArray<EmailMessage>,
    ) => Effect.Effect<ReadonlyArray<EmailSendResult>, EmailSendError>;
  }
>()("@thomasfosterau/effect-connect/EmailService") {
  /**
   * A Ref-backed recording double: every send succeeds and results carry
   * `recorded-<n>` ids, numbered from 1 in send order. Read the messages with
   * {@link sent}; each layer build has independent state.
   *
   * @since 0.13.0
   */
  static layerRecording(): Layer.Layer<EmailService | EmailRecording>;
  /**
   * A recording double that appends every send to a caller-owned array.
   *
   * @deprecated Use `layerRecording()` and {@link sent} instead. This overload
   * remains for one release to ease migration.
   * @since 0.1.0
   */
  static layerRecording(messages: Array<EmailMessage>): Layer.Layer<EmailService>;
  static layerRecording(messages?: Array<EmailMessage>) {
    return messages === undefined
      ? recordingLayer(EmailRecording, (sender) => Layer.succeed(EmailService, sender))
      : Layer.sync(EmailService, () => recordingSender(messages));
  }
}

/**
 * The messages recorded by the current {@link EmailService.layerRecording}
 * layer, in send order.
 *
 * @since 0.13.0
 */
export const sent: Effect.Effect<
  ReadonlyArray<EmailMessage>,
  never,
  EmailRecording
> = EmailRecording.use((recording) => recording.sent);

/**
 * Send one message through the {@link EmailService} in context.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 * import { EmailService } from "@thomasfosterau/effect-connect";
 *
 * const result = Effect.runSync(
 *   Effect.gen(function* () {
 *     const result = yield* EmailService.send({
 *       from: { email: "noreply@example.com", name: "Example" },
 *       to: [{ email: "reader@example.com" }],
 *       subject: "Welcome",
 *       text: "Hello!",
 *     });
 *     const sent = yield* EmailService.sent;
 *     assert.strictEqual(sent.length, 1);
 *     return result;
 *   }).pipe(Effect.provide(EmailService.EmailService.layerRecording())),
 * );
 *
 * assert.ok(Option.isSome(result.id));
 * ```
 *
 * @since 0.1.0
 */
export const send = (
  message: EmailMessage,
): Effect.Effect<EmailSendResult, EmailSendError, EmailService> =>
  EmailService.use((service) => service.send(message));

/**
 * Send several messages through the {@link EmailService} in context.
 *
 * @since 0.1.0
 */
export const sendBatch = (
  messages: ReadonlyArray<EmailMessage>,
): Effect.Effect<ReadonlyArray<EmailSendResult>, EmailSendError, EmailService> =>
  EmailService.use((service) => service.sendBatch(messages));
