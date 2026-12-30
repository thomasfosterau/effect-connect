/**
 * Reads a property of a component wherever the model keeps it: in its typed
 * field, or as a line in `extra`. Internal: not re-exported from the package
 * index.
 *
 * @module
 */

import * as Arr from "effect/Array";
import * as P from "effect/Predicate";
import type * as ContentLine from "../ContentLine.ts";
import { fieldName, isTypedProperty } from "./properties.ts";
import { geoText, isFreeBusyPeriods, isGeo, periodsText } from "./structures.ts";
import type * as Model from "../Model.ts";

/** What a component keeps besides its typed fields. A Schema class may hold `undefined` there. */
interface Holder {
  readonly parameters?: Model.Preserved["parameters"] | Unset;
  readonly extra?: Model.Preserved["extra"] | Unset;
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
 * the parser fills it from a line `extra` holds too.
 */
export const typedValues = ({ type, component }: Typed, name: string): ReadonlyArray<unknown> => {
  const field = fieldName(name);
  const value = P.hasProperty(component, field) ? component[field] : undefined;
  return isTypedProperty(type)(name)
    ? Arr.filter(
        Arr.isArray(value) ? value : [value],
        (item) => P.isNotNullish(item) && item !== "",
      )
    : [];
};

/** A property's value as the text of its line, and the parameters of that line. */
export interface FieldValue {
  readonly text: string;
  readonly parameters: ReadonlyArray<ContentLine.Parameter>;
}

/** Every value a component holds for a property: the typed ones, then those in `extra`. */
export const fieldValues = (subject: Typed, name: string): ReadonlyArray<FieldValue> => {
  const parameters = subject.component.parameters?.[fieldName(name)] ?? [];
  return [
    ...Arr.map(typedValues(subject, name), (value, index) => ({
      // The parser reads an INTEGER as a number.
      text: isGeo(value)
        ? geoText(value)
        : isFreeBusyPeriods(value)
          ? periodsText(value)
          : String(value),
      parameters: parameters[index] ?? [],
    })),
    ...Arr.map(extraLines(subject.component, name), (line) => ({
      text: line.value,
      parameters: line.parameters,
    })),
  ];
};
