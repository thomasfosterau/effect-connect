/**
 * What the value schemas of `Value` and `cardValue` share: a schema from a
 * grammar and a printer, and the pieces of a date. Internal: not re-exported
 * from the package index.
 *
 * @module
 */

import * as Ascii from "@thomasfosterau/effect-parse/Ascii";
import * as Compiler from "@thomasfosterau/effect-parse/Compiler";
import * as Parser from "@thomasfosterau/effect-parse/Parser";
import * as Token from "@thomasfosterau/effect-parse/Token";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as String from "effect/String";

/** A schema for `to` that reads it from text with a grammar. `what` names it in the error. */
export const fromText = <A, S extends Schema.Codec<A>>(
  to: S & Schema.Codec<A>,
  what: string,
  grammar: Parser.Parser<A, unknown>,
  print: (value: A) => string,
) => {
  const compiled = Compiler.jit(/*#__PURE__*/ Parser.allConsuming(grammar));
  return Schema.String.pipe(
    Schema.decodeTo(
      to,
      SchemaTransformation.transformEffect({
        decode: (text: string, options) =>
          Effect.mapError(
            Effect.fromResult(/*#__PURE__*/ Parser.parse(compiled, text)),
            () =>
              new SchemaIssue.InvalidValue({ message: `"${text}" is not ${what}` }, text, options),
          ),
        encode: (value: A) => Effect.succeed(print(value)),
      }),
    ),
  );
};

/** An unsigned number of `min` to `max` digits. */
export const digits = (min: number, max: number = min) =>
  Parser.map(Token.takeWhile(Ascii.isDigit, { min, max }), Number);

export const sign = /*#__PURE__*/ Parser.map(
  /*#__PURE__*/ Parser.opt(/*#__PURE__*/ Token.oneOf("+-")),
  Option.match({ onNone: () => 1, onSome: (char) => (char === "-" ? -1 : 1) }),
);

/** A number with an optional sign. */
export const signed = (max: number) => Parser.seqWith([sign, digits(1, max)], signedValue);

/** A `FLOAT` (RFC 5545 §3.3.7), which has no exponent. */
export const float = /*#__PURE__*/ Parser.map(
  /*#__PURE__*/ Parser.taken(
    /*#__PURE__*/ Parser.seq(
      sign,
      /*#__PURE__*/ Token.takeWhile(Ascii.isDigit, { min: 1 }),
      /*#__PURE__*/ Parser.opt(
        /*#__PURE__*/ Parser.seq(
          /*#__PURE__*/ Token.literal("."),
          /*#__PURE__*/ Token.takeWhile(Ascii.isDigit, { min: 1 }),
        ),
      ),
    ),
  ),
  // `+ 0` turns -0 into 0.
  (text) => Number(text) + 0,
);

/** Never `-0`, which is not equal to `0`. */
export const signedValue = (factor: number, value: number): number =>
  value === 0 ? 0 : factor * value;

export const pad = (value: number, length = 2): string => String.padStart(length, "0")(`${value}`);

/** A check across the fields of a value. `description` is also its error message. */
export const constraint = <A>(
  identifier: string,
  description: string,
  holds: (value: A) => boolean,
) =>
  Schema.makeFilter((value: A) => holds(value) || description, {
    identifier,
    title: identifier,
    description,
  });

export const intBetween = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

export interface YearMonthDay {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const isLeapYear = (year: number): boolean =>
  year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

export const daysIn = (year: number, month: number): number =>
  month === 2 ? (isLeapYear(year) ? 29 : 28) : Array.contains([4, 6, 9, 11], month) ? 30 : 31;

export const dayExists = constraint(
  "DayExists",
  "The month does not have that day",
  ({ year, month, day }: YearMonthDay) => day <= daysIn(year, month),
);

export const dateFields = {
  year: intBetween(0, 9999),
  month: intBetween(1, 12),
  day: intBetween(1, 31),
};

export const dateTimeFields = {
  ...dateFields,
  hour: intBetween(0, 23),
  minute: intBetween(0, 59),
  /** `60` is a leap second. */
  second: intBetween(0, 60),
};
