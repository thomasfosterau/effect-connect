// The IMAP response grammar (RFC 3501 §7, §9): an incremental decoder from TCP chunks to responses, literals included, bounded in size and nesting.

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as String from "effect/String";

export interface Atom {
  readonly _tag: "Atom";
  readonly text: string;
}

interface Quoted {
  readonly _tag: "Quoted";
  readonly text: string;
}

export interface Literal {
  readonly _tag: "Literal";
  readonly bytes: Uint8Array;
}

export interface List {
  readonly _tag: "List";
  readonly items: ReadonlyArray<Value>;
}

export type Value = Atom | Quoted | Literal | List;

export const isAtom = (value: Value): value is Atom => Predicate.isTagged(value, "Atom");
export const isLiteral = (value: Value): value is Literal => Predicate.isTagged(value, "Literal");
export const isList = (value: Value): value is List => Predicate.isTagged(value, "List");

/** `+ text`: the server waits for the rest of a command. */
export interface Continuation {
  readonly _tag: "Continuation";
  readonly text: string;
}

/** `tag OK [CODE args] text`; `tag` is `*` for an untagged one. */
export interface Status {
  readonly _tag: "Status";
  readonly tag: string;
  readonly status: string;
  readonly code: Option.Option<string>;
  readonly args: string;
  readonly text: string;
}

/** `* 3 FETCH (…)` or `* LIST …`: `number` is the message number or count before the name. */
export interface Untagged {
  readonly _tag: "Untagged";
  readonly number: Option.Option<number>;
  readonly name: string;
  readonly values: ReadonlyArray<Value>;
}

export type Response = Continuation | Status | Untagged;

export const isStatus = (response: Response): response is Status =>
  Predicate.isTagged(response, "Status");
export const isUntagged = (response: Response): response is Untagged =>
  Predicate.isTagged(response, "Untagged");

type Segment = string | Uint8Array;

/** Enough for a `SEARCH` answer of a million UIDs. */
const MAX_LINE = 8 * 1024 * 1024;
const MAX_DEPTH = 100;
const LF = 10;
const CR = 13;

const fail = (message: string): Result.Result<never, string> => Result.fail(message);

/** The index after the quoted string that opens at `start`, or -1 when it isn't closed. */
const quotedEnd = (text: string, start: number): number => {
  let at = start + 1;
  while (at < text.length && text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
  return at < text.length ? at + 1 : -1;
};

/** `BODY[…]` and `BINARY[…]` are single atoms, whatever the brackets hold. */
const isSectionName = (name: string): boolean => /^(?:body|binary|binary\.size)$/i.test(name);

/** The index after the atom at `start`, or -1 when its section isn't closed. */
const atomEnd = (text: string, start: number): number => {
  let at = start;
  while (at < text.length && !' ()"'.includes(text.charAt(at))) {
    if (text[at] === "[" && at - start <= 11 && isSectionName(text.slice(start, at))) {
      const close = text.indexOf("]", at);
      if (close < 0) return -1;
      at = close;
    }
    at += 1;
  }
  return at;
};

type Stack = Array<Array<Value>>;

const push = (stack: Stack, value: Value): void => {
  stack.at(-1)?.push(value);
};

const closeList = (stack: Stack): Option.Option<string> => {
  const items = stack.length > 1 ? stack.pop() : undefined;
  if (items === undefined) return Option.some("a list closes that never opened");
  push(stack, { _tag: "List", items });
  return Option.none();
};

/** Reads the token at `at` into `stack`: the index after it, or why it isn't one. */
const readToken = (text: string, at: number, stack: Stack): Result.Result<number, string> => {
  const char = text[at];
  if (char === " ") return Result.succeed(at + 1);
  if (char === "(") {
    if (stack.length > MAX_DEPTH) return fail("its lists nest too deeply");
    stack.push([]);
    return Result.succeed(at + 1);
  }
  if (char === ")")
    return Option.match(closeList(stack), { onNone: () => Result.succeed(at + 1), onSome: fail });
  const quoted = char === '"';
  const end = quoted ? quotedEnd(text, at) : atomEnd(text, at);
  if (end < 0) return fail("a string or section is not closed");
  push(
    stack,
    quoted
      ? { _tag: "Quoted", text: text.slice(at + 1, end - 1).replace(/\\(.)/gsu, "$1") }
      : { _tag: "Atom", text: text.slice(at, end) },
  );
  return Result.succeed(end);
};

const parseValues = (
  segments: ReadonlyArray<Segment>,
): Result.Result<ReadonlyArray<Value>, string> => {
  const root: Array<Value> = [];
  const stack: Stack = [root];
  for (const segment of segments) {
    if (segment instanceof Uint8Array) {
      push(stack, { _tag: "Literal", bytes: segment });
    } else {
      let at = 0;
      while (at < segment.length) {
        const next = readToken(segment, at, stack);
        if (Result.isFailure(next)) return Result.fail(next.failure);
        at = next.success;
      }
    }
  }
  return stack.length === 1 ? Result.succeed(root) : fail("a list is not closed");
};

/** Status and continuation lines end in free text, which can look like anything. */
const isFreeText = (line: string): boolean =>
  /^(?:\+|\S+ (?:OK|NO|BAD|BYE|PREAUTH)(?: |$))/i.test(line);

const StatusLine =
  /^(\S+) (OK|NO|BAD|BYE|PREAUTH)(?: \[([^\] ]+)(?: ([^\]]*))?\])?(?: ([^\r\n]*))?$/i;

const parseFreeText = (line: string): Result.Result<Response, string> => {
  if (line.startsWith("+"))
    return Result.succeed({ _tag: "Continuation", text: line.slice(1).trim() });
  const match = StatusLine.exec(line);
  return match === null
    ? fail("a status line is malformed")
    : Result.succeed({
        _tag: "Status",
        tag: match[1] ?? "",
        status: String.toUpperCase(match[2] ?? ""),
        code: Option.map(Option.fromUndefinedOr(match[3]), String.toUpperCase),
        args: match[4] ?? "",
        text: match[5] ?? "",
      });
};

export const numberOf = (value: Option.Option<Value>): Option.Option<number> =>
  Option.flatMap(value, (innerValue) =>
    isAtom(innerValue) && /^\d{1,16}$/.test(innerValue.text)
      ? Option.some(Number(innerValue.text))
      : Option.none(),
  );

const atomOf = (value: Option.Option<Value>): Option.Option<string> =>
  Option.flatMap(value, (innerValue) =>
    isAtom(innerValue) ? Option.some(innerValue.text) : Option.none(),
  );

const parseResponse = (segments: ReadonlyArray<Segment>): Result.Result<Response, string> => {
  const parsed = parseValues(segments);
  if (Result.isFailure(parsed)) return Result.fail(parsed.failure);
  const [star, ...rest] = parsed.success;
  const number = numberOf(Array.head(rest));
  const named = Option.isSome(number) ? Array.drop(rest, 1) : rest;
  const name = atomOf(Array.head(named));
  return star !== undefined && isAtom(star) && star.text === "*" && Option.isSome(name)
    ? Result.succeed({
        _tag: "Untagged",
        number,
        name: String.toUpperCase(name.value),
        values: Array.drop(named, 1),
      })
    : fail("a line is not an IMAP response");
};

/** The size a line's trailing `{n}` announces. */
const literalSize = (line: string): Option.Option<readonly [text: string, size: number]> =>
  Option.map(Option.fromNullishOr(/~?\{(\d{1,15})\+?\}$/.exec(line.slice(-20))), (match) => [
    line.slice(0, -match[0].length),
    Number(match[1]),
  ]);

export interface Decoder {
  readonly feed: (chunk: Uint8Array) => void;
  /** The next whole response, or none until more is fed. After a failure the stream can't be read on. */
  readonly next: () => Result.Result<Option.Option<Response>, string>;
  /** Whether everything fed was returned by `next`. */
  readonly isEmpty: () => boolean;
}

/** A decoder that holds at most `maxResponse` bytes of one response. */
export const makeDecoder = (maxResponse: number): Decoder => {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  // The unread bytes are `bytes[start..end]`; those before `scanned` hold no line end.
  let bytes = new Uint8Array(4096);
  let start = 0;
  let end = 0;
  let scanned = 0;
  let segments: Array<Segment> = [];
  let taken = 0;
  let literal = Option.none<number>();

  const feed = (chunk: Uint8Array): void => {
    if (end + chunk.length > bytes.length) {
      const unread = bytes.subarray(start, end);
      const grown = new Uint8Array(Math.max(4096, 2 * (unread.length + chunk.length)));
      grown.set(unread);
      scanned -= start;
      end = unread.length;
      start = 0;
      bytes = grown;
    }
    bytes.set(chunk, end);
    end += chunk.length;
  };

  /** Takes `size` unread bytes, leaving out the last `drop`. */
  const take = (size: number, drop: number): Uint8Array => {
    const out = bytes.slice(start, start + size - drop);
    start += size;
    scanned = start;
    taken += size;
    return out;
  };

  const takeLine = (): Option.Option<string> => {
    const at = bytes.subarray(0, end).indexOf(LF, scanned);
    if (at < 0) {
      scanned = end;
      return Option.none();
    }
    const crlf = at > start && bytes[at - 1] === CR;
    return Option.some(decoder.decode(take(at + 1 - start, crlf ? 2 : 1)));
  };

  const complete = (parsed: Result.Result<Response, string>) => {
    segments = [];
    taken = 0;
    return Result.map(parsed, Option.some);
  };

  /** Takes the literal the last line announced: false while it isn't all here. */
  const takeLiteral = (): boolean => {
    if (Option.isNone(literal)) return true;
    if (end - start < literal.value) return false;
    segments.push(take(literal.value, 0));
    literal = Option.none();
    return true;
  };

  /** Adds a line to the response: the outcome when it ends there, none when a literal follows. */
  const addLine = (line: string): Option.Option<Result.Result<Option.Option<Response>, string>> => {
    if (Array.isReadonlyArrayEmpty(segments) && isFreeText(line))
      return Option.some(complete(parseFreeText(line)));
    const announced = literalSize(line);
    if (Option.isNone(announced)) {
      segments.push(line);
      return Option.some(complete(parseResponse(segments)));
    }
    const [text, size] = announced.value;
    if (taken + size > maxResponse)
      return Option.some(fail(`a response is over ${maxResponse} bytes`));
    segments.push(text);
    literal = Option.some(size);
    return Option.none();
  };

  const next = (): Result.Result<Option.Option<Response>, string> => {
    while (takeLiteral()) {
      const line = takeLine();
      if (Option.isNone(line))
        return end - start > MAX_LINE ? fail("a line is too long") : Result.succeed(Option.none());
      const outcome = addLine(line.value);
      if (Option.isSome(outcome)) return outcome.value;
    }
    return Result.succeed(Option.none());
  };

  return { feed, next, isEmpty: () => start === end && Array.isReadonlyArrayEmpty(segments) };
};
