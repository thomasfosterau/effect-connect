// A message's metadata from a FETCH response: its envelope, body structure and attributes (RFC 3501 §7.4.2).

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as String from "effect/String";
import { isAtom, isList, isLiteral, numberOf, type Value } from "./imapResponse.ts";
import { decodeWords, type Parameters, parameter } from "./imapText.ts";

export interface Address {
  readonly name: Option.Option<string>;
  readonly email: string;
}

export interface Envelope {
  /** The `Date` header, as the sender wrote it. */
  readonly date: Option.Option<string>;
  readonly subject: Option.Option<string>;
  readonly from: ReadonlyArray<Address>;
  readonly sender: ReadonlyArray<Address>;
  readonly replyTo: ReadonlyArray<Address>;
  readonly to: ReadonlyArray<Address>;
  readonly cc: ReadonlyArray<Address>;
  readonly bcc: ReadonlyArray<Address>;
  readonly inReplyTo: Option.Option<string>;
  readonly messageId: Option.Option<string>;
}

export interface Part {
  readonly _tag: "Part";
  /** The section to pass to `body` for this part's bytes, still in `encoding`. */
  readonly section: string;
  /** The media type, lower case: `text/plain`. */
  readonly type: string;
  /** The media type's parameters, such as `charset`, by lower-case name. */
  readonly parameters: Readonly<Record<string, string>>;
  /** The `Content-ID` that `cid:` links name. */
  readonly contentId: Option.Option<string>;
  /** The transfer encoding, lower case: `base64`, `quoted-printable`, `7bit`. */
  readonly encoding: string;
  /** The part's size in bytes, as encoded. */
  readonly size: number;
  /** `attachment`, `inline` or another disposition, lower case. */
  readonly disposition: Option.Option<string>;
  readonly filename: Option.Option<string>;
}

export interface Multipart {
  readonly _tag: "Multipart";
  /** The media type, lower case: `multipart/alternative`. */
  readonly type: string;
  readonly parts: ReadonlyArray<Structure>;
}

export type Structure = Part | Multipart;

const itemsOf = (value: Option.Option<Value>): ReadonlyArray<Value> =>
  Option.match(value, {
    onNone: () => [],
    onSome: (innerValue) => (isList(innerValue) ? innerValue.items : []),
  });

/** A string value; none for `NIL` and lists. */
export const textOf = (value: Option.Option<Value>): Option.Option<string> =>
  Option.flatMap(value, (innerValue) => {
    if (isList(innerValue)) return Option.none();
    if (isLiteral(innerValue)) return Option.some(new TextDecoder().decode(innerValue.bytes));
    return isAtom(innerValue) && String.toUpperCase(innerValue.text) === "NIL"
      ? Option.none()
      : Option.some(innerValue.text);
  });

/** A list's strings. */
export const textsOf = (value: Option.Option<Value>): ReadonlyArray<string> =>
  Array.getSomes(Array.map(itemsOf(value), (item) => textOf(Option.some(item))));

/** A list of alternating names and values, by upper-case name. */
export const pairsOf = (value: Option.Option<Value>): HashMap.HashMap<string, Value> =>
  HashMap.fromIterable(
    Array.getSomes(
      Array.map(Array.chunksOf(itemsOf(value), 2), ([name, item]) =>
        Option.flatMap(textOf(Option.fromUndefinedOr(name)), (key) =>
          Option.map(
            Option.fromUndefinedOr(item),
            (present) => [String.toUpperCase(key), present] as const,
          ),
        ),
      ),
    ),
  );

/** Addresses; the markers around a group have no host, and are left out. */
const addressesOf = (value: Option.Option<Value>): ReadonlyArray<Address> =>
  Array.getSomes(
    Array.map(itemsOf(value), (item) => {
      const fields = itemsOf(Option.some(item));
      return Option.map(
        Option.all([textOf(Array.get(fields, 2)), textOf(Array.get(fields, 3))]),
        ([local, host]) => ({
          name: Option.map(textOf(Array.get(fields, 0)), decodeWords),
          email: `${local}@${host}`,
        }),
      );
    }),
  );

export const envelopeOf = (value: Option.Option<Value>): Envelope => {
  const fields = itemsOf(value);
  const text = (index: number) => textOf(Array.get(fields, index));
  const addresses = (index: number) => addressesOf(Array.get(fields, index));
  return {
    date: text(0),
    subject: Option.map(text(1), decodeWords),
    from: addresses(2),
    sender: addresses(3),
    replyTo: addresses(4),
    to: addresses(5),
    cc: addresses(6),
    bcc: addresses(7),
    inReplyTo: text(8),
    messageId: text(9),
  };
};

const lowerText = (value: Option.Option<Value>): Option.Option<string> =>
  Option.map(textOf(value), String.toLowerCase);

const parametersOf = (value: Option.Option<Value>): Parameters =>
  Record.fromEntries(
    Array.getSomes(
      Array.map(HashMap.toEntries(pairsOf(value)), ([name, item]) =>
        Option.map(textOf(Option.some(item)), (text) => [String.toLowerCase(name), text] as const),
      ),
    ),
  );

/** How many fields of its own a type has before the extension data (RFC 3501 `body-type-1part`). */
const ownFields = (type: string): number =>
  type === "message/rfc822" || type === "message/global"
    ? 3
    : String.startsWith("text/")(type)
      ? 1
      : 0;

const partOf = (fields: ReadonlyArray<Value>, section: string): Option.Option<Part> =>
  Option.map(
    Option.all([lowerText(Array.get(fields, 0)), lowerText(Array.get(fields, 1))]),
    ([main, sub]) => {
      const type = `${main}/${sub}`;
      const parameters = parametersOf(Array.get(fields, 2));
      // The extension data starts with the MD5, then the disposition.
      const disposition = itemsOf(Array.get(fields, 8 + ownFields(type)));
      return {
        _tag: "Part",
        section,
        type,
        parameters,
        contentId: textOf(Array.get(fields, 3)),
        encoding: Option.getOrElse(lowerText(Array.get(fields, 5)), () => "7bit"),
        size: Option.getOrElse(numberOf(Array.get(fields, 6)), () => 0),
        disposition: lowerText(Array.get(disposition, 0)),
        filename: Option.orElse(
          parameter(parametersOf(Array.get(disposition, 1)), "filename"),
          () => parameter(parameters, "name"),
        ),
      };
    },
  );

/** The structure at `path`: none unless every part is one. */
const structureAt = (value: Value, path: ReadonlyArray<number>): Option.Option<Structure> => {
  const fields = itemsOf(Option.some(value));
  const children = Array.takeWhile(fields, isList);
  if (!Array.isReadonlyArrayNonEmpty(children))
    return partOf(
      fields,
      Array.isReadonlyArrayNonEmpty(path)
        ? Array.join(Array.map(path, globalThis.String), ".")
        : "1",
    );
  return Option.map(
    Option.all(Array.map(children, (child, index) => structureAt(child, [...path, index + 1]))),
    (parts) => ({
      _tag: "Multipart",
      type: `multipart/${Option.getOrElse(lowerText(Array.get(fields, children.length)), () => "mixed")}`,
      parts,
    }),
  );
};

export const structureOf = (value: Option.Option<Value>): Option.Option<Structure> =>
  Option.flatMap(value, (innerValue) => structureAt(innerValue, []));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (value: number, width = 2): string => globalThis.String(value).padStart(width, "0");

/** `05-Dec-2026`, the day in UTC. */
export const printDay = (date: DateTime.DateTime): string => {
  const { day, month, year } = DateTime.toPartsUtc(date);
  return `${pad(day)}-${MONTHS[month - 1] ?? "Jan"}-${pad(year, 4)}`;
};

/** `05-Dec-2026 04:38:25 +0000`. */
export const printDateTime = (date: DateTime.DateTime): string => {
  const { hour, minute, second } = DateTime.toPartsUtc(date);
  return `${printDay(date)} ${pad(hour)}:${pad(minute)}:${pad(second)} +0000`;
};

const InternalDate = /^ ?(\d{1,2})-([a-z]{3})-(\d{4}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/i;

/** An `INTERNALDATE`, such as ` 5-Dec-2026 04:38:25 +0000`. */
export const dateOf = (value: Option.Option<Value>): Option.Option<DateTime.Utc> =>
  Option.flatMap(textOf(value), (text) =>
    Option.flatMap(Option.fromNullishOr(InternalDate.exec(text)), (match) => {
      const [, day = "", name = "", year = "", time = "", hours = "", minutes = ""] = match;
      const month = Array.findFirstIndex(
        MONTHS,
        (message) => String.toLowerCase(message) === String.toLowerCase(name),
      );
      return Option.flatMap(month, (index) =>
        Option.map(
          DateTime.make(
            `${year}-${pad(index + 1)}-${day.padStart(2, "0")}T${time}${hours}:${minutes}`,
          ),
          DateTime.toUtc,
        ),
      );
    }),
  );

/** A fetched section: its bytes, or none for `NIL`. */
export const bytesOf = (value: Value): Option.Option<Uint8Array> =>
  isLiteral(value)
    ? Option.some(value.bytes)
    : Option.map(textOf(Option.some(value)), (text) => new TextEncoder().encode(text));
