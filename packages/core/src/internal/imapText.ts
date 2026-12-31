// Text as mail servers write it: modified UTF-7 mailbox names (RFC 3501 §5.1.3), encoded words (RFC 2047) and extended parameters (RFC 2231). Every decoder is total: what it can't read, it leaves as it is.

import * as Array from "effect/Array";
import * as Base64 from "effect/encoding/Base64";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as String from "effect/String";

const base64Bytes = (text: string): Option.Option<Uint8Array> => {
  const bare = text.replace(/=+$/, "");
  return Option.getSuccess(Base64.decode(bare.padEnd(Math.ceil(bare.length / 4) * 4, "=")));
};

/** `bytes` in `charset`, or none when the runtime doesn't know it. */
const decodeCharset = (charset: string, bytes: Uint8Array): Option.Option<string> =>
  Option.liftThrowable(() => new TextDecoder(charset).decode(bytes))();

/** A mailbox name as modified UTF-7: printable ASCII, whatever the name holds. */
export const encodeMailbox = (name: string): string =>
  name.replace(/&|[^\x20-\x7E]+/g, (run) => {
    if (run === "&") return "&-";
    const units = Array.flatMap(Array.range(0, run.length - 1), (index) => {
      const unit = run.charCodeAt(index);
      return [unit >> 8, unit & 0xff];
    });
    const encoded = Base64.encode(Uint8Array.from(units));
    return `&${encoded.replace(/=+$/, "").replace(/\//g, ",")}-`;
  });

/** A mailbox name from modified UTF-7. */
export const decodeMailbox = (name: string): string =>
  name.replace(/&([^&-]*)-/g, (raw, encoded: string) =>
    encoded === ""
      ? "&"
      : Option.match(base64Bytes(encoded.replace(/,/g, "/")), {
          onNone: () => raw,
          onSome: (bytes) =>
            Array.join(
              Array.map(Array.chunksOf(Array.fromIterable(bytes), 2), ([high, low]) =>
                low === undefined ? "" : globalThis.String.fromCharCode((high << 8) | low),
              ),
              "",
            ),
        }),
  );

const latin1 = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

/** Text whose `escape`-prefixed hex pairs are bytes (`=41`, `%41`). */
const hexEscaped = (text: string, escape: RegExp): Uint8Array =>
  latin1(
    text.replace(escape, (_, hex: string) =>
      globalThis.String.fromCharCode(Number.parseInt(hex, 16)),
    ),
  );

interface Word {
  readonly charset: string;
  readonly bytes: Uint8Array;
}

const wordOf = (match: RegExpExecArray): Option.Option<Word> => {
  const [, charset = "", encoding = "", text = ""] = match;
  // A `*` in the charset starts a language tag (RFC 2231 §5).
  const label = charset.replace(/\*.*$/, "");
  const bytes =
    String.toUpperCase(encoding) === "B"
      ? base64Bytes(text)
      : Option.some(hexEscaped(text.replace(/_/g, " "), /=([0-9a-f]{2})/gi));
  return Option.map(bytes, (value) => ({ charset: label, bytes: value }));
};

const EncodedWord = /=\?([^?\s]+)\?([bq])\?([^?\r\n]*)\?=/gi;

/** A run of adjacent words in one charset. */
interface Run {
  readonly charset: string;
  readonly chunks: Array<Uint8Array>;
}

const concat = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(Array.reduce(chunks, 0, (size, chunk) => size + chunk.length));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};

/** A header value with its encoded words decoded; adjacent words join, also mid-character. */
export const decodeWords = (text: string): string => {
  const parts: Array<string | Run> = [];
  let at = 0;
  for (const match of text.matchAll(EncodedWord)) {
    const word = wordOf(match);
    if (Option.isSome(word) && Option.isSome(decodeCharset(word.value.charset, new Uint8Array()))) {
      const gap = text.slice(at, match.index);
      const last = parts.at(-1);
      const adjacent = last !== undefined && !String.isString(last) && gap.trim() === "";
      if (!adjacent && gap !== "") parts.push(gap);
      if (adjacent && last.charset === word.value.charset) last.chunks.push(word.value.bytes);
      else parts.push({ charset: word.value.charset, chunks: [word.value.bytes] });
      at = match.index + match[0].length;
    }
  }
  parts.push(text.slice(at));
  return Array.join(
    Array.map(parts, (part) =>
      String.isString(part)
        ? part
        : Option.getOrElse(decodeCharset(part.charset, concat(part.chunks)), () => ""),
    ),
    "",
  );
};

export type Parameters = Readonly<Record<string, string>>;

interface Section {
  readonly index: number;
  readonly encoded: boolean;
  readonly value: string;
}

/** The pieces of `name*0*=…; name*1=…` (or a lone `name*=…`), in order. */
const sectionsOf = (parameters: Parameters, name: string): ReadonlyArray<Section> =>
  Array.sort(
    Array.flatMap(Record.toEntries(parameters), ([key, value]) => {
      const match = /^\*(?:(\d{1,4})(\*)?)?$/.exec(key.slice(name.length));
      return match === null || !key.startsWith(name)
        ? []
        : [
            {
              index: Number(match[1] ?? 0),
              encoded: match[1] === undefined || match[2] !== undefined,
              value,
            },
          ];
    }),
    Order.mapInput(Order.Number, (section: Section) => section.index),
  );

/** A parameter's value (names are lower case), from its RFC 2231 form or its plain one. */
export const parameter = (parameters: Parameters, name: string): Option.Option<string> => {
  const sections = sectionsOf(parameters, name);
  const plain = () => Option.map(Record.get(parameters, name), decodeWords);
  if (!Array.isReadonlyArrayNonEmpty(sections)) return plain();
  const charset = /^([^']*)'[^']*'/.exec(sections[0].value);
  const encoder = new TextEncoder();
  const chunks = Array.map(sections, (section, index) => {
    const value = index === 0 ? section.value.slice(charset?.[0].length ?? 0) : section.value;
    return section.encoded ? hexEscaped(value, /%([0-9a-f]{2})/gi) : encoder.encode(value);
  });
  return Option.orElse(decodeCharset(charset?.[1] || "utf-8", concat(chunks)), plain);
};
