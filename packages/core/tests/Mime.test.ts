import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Random from "effect/Random";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Array from "effect/Array";
import type { EmailMessage } from "../src/Email.ts";
import { email, forgedEmail } from "./support/messages.ts";
import * as EmailService from "../src/EmailService.ts";
import { EmailSendError, EmailValidationError } from "../src/Errors.ts";
import * as Mime from "../src/Mime.ts";
import * as Preview from "../src/Preview.ts";

const date = DateTime.makeUnsafe("2026-12-17T09:30:05Z");
const decoder = new TextDecoder();

const serialize = (message: typeof EmailMessage.Encoded) =>
  Effect.map(Mime.serialize(email(message), { messageIdDomain: "example.com", date }), (bytes) =>
    decoder.decode(bytes),
  ).pipe(Random.withSeed("mime"));

class GoldenFileMismatch extends Schema.TaggedError<
  GoldenFileMismatch,
  { readonly brand: unique symbol }
>()("GoldenFileMismatch", { file: Schema.String, cause: Schema.Defect() }) {}

const golden = (name: string, message: typeof EmailMessage.Encoded) =>
  Effect.gen(function* () {
    const text = yield* serialize(message);
    yield* Effect.orDie(
      Effect.tryPromise({
        try: () => expect(text).toMatchFileSnapshot(`./fixtures/mime/${name}.eml`),
        catch: (cause) => new GoldenFileMismatch({ file: name, cause }),
      }),
    );

    return text;
  });

const from = { email: "noreply@example.com", name: "Example" };
const to = [{ email: "reader@example.com" }] as const;
const pixel = Base64.encode(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

/** Every line ends CRLF, and none is longer than RFC 5322's 998 characters. */
const expectWellFormed = (text: string) => {
  expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  expect(Array.filter(text.split("\r\n"), (line) => line.length > 998)).toEqual([]);
};

/** One `=?UTF-8?B?…?=` word's text. */
const decodeWord = (word: string): string =>
  Result.getOrElse(Base64.decodeString(word.slice(10, -2)), () => "\uFFFD");

/** A header field's value with its folds undone. */
const unfolded = (text: string, name: string): Option.Option<string> =>
  Option.map(
    Option.fromNullishOr(new RegExp(`^${name}: (.*(?:\\r\\n[ \\t].*)*)`, "m").exec(text)?.[1]),
    (value) => value.replace(/\r\n/g, ""),
  );

/** Serialising fails with an `EmailValidationError`. */
const refused = (message: typeof EmailMessage.Encoded, messageIdDomain = "example.com") =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      Mime.serialize(forgedEmail(message), { messageIdDomain, date }),
    );
    expect(error).toBeInstanceOf(EmailValidationError);
  });

describe("Mime.serialize", () => {
  it.effect("writes a text-only message", () =>
    Effect.gen(function* () {
      const text = yield* golden("text", {
        from,
        to,
        cc: [{ email: "copy@example.com" }],
        bcc: [{ email: "hidden@example.com" }],
        replyTo: { email: "help@example.com" },
        subject: "Welcome",
        text: "Hello!\nTrailing space \nLong line ".concat("x".repeat(100)),
        headers: { "X-Campaign": "launch" },
      });
      expectWellFormed(text);
      expect(text).not.toContain("hidden@example.com");
    }),
  );

  it.effect("writes text and HTML as alternatives", () =>
    Effect.gen(function* () {
      const text = yield* golden("alternative", {
        from,
        to,
        subject: "Welcome",
        text: "Hello = world",
        html: "<p>Hello = world</p>",
      });
      expectWellFormed(text);
    }),
  );

  it.effect("mixes in attachments, and relates inline images to the HTML", () =>
    Effect.gen(function* () {
      const text = yield* golden("attachments", {
        from,
        to,
        subject: "Your report",
        text: "See attached.",
        html: '<p><img src="cid:logo@example.com"> See attached.</p>',
        attachments: [
          { filename: "report.pdf", content: pixel, contentType: "application/pdf" },
          {
            filename: "logo.png",
            content: pixel,
            contentType: "image/png",
            contentId: "logo@example.com",
          },
          { filename: 'Q4 "final".txt', content: pixel, contentType: "text/plain" },
        ],
      });
      expectWellFormed(text);
    }),
  );

  it.effect("encodes non-ASCII subjects, names and filenames", () =>
    Effect.gen(function* () {
      const text = yield* golden("non-ascii", {
        from: { email: "noreply@example.com", name: "Zoë's Bücher" },
        to: [
          { email: "reader@example.com", name: "Lovelace, Ada" },
          { email: "用户@例子.广告", name: "用户" },
        ],
        subject: `Grüße aus München ${"é".repeat(40)}`,
        text: "Grüße",
        headers: { "X-Note": "naïve" },
        attachments: [
          {
            filename: `Résumé ${"ü".repeat(30)}.pdf`,
            content: pixel,
            contentType: "application/pdf",
          },
        ],
      });
      expectWellFormed(text);
      // The encoded words decode back to the original text.
      const words = Option.getOrElse(unfolded(text, "Subject"), () => "").split(" ");
      expect(Array.filter(words, (word) => word.length > 75)).toEqual([]);
      expect(Array.map(words, decodeWord).join("")).toBe(`Grüße aus München ${"é".repeat(40)}`);
    }),
  );

  it.effect("folds a long ASCII subject without losing spaces", () =>
    Effect.gen(function* () {
      const subject = `${"word ".repeat(30)}  double  spaced`;
      const text = yield* serialize({ from, to, subject, text: "x" });
      expectWellFormed(text);
      expect(unfolded(text, "Subject")).toEqual(Option.some(subject));
    }),
  );

  it.effect("encodes ASCII text that would read as an encoded word", () =>
    Effect.gen(function* () {
      const text = yield* serialize({ from, to, subject: "=?UTF-8?B?aGk=?=", text: "x" });
      expect(unfolded(text, "Subject")).toEqual(
        Option.some("=?UTF-8?B?PT9VVEYtOD9CP2FHaz0/PQ==?="),
      );
    }),
  );

  it.effect("takes the Message-ID and boundaries from the Random service", () =>
    Effect.gen(function* () {
      const message = { from, to, subject: "Hi", text: "a", html: "<p>a</p>" };
      const first = yield* serialize(message);
      const second = yield* serialize(message);
      expect(first).toBe(second);
      const other = yield* Effect.map(
        Mime.make(email(message), { messageIdDomain: "example.com", date }),
        (mime) => mime.messageId,
      ).pipe(Random.withSeed("other"));
      expect(first).not.toContain(other);
      expect(other).toMatch(/^<[0-9a-f]{32}@example\.com>$/);
    }),
  );

  describe("refuses", () => {
    it.effect.each([
      ["a subject", { subject: "Hi\r\nBcc: victim@example.com" }],
      ["a display name", { to: [{ email: "a@example.com", name: "A\nBcc: b@example.com" }] }],
      ["an address", { to: [{ email: "a@example.com\r\nBcc: b@example.com" }] }],
      ["a custom header value", { headers: { "X-Tag": "a\r\nBcc: b@example.com" } }],
      ["a custom header name", { headers: { "X-Tag\r\nBcc": "b@example.com" } }],
      ["a reserved header name", { headers: { Bcc: "b@example.com" } }],
      [
        "an attachment filename",
        {
          attachments: [
            { filename: "a\r\nBcc: b@example.com", content: pixel, contentType: "text/plain" },
          ],
        },
      ],
      [
        "a content id",
        {
          attachments: [
            {
              filename: "a.png",
              content: pixel,
              contentType: "image/png",
              contentId: "a>\r\nX: y",
            },
          ],
        },
      ],
    ] as const)("a line break in %s", ([, override]) =>
      refused({ from, to, subject: "Hi", text: "x", ...override }),
    );

    it.effect("a provider template", () =>
      refused({ from, to, subject: "Hi", template: { id: "welcome" } }),
    );

    it.effect("a message with no body", () => refused({ from, to, subject: "Hi" }));

    it.effect("an attachment that isn't base64", () =>
      refused({
        from,
        to,
        subject: "Hi",
        text: "x",
        attachments: [{ filename: "a.txt", content: "not base64!", contentType: "text/plain" }],
      }),
    );

    it.effect("a messageIdDomain that isn't a domain", () =>
      refused({ from, to, subject: "Hi", text: "x" }, "example.com>\r\nBcc: b@example.com"),
    );
  });
});

/** A file system that records the directories made and files written. */
const recordingFiles = (written: Array<readonly [string, Uint8Array]>, made: Array<string>) =>
  FileSystem.layerNoop({
    makeDirectory: (path) => Effect.sync(() => void made.push(path)),
    writeFile: (path, data) => Effect.sync(() => void written.push([path, data])),
  });

const unwritable = FileSystem.layerNoop({
  makeDirectory: () => Effect.void,
  writeFile: (path) =>
    Effect.fail(
      PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "writeFile",
        pathOrDescriptor: path,
      }),
    ),
});

/** Run `effect` against the `EmailService` that `layer` builds. */
const withService = <A, E>(
  layer: Layer.Layer<EmailService.EmailService>,
  effect: Effect.Effect<A, E, EmailService.EmailService>,
) =>
  Effect.scoped(
    Effect.flatMap(Layer.build(layer), (context) => Effect.provideContext(effect, context)),
  );

describe("Preview.layerFiles", () => {
  it.effect("writes each message to <directory>/<message-id>.eml", () =>
    Effect.gen(function* () {
      const written: Array<readonly [string, Uint8Array]> = [];
      const made: Array<string> = [];
      const layer = Preview.layerFiles("outbox", { messageIdDomain: "dev.example" }).pipe(
        Layer.provide(Layer.merge(recordingFiles(written, made), Path.layer)),
      );
      const results = yield* withService(
        layer,
        EmailService.sendBatch([
          email({ from, to, subject: "One", text: "1" }),
          email({ from, to, subject: "Two", text: "2" }),
        ]),
      );
      expect(made).toEqual(["outbox", "outbox"]);
      const ids = Array.map(results, (result) => Option.getOrElse(result.id, () => ""));
      expect(Array.filter(ids, (id) => !/^<[0-9a-f]{32}@dev\.example>$/.test(id))).toEqual([]);
      expect(Array.map(written, ([path]) => path)).toEqual(
        Array.map(ids, (id) => `outbox/${id.slice(1, -1)}.eml`),
      );
      expect(
        Array.map(written, ([, data]) => decoder.decode(data).includes("Message-ID: ")),
      ).toEqual([true, true]);
    }),
  );

  it.effect("fails the send when the message can't be serialised or written", () =>
    Effect.gen(function* () {
      const layer = Preview.layerFiles("outbox").pipe(
        Layer.provide(Layer.merge(unwritable, Path.layer)),
      );
      const [notWritten, template] = yield* withService(
        layer,
        Effect.all(
          [
            Effect.flip(EmailService.send(email({ from, to, subject: "Hi", text: "x" }))),
            Effect.flip(
              EmailService.send(email({ from, to, subject: "Hi", template: { id: "welcome" } })),
            ),
          ],
          { concurrency: 1 },
        ),
      );
      expect(notWritten).toBeInstanceOf(EmailSendError);
      expect(notWritten.provider).toBe("preview");
      expect(notWritten.message).toMatch(/^Preview could not write outbox\/.*\.eml$/);
      expect(template.provider).toBe("preview");
      expect(template.message).toContain("provider template");
    }),
  );
});
