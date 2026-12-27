/**
 * The components, attendees and revisions of an object that is scheduled with
 * iTIP. Internal: `Itip` is the API.
 *
 * @module
 */

import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as R from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import type * as ContentLine from "./ContentLine.js";
import * as Occurrences from "./occurrences.js";
import { isDate, type Start, wallOf } from "./starts.js";
import * as TimeZone from "./TimeZone.js";
import type * as Types from "./types.js";
import * as Value from "./Value.js";

/**
 * A message that cannot be made or used: it does not say what its method needs,
 * or it comes from someone who may not send it.
 *
 * @category errors
 */
export class ItipError extends Schema.TaggedError<ItipError, { readonly brand: unique symbol }>()(
  "ItipError",
  { message: Schema.String },
) {}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

export type Scheduled = Occurrences.Recurring;

export const componentsOf = (calendar: Types.VCalendar): ReadonlyArray<Scheduled> => [
  ...(calendar.events ?? []),
  ...(calendar.todos ?? []),
  ...(calendar.journals ?? []),
];

const isEvent = (component: Scheduled): component is Types.VEvent =>
  component.component === "VEVENT";
const isTodo = (component: Scheduled): component is Types.VTodo => component.component === "VTODO";
const isJournal = (component: Scheduled): component is Types.VJournal =>
  component.component === "VJOURNAL";

/** The calendar with these components in the place of its own. */
export const withComponents = (
  calendar: Types.VCalendar,
  components: ReadonlyArray<Scheduled>,
): Types.VCalendar => {
  const { events: _events, todos: _todos, journals: _journals, ...others } = calendar;
  const events = Arr.filter(components, isEvent);
  const todos = Arr.filter(components, isTodo);
  const journals = Arr.filter(components, isJournal);
  return {
    ...others,
    ...(Arr.isArrayNonEmpty(events) && { events }),
    ...(Arr.isArrayNonEmpty(todos) && { todos }),
    ...(Arr.isArrayNonEmpty(journals) && { journals }),
  };
};

/** The components of the one object that a calendar holds. */
export const objectOf = (
  calendar: Types.VCalendar,
): Effect.Effect<Arr.NonEmptyReadonlyArray<Scheduled>, ItipError> => {
  const components = componentsOf(calendar);
  return Arr.isReadonlyArrayNonEmpty(components) &&
    components[0].uid !== undefined &&
    Arr.every(
      components,
      ({ component, uid }) => uid === components[0].uid && component === components[0].component,
    )
    ? Effect.succeed(components)
    : new ItipError({
        message: "The calendar must hold one event, to-do or journal entry, with a UID",
      });
};

/** The component without the parameters of these fields. */
export const withoutParameters = (
  component: Scheduled,
  fields: ReadonlyArray<string>,
): Scheduled => ({
  ...component,
  parameters: R.filter(component.parameters ?? {}, (_, field) => !Arr.contains(fields, field)),
});

// ---------------------------------------------------------------------------
// Which occurrence
// ---------------------------------------------------------------------------

/** The first date of a property; `None` also when it is not one. */
const dateOf = (component: Scheduled, property: string): Option.Option<Start> =>
  Option.flatMap(
    Option.getSuccess(Value.readDates(component, property)),
    Arr.findFirst((value): value is Start => !P.isTagged(value, "Period")),
  );

/** The same for every way to write one time: an instant, or else a date or a time without a zone. */
const keyOf = (id: Start): Effect.Effect<string> =>
  isDate(id) || P.isTagged(id, "Floating")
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
  calendar: Types.VCalendar,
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
  calendar: Types.VCalendar,
  own: ReadonlyArray<Keyed>,
  id: Start,
) {
  const key = yield* keyOf(id).pipe(TimeZone.withCalendar(calendar));
  const existing = Arr.findFirst(own, (each) => each.key === key);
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
  message: Types.VCalendar,
  component: Scheduled,
): Effect.Effect<Option.Option<Start>, TimeZone.TimeZoneError> =>
  Option.match(dateOf(component, "RECURRENCE-ID"), {
    onNone: () => Effect.succeedNone,
    onSome: (id) =>
      P.isTagged(id, "Zoned")
        ? TimeZone.toUtc(id).pipe(
            TimeZone.withCalendar(message),
            Effect.map((instant) => Option.some(Value.fromDateTime(instant))),
          )
        : Effect.succeedSome(id),
  });

const rangeOf = ({ parameters }: Scheduled): ReadonlyArray<ContentLine.Parameter> =>
  Arr.filter(parameters?.["recurid"]?.[0] ?? [], ({ name }) => name === "RANGE");

/** The stored component that one of a message is about, with the `RANGE` that the message gives it. */
export const targetOf = Effect.fn(function* (
  message: Types.VCalendar,
  stored: Types.VCalendar,
  own: ReadonlyArray<Keyed>,
  about: Scheduled,
) {
  const id = yield* idOf(message, about);
  if (Option.isNone(id)) {
    return Arr.findFirst(own, ({ key }) => key === wholeObject);
  }
  const range = rangeOf(about);
  return Option.map(yield* occurrenceAt(stored, own, id.value), ({ key, component }): Keyed => ({
    key,
    component: Arr.isReadonlyArrayEmpty(range)
      ? component
      : {
          ...component,
          parameters: {
            ...component.parameters,
            recurid: [
              [
                ...Arr.filter(
                  component.parameters?.["recurid"]?.[0] ?? [],
                  ({ name }) => name !== "RANGE",
                ),
                ...range,
              ],
            ],
          },
        },
  }));
});

/** The fields that say when all the occurrences are, rather than one. */
const repeating = ["rrule", "rdate", "exdate", "dtend", "due", "duration", "dtstart"];

const textOf = (value: Start) =>
  Effect.mapError(
    Effect.fromResult(Value.formatDate(value)),
    ({ message }) => new ItipError({ message }),
  );

/** An occurrence as a component of its own, with a `RECURRENCE-ID`. */
export const instanceOf = Effect.fn(function* ({
  component,
  recurrenceId,
  start,
  end,
}: Occurrences.Occurrence) {
  const [id, from, to] = yield* Effect.all([textOf(recurrenceId), textOf(start), textOf(end)], {
    concurrency: 1,
  });
  const {
    rrule: _rrule,
    rdate: _rdate,
    exdate: _exdate,
    ...fields
  } = withoutParameters(component, repeating);
  const parameters = {
    ...fields.parameters,
    recurid: [id.parameters],
    dtstart: [from.parameters],
  };
  const times = { recurid: id.value, dtstart: from.value };
  if (fields.component === "VJOURNAL") {
    const journal: Scheduled = { ...fields, ...times, parameters };
    return journal;
  }
  const { duration: _duration, ...timed } = fields;
  const instance: Scheduled =
    timed.component === "VEVENT"
      ? {
          ...timed,
          ...times,
          dtend: to.value,
          parameters: { ...parameters, dtend: [to.parameters] },
        }
      : { ...timed, ...times, due: to.value, parameters: { ...parameters, due: [to.parameters] } };
  return instance;
});

// ---------------------------------------------------------------------------
// Attendees
// ---------------------------------------------------------------------------

export interface Attendee {
  readonly address: string;
  readonly parameters: ReadonlyArray<ContentLine.Parameter>;
}

export const attendeesOf = ({ attendee = [], parameters }: Scheduled): ReadonlyArray<Attendee> =>
  Arr.map(attendee, (address, index) => ({
    address,
    parameters: parameters?.["attendee"]?.[index] ?? [],
  }));

export const withAttendees = (
  component: Scheduled,
  attendees: ReadonlyArray<Attendee>,
): Scheduled => ({
  ...component,
  attendee: Arr.map(attendees, ({ address }) => address),
  parameters: {
    ...component.parameters,
    attendee: Arr.map(attendees, ({ parameters }) => parameters),
  },
});

/** An address to compare: `mailto:` may be left out, and the case does not matter. */
const normalize = (address: string): string => {
  const trimmed = Str.toLowerCase(Str.trim(address));
  return Str.startsWith("mailto:")(trimmed) ? trimmed.slice(7) : trimmed;
};

export const isSameAddress = (self: string, that: string): boolean =>
  normalize(self) === normalize(that);

export const parameterOf = ({ parameters }: Attendee, name: string): Option.Option<string> =>
  Option.flatMap(
    Arr.findFirst(parameters, (parameter) => parameter.name === name),
    ({ values }) => Arr.head(values),
  );

/** The attendee with this parameter, or without it. */
export const withParameter = (
  { address, parameters }: Attendee,
  name: string,
  value: Option.Option<string>,
): Attendee => ({
  address,
  parameters: [
    ...Arr.filter(parameters, (parameter) => parameter.name !== name),
    ...Option.toArray(Option.map(value, (text) => ({ name, values: [text] }))),
  ],
});

/** Changes one attendee; `None` if the component does not have them. */
export const changeAttendee = (
  component: Scheduled,
  address: string,
  change: (attendee: Attendee) => Attendee,
): Option.Option<Scheduled> => {
  const attendees = attendeesOf(component);
  const isThem = (attendee: Attendee) => isSameAddress(attendee.address, address);
  return Arr.some(attendees, isThem)
    ? Option.some(
        withAttendees(
          component,
          Arr.map(attendees, (attendee) => (isThem(attendee) ? change(attendee) : attendee)),
        ),
      )
    : Option.none();
};

// ---------------------------------------------------------------------------
// Revisions
// ---------------------------------------------------------------------------

/** Whether a component is a later revision than another (RFC 5546 §2.1.5). */
export const isNewer = (self: Scheduled, that: Scheduled): boolean => {
  const [own, other] = [self.sequence ?? 0, that.sequence ?? 0];
  return own === other
    ? Str.toUpperCase(self.dtstamp ?? "") > Str.toUpperCase(that.dtstamp ?? "")
    : own > other;
};
