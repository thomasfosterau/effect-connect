/**
 * The components, attendees and revisions of an object that is scheduled with
 * iTIP. Internal: `Itip` is the API.
 *
 * @module
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import type * as ContentLine from "../ContentLine.ts";
import * as Occurrences from "./occurrences.ts";
import { isDate, type Start, wallOf } from "./starts.ts";
import * as TimeZone from "../TimeZone.ts";
import type * as Model from "../Model.ts";
import * as Value from "../Value.ts";

/**
 * A message that cannot be made or used: it does not say what its method needs,
 * or it comes from someone who may not send it.
 */
export class ItipError extends Schema.TaggedError<ItipError, { readonly brand: unique symbol }>()(
  "ItipError",
  { message: Schema.String },
) {}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

export type Scheduled = Occurrences.Recurring;

export const componentsOf = (calendar: Model.VCalendar): ReadonlyArray<Scheduled> => [
  ...(calendar.events ?? []),
  ...(calendar.todos ?? []),
  ...(calendar.journals ?? []),
];

const isEvent = (component: Scheduled): component is Model.VEvent =>
  component.component === "VEVENT";
const isTodo = (component: Scheduled): component is Model.VTodo => component.component === "VTODO";
const isJournal = (component: Scheduled): component is Model.VJournal =>
  component.component === "VJOURNAL";

/** The calendar with these components in the place of its own. */
export const withComponents = (
  calendar: Model.VCalendar,
  components: ReadonlyArray<Scheduled>,
): Model.VCalendar => {
  const { events: _events, todos: _todos, journals: _journals, ...others } = calendar;
  const events = Array.filter(components, isEvent);
  const todos = Array.filter(components, isTodo);
  const journals = Array.filter(components, isJournal);
  return {
    ...others,
    ...(Array.isArrayNonEmpty(events) && { events }),
    ...(Array.isArrayNonEmpty(todos) && { todos }),
    ...(Array.isArrayNonEmpty(journals) && { journals }),
  };
};

/** The components of the one object that a calendar holds. */
export const objectOf = (
  calendar: Model.VCalendar,
): Effect.Effect<Array.NonEmptyReadonlyArray<Scheduled>, ItipError> => {
  const components = componentsOf(calendar);
  return Array.isReadonlyArrayNonEmpty(components) &&
    components[0].uid !== undefined &&
    Array.every(
      components,
      ({ component, uid }) =>
        uid?.value === components[0].uid?.value && component === components[0].component,
    )
    ? Effect.succeed(components)
    : new ItipError({
        message: "The calendar must hold one event, to-do or journal entry, with a UID",
      });
};

// ---------------------------------------------------------------------------
// Which occurrence
// ---------------------------------------------------------------------------

/** The first date of a property; `None` also when it is not one. */
const dateOf = (component: Scheduled, property: string): Option.Option<Start> =>
  Option.flatMap(
    Option.getSuccess(Value.readDates(component, property)),
    Array.findFirst((value): value is Start => !Predicate.isTagged(value, "Period")),
  );

/** The same for every way to write one time: an instant, or else a date or a time without a zone. */
const keyOf = (id: Start): Effect.Effect<string> =>
  isDate(id) || Predicate.isTagged(id, "Floating")
    ? Effect.succeed(`${id._tag} ${wallOf(id)}`)
    : TimeZone.toUtc(id).pipe(
        Effect.map((instant) => `${DateTime.toEpochMillis(instant)}`),
        Effect.catchTag("TimeZoneError", ({ tzid }) => Effect.succeed(`${tzid} ${wallOf(id)}`)),
      );

/** A component, and which occurrence it is: `""` for the one that has the rule. */
export interface Keyed {
  readonly component: Scheduled;
  readonly key: string;
}

export const wholeObject = "";

/** The key of each component of a calendar. */
export const keyed = (
  calendar: Model.VCalendar,
  components: ReadonlyArray<Scheduled>,
): Effect.Effect<ReadonlyArray<Keyed>, ItipError> =>
  Effect.forEach(
    components,
    (component) =>
      Effect.gen(function* () {
        const id = dateOf(component, "RECURRENCE-ID");
        if (Option.isNone(id) && component.recurid !== undefined) {
          return yield* new ItipError({ message: "A RECURRENCE-ID is not a date" });
        }
        const key = yield* Option.match(id, {
          onNone: () => Effect.succeed(wholeObject),
          onSome: keyOf,
        });

        return { component, key };
      }),
    { concurrency: 1 },
  ).pipe(TimeZone.withCalendar(calendar));

/** Finds the component of an occurrence, or makes it from the rule. `None` if it does not happen. */
export const occurrenceAt = Effect.fn(function* (
  calendar: Model.VCalendar,
  own: ReadonlyArray<Keyed>,
  id: Start,
) {
  const key = yield* keyOf(id).pipe(TimeZone.withCalendar(calendar));
  const existing = Array.findFirst(own, (each) => each.key === key);
  if (Option.isSome(existing)) {
    return existing;
  }
  // Any zone will do for the times that have none: they are only compared with each other.
  const local = TimeZone.fromZone(DateTime.zoneMakeOffset(0));
  const from = yield* (
    isDate(id)
      ? Effect.succeed(DateTime.makeUnsafe(wallOf(id) * 1000))
      : TimeZone.toUtc(id, { local, unknownAsFloating: true })
  ).pipe(TimeZone.withCalendar(calendar));
  const found = yield* Occurrences.occurrences(calendar, {
    from,
    to: DateTime.add(from, { seconds: 1 }),
    local,
    unknownAsFloating: true,
  }).pipe(
    Stream.filterEffect((occurrence) =>
      keyOf(occurrence.recurrenceId).pipe(
        Effect.map((its) => its === key),
        TimeZone.withCalendar(calendar),
      ),
    ),
    Stream.runHead,
  );
  return yield* Effect.transposeOption(
    Option.map(found, (occurrence) =>
      Effect.map(instanceOf(occurrence), (component): Keyed => ({ component, key })),
    ),
  );
});

/** The occurrence that a component of a message is about, in UTC if it has a zone. */
const idOf = (
  message: Model.VCalendar,
  component: Scheduled,
): Effect.Effect<Option.Option<Start>, TimeZone.TimeZoneError> =>
  Option.match(dateOf(component, "RECURRENCE-ID"), {
    onNone: () => Effect.succeedNone,
    onSome: (id) =>
      Predicate.isTagged(id, "Zoned")
        ? TimeZone.toUtc(id).pipe(
            TimeZone.withCalendar(message),
            Effect.map((instant) => Option.some(Value.fromDateTime(instant))),
          )
        : Effect.succeedSome(id),
  });

const isRange = ({ name }: ContentLine.Parameter): boolean => name === "RANGE";

/** The `RANGE` of a `RECURRENCE-ID`: the occurrences that a component is about beside its own. */
export const rangeOf = ({ recurid }: Scheduled): ReadonlyArray<ContentLine.Parameter> =>
  Array.filter(recurid?.parameters ?? [], isRange);

/** The stored component that one of a message is about, with the `RANGE` that the message gives it. */
export const targetOf = Effect.fn(function* (
  message: Model.VCalendar,
  stored: Model.VCalendar,
  own: ReadonlyArray<Keyed>,
  about: Scheduled,
) {
  const id = yield* idOf(message, about);

  if (Option.isNone(id)) {
    return Array.findFirst(own, ({ key }) => key === wholeObject);
  }
  const range = rangeOf(about);
  return Option.map(yield* occurrenceAt(stored, own, id.value), ({ key, component }): Keyed => ({
    key,
    component:
      Array.isReadonlyArrayEmpty(range) || component.recurid === undefined
        ? component
        : {
            ...component,
            recurid: {
              ...component.recurid,
              parameters: [
                ...Array.filter(component.recurid.parameters ?? [], Predicate.not(isRange)),
                ...range,
              ],
            },
          },
  }));
});

const propertyOf = (value: Start) =>
  Effect.mapBoth(Effect.fromResult(Value.formatDate(value)), {
    onFailure: ({ message }) => new ItipError({ message }),
    onSuccess: ({ value: text, parameters }): Model.Property => ({
      value: text,
      ...(Array.isReadonlyArrayNonEmpty(parameters) && { parameters }),
    }),
  });

/** An occurrence as a component of its own, with a `RECURRENCE-ID`. */
export const instanceOf = Effect.fn(function* ({
  component,
  recurrenceId,
  start,
  end,
}: Occurrences.Occurrence) {
  const [recurid, dtstart, finish] = yield* Effect.all(
    [propertyOf(recurrenceId), propertyOf(start), propertyOf(end)],
    { concurrency: 1 },
  );

  // The rule says when all the occurrences are, rather than one.
  const { rrule: _rrule, rdate: _rdate, exdate: _exdate, ...fields } = component;
  if (fields.component === "VJOURNAL") {
    const journal: Scheduled = { ...fields, recurid, dtstart };
    return journal;
  }
  const { duration: _duration, ...timed } = fields;
  const instance: Scheduled =
    timed.component === "VEVENT"
      ? { ...timed, recurid, dtstart, dtend: finish }
      : { ...timed, recurid, dtstart, due: finish };
  return instance;
});

// ---------------------------------------------------------------------------
// Attendees
// ---------------------------------------------------------------------------

/** The component with these attendees in the place of its own. */
export const withAttendees = (
  component: Scheduled,
  attendees: ReadonlyArray<Model.Property>,
): Scheduled => ({ ...component, attendee: [...attendees] });

/** An address to compare: `mailto:` may be left out, and the case does not matter. */
const normalize = (address: string): string => {
  const trimmed = String.toLowerCase(String.trim(address));
  return String.startsWith("mailto:")(trimmed) ? trimmed.slice(7) : trimmed;
};

export const isSameAddress = (self: string, that: string): boolean =>
  normalize(self) === normalize(that);

export const parameterOf = (
  { parameters = [] }: Model.Property,
  name: string,
): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(parameters, (parameter) => parameter.name === name),
    ({ values }) => Array.head(values),
  );

/** The attendee with this parameter, or without it. */
export const withParameter = (
  { value, parameters = [] }: Model.Property,
  name: string,
  text: Option.Option<string>,
): Model.Property => {
  const changed = [
    ...Array.filter(parameters, (parameter) => parameter.name !== name),
    ...Option.toArray(Option.map(text, (one) => ({ name, values: [one] }))),
  ];
  return { value, ...(Array.isArrayNonEmpty(changed) && { parameters: changed }) };
};

/** Changes one attendee; `None` if the component does not have them. */
export const changeAttendee = (
  component: Scheduled,
  address: string,
  change: (attendee: Model.Property) => Model.Property,
): Option.Option<Scheduled> => {
  const attendees = component.attendee ?? [];
  const isThem = ({ value }: Model.Property) => isSameAddress(value, address);
  return Array.some(attendees, isThem)
    ? Option.some(
        withAttendees(
          component,
          Array.map(attendees, (attendee) => (isThem(attendee) ? change(attendee) : attendee)),
        ),
      )
    : Option.none();
};

// ---------------------------------------------------------------------------
// Revisions
// ---------------------------------------------------------------------------

/** Whether a component is a later revision than another (RFC 5546 §2.1.5). */
export const isNewer = (self: Scheduled, that: Scheduled): boolean => {
  const [own, other] = [self.sequence?.value ?? 0, that.sequence?.value ?? 0];
  return own === other
    ? String.toUpperCase(self.dtstamp?.value ?? "") > String.toUpperCase(that.dtstamp?.value ?? "")
    : own > other;
};
