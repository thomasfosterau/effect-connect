/**
 * The two properties the model holds as structures, not text: `GEO` and
 * `FREEBUSY`. Internal: not re-exported from the package index.
 *
 * @module
 */

import * as Compiler from "@thomasfosterau/effect-parse/Compiler";
import * as Parser from "@thomasfosterau/effect-parse/Parser";
import * as Token from "@thomasfosterau/effect-parse/Token";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as String from "effect/String";
import type * as ContentLine from "../ContentLine.ts";
import type * as Model from "../Model.ts";
import { float } from "./valueText.ts";

const geo = /*#__PURE__*/ Compiler.jit(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ Parser.seqWith(
      [float, /*#__PURE__*/ Token.literal(";"), float],
      (lat, _, lon): Model.Geo => ({ lat, lon }),
    ),
  ),
);

/** A coordinate as a `FLOAT`, which has no exponent. */
const coordinate = (value: number): string => {
  const text = `${value}`;
  // JavaScript writes a number this close to zero with an exponent.
  return String.includes("e-")(text) ? value.toFixed(20) : text;
};

const part = /*#__PURE__*/ Token.takeTill("/,", { min: 1 });

const periods = /*#__PURE__*/ Compiler.jit(
  /*#__PURE__*/ Parser.allConsuming(
    /*#__PURE__*/ Parser.separated(
      /*#__PURE__*/ Parser.seqWith(
        [part, /*#__PURE__*/ Token.literal("/"), part],
        (start, _, end) => ({ start, end }),
      ),
      /*#__PURE__*/ Token.literal(","),
      { min: 1 },
    ),
  ),
);

const busyTypes = ["FREE", "BUSY", "BUSY-UNAVAILABLE", "BUSY-TENTATIVE"] as const;

const isBusyType = (parameter: ContentLine.Parameter): boolean => parameter.name === "FBTYPE";

/** The `FBTYPE` of a line, when it is one the model types. */
const busyType = (parameters: ReadonlyArray<ContentLine.Parameter>) =>
  Option.flatMap(Array.findFirst(parameters, isBusyType), ({ values }) =>
    Array.findFirst(busyTypes, (type) => type === String.toUpperCase(values[0] ?? "")),
  );

/** A property line, as far as its value and parameters go. */
type Line = Pick<ContentLine.ContentLine, "name" | "value" | "parameters">;

/**
 * The structure an (upper-cased) line's value holds. `None` for a value that
 * is malformed, and for a property the model holds as text.
 */
export const readStructure = ({
  name,
  value,
  parameters,
}: Line): Option.Option<Model.Geo | Model.FreeBusyPeriods> =>
  name === "GEO"
    ? Result.getSuccess(Parser.parse(geo, value))
    : name === "FREEBUSY"
      ? Option.map(Result.getSuccess(Parser.parse(periods, value)), (list) => ({
          ...Option.match(busyType(parameters), {
            onNone: () => ({}),
            onSome: (type) => ({ type }),
          }),
          periods: [...list],
        }))
      : Option.none();

export const geoText = ({ lat, lon }: Model.Geo): string => `${coordinate(lat)};${coordinate(lon)}`;

export const periodsText = (entry: Model.FreeBusyPeriods): string =>
  Array.join(
    Array.map(entry.periods, ({ start, end }) => `${start}/${end}`),
    ",",
  );

export const isFreeBusyPeriods = (value: unknown): value is Model.FreeBusyPeriods =>
  Predicate.hasProperty(value, "periods");

export const isGeo = (value: unknown): value is Model.Geo => Predicate.hasProperty(value, "lat");

/** The parameters of a `FREEBUSY` line: those kept from the line it was read from, and its type. */
export const periodsParameters = (
  { type }: Model.FreeBusyPeriods,
  kept: ReadonlyArray<ContentLine.Parameter>,
): ReadonlyArray<ContentLine.Parameter> =>
  type === undefined
    ? kept
    : [{ name: "FBTYPE", values: [type] }, ...Array.filter(kept, Predicate.not(isBusyType))];
