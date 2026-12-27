/**
 * Reads a property of a component wherever the model keeps it: in its typed
 * field, or as a line in `extra`. Internal: not re-exported from the package
 * index.
 *
 * @module
 */

import * as Arr from "effect/Array";
import * as P from "effect/Predicate";
import type * as ContentLine from "./ContentLine.js";
import { fieldName, isTypedProperty } from "./properties.js";
import type * as Types from "./types.js";

/** What a component keeps besides its typed fields. A Schema class may hold `undefined` there. */
interface Holder {
  readonly parameters?: Types.Preserved["parameters"] | Unset;
  readonly extra?: Types.Preserved["extra"] | Unset;
}

type Unset = undefined;

/** A component and its type, which an observance does not name itself. */
export interface Typed {
  readonly type: string;
  readonly component: Holder;
}

/** The untyped lines of a component with this property name. */
export const extraLines = (
  component: Holder,
  name: string,
): ReadonlyArray<ContentLine.ContentLine> =>
  Arr.filter(component.extra ?? [], (line) => line.group === undefined && line.name === name);

/**
 * The typed field's values. A field the component does not type is ignored:
 * the parser fills it from a line `extra` holds too. A structured `geo` is
 * the exception, since it has no such line.
 */
export const typedValues = ({ type, component }: Typed, name: string): ReadonlyArray<unknown> => {
  const field = fieldName(name);
  const value = P.hasProperty(component, field) ? component[field] : undefined;
  return isTypedProperty(type)(name) || (name === "GEO" && P.isObject(value))
    ? Arr.filter(
        Arr.isArray(value) ? value : [value],
        (item) => P.isNotNullish(item) && item !== "",
      )
    : [];
};

/** A property's value as the model keeps it, and the parameters of its line. */
export interface FieldValue {
  readonly value: unknown;
  readonly parameters: ReadonlyArray<ContentLine.Parameter>;
}

/** Every value a component holds for a property: the typed ones, then those in `extra`. */
export const fieldValues = (subject: Typed, name: string): ReadonlyArray<FieldValue> => {
  const parameters = subject.component.parameters?.[fieldName(name)] ?? [];
  return [
    ...Arr.map(typedValues(subject, name), (value, index) => ({
      value,
      parameters: parameters[index] ?? [],
    })),
    ...extraLines(subject.component, name),
  ];
};
