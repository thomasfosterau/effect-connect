/**
 * Email messages as RFC 5322 / MIME bytes, for a transport that takes a raw
 * message (SMTP, Cloudflare's raw `EmailMessage`) and for `.eml` previews a
 * mail client opens.
 *
 * @module Mime
 * @since 0.11.0
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Random from "effect/Random";
import * as String from "effect/String";
import * as Schema from "effect/Schema";
import { type Attachment, EmailMessage, formatAddress, type Recipient } from "./Email.ts";
import { EmailValidationError } from "./Errors.ts";
import { issueLines } from "./internal/issues.ts";

const CRLF = "\r\n";
const encoder = new TextEncoder();

/** A header line's soft limit (RFC 5322 §2.1.1), past which it is folded. */
const FOLD_AT = 78;
/** Base64 and quoted-printable lines (RFC 2045 §6.7, §6.8). */
const BODY_LINE = 76;
/** UTF-8 bytes per RFC 2047 encoded word: 60 base64 characters, so 75 in all. */
const WORD_BYTES = 45;

const printableAscii = /^[\x20-\x7E]*$/;

/** Text a header can carry as it is: printable ASCII that can't be read as an encoded word. */
const isPlainHeaderText = (text: string): boolean =>
  printableAscii.test(text) && !text.includes("=?");

interface Chunk {
  readonly pieces: ReadonlyArray<string>;
  readonly size: number;
}

/**
 * `pieces` grouped greedily into chunks whose sizes add up to at most
 * `limit`. A piece too big alone gets a chunk of its own, and a `glue`
 * piece always joins the chunk before it.
 */
const pack = (
  pieces: ReadonlyArray<string>,
  size: (piece: string) => number,
  limit: number,
  glue: (piece: string) => boolean = () => false,
): ReadonlyArray<string> =>
  Array.map(
    Array.reduce(pieces, Array.empty<Chunk>(), (chunks, piece) =>
      Option.match(Array.last(chunks), {
        onSome: (last) =>
          glue(piece) || last.size + size(piece) <= limit
            ? Array.append(Array.dropRight(chunks, 1), {
                pieces: Array.append(last.pieces, piece),
                size: last.size + size(piece),
              })
            : Array.append(chunks, { pieces: [piece], size: size(piece) }),
        onNone: () => [{ pieces: [piece], size: size(piece) }],
      }),
    ),
    (chunk) => chunk.pieces.join(""),
  );

const utf8Length = (text: string): number => encoder.encode(text).length;
const length = (text: string): number => text.length;

/** `text` as RFC 2047 `B` encoded words, split between whole characters. */
const encodedWords = (text: string): ReadonlyArray<string> =>
  Array.map(
    pack(Array.fromIterable(text), utf8Length, WORD_BYTES),
    (word) => `=?UTF-8?B?${Base64.encode(word)}?=`,
  );

/** Words as header tokens, each led by the space a fold may replace. */
const spaced = (words: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.map(words, (word) => ` ${word}`);

/** Header text as tokens: each run of spaces and the word after it. */
const plainTokens = (text: string): ReadonlyArray<string> => ` ${text}`.match(/ +[^ ]*/g) ?? [];

/** Unstructured header text (a subject, a custom value) as tokens to fold between. */
const textTokens = (text: string): ReadonlyArray<string> =>
  isPlainHeaderText(text) ? plainTokens(text) : spaced(encodedWords(text));

const addressWords = (recipient: Recipient): Array.NonEmptyReadonlyArray<string> =>
  Option.match(Option.filter(Option.fromUndefinedOr(recipient.name), String.isNonEmpty), {
    onNone: () => [recipient.email],
    onSome: (name) =>
      isPlainHeaderText(name)
        ? [formatAddress(recipient)]
        : Array.append(encodedWords(name), `<${recipient.email}>`),
  });

const addressListWords = (recipients: ReadonlyArray<Recipient>): ReadonlyArray<string> =>
  Array.flatMap(recipients, (recipient, index) => {
    const words = addressWords(recipient);
    return index === recipients.length - 1
      ? words
      : Array.modifyLastNonEmpty(words, (last) => `${last},`);
  });

/**
 * One header field, folded before a token that would take its line past 78
 * characters. Every token starts with a space. The first stays beside the
 * name, and one of spaces only never starts a line, so no line is blank and
 * unfolding gives the value back.
 */
const field = (name: string, tokens: ReadonlyArray<string>): string =>
  pack(
    Array.matchLeft(tokens, {
      onEmpty: () => [`${name}:`],
      onNonEmpty: (first, rest) => [`${name}:${first}`, ...rest],
    }),
    length,
    FOLD_AT,
    (token) => /^ *$/.test(token),
  ).join(CRLF);

const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;
const pad = (count: number): string => globalThis.String(count).padStart(2, "0");

/** An RFC 5322 date-time in UTC: `Thu, 17 Dec 2026 09:00:00 +0000`. */
const formatDate = (date: DateTime.Utc): string => {
  const parts = DateTime.toPartsUtc(date);
  return `${days[parts.weekDay]}, ${pad(parts.day)} ${months[parts.month - 1]} ${parts.year} ${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)} +0000`;
};

const hexByte = (byte: number): string => `=${byte.toString(16).toUpperCase().padStart(2, "0")}`;

/** One line's bytes as quoted-printable tokens; trailing space or tab is encoded. */
const quotedTokens = (line: string): ReadonlyArray<string> => {
  const bytes = encoder.encode(line);
  return Array.map(Array.fromIterable(bytes), (byte, index) => {
    const last = index === bytes.length - 1;
    if ((byte === 0x20 || byte === 0x09) && !last) return globalThis.String.fromCharCode(byte);
    return byte >= 0x21 && byte <= 0x7e && byte !== 0x3d
      ? globalThis.String.fromCharCode(byte)
      : hexByte(byte);
  });
};

/** Quoted-printable (RFC 2045 §6.7) with CRLF line ends and soft breaks at 76 characters. */
const quotedPrintable = (text: string): string =>
  Array.map(text.split(/\r\n|\r|\n/), (line) =>
    pack(quotedTokens(line), length, BODY_LINE - 1).join(`=${CRLF}`),
  ).join(CRLF);

const wrapBase64 = (bytes: Uint8Array): string =>
  Array.map(Array.chunksOf(Array.fromIterable(Base64.encode(bytes)), BODY_LINE), (line) =>
    line.join(""),
  ).join(CRLF);

/** An RFC 2045 `token` needs no quoting in a parameter. */
const tokenPattern = /^[!#$%&'*+\-.0-9A-Z^_`a-z{|}~]+$/;

/** RFC 2231 `attribute-char`s, which an extended value carries as they are. */
const attributeChar = /^[A-Za-z0-9!#$&+\-.^_`|~]$/;

/** One character as an RFC 2231 extended value: its UTF-8 bytes, `%XX` where needed. */
const percentEncoded = (char: string): string =>
  Array.map(Array.fromIterable(encoder.encode(char)), (byte) => {
    const ascii = globalThis.String.fromCharCode(byte);
    return attributeChar.test(ascii)
      ? ascii
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }).join("");

/** The `filename` parameter: quoted when it is ASCII, else RFC 2231 encoded, in continuations when long. */
const filenameWords = (filename: string): ReadonlyArray<string> => {
  if (printableAscii.test(filename)) {
    return [
      tokenPattern.test(filename)
        ? `filename=${filename}`
        : `filename="${filename.replace(/[\\"]/g, "\\$&")}"`,
    ];
  }
  // Continuations of at most 60 characters, never splitting a character.
  const pieces = pack(Array.map(Array.fromIterable(filename), percentEncoded), length, 60);
  return pieces.length === 1
    ? [`filename*=UTF-8''${pieces.join("")}`]
    : Array.map(pieces, (piece, index) => {
        const value = index === 0 ? `UTF-8''${piece}` : piece;
        return `filename*${index}*=${value}${index === pieces.length - 1 ? "" : ";"}`;
      });
};

type Part =
  | { readonly kind: "leaf"; readonly headers: ReadonlyArray<string>; readonly body: string }
  | {
      readonly kind: "multipart";
      readonly subtype: "mixed" | "alternative" | "related";
      readonly parts: ReadonlyArray<Part>;
    };

const textPart = (subtype: "plain" | "html", text: string): Part => ({
  kind: "leaf",
  headers: [
    `Content-Type: text/${subtype}; charset=utf-8`,
    "Content-Transfer-Encoding: quoted-printable",
  ],
  body: quotedPrintable(text),
});

const attachmentPart = (attachment: Attachment, bytes: Uint8Array): Part => {
  const disposition = attachment.contentId === undefined ? "attachment" : "inline";
  return {
    kind: "leaf",
    headers: [
      field("Content-Type", plainTokens(attachment.contentType)),
      field(
        "Content-Disposition",
        spaced([`${disposition};`, ...filenameWords(attachment.filename)]),
      ),
      ...(attachment.contentId === undefined ? [] : [`Content-ID: <${attachment.contentId}>`]),
      "Content-Transfer-Encoding: base64",
    ],
    body: wrapBase64(bytes),
  };
};

/** The body tree: text and HTML as alternatives, inline parts related to the HTML, files mixed in. */
const bodyOf = (
  message: EmailMessage,
  attachments: ReadonlyArray<readonly [Attachment, Uint8Array]>,
): Option.Option<Part> => {
  const inline = Array.filter(attachments, ([attachment]) => attachment.contentId !== undefined);
  const files = Array.filter(attachments, ([attachment]) => attachment.contentId === undefined);
  const html = Option.map(Option.fromUndefinedOr(message.html), (markup) =>
    Array.isArrayNonEmpty(inline)
      ? ({
          kind: "multipart",
          subtype: "related",
          parts: [
            textPart("html", markup),
            ...Array.map(inline, ([first, bytes]) => attachmentPart(first, bytes)),
          ],
        } satisfies Part)
      : textPart("html", markup),
  );
  const text = Option.map(Option.fromUndefinedOr(message.text), (plain) =>
    textPart("plain", plain),
  );
  const content: Option.Option<Part> = Option.match(text, {
    onNone: () => html,
    onSome: (plain) =>
      Option.some(
        Option.match(html, {
          onNone: () => plain,
          onSome: (rich): Part => ({
            kind: "multipart",
            subtype: "alternative",
            parts: [plain, rich],
          }),
        }),
      ),
  });
  return Option.map(content, (body) =>
    Array.isArrayNonEmpty(files)
      ? {
          kind: "multipart",
          subtype: "mixed",
          parts: [body, ...Array.map(files, ([first, bytes]) => attachmentPart(first, bytes))],
        }
      : body,
  );
};

/**
 * A part's header and body. A boundary starts `=_`, which neither
 * quoted-printable nor base64 can produce, so it never occurs in a body;
 * it ends in the multipart's subtype, of which a message has one each.
 */
const render = (part: Part, token: string): string => {
  if (part.kind === "leaf") return [...part.headers, "", part.body].join(CRLF);
  const boundary = `=_${token}.${part.subtype}`;
  const children = Array.map(part.parts, (child) => render(child, token));
  return [
    `Content-Type: multipart/${part.subtype};`,
    ` boundary="${boundary}"`,
    "",
    ...Array.flatMap(children, (child) => [`--${boundary}`, child]),
    `--${boundary}--`,
  ].join(CRLF);
};

const domainPattern =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/;

/** A message that was built without its checks (cast, or `disableChecks`) still never reaches a header. */
const checked = (message: EmailMessage): Effect.Effect<EmailMessage, EmailValidationError> =>
  Schema.decodeEffect(Schema.toType(EmailMessage), { errors: "all" })(message).pipe(
    Effect.mapError((error) => invalid(issueLines(error))),
  );

const invalid = (issues: ReadonlyArray<string>): EmailValidationError =>
  new EmailValidationError({
    message: "Invalid MIME message",
    issues,
  });

/**
 * Options for {@link make} and {@link serialize}: `messageIdDomain` is the
 * right-hand side of the `Message-ID` (a sending domain you control), and
 * `date` the `Date` header, now when left out.
 *
 * @since 0.11.0
 */
export interface Options {
  readonly messageIdDomain: string;
  readonly date?: DateTime.Utc;
}

/**
 * A serialised message: its `Message-ID` (with angle brackets) and the bytes.
 *
 * @since 0.11.0
 */
export interface MimeMessage {
  readonly messageId: string;
  readonly bytes: Uint8Array;
}

/**
 * Serialise a message as RFC 5322 / MIME, with its `Message-ID`. See
 * {@link serialize}.
 *
 * @since 0.11.0
 */
export const make = Effect.fn("Mime.make")(function* (message: EmailMessage, options: Options) {
  const decoded = yield* checked(message);
  if (!domainPattern.test(options.messageIdDomain)) {
    return yield* invalid([`messageIdDomain is not a domain name: ${options.messageIdDomain}`]);
  }
  if (decoded.template !== undefined) {
    return yield* invalid(["a provider template can't be serialised: render the message first"]);
  }
  const attachments = Array.map(
    decoded.attachments ?? [],
    (attachment) => [attachment, attachment.content] as const,
  );
  const body = yield* Effect.mapError(Effect.fromOption(bodyOf(decoded, attachments)), () =>
    invalid(["a MIME message needs text or html"]),
  );
  const date = yield* Option.match(Option.fromUndefinedOr(options.date), {
    onNone: () => DateTime.now,
    onSome: Effect.succeed,
  });
  const random = yield* Effect.forEach(
    Array.makeBy(16, () => 256),
    (bound) => Random.nextIntBetween(0, bound, { halfOpen: true }),
    { concurrency: 1 },
  );

  const token = Hex.encode(Uint8Array.from(random));
  const messageId = `<${token}@${options.messageIdDomain}>`;
  const cc = decoded.cc ?? [];
  const headers = [
    field("From", spaced(addressWords(decoded.from))),
    ...(decoded.replyTo === undefined
      ? []
      : [field("Reply-To", spaced(addressWords(decoded.replyTo)))]),
    field("To", spaced(addressListWords(decoded.to))),
    ...(Array.isReadonlyArrayNonEmpty(cc) ? [field("Cc", spaced(addressListWords(cc)))] : []),
    field("Subject", textTokens(decoded.subject)),
    `Date: ${formatDate(date)}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
    ...Array.map(Record.toEntries(decoded.headers ?? {}), ([name, value]) =>
      field(name, textTokens(value)),
    ),
  ];
  const text = `${headers.join(CRLF)}${CRLF}${render(body, token)}${CRLF}`;
  return { messageId, bytes: encoder.encode(text) } satisfies MimeMessage;
});

/**
 * Serialise a message as RFC 5322 / MIME bytes, CRLF line ends throughout.
 *
 * - `text` and `html` together are `multipart/alternative`; inline
 *   attachments (with a `contentId`) are `multipart/related` with the HTML;
 *   other attachments make it `multipart/mixed`.
 * - Bodies are UTF-8 quoted-printable; attachments base64, in 76-character
 *   lines.
 * - A subject, display name or custom header value that isn't printable
 *   ASCII becomes RFC 2047 encoded words; a non-ASCII filename an RFC 2231
 *   parameter. Addresses are written as they are (RFC 6532 for non-ASCII).
 * - `Bcc` is left out: the transport's envelope carries those recipients.
 *
 * The message is decoded again first, so a hand-built value with a line
 * break in a header or address fails with an {@link EmailValidationError}
 * rather than adding a header. So does a provider `template`, a message with
 * neither `text` nor `html`, an attachment whose content isn't base64, and a
 * `messageIdDomain` that isn't a domain name. The `Message-ID` and the
 * boundaries come from the `Random` service.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as DateTime from "effect/DateTime";
 * import * as Effect from "effect/Effect";
 * import { Email, Mime } from "@thomasfosterau/effect-connect";
 *
 * const bytes = Effect.runSync(
 *   Mime.serialize(
 *     new Email.EmailMessage({
 *       from: { email: Email.EmailAddress.make("noreply@example.com") },
 *       to: [{ email: Email.EmailAddress.make("reader@example.com"), name: "Zoë" }],
 *       subject: "Welcome",
 *       text: "Hello!",
 *     }),
 *     { messageIdDomain: "example.com", date: DateTime.makeUnsafe(0) },
 *   ),
 * );
 * const text = new TextDecoder().decode(bytes);
 * assert.ok(text.includes("To: =?UTF-8?B?Wm/Dqw==?= <reader@example.com>\r\n"));
 * assert.ok(text.includes("Date: Thu, 01 Jan 1970 00:00:00 +0000\r\n"));
 * ```
 *
 * @since 0.11.0
 */
export const serialize = (
  message: EmailMessage,
  options: Options,
): Effect.Effect<Uint8Array, EmailValidationError> =>
  Effect.map(make(message, options), (mime) => mime.bytes);
