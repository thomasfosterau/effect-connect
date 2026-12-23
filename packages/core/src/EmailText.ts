/**
 * Plain-text email bodies: a `text` tagged template for writing one by hand,
 * and `fromHtml` for deriving one from rendered HTML, keeping what a reader
 * of the text part needs (structure, list markers, link targets, image alt
 * text) and dropping what they don't (styles, hidden preheaders, markup).
 *
 * @module EmailText
 * @since 0.4.0
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import { UNSAFE_URL, type Interpolation, type InterpolationArray } from "./EmailHtml.ts";

const isInterpolationArray = (value: Interpolation): value is InterpolationArray =>
  Arr.isArray(value);

const renderValue = (value: Interpolation): string => {
  if (P.isBoolean(value)) return "";
  if (Option.isOption(value)) return Option.match(value, { onNone: () => "", onSome: renderValue });
  if (isInterpolationArray(value)) return value.map(renderValue).join("");
  return String(value);
};

/** The smallest indentation of the lines the template's own text starts. */
const literalIndent = (strings: TemplateStringsArray): number => {
  let min = Number.POSITIVE_INFINITY;
  strings.forEach((string, i) => {
    const lines = string.split("\n");
    lines.slice(1).forEach((line, j) => {
      const isLast = j === lines.length - 2;
      const followedByValue = isLast && i < strings.length - 1;
      if (line.trim() === "" && !followedByValue) return;
      min = Math.min(min, line.length - line.replace(/^[ \t]*/, "").length);
    });
  });
  return Number.isFinite(min) ? min : 0;
};

/**
 * Write a plain-text body as an indented template literal: the common
 * indentation of the template's lines and its leading and trailing blank
 * lines are removed, so it can sit inside code. Nothing is escaped (plain
 * text has nothing to escape); booleans and
 * `Option.none()` render nothing.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import { EmailText } from "@thomasfosterau/effect-connect";
 *
 * const name = "Ada";
 * const body = EmailText.text`
 *   Hello, ${name}!
 *
 *   Welcome aboard.
 * `;
 * assert.strictEqual(body, "Hello, Ada!\n\nWelcome aboard.");
 * ```
 *
 * @since 0.4.0
 */
export const text = (
  strings: TemplateStringsArray,
  ...values: ReadonlyArray<Interpolation>
): string => {
  const indent = literalIndent(strings);
  // Only the template's own lines are dedented: an interpolated value is
  // written as it is, its own indentation included.
  const lineStart = new RegExp(`\\n[ \\t]{0,${indent}}`, "g");
  const first = new RegExp(`^[ \\t]{0,${indent}}`);
  const literals = strings.map((string, i) => {
    const dedented = string.replace(/\r\n?/g, "\n").replace(lineStart, "\n");
    return i === 0 ? dedented.replace(first, "") : dedented;
  });
  return Arr.zipWith(
    literals,
    [...values.map((value) => renderValue(value).replace(/\r\n?/g, "\n")), ""],
    (string, value) => string + value,
  )
    .join("")
    .replace(/^(?:[ \t]*\n)+/, "")
    .replace(/(?:\n[ \t]*)+$/, "")
    .trimEnd();
};

// --- HTML to text ----------------------------------------------------------

const named: ReadonlyMap<string, string> = new Map(
  Object.entries({
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    copy: "©",
    reg: "®",
    trade: "™",
    mdash: "—",
    ndash: "–",
    hellip: "…",
    lsquo: "‘",
    rsquo: "’",
    ldquo: "“",
    rdquo: "”",
    laquo: "«",
    raquo: "»",
    bull: "•",
    middot: "·",
    euro: "€",
    pound: "£",
    yen: "¥",
    cent: "¢",
    deg: "°",
    times: "×",
    zwnj: "",
    zwj: "",
    shy: "",
  }),
);

const decodeEntities = (value: string): string =>
  value
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
      if (body[0] === "#") {
        const code =
          body[1] === "x" || body[1] === "X"
            ? parseInt(body.slice(2), 16)
            : parseInt(body.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      return named.get(body.toLowerCase()) ?? match;
    })
    // Invisible characters preheader padding relies on.
    .replace(/\u00ad|\u034f|[\u200b-\u200d]|\u2060|\ufeff/g, "");

// Linear on malformed markup: an unclosed comment runs to the end, as in HTML,
// and an unquoted `<` ends a tag, so a failed match isn't scanned again from
// every `<` inside it.
const tokens =
  /<!--(?:-?>|[\s\S]*?(?:-->|$))|<![^>]*(?:>|$)|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))?)*)\s*\/?>/g;
const attributePattern = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

const parseAttributes = (source: string): ReadonlyMap<string, string> => {
  const attributes = new Map<string, string>();
  for (const match of source.matchAll(attributePattern)) {
    attributes.set(
      (match[1] ?? "").toLowerCase(),
      decodeEntities(match[2] ?? match[3] ?? match[4] ?? ""),
    );
  }
  return attributes;
};

const voidElements = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);
const droppedElements = new Set([
  "head",
  "title",
  "style",
  "script",
  "template",
  "noscript",
  "svg",
]);
const paragraphs = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "table",
  "pre",
  "dl",
]);
const blocks = new Set([
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "aside",
  "nav",
  "tr",
  "li",
  "dt",
  "dd",
  "center",
  "address",
  "figure",
  "figcaption",
  "hr",
]);

const isHidden = (attributes: ReadonlyMap<string, string>): boolean => {
  const style = (attributes.get("style") ?? "").replace(/\s+/g, "").toLowerCase();
  return (
    attributes.has("hidden") ||
    attributes.get("aria-hidden") === "true" ||
    style.includes("display:none") ||
    style.includes("mso-hide:all")
  );
};

const bareTarget = (href: string): string => href.replace(/^(?:mailto|tel|sms):/i, "");

interface ListState {
  readonly ordered: boolean;
  next: number;
}

interface LinkState {
  readonly href: string;
  /** Where the label starts; `none` until the line prefix before it is written. */
  start: Option.Option<number>;
}

/**
 * The text written so far, as chunks joined once at the end (re-scanning one
 * growing string at every break would make the conversion quadratic), and
 * what the next chunk of text needs first.
 */
interface Writer {
  readonly parts: Array<string>;
  length: number;
  breaks: number;
  lineStart: boolean;
  marker: string;
  preDepth: number;
  cellsInRow: number;
  readonly lists: Array<ListState>;
  /** The open link, if any: opening another closes it. */
  readonly links: Array<LinkState>;
}

/** The open elements, and the depth of the dropped one being skipped (or -1). */
interface Cursor {
  readonly stack: Array<string>;
  /** How many of each element `stack` holds. */
  readonly open: Map<string, number>;
  skipUntil: number;
}

const append = (w: Writer, chunk: string) => {
  if (chunk === "") return;
  w.parts.push(chunk);
  w.length += chunk.length;
};

const isBlank = (char: string): boolean => char === " " || char === "\t";

/** Remove the spaces and tabs the output ends with. */
const trimTrailing = (w: Writer) => {
  while (w.parts.length > 0) {
    const last = w.parts.length - 1;
    const part = w.parts[last] ?? "";
    // Not `/[ \t]+$/`, which rescans every run of spaces inside the part.
    let end = part.length;
    while (isBlank(part.charAt(end - 1))) end--;
    const trimmed = part.slice(0, end);
    w.length -= part.length - trimmed.length;
    if (trimmed !== "") {
      w.parts[last] = trimmed;
      return;
    }
    w.parts.pop();
  }
};

const endsWithSpace = (w: Writer): boolean =>
  Arr.last(w.parts)
    .pipe(Option.getOrElse(() => ""))
    .endsWith(" ");

/** The output from offset `start` on. */
const since = (w: Writer, start: number): string => {
  let i = w.parts.length;
  let offset = w.length;
  while (i > 0 && offset > start) {
    i--;
    offset -= (w.parts[i] ?? "").length;
  }
  return w.parts
    .slice(i)
    .join("")
    .slice(start - offset);
};

const block = (w: Writer, n: number) => {
  if (w.length > 0) w.breaks = Math.max(w.breaks, n);
};

const flushBreaks = (w: Writer) => {
  if (w.breaks === 0) return;
  trimTrailing(w);
  append(w, "\n".repeat(w.breaks));
  w.breaks = 0;
  w.lineStart = true;
};

/** Lists nested deeper are indented no further, so the output stays in proportion to the input. */
const MAX_INDENT = 16;

const linePrefix = (w: Writer): string => {
  const indent = "  ".repeat(Math.min(MAX_INDENT, Math.max(0, w.lists.length - 1)));
  if (w.marker !== "") return indent + w.marker;
  return w.lists.length > 0 ? `${indent}  ` : indent;
};

/** The chunk to append at the start of a line, writing the line's prefix. */
const startLine = (w: Writer, chunk: string): string => {
  const value = w.preDepth > 0 ? chunk : chunk.replace(/^ +/, "");
  if (value === "") return "";
  append(w, linePrefix(w));
  w.marker = "";
  w.lineStart = false;
  // A link opened before the prefix starts after it, so a list marker isn't
  // read as part of its label.
  w.links.forEach((link) => {
    if (Option.isNone(link.start)) link.start = Option.some(w.length);
  });
  return value;
};

const write = (w: Writer, chunk: string) => {
  if (chunk === "") return;
  flushBreaks(w);
  if (w.lineStart) {
    append(w, startLine(w, chunk));
    return;
  }
  append(w, endsWithSpace(w) && chunk.startsWith(" ") ? chunk.slice(1) : chunk);
};

const lineBreak = (w: Writer) => {
  if (w.length === 0) return;
  trimTrailing(w);
  append(w, "\n".repeat(w.breaks + 1));
  w.breaks = 0;
  w.lineStart = true;
};

const writeText = (w: Writer, raw: string) => {
  const decoded = decodeEntities(raw);
  if (w.preDepth === 0) {
    write(w, decoded.replace(/[\s\u00a0]+/g, " "));
    return;
  }
  decoded.split("\n").forEach((line, i) => {
    if (i > 0) lineBreak(w);
    write(w, line);
  });
};

/** HTML's `start`: any integer, 1 when absent or not a number. */
const listStart = (attributes: ReadonlyMap<string, string>): number => {
  const start = Number.parseInt(attributes.get("start") ?? "", 10);
  return Number.isNaN(start) ? 1 : start;
};

const openList = (ordered: boolean) => (w: Writer, attributes: ReadonlyMap<string, string>) => {
  block(w, w.lists.length === 0 ? 2 : 1);
  w.lists.push({ ordered, next: listStart(attributes) });
};

const closeList = (w: Writer) => {
  w.lists.pop();
  block(w, w.lists.length === 0 ? 2 : 1);
};

const listMarker = (list: Option.Option<ListState>): string =>
  Option.match(
    Option.filter(list, (state) => state.ordered),
    {
      onNone: () => "- ",
      onSome: (state) => `${state.next++}. `,
    },
  );

const openCell = (w: Writer) => {
  if (w.cellsInRow > 0 && !w.lineStart) write(w, " ");
  w.cellsInRow++;
};

const closeLink = (w: Writer) => {
  const link = w.links.pop();
  if (link === undefined) return;
  const { href } = link;
  if (href === "" || href.startsWith("#") || href === UNSAFE_URL) return;
  const label = Option.match(link.start, {
    onNone: () => "",
    onSome: (start) => since(w, start).trim(),
  });
  const target = bareTarget(href);
  if (label === href || label === target) return;
  write(w, label === "" ? target : ` (${target})`);
};

const openLink = (w: Writer, attributes: ReadonlyMap<string, string>) => {
  closeLink(w);
  const pending = w.lineStart || w.breaks > 0;
  w.links.push({
    href: attributes.get("href")?.trim() ?? "",
    start: pending ? Option.none() : Option.some(w.length),
  });
};

type OpenHandler = (w: Writer, attributes: ReadonlyMap<string, string>) => void;

const onOpen: ReadonlyMap<string, OpenHandler> = new Map<string, OpenHandler>([
  ["br", lineBreak],
  ["ul", openList(false)],
  ["ol", openList(true)],
  [
    "li",
    (w) => {
      w.marker = listMarker(Arr.last(w.lists));
    },
  ],
  [
    "pre",
    (w) => {
      w.preDepth++;
    },
  ],
  [
    "tr",
    (w) => {
      w.cellsInRow = 0;
    },
  ],
  ["td", openCell],
  ["th", openCell],
  ["a", openLink],
  [
    "img",
    (w, attributes) => {
      const alt = attributes.get("alt")?.trim() ?? "";
      if (alt !== "") write(w, ` ${alt} `);
    },
  ],
]);

const onClose: ReadonlyMap<string, (w: Writer) => void> = new Map<string, (w: Writer) => void>([
  ["a", closeLink],
  ["ul", closeList],
  ["ol", closeList],
  [
    "pre",
    (w) => {
      w.preDepth = Math.max(0, w.preDepth - 1);
    },
  ],
]);

/** The blank lines (2) or line break (1) an element is set apart by. */
const spacing = (name: string): number => {
  if (paragraphs.has(name)) return 2;
  return blocks.has(name) ? 1 : 0;
};

const pushOpen = (cursor: Cursor, name: string) => {
  cursor.stack.push(name);
  cursor.open.set(name, (cursor.open.get(name) ?? 0) + 1);
};

/** Take the innermost open `name` and what is open inside it off the stack, innermost first. */
const popThrough = (cursor: Cursor, name: string): ReadonlyArray<string> => {
  const closed: Array<string> = [];
  while ((cursor.open.get(name) ?? 0) > 0 && closed.at(-1) !== name) {
    const element = cursor.stack.pop() ?? name;
    cursor.open.set(element, (cursor.open.get(element) ?? 0) - 1);
    closed.push(element);
  }
  return closed;
};

const openTag = (w: Writer, cursor: Cursor, name: string, source: string) => {
  const isVoid = voidElements.has(name);
  if (cursor.skipUntil >= 0) {
    if (!isVoid) pushOpen(cursor, name);
    return;
  }
  const attributes = parseAttributes(source);
  const dropped = droppedElements.has(name) || isHidden(attributes);
  if (dropped && !isVoid) cursor.skipUntil = cursor.stack.length;
  if (!isVoid) pushOpen(cursor, name);
  if (dropped) return;
  block(w, spacing(name));
  onOpen.get(name)?.(w, attributes);
};

const closeTag = (w: Writer, cursor: Cursor, name: string) => {
  const closing = popThrough(cursor, name);
  if (cursor.skipUntil >= 0) {
    if (cursor.stack.length <= cursor.skipUntil) cursor.skipUntil = -1;
    return;
  }
  closing.forEach((element) => {
    onClose.get(element)?.(w);
    block(w, spacing(element));
  });
};

/**
 * Derive a plain-text body from rendered email HTML.
 *
 * Headings and paragraphs are separated by blank lines; list items get `- `
 * or `1. ` markers, indented by nesting; links read `label (url)`, or just
 * the URL when the label is the URL; images read as their `alt` text;
 * table cells are separated by spaces and rows by lines. `<head>`, styles,
 * scripts and hidden content (`hidden`, `aria-hidden="true"`,
 * `display:none`, such as the preheader) are dropped, and entities decoded.
 *
 * It is a small converter for well-formed email markup, not a general HTML
 * parser.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import { EmailText } from "@thomasfosterau/effect-connect";
 *
 * const text = EmailText.fromHtml(
 *   '<h1>Welcome</h1><p>Start <a href="https://example.com">here</a>.</p><ul><li>One</li><li>Two</li></ul>',
 * );
 * assert.strictEqual(text, "Welcome\n\nStart here (https://example.com).\n\n- One\n- Two");
 * ```
 *
 * @since 0.4.0
 */
export const fromHtml = (markup: string): string => {
  const w: Writer = {
    parts: [],
    length: 0,
    breaks: 0,
    lineStart: true,
    marker: "",
    preDepth: 0,
    cellsInRow: 0,
    lists: [],
    links: [],
  };
  const cursor: Cursor = { stack: [], open: new Map(), skipUntil: -1 };
  let last = 0;
  for (const match of markup.matchAll(tokens)) {
    if (cursor.skipUntil < 0) writeText(w, markup.slice(last, match.index));
    last = match.index + match[0].length;
    const name = match[2]?.toLowerCase();
    if (name === undefined) continue;
    if (match[1] === "/") closeTag(w, cursor, name);
    else openTag(w, cursor, name, match[3] ?? "");
  }
  if (cursor.skipUntil < 0) writeText(w, markup.slice(last));
  return w.parts
    .join("")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};
