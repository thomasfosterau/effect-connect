// The content lines iCalendar (RFC 5545 §3.1) and vCard (RFC 6350 §3.3) share: unfolding, parameters with RFC 6868 caret escapes, BEGIN/END nesting, and TEXT escaping.

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Str from "effect/String";

export interface Parameter {
  readonly name: string;
  readonly values: ReadonlyArray<string>;
}

export interface Line {
  readonly group: Option.Option<string>;
  readonly name: string;
  readonly parameters: ReadonlyArray<Parameter>;
  readonly value: string;
}

export interface Node {
  readonly name: string;
  readonly lines: ReadonlyArray<Line>;
  readonly children: ReadonlyArray<Node>;
}

export interface Failure {
  readonly message: string;
  readonly line: number;
}

const NAME = /^[A-Za-z0-9-]+$/;

const fail = (message: string, line: number): Result.Result<never, Failure> =>
  Result.fail({ message, line });

/** Logical lines with their first physical line number, folds joined. */
const unfold = (text: string): ReadonlyArray<readonly [number, string]> =>
  Arr.reduce(
    Str.split(text, /\r\n|\n|\r/),
    Arr.empty<readonly [number, string]>(),
    (lines, physical, index) => {
      if (Str.startsWith(" ")(physical) || Str.startsWith("\t")(physical))
        return Option.match(Arr.last(lines), {
          onNone: () => Arr.append(lines, [index + 1, physical.slice(1)] as const),
          onSome: ([number, logical]) =>
            Arr.append(Arr.dropRight(lines, 1), [
              number,
              `${logical}${physical.slice(1)}`,
            ] as const),
        });
      return Str.isEmpty(physical) ? lines : Arr.append(lines, [index + 1, physical] as const);
    },
  );

const decodeCaret = (value: string): string =>
  value.replace(/\^(\^|n|N|')/g, (_, escaped: string) =>
    escaped === "^" ? "^" : escaped === "'" ? '"' : "\n",
  );

const encodeCaret = (value: string): string =>
  value.replace(/\^/g, "^^").replace(/\r?\n/g, "^n").replace(/"/g, "^'");

interface Cursor<A> {
  readonly value: A;
  readonly index: number;
}

/** Reads one parameter value at `index`, quoted or not. */
const parameterValueAt = (
  text: string,
  index: number,
  line: number,
): Result.Result<Cursor<string>, Failure> => {
  if (text[index] === '"') {
    const close = text.indexOf('"', index + 1);
    return close < 0
      ? fail("A quoted parameter value is not closed", line)
      : Result.succeed({ value: decodeCaret(text.slice(index + 1, close)), index: close + 1 });
  }
  const end = text.slice(index).search(/[,;:"]/);
  return end < 0 || text[index + end] === '"'
    ? fail("A parameter value is malformed", line)
    : Result.succeed({ value: decodeCaret(text.slice(index, index + end)), index: index + end });
};

/** Reads one `;NAME=value,value` parameter starting at the `;` at `index`. */
const parameterAt = (
  text: string,
  index: number,
  line: number,
): Result.Result<Cursor<Parameter>, Failure> => {
  const equals = text.indexOf("=", index + 1);
  const name = equals < 0 ? "" : text.slice(index + 1, equals);
  if (!NAME.test(name)) return fail("A parameter has no valid name", line);
  const values: Array<string> = [];
  let at = equals;
  do {
    const read = parameterValueAt(text, at + 1, line);
    if (Result.isFailure(read)) return Result.fail(read.failure);
    values.push(read.success.value);
    at = read.success.index;
  } while (text[at] === ",");
  return Result.succeed({ value: { name: Str.toUpperCase(name), values }, index: at });
};

const isValidName = (group: Option.Option<string>, name: string) =>
  NAME.test(name) && Option.match(group, { onNone: () => true, onSome: (g) => NAME.test(g) });

/** Parses one unfolded line. */
const parseLine = (text: string, line: number): Result.Result<Line, Failure> => {
  const head = /^([^;:]*)/.exec(text)?.[1] ?? "";
  const dot = head.lastIndexOf(".");
  const group = dot < 0 ? Option.none<string>() : Option.some(head.slice(0, dot));
  const name = head.slice(dot + 1);
  if (!isValidName(group, name)) return fail("A content line has no valid name", line);
  const parameters: Array<Parameter> = [];
  let index = head.length;
  while (text[index] === ";") {
    const read = parameterAt(text, index, line);
    if (Result.isFailure(read)) return Result.fail(read.failure);
    parameters.push(read.success.value);
    index = read.success.index;
  }
  if (text[index] !== ":") return fail("A content line has no value", line);
  return Result.succeed({
    group,
    name: Str.toUpperCase(name),
    parameters,
    value: text.slice(index + 1),
  });
};

const utf8Length = (char: string): number => {
  const code = char.codePointAt(0) ?? 0;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
};

/** Folds a line into physical lines of at most 75 octets, never splitting a character. */
const fold = (text: string): string => {
  const chunks: Array<string> = [];
  let chunk = "";
  let octets = 0;
  for (const char of text) {
    const size = utf8Length(char);
    if (octets + size > (chunks.length === 0 ? 75 : 74)) {
      chunks.push(chunk);
      chunk = "";
      octets = 0;
    }
    chunk += char;
    octets += size;
  }
  chunks.push(chunk);
  return chunks.join("\r\n ");
};

const parameterValue = (value: string): string => {
  const encoded = encodeCaret(value);
  return /[:;,]/.test(encoded) ? `"${encoded}"` : encoded;
};

/** Writes one line, folded and ending with CRLF; a raw newline in the value is written as `\\n`. */
const printLine = (line: Line): string =>
  `${fold(
    `${Option.match(line.group, { onNone: () => "", onSome: (group) => `${group}.` })}${line.name}${Arr.join(
      Arr.map(
        line.parameters,
        (parameter) =>
          `;${parameter.name}=${Arr.join(Arr.map(parameter.values, parameterValue), ",")}`,
      ),
      "",
    )}:${line.value.replace(/\r\n|\r|\n/g, "\\n")}`,
  )}\r\n`;

interface Open {
  readonly name: string;
  readonly lines: Array<Line>;
  readonly children: Array<Node>;
}

/** Closes the innermost open component, which must be the one `END` names. */
const close = (
  stack: Array<Open>,
  roots: Array<Node>,
  name: string,
  number: number,
): Option.Option<Failure> => {
  const top = stack.pop();
  if (top === undefined || top.name !== name)
    return Option.some({ message: "An END line does not close the open component", line: number });
  const node: Node = { name: top.name, lines: top.lines, children: top.children };
  const parent = stack.at(-1);
  if (parent === undefined) roots.push(node);
  else parent.children.push(node);
  return Option.none();
};

/** Applies one line to the open components. */
const step = (
  stack: Array<Open>,
  roots: Array<Node>,
  line: Line,
  number: number,
): Option.Option<Failure> => {
  if (line.name === "BEGIN") {
    const name = Str.toUpperCase(line.value);
    if (!NAME.test(name))
      return Option.some({ message: "A BEGIN line names no component", line: number });
    stack.push({ name, lines: [], children: [] });
    return Option.none();
  }
  if (line.name === "END") return close(stack, roots, Str.toUpperCase(line.value), number);
  const top = stack.at(-1);
  if (top === undefined)
    return Option.some({ message: "A content line is outside every component", line: number });
  top.lines.push(line);
  return Option.none();
};

/** Parses a stream of `BEGIN`/`END`-nested components. Lines outside every component fail. */
export const parseDocument = (text: string): Result.Result<ReadonlyArray<Node>, Failure> => {
  const roots: Array<Node> = [];
  const stack: Array<Open> = [];
  for (const [number, logical] of unfold(text)) {
    const parsed = parseLine(logical, number);
    if (Result.isFailure(parsed)) return Result.fail(parsed.failure);
    const failed = step(stack, roots, parsed.success, number);
    if (Option.isSome(failed)) return Result.fail(failed.value);
  }
  return stack.length === 0
    ? Result.succeed(roots)
    : fail("A component is not closed", unfold(text).length);
};

/** Writes a component and its children. */
export const printNode = (node: Node): string =>
  `${printLine({ group: Option.none(), name: "BEGIN", parameters: [], value: node.name })}${Arr.join(
    Arr.map(node.lines, printLine),
    "",
  )}${Arr.join(Arr.map(node.children, printNode), "")}${printLine({
    group: Option.none(),
    name: "END",
    parameters: [],
    value: node.name,
  })}`;

/** Escapes TEXT (backslash, semicolon, comma; newlines are escaped when the line is written). */
export const escapeText = (value: string): string => value.replace(/([\\;,])/g, "\\$1");

/** Undoes TEXT escaping; an unknown escape keeps its character. */
export const unescapeText = (value: string): string =>
  value.replace(/\\(.)/gs, (_, escaped: string) =>
    escaped === "n" || escaped === "N" ? "\n" : escaped,
  );

/** Splits a value on its unescaped separators, keeping each part escaped. */
export const splitEscaped = (value: string, separator: "," | ";"): ReadonlyArray<string> => {
  const parts: Array<string> = [];
  let current = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value.charAt(index);
    if (char === "\\" && index + 1 < value.length) {
      current += value.slice(index, index + 2);
      index += 1;
    } else if (char === separator) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
};
