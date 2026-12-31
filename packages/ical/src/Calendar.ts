/**
 * Pipeable constructors, setters and a codec for iCalendar `VCALENDAR`
 * objects, as an Effect Schema class.
 *
 * Start from `Calendar.builder()` (or `Calendar.make(prodid)`), pipe setters
 * (`Calendar.withName`, `Calendar.withEvent`, …) and finish with
 * `Calendar.build`. `Calendar.encode` renders the calendar with its events
 * and to-dos; `Calendar.decode` reads back its top-level properties.
 *
 * @module
 * @since 0.1.0
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Struct from "effect/Struct";
import { calendarLines, type EncodeError, formatLines, joinLines } from "./internal/components.ts";
import { Event } from "./Event.ts";
import type * as Model from "./Model.ts";
import { ParseError, parseResult } from "./Parser.ts";
import { describedFields } from "./internal/schemaFields.ts";
import { Todo } from "./Todo.ts";

/**
 * A `VCALENDAR` object: its top-level properties and its components.
 *
 * `events` and `todos` hold {@link Event} and {@link Todo} values; the other
 * component lists are carried untyped and are not written by `encode`.
 *
 * @since 0.1.0
 */
export class Calendar extends Schema.Class<Calendar, { readonly brand: unique symbol }>("Calendar")(
  {
    ...describedFields,
    component: Schema.Literal("VCALENDAR"),
    version: Schema.Literal("2.0"),
    prodid: Schema.String,
    calscale: Schema.optional(Schema.Literal("GREGORIAN")),
    method: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    refresh: Schema.optional(Schema.String),
    source: Schema.optional(Schema.String),
    events: Schema.optional(Schema.Array(Event)),
    todos: Schema.optional(Schema.Array(Todo)),
    journals: Schema.optional(Schema.Array(Schema.Any)),
    freebusys: Schema.optional(Schema.Array(Schema.Any)),
    timezones: Schema.optional(Schema.Array(Schema.Any)),
  },
) {}

/**
 * Create a calendar with `version` 2.0 and the given product identifier (`PRODID`).
 *
 * @since 0.1.0
 */
export const make = (prodid: string): Calendar => {
  return new Calendar({
    component: "VCALENDAR",
    version: "2.0",
    prodid,
  });
};

/**
 * The value the pipeable `with*` setters thread through: a calendar under construction.
 *
 * @since 0.1.0
 */
export interface Builder {
  readonly calendar: Calendar;
}

/**
 * Start a calendar pipeline, with the placeholder product identifier `-//effect-ical//EN`.
 *
 * @since 0.1.0
 */
export const builder = (): Builder => ({
  calendar: make("-//effect-ical//EN"),
});

/**
 * Set the calendar's product identifier (`PRODID`).
 *
 * @since 0.1.0
 */
export const withProdid =
  (prodid: string) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, prodid }),
  });

/**
 * Set the calendar's display name (`NAME`).
 *
 * @since 0.1.0
 */
export const withName =
  (name: string) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, name }),
  });

/**
 * Set the calendar's description (`DESCRIPTION`).
 *
 * @since 0.1.0
 */
export const withDescription =
  (description: string) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, description }),
  });

/**
 * Set the calendar scale (`CALSCALE`); RFC 5545 defines only `GREGORIAN`.
 *
 * @since 0.1.0
 */
export const withCalscale =
  (calscale: "GREGORIAN") =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, calscale }),
  });

/**
 * Set the iTIP method (`METHOD`), such as `PUBLISH` or `REQUEST`.
 *
 * @since 0.1.0
 */
export const withMethod =
  (method: string) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, method }),
  });

/**
 * Set the calendar's unique identifier (`UID`).
 *
 * @since 0.16.0
 */
export const withUid =
  (uid: string) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, uid }),
  });

/**
 * Set where to view the calendar (`URL`).
 *
 * @since 0.16.0
 */
export const withUrl =
  (url: string) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, url }),
  });

/**
 * Set the time of the calendar's last change (`LAST-MODIFIED`).
 *
 * @since 0.16.0
 */
export const withLastModified =
  (lastmod: string) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, lastmod }),
  });

/**
 * Replace the calendar's categories (`CATEGORIES`).
 *
 * @since 0.16.0
 */
export const withCategories =
  (categories: ReadonlyArray<string>) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, categories }),
  });

/**
 * Set how often to fetch the calendar again (`REFRESH-INTERVAL`, e.g. `PT12H`).
 *
 * @since 0.16.0
 */
export const withRefreshInterval =
  (refresh: string) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, refresh }),
  });

/**
 * Set where to fetch the calendar from (`SOURCE`, a URI).
 *
 * @since 0.16.0
 */
export const withSource =
  (source: string) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, source }),
  });

/**
 * Set the calendar's colour (`COLOR`, a CSS3 colour name).
 *
 * @since 0.16.0
 */
export const withColor =
  (color: string) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({ ...current.calendar, color }),
  });

/**
 * Append an image (`IMAGE`, a URI).
 *
 * @since 0.16.0
 */
export const withImage =
  (uri: string) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({
      ...current.calendar,
      image: [...(current.calendar.image ?? []), uri],
    }),
  });

/**
 * Append an event to the calendar's `events`.
 *
 * @since 0.1.0
 */
export const withEvent =
  (event: Event) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({
      ...current.calendar,
      events: [...(current.calendar.events || []), event],
    }),
  });

/**
 * Append a to-do to the calendar's `todos`.
 *
 * @since 0.1.0
 */
export const withTodo =
  (todo: Todo) =>
  (current: Builder): Builder => ({
    ...current,
    calendar: new Calendar({
      ...current.calendar,
      todos: [...(current.calendar.todos || []), todo],
    }),
  });

/**
 * Finish a calendar pipeline, returning the calendar.
 *
 * @since 0.1.0
 */
export const build = (current: Builder): Calendar => current.calendar;

/**
 * Render a calendar as iCalendar text: its top-level properties, then each
 * event and each to-do with every property it has, as the `encode` function
 * at the package root writes them (TEXT values escaped, lines folded at 75
 * octets, CRLF line endings).
 *
 * The other component lists (`journals`, `freebusys`, `timezones`) are
 * untyped here and are not written. It fails with an `EncodeError` when a
 * value that is not TEXT contains a line break, since that would add content
 * lines of its own.
 *
 * @since 0.1.0
 */
export const encode = (calendar: Calendar): Effect.Effect<string, EncodeError> =>
  Effect.suspend(() =>
    Effect.fromResult(
      Result.map(
        formatLines(calendarLines(Struct.omit(calendar, ["journals", "freebusys", "timezones"]))),
        joinLines,
      ),
    ),
  );

const valueOf = <A>(property?: Model.Property<A>): Option.Option<A> =>
  Option.map(Option.fromUndefinedOr(property), ({ value }) => value);

/** A calendar's own properties as the Schema class has them: only the values. */
const valuesOf = (calendar: Model.VCalendar) => ({
  component: calendar.component,
  version: calendar.version,
  prodid: calendar.prodid.value,
  ...Record.getSomes({
    calscale: Option.map(valueOf(calendar.calscale), String.toUpperCase),
    method: valueOf(calendar.method),
    name: valueOf(calendar.name),
    description: valueOf(calendar.description),
    uid: valueOf(calendar.uid),
    url: valueOf(calendar.url),
    lastmod: valueOf(calendar.lastmod),
    refresh: valueOf(calendar.refresh),
    source: valueOf(calendar.source),
    color: valueOf(calendar.color),
  }),
  ...Record.getSomes({
    categories: Option.map(
      Option.fromUndefinedOr(calendar.categories),
      Array.flatMap(({ value }) => value),
    ),
    image: Option.map(
      Option.fromUndefinedOr(calendar.image),
      Array.map(({ value }) => value),
    ),
  }),
});

const decodeCalendar = /*#__PURE__*/ Schema.decodeUnknownResult(Calendar);

/**
 * Read a calendar's own properties (`PRODID`, `NAME`, `DESCRIPTION`,
 * `COLOR`, …) from iCalendar text.
 *
 * The text is read as the `parse` function at the package root reads it, and
 * fails with a `ParseError` where that does, or when `CALSCALE` is not
 * `GREGORIAN` (in any case). The returned calendar has no events, to-dos or
 * other components: use `parse` for those.
 *
 * @since 0.1.0
 */
export const decode = (icalString: string): Effect.Effect<Calendar, ParseError> =>
  Effect.suspend(() =>
    Effect.fromResult(
      Result.flatMap(parseResult(icalString), (calendar) =>
        Result.mapError(
          // Decoding (not `new Calendar`) because the parser keeps any CALSCALE.
          decodeCalendar(valuesOf(calendar)),
          () =>
            new ParseError({
              reason: "UnsupportedCalscale",
              message: `CALSCALE must be GREGORIAN, got "${calendar.calscale?.value}"`,
            }),
        ),
      ),
    ),
  );
