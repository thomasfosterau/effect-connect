/**
 * A development transport that writes each email as an `.eml` file instead
 * of sending it, so a template can be checked in a real mail client.
 *
 * @module Preview
 * @since 0.11.0
 */

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { EmailMessage } from "./Email.ts";
import { EmailService } from "./EmailService.ts";
import { EmailSendError, Refused, TransportFailure } from "./Errors.ts";
import * as Mime from "./Mime.ts";

const PROVIDER = "preview";

/**
 * Options for {@link layerFiles}: `messageIdDomain` names the right-hand
 * side of each `Message-ID` (`localhost` when left out).
 *
 * @since 0.11.0
 */
export interface FilesOptions {
  readonly messageIdDomain?: string;
}

/**
 * An `EmailService` that serialises each message with `Mime.make` and writes
 * it to `<directory>/<message-id>.eml`, creating the directory first. The
 * send's `id` is the `Message-ID`. Bcc recipients are not in the file (a
 * MIME message never carries them).
 *
 * For development only: nothing is delivered, and a send never answers
 * `dropped`, so `Dispatch` records it as accepted. A message `Mime` refuses
 * (a provider template, no body) and a failed write fail the send with an
 * `EmailSendError` from provider `"preview"`.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as FileSystem from "effect/FileSystem";
 * import * as Layer from "effect/Layer";
 * import * as Option from "effect/Option";
 * import * as Path from "effect/Path";
 * import { Email, EmailService, Preview } from "@thomasfosterau/effect-connect";
 *
 * const written: Array<string> = [];
 * const files = FileSystem.layerNoop({
 *   makeDirectory: () => Effect.void,
 *   writeFile: (path) => Effect.sync(() => void written.push(path)),
 * });
 *
 * const result = Effect.runSync(
 *   EmailService.send(new Email.EmailMessage({
 *     from: { email: Email.EmailAddress.make("noreply@example.com") },
 *     to: [{ email: Email.EmailAddress.make("reader@example.com") }],
 *     subject: "Welcome",
 *     text: "Hello!",
 *   })).pipe(
 *     Effect.provide(
 *       Preview.layerFiles("outbox").pipe(Layer.provide(Layer.merge(files, Path.layer))),
 *     ),
 *   ),
 * );
 *
 * assert.ok(written[0]?.startsWith("outbox/"));
 * assert.ok(Option.isSome(result.id));
 * ```
 *
 * @since 0.11.0
 */
export const layerFiles = (
  directory: string,
  options: FilesOptions = {},
): Layer.Layer<EmailService, never, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    EmailService,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const messageIdDomain = options.messageIdDomain ?? "localhost";
      const send = Effect.fn("Preview.send")(function* (message: EmailMessage) {
        const mime = yield* Effect.mapError(
          Mime.make(message, { messageIdDomain }),
          (cause) =>
            new EmailSendError({
              provider: PROVIDER,
              message: `Preview refused the message: ${cause.issues.join("; ")}`,
              reason: new Refused(),
              cause,
            }),
        );
        const file = path.join(directory, `${mime.messageId.slice(1, -1)}.eml`);
        yield* Effect.mapError(
          Effect.andThen(
            fs.makeDirectory(directory, { recursive: true }),
            fs.writeFile(file, mime.bytes),
          ),
          (cause) =>
            new EmailSendError({
              provider: PROVIDER,
              message: `Preview could not write ${file}`,
              reason: new TransportFailure(),
              cause,
            }),
        );

        return { id: Option.some(mime.messageId) };
      });
      return {
        send,
        sendBatch: (messages: ReadonlyArray<EmailMessage>) =>
          Effect.forEach(messages, send, { concurrency: 1 }),
      };
    }),
  );
