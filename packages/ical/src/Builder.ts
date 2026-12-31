/**
 * Fluent, mutable builders for the plain {@link Model.VCalendar} object
 * model: `createCalendar(prodid)`, `createEvent()` and `createTodo()`.
 *
 * A setter takes a text, or a {@link Model.Property} when the line needs
 * parameters, such as the `TZID` of a start.
 *
 * Each setter mutates the builder and returns it, so calls chain; `build()`
 * gives the builder's own object (later setter calls still change it).
 *
 * @module
 * @since 0.1.0
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Model from "./Model.ts";
import { encode, encodeSync, type EncodeError } from "./Encoder.ts";

/**
 * A builder's `build()` fails with this when a required property is missing: an
 * event's `dtstart` or a calendar's `prodid`. `message` says which.
 *
 * @since 0.1.0
 */
export class BuildError extends Schema.TaggedError<BuildError, { readonly brand: unique symbol }>()(
  "BuildError",
  {
    message: Schema.String,
  },
) {}

/**
 * What an {@link EventBuilder} makes: a `VEVENT` whose `dtstart` is certain,
 * which a parsed one's is not.
 *
 * @since 0.16.0
 */
export type BuiltEvent = Model.VEvent & { dtstart: Model.Property };

/** An event under construction is complete once it has a non-empty `dtstart`. */
const isCompleteEvent = (event: Partial<Model.VEvent>): event is BuiltEvent =>
  Predicate.isTruthy(event.dtstart?.value);

/** A calendar under construction is complete once it has a non-empty `prodid`. */
const isCompleteCalendar = (calendar: Partial<Model.VCalendar>): calendar is Model.VCalendar =>
  Predicate.isTruthy(calendar.prodid?.value);

/** The value, or its error as an exception. */
const orThrow = <A>(result: Result.Result<A, BuildError>): A =>
  Result.match(result, {
    onFailure: (error) => {
      throw error;
    },
    onSuccess: (value) => value,
  });

/** A property, or its value alone when it needs no parameters. */
type Settable = string | Model.Property;

const isValue = (settable: Settable): settable is string => Predicate.isString(settable);

const toProperty = (settable: Settable): Model.Property =>
  isValue(settable) ? { value: settable } : settable;

/** What the event and to-do builders both set. */
type SharedFields = Partial<Model.ActionProperties>;

/**
 * The setters an event and a to-do share. `fields` is the component being
 * built.
 */
abstract class ComponentBuilder {
  protected abstract readonly fields: SharedFields;

  /**
   * Set the unique identifier
   */
  uid(uid: Settable): this {
    this.fields.uid = toProperty(uid);
    return this;
  }

  /**
   * Set the timestamp
   */
  dtstamp(dtstamp: Settable): this {
    this.fields.dtstamp = toProperty(dtstamp);
    return this;
  }

  /**
   * Set the start date/time
   */
  dtstart(dtstart: Settable): this {
    this.fields.dtstart = toProperty(dtstart);
    return this;
  }

  /**
   * Set the duration (alternative to an end or due date)
   */
  duration(duration: Settable): this {
    this.fields.duration = toProperty(duration);
    return this;
  }

  /**
   * Set the summary/title
   */
  summary(summary: Settable): this {
    this.fields.summary = toProperty(summary);
    return this;
  }

  /**
   * Set the description
   */
  description(description: Settable): this {
    this.fields.description = toProperty(description);
    return this;
  }

  /**
   * Set the location
   */
  location(location: Settable): this {
    this.fields.location = toProperty(location);
    return this;
  }

  /**
   * Set the organizer
   */
  organizer(organizer: Settable): this {
    this.fields.organizer = toProperty(organizer);
    return this;
  }

  /**
   * Add an attendee
   */
  addAttendee(attendee: Settable): this {
    this.fields.attendee = [...(this.fields.attendee ?? []), toProperty(attendee)];
    return this;
  }

  /**
   * Set attendees
   */
  attendees(attendees: ReadonlyArray<Settable>): this {
    this.fields.attendee = Array.map(attendees, toProperty);
    return this;
  }

  /**
   * Set categories
   */
  categories(categories: ReadonlyArray<string>): this {
    this.fields.categories = [{ value: categories }];
    return this;
  }

  /**
   * Set classification
   */
  classification(classification: "PUBLIC" | "PRIVATE" | "CONFIDENTIAL"): this {
    this.fields.class = { value: classification };
    return this;
  }

  /**
   * Set the URL
   */
  url(url: Settable): this {
    this.fields.url = toProperty(url);
    return this;
  }

  /**
   * Set the recurrence rule
   */
  rrule(rrule: Settable): this {
    this.fields.rrule = toProperty(rrule);
    return this;
  }

  /**
   * Set the recurrence dates (`RDATE`)
   */
  rdates(rdates: ReadonlyArray<Settable>): this {
    this.fields.rdate = Array.map(rdates, toProperty);
    return this;
  }

  /**
   * Set the exception dates (`EXDATE`)
   */
  exdates(exdates: ReadonlyArray<Settable>): this {
    this.fields.exdate = Array.map(exdates, toProperty);
    return this;
  }

  /**
   * Set geographic position
   */
  geo(lat: number, lon: number): this {
    this.fields.geo = { value: { lat, lon } };
    return this;
  }

  /**
   * Set priority (0-9, where 0 = undefined, 1 = highest, 9 = lowest)
   */
  priority(priority: number): this {
    this.fields.priority = { value: priority };
    return this;
  }

  /**
   * Set the resources it needs
   */
  resources(resources: ReadonlyArray<string>): this {
    this.fields.resources = [{ value: resources }];
    return this;
  }

  /**
   * Set the revision number
   */
  sequence(sequence: number): this {
    this.fields.sequence = { value: sequence };
    return this;
  }

  /**
   * Set the creation date/time
   */
  created(created: Settable): this {
    this.fields.created = toProperty(created);
    return this;
  }

  /**
   * Set the date/time of the last change
   */
  lastModified(lastModified: Settable): this {
    this.fields.lastmod = toProperty(lastModified);
    return this;
  }

  /**
   * Set the occurrence it replaces (`RECURRENCE-ID`): that occurrence's original start
   */
  recurrenceId(recurrenceId: Settable): this {
    this.fields.recurid = toProperty(recurrenceId);
    return this;
  }

  /**
   * Add a related component, by its `UID`
   */
  addRelatedTo(uid: Settable): this {
    this.fields.related = [...(this.fields.related ?? []), toProperty(uid)];
    return this;
  }

  /**
   * Add an attachment, by its URI
   */
  addAttachment(attachment: Settable): this {
    this.fields.attach = [...(this.fields.attach ?? []), toProperty(attachment)];
    return this;
  }

  /**
   * Add a comment
   */
  addComment(comment: Settable): this {
    this.fields.comment = [...(this.fields.comment ?? []), toProperty(comment)];
    return this;
  }

  /**
   * Add a contact
   */
  addContact(contact: Settable): this {
    this.fields.contact = [...(this.fields.contact ?? []), toProperty(contact)];
    return this;
  }

  /**
   * Add a request status (`REQUEST-STATUS`), such as `2.0;Success`
   */
  addRequestStatus(status: Settable): this {
    this.fields.rstatus = [...(this.fields.rstatus ?? []), toProperty(status)];
    return this;
  }

  /**
   * Add a conference to join, by its URI
   */
  addConference(uri: Settable): this {
    this.fields.conference = [...(this.fields.conference ?? []), toProperty(uri)];
    return this;
  }

  /**
   * Set the colour (a CSS3 colour name)
   */
  color(color: Settable): this {
    this.fields.color = toProperty(color);
    return this;
  }

  /**
   * Add an image, by its URI
   */
  addImage(uri: Settable): this {
    this.fields.image = [...(this.fields.image ?? []), toProperty(uri)];
    return this;
  }

  /**
   * Add an alarm
   */
  addAlarm(alarm: Model.VAlarm): this {
    if (!this.fields.alarms) {
      this.fields.alarms = [];
    }
    this.fields.alarms.push(alarm);
    return this;
  }

  /**
   * Add a `DISPLAY` alarm firing at `trigger` (e.g. `-PT15M`), with an optional description.
   */
  addDisplayAlarm(trigger: Settable, description?: Settable): this {
    const alarm: Model.VAlarm = {
      component: "VALARM",
      action: { value: "DISPLAY" },
      trigger: toProperty(trigger),
    };
    return this.addAlarm(
      description === undefined ? alarm : { ...alarm, description: toProperty(description) },
    );
  }
}

/**
 * A mutable, chainable builder for a `VEvent`; `build()` requires `dtstart`.
 *
 * @since 0.1.0
 */
export class EventBuilder extends ComponentBuilder {
  protected readonly fields: Partial<Model.VEvent> = {
    component: "VEVENT",
  };

  /**
   * Set the end date/time
   */
  dtend(dtend: Settable): this {
    this.fields.dtend = toProperty(dtend);
    return this;
  }

  /**
   * Set the event status
   */
  status(status: "TENTATIVE" | "CONFIRMED" | "CANCELLED"): this {
    this.fields.status = { value: status };
    return this;
  }

  /**
   * Set whether the event takes up time on a calendar
   */
  transparency(transparency: "OPAQUE" | "TRANSPARENT"): this {
    this.fields.transp = { value: transparency };
    return this;
  }

  /**
   * The event, or a {@link BuildError} if `dtstart` is missing or empty.
   */
  build(): Result.Result<BuiltEvent, BuildError> {
    return Result.liftPredicate(
      this.fields,
      isCompleteEvent,
      () => new BuildError({ message: "Event requires dtstart" }),
    );
  }

  /**
   * The event. Throws the {@link BuildError} of `build()`, so use it only where
   * `dtstart` is certain.
   */
  buildUnsafe(): BuiltEvent {
    return orThrow(this.build());
  }
}

/**
 * A mutable, chainable builder for a `VTodo`.
 *
 * @since 0.1.0
 */
export class TodoBuilder extends ComponentBuilder {
  protected readonly fields: Model.VTodo = {
    component: "VTODO",
  };

  /**
   * Set the due date/time
   */
  due(due: Settable): this {
    this.fields.due = toProperty(due);
    return this;
  }

  /**
   * Set the status
   */
  status(status: "NEEDS-ACTION" | "COMPLETED" | "IN-PROCESS" | "CANCELLED"): this {
    this.fields.status = { value: status };
    return this;
  }

  /**
   * Set the percent complete, clamped to 0–100.
   */
  percentComplete(percent: number): this {
    this.fields.percent = { value: Math.max(0, Math.min(100, percent)) };
    return this;
  }

  /**
   * Set the completed date/time
   */
  completed(completed: Settable): this {
    this.fields.completed = toProperty(completed);
    return this;
  }

  /**
   * The to-do. Nothing in it is required, so this cannot fail.
   */
  build(): Model.VTodo {
    return this.fields;
  }
}

/**
 * A mutable, chainable builder for a `VCalendar`; `build()` requires `prodid`.
 *
 * @since 0.1.0
 */
export class CalendarBuilder {
  private calendar: Partial<Model.VCalendar> = {
    component: "VCALENDAR",
    version: "2.0",
  };
  /** Why the first incomplete event given to `event()` could not be built. */
  private incomplete: Option.Option<BuildError> = Option.none();

  /**
   * Set the product identifier
   */
  prodid(prodid: Settable): this {
    this.calendar.prodid = toProperty(prodid);
    return this;
  }

  /**
   * Set the calendar scale (default: GREGORIAN)
   */
  calscale(calscale: "GREGORIAN"): this {
    this.calendar.calscale = { value: calscale };
    return this;
  }

  /**
   * Set the method (used with iTIP)
   */
  method(method: Settable): this {
    this.calendar.method = toProperty(method);
    return this;
  }

  /**
   * Set the calendar name
   */
  name(name: Settable): this {
    this.calendar.name = toProperty(name);
    return this;
  }

  /**
   * Set the calendar description
   */
  description(description: Settable): this {
    this.calendar.description = toProperty(description);
    return this;
  }

  /**
   * Set the unique identifier
   */
  uid(uid: Settable): this {
    this.calendar.uid = toProperty(uid);
    return this;
  }

  /**
   * Set where to view the calendar
   */
  url(url: Settable): this {
    this.calendar.url = toProperty(url);
    return this;
  }

  /**
   * Set the date/time of the last change
   */
  lastModified(lastModified: Settable): this {
    this.calendar.lastmod = toProperty(lastModified);
    return this;
  }

  /**
   * Set categories
   */
  categories(categories: ReadonlyArray<string>): this {
    this.calendar.categories = [{ value: categories }];
    return this;
  }

  /**
   * Set how often to fetch the calendar again, as a duration (e.g. `PT12H`)
   */
  refreshInterval(interval: Settable): this {
    this.calendar.refresh = toProperty(interval);
    return this;
  }

  /**
   * Set where to fetch the calendar from, as a URI
   */
  source(source: Settable): this {
    this.calendar.source = toProperty(source);
    return this;
  }

  /**
   * Set the colour (a CSS3 colour name)
   */
  color(color: Settable): this {
    this.calendar.color = toProperty(color);
    return this;
  }

  /**
   * Add an image, by its URI
   */
  addImage(uri: Settable): this {
    this.calendar.image = [...(this.calendar.image ?? []), toProperty(uri)];
    return this;
  }

  /**
   * Add an event to the calendar
   */
  addEvent(event: Model.VEvent): this {
    if (!this.calendar.events) {
      this.calendar.events = [];
    }
    this.calendar.events.push(event);
    return this;
  }

  /**
   * Build an event with `builderFn` on a fresh `EventBuilder` and add it. If
   * the event is incomplete, `build()` of the calendar fails with its error.
   */
  event(builderFn: (builder: EventBuilder) => EventBuilder): this {
    return Result.match(builderFn(new EventBuilder()).build(), {
      onSuccess: (event) => this.addEvent(event),
      onFailure: (error) => {
        this.incomplete = Option.orElse(this.incomplete, () => Option.some(error));
        return this;
      },
    });
  }

  /**
   * Add a todo to the calendar
   */
  addTodo(todo: Model.VTodo): this {
    if (!this.calendar.todos) {
      this.calendar.todos = [];
    }
    this.calendar.todos.push(todo);
    return this;
  }

  /**
   * Build a to-do with `builderFn` on a fresh `TodoBuilder` and add it.
   */
  todo(builderFn: (builder: TodoBuilder) => TodoBuilder): this {
    const builder = new TodoBuilder();
    const todo = builderFn(builder).build();
    return this.addTodo(todo);
  }

  /**
   * Add a journal entry to the calendar
   */
  addJournal(journal: Model.VJournal): this {
    if (!this.calendar.journals) {
      this.calendar.journals = [];
    }
    this.calendar.journals.push(journal);
    return this;
  }

  /**
   * Add free/busy information to the calendar
   */
  addFreeBusy(freebusy: Model.VFreeBusy): this {
    this.calendar.freebusys = [...(this.calendar.freebusys ?? []), freebusy];
    return this;
  }

  /**
   * Add a timezone to the calendar
   */
  addTimezone(timezone: Model.VTimezone): this {
    if (!this.calendar.timezones) {
      this.calendar.timezones = [];
    }
    this.calendar.timezones.push(timezone);
    return this;
  }

  /**
   * The calendar, or a {@link BuildError} if `prodid` is missing or empty, or
   * an event given to `event()` was incomplete.
   */
  build(): Result.Result<Model.VCalendar, BuildError> {
    return Option.match(this.incomplete, {
      onSome: Result.fail,
      onNone: () =>
        Result.liftPredicate(
          this.calendar,
          isCompleteCalendar,
          () => new BuildError({ message: "Calendar requires prodid" }),
        ),
    });
  }

  /**
   * The calendar. Throws the {@link BuildError} of `build()`, so use it only
   * where `prodid` and the start of every event are certain.
   */
  buildUnsafe(): Model.VCalendar {
    return orThrow(this.build());
  }

  /**
   * Build the calendar and encode it as iCalendar text with `encodeSync`.
   * Throws what `buildUnsafe()` and `encodeSync` throw.
   */
  toICalString(): string {
    return encodeSync(this.buildUnsafe());
  }

  /**
   * Build the calendar and encode it with `encode`. `build()` runs immediately.
   */
  toICalEffect(): Effect.Effect<string, BuildError | EncodeError> {
    return Effect.flatMap(Effect.fromResult(this.build()), encode);
  }
}

/**
 * Start building a calendar with the given product identifier (`PRODID`).
 *
 * @since 0.1.0
 */
export function createCalendar(prodid: string): CalendarBuilder {
  return new CalendarBuilder().prodid(prodid);
}

/**
 * Start building an event.
 *
 * @since 0.1.0
 */
export function createEvent(): EventBuilder {
  return new EventBuilder();
}

/**
 * Start building a to-do.
 *
 * @since 0.1.0
 */
export function createTodo(): TodoBuilder {
  return new TodoBuilder();
}
