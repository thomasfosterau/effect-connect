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
import { recordingContext, recordingSender } from "./internal/recording.ts";
import type { EmailMessage, EmailSendResult } from "./Email.ts";
import type { EmailSendError } from "./Errors.ts";

/**
 * The messages recorded by {@link EmailService.layerRecording}, read as an
 * Effect whenever the test needs a snapshot.
 *
 * @since 0.13.0
 */
export class Recording extends Context.Service<
  Recording,
  { readonly sent: Effect.Effect<ReadonlyArray<EmailMessage>> }
>()("@thomasfosterau/effect-connect/EmailService/Recording") {}

function layerRecording(): Layer.Layer<EmailService | Recording>;
/**
 * @deprecated Use `layerRecording()` and read `Recording.sent` instead. This
 * array overload will be removed in the next release.
 */
function layerRecording(sent: Array<EmailMessage>): Layer.Layer<EmailService>;
function layerRecording(sent?: Array<EmailMessage>) {
  return sent === undefined
    ? Layer.effectContext(recordingContext(EmailService, Recording))
    : Layer.sync(EmailService, () => recordingSender(sent));
}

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
 * Send one message through the {@link EmailService} in context.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 * import { Email, EmailService } from "@thomasfosterau/effect-connect";
 *
 * const program = Effect.gen(function* () {
 *   const result = yield* EmailService.send(new Email.EmailMessage({
 *     from: { email: Email.EmailAddress.make("noreply@example.com"), name: "Example" },
 *     to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *     subject: "Welcome",
 *     text: "Hello!",
 *   }));
 *   const recording = yield* EmailService.Recording;
 *   return { result, sent: yield* recording.sent };
 * });
 *
 * const { result, sent } = Effect.runSync(
 *   program.pipe(Effect.provide(EmailService.EmailService.layerRecording())),
 * );
 *
 * assert.strictEqual(sent.length, 1);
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
