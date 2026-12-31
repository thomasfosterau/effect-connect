// SEARCH criteria as command text (RFC 3501 §6.4.4), and the strings and UID sets every command shares.

import * as Array from "effect/Array";
import type * as DateTime from "effect/DateTime";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as String from "effect/String";
import { printDay } from "./imapMessage.ts";

/** Command text, or bytes to send as a literal. */
export type Piece = string | Uint8Array;

/** A string argument: quoted when it is printable ASCII, else a literal, so no text can end the command. */
export const string = (text: string): Piece =>
  /^[\x20-\x7E]*$/.test(text)
    ? `"${text.replace(/(["\\])/g, "\\$1")}"`
    : new TextEncoder().encode(text);

export interface Condition {
  readonly seen?: boolean;
  readonly flagged?: boolean;
  readonly answered?: boolean;
  readonly draft?: boolean;
  readonly deleted?: boolean;
  /** Has this keyword (a flag that isn't a system one, such as `$Forwarded`). */
  readonly keyword?: string;
  readonly notKeyword?: string;
  readonly from?: string;
  readonly to?: string;
  readonly cc?: string;
  readonly bcc?: string;
  readonly subject?: string;
  readonly body?: string;
  /** In the headers or the body. */
  readonly text?: string;
  /** Has this header, containing `value` (any value when it is empty). */
  readonly header?: { readonly name: string; readonly value: string };
  /** Received on this day or later. */
  readonly since?: DateTime.DateTime;
  /** Received before this day. */
  readonly before?: DateTime.DateTime;
  /** The `Date` header is this day or later. */
  readonly sentSince?: DateTime.DateTime;
  /** The `Date` header is before this day. */
  readonly sentBefore?: DateTime.DateTime;
  /** Over this many bytes. */
  readonly larger?: number;
  /** Under this many bytes. */
  readonly smaller?: number;
  /** A UID in this range, up to the newest message when `to` is left out. */
  readonly uid?: { readonly from: number; readonly to?: number };
}

export interface Operator {
  readonly operator: "AND" | "OR" | "NOT";
  readonly conditions: ReadonlyArray<Criteria>;
}

export type Criteria = Condition | Operator;

const MAX_UID = 0xffffffff;

export const isUid = (uid: number): boolean => Number.isInteger(uid) && uid > 0 && uid <= MAX_UID;

/** Whether `text` can be sent as an atom: a keyword, or a flag after its backslash. */
export const isAtomText = (text: string): boolean =>
  /^[!#$&'+\-./0-9:;<=>?@A-Z[^_`a-z|}~]+$/.test(text);

type Key = ReadonlyArray<Piece>;

const optional = <A>(value: Option.Option<A>, render: (value: A) => Key): ReadonlyArray<Key> =>
  Array.fromOption(Option.map(value, render));

const conditionKeys = (condition: Condition): ReadonlyArray<Key> => {
  const get = <K extends keyof Condition>(key: K) => Option.fromUndefinedOr(condition[key]);
  const flag = (name: string, value: Option.Option<boolean>) =>
    optional(value, (on) => [on ? name : `UN${name}`]);
  const text = (name: string, value: Option.Option<string>) =>
    optional(value, (innerValue) => [`${name} `, string(innerValue)]);
  const day = (name: string, value: Option.Option<DateTime.DateTime>) =>
    optional(value, (dateTime) => [`${name} ${printDay(dateTime)}`]);
  const size = (name: string, value: Option.Option<number>) =>
    optional(value, (amount) => [`${name} ${amount}`]);
  return [
    ...flag("SEEN", get("seen")),
    ...flag("FLAGGED", get("flagged")),
    ...flag("ANSWERED", get("answered")),
    ...flag("DRAFT", get("draft")),
    ...flag("DELETED", get("deleted")),
    ...optional(get("keyword"), (value) => [`KEYWORD ${value}`]),
    ...optional(get("notKeyword"), (value) => [`UNKEYWORD ${value}`]),
    ...text("FROM", get("from")),
    ...text("TO", get("to")),
    ...text("CC", get("cc")),
    ...text("BCC", get("bcc")),
    ...text("SUBJECT", get("subject")),
    ...text("BODY", get("body")),
    ...text("TEXT", get("text")),
    ...optional(get("header"), ({ name, value }) => ["HEADER ", string(name), " ", string(value)]),
    ...day("SINCE", get("since")),
    ...day("BEFORE", get("before")),
    ...day("SENTSINCE", get("sentSince")),
    ...day("SENTBEFORE", get("sentBefore")),
    ...size("LARGER", get("larger")),
    ...size("SMALLER", get("smaller")),
    // `n:*` would match the newest message even when its UID is below `n`.
    ...optional(get("uid"), ({ from, to }) => [`UID ${from}:${to ?? MAX_UID}`]),
  ];
};

const separated = (keys: ReadonlyArray<Key>): Key =>
  Array.isReadonlyArrayNonEmpty(keys)
    ? Array.flatMap(keys, (key, index) => (index === 0 ? key : [" ", ...key]))
    : ["ALL"];

const isOperator = (criteria: Criteria): criteria is Operator =>
  Predicate.hasProperty(criteria, "operator");

const either = (left: Key, right: Key): Key => ["OR (", ...left, ") (", ...right, ")"];

/** The criteria as search keys, separated by spaces (which means `AND`). */
export const searchKeys = (criteria: Criteria): Key => {
  if (!isOperator(criteria)) return separated(conditionKeys(criteria));
  const inner = Array.map(criteria.conditions, searchKeys);
  return Match.value(criteria.operator).pipe(
    Match.when("AND", () => separated(inner)),
    Match.when("NOT", () => separated(Array.map(inner, (key) => ["NOT (", ...key, ")"]))),
    Match.when("OR", () =>
      Array.isReadonlyArrayNonEmpty(inner)
        ? Array.reduce(Array.drop(inner, 1), inner[0], either)
        : ["NOT ALL"],
    ),
    Match.exhaustive,
  );
};

/** What in the criteria can't be sent: a keyword that isn't an atom, a UID or size that isn't one. */
export const invalidCriteria = (criteria: Criteria): Option.Option<string> => {
  if (isOperator(criteria))
    return Array.head(Array.getSomes(Array.map(criteria.conditions, invalidCriteria)));
  const keywords = Array.filter([criteria.keyword, criteria.notKeyword], Predicate.isNotUndefined);
  const uids = Array.filter([criteria.uid?.from, criteria.uid?.to], Predicate.isNotUndefined);
  const sizes = Array.filter([criteria.larger, criteria.smaller], Predicate.isNotUndefined);
  if (!Array.every(keywords, isAtomText)) return Option.some("a keyword is malformed");
  if (!Array.every(uids, isUid)) return Option.some("a UID is not between 1 and 4294967295");
  return Array.every(sizes, (size) => Number.isSafeInteger(size) && size >= 0)
    ? Option.none()
    : Option.some("a size is not a whole number");
};

interface Range {
  readonly from: number;
  readonly to: number;
}

/** Enough ranges to keep a command line under the 8,000 bytes every server takes. */
const RANGES_PER_COMMAND = 300;

/** The UIDs as sequence sets (`1:3,7`), each short enough for one command. */
export const uidSets = (uids: ReadonlyArray<number>): ReadonlyArray<string> => {
  const sorted = Array.sort(uids, Order.Number);
  const ranges: Array<Range> = [];
  for (const uid of sorted) {
    const last = ranges.at(-1);
    if (last !== undefined && uid <= last.to + 1)
      ranges[ranges.length - 1] = { from: last.from, to: uid };
    else ranges.push({ from: uid, to: uid });
  }
  return Array.map(Array.chunksOf(ranges, RANGES_PER_COMMAND), (chunk) =>
    Array.join(
      Array.map(chunk, ({ from, to }) => (from === to ? `${from}` : `${from}:${to}`)),
      ",",
    ),
  );
};

/** Whether any piece is a literal, so the search must name its charset. */
export const hasLiteral = (pieces: Key): boolean =>
  Array.some(pieces, (piece) => !String.isString(piece));
