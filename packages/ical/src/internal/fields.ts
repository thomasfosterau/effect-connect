/**
 * Reads a property of a component wherever the model keeps it: in its typed
 * field, or as a line in `extra`. Internal: not re-exported from the package
 * index.
 *
 * @module
 */

import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import type * as ContentLine from "../ContentLine.ts";
import { fieldName, isTypedProperty, typedNames } from "./properties.ts";
import { geoText, isFreeBusyPeriods, isGeo, periodsText } from "./structures.ts";
import type * as Model from "../Model.ts";

/** What a component keeps besides its typed fields. A Schema class may hold `undefined` there. */
interface Holder {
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
  Array.filter(component.extra ?? [], (line) => line.group === undefined && line.name === name);

/** A property of the model, or the bare value that a Schema class holds. */
const isProperty = (item: unknown): item is Model.Property<unknown> =>
  Predicate.hasProperty(item, "value");

/** The typed field's properties that have a value, in order. */
export const typedProperties = (
  { type, component }: Typed,
  name: string,
): ReadonlyArray<Model.Property<unknown>> => {
  const field = fieldName(name);
  const held = Predicate.hasProperty(component, field) ? component[field] : undefined;
  return isTypedProperty(type)(name)
    ? Array.filter(
        Array.map(Array.isArray(held) ? held : [held], (item) =>
          isProperty(item) ? item : { value: item },
        ),
        ({ value }) => Predicate.isNotNullish(value) && value !== "",
      )
    : [];
};

/** The parameters of every line of a component itself, those in `extra` too. */
export const parametersOf = (subject: Typed): ReadonlyArray<ContentLine.Parameter> => [
  ...Array.flatMap(typedNames(subject.type), (name) =>
    Array.flatMap(typedProperties(subject, name), ({ parameters = [] }) => parameters),
  ),
  ...Array.flatMap(subject.component.extra ?? [], ({ parameters }) => parameters),
];

/** A property's value as the text of its line, and the parameters of that line. */
export interface FieldValue {
  readonly text: string;
  readonly parameters: ReadonlyArray<ContentLine.Parameter>;
}

/** Every value a component holds for a property: the typed ones, then those in `extra`. */
export const fieldValues = (subject: Typed, name: string): ReadonlyArray<FieldValue> => [
  ...Array.map(typedProperties(subject, name), ({ value, parameters = [] }) => ({
    // The parser reads an INTEGER as a number.
    text: isGeo(value)
      ? geoText(value)
      : isFreeBusyPeriods(value)
        ? periodsText(value)
        : String(value),
    parameters,
  })),
  ...Array.map(extraLines(subject.component, name), (line) => ({
    text: line.value,
    parameters: line.parameters,
  })),
];
