/**
 * A CalDAV client (RFC 4791) on top of `WebDav`: finds, makes and changes
 * calendars, and reads, searches and writes the events and to-dos in them.
 *
 * To delete an event or a calendar, use the `delete` of `WebDav`.
 *
 * This module needs `@thomasfosterau/effect-xml`, an optional peer dependency.
 * Import it from `@thomasfosterau/effect-ical/CalDav`; the package root does
 * not export it.
 *
 * @module
 * @since 0.16.0
 */

import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as Arr from "effect/Array";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as Random from "effect/Random";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import * as Objects from "./internal/davObjects.ts";
import * as DavXml from "./DavXml.ts";
import * as Encoder from "./Encoder.ts";
import * as FreeBusy from "./FreeBusy.ts";
import * as Parser from "./Parser.ts";
import * as Scheduled from "./internal/scheduled.ts";
import type * as Model from "./Model.ts";
import type { ValueError } from "./Value.ts";
import * as WebDav from "./WebDav.ts";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * The server refused a property, or a calendar cannot be stored as one object:
 * see {@link splitByUid}.
 *
 * @since 0.16.0
 */
export class CalDavError extends Schema.TaggedError<
  CalDavError,
  { readonly brand: unique symbol }
>()("CalDavError", { message: Schema.String, url: Schema.String }) {}

/**
 * The calendar already has an object with that `UID`, at another URL
 * (`CALDAV:no-uid-conflict`).
 *
 * @since 0.16.0
 */
export class CalendarUidConflict extends Schema.TaggedError<
  CalendarUidConflict,
  { readonly brand: unique symbol }
>()("CalendarUidConflict", {
  message: Schema.String,
  url: Schema.String,
  /** The URL of the object that has the `UID`, if the server says. */
  existing: Schema.optional(Schema.String),
}) {}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

/**
 * A calendar on the server, as a collection of objects.
 *
 * @since 0.16.0
 */
export interface CalendarCollection {
  readonly url: string;
  /** What it accepts (`VEVENT`, `VTODO`). Empty when the server does not say. */
  readonly components: ReadonlyArray<string>;
  /** Whether the user may add objects to it. `true` when the server does not say. */
  readonly canWrite: boolean;
  readonly displayName?: string;
  readonly description?: string;
  /** Usually `#RRGGBBAA`. */
  readonly color?: string;
  /** Its place in a list, lowest first. */
  readonly order?: number;
  /** The zone of its floating times: an iCalendar object with one `VTIMEZONE`. */
  readonly timezone?: string;
  /** Changes whenever something in the calendar does. */
  readonly ctag?: string;
  readonly syncToken?: string;
}

/**
 * What {@link makeCalendar} and {@link updateCalendar} set.
 *
 * @since 0.16.0
 */
export type CalendarProperties = Partial<
  Pick<CalendarCollection, "displayName" | "description" | "color" | "timezone">
> & { readonly order?: number };

/**
 * An object on the server: an event, to-do or journal entry with all its
 * instances, or a free-busy time, and the time zones they use.
 *
 * @since 0.16.0
 */
export interface StoredObject {
  readonly url: string;
  readonly calendar: Model.VCalendar;
  /** Its version, for {@link updateObject}. */
  readonly etag?: string;
  /** Its version for an attendee, for {@link updateParticipation}. */
  readonly scheduleTag?: string;
}

/**
 * What a search or a multiget found.
 *
 * @since 0.16.0
 */
export interface CalendarObjects {
  readonly objects: ReadonlyArray<StoredObject>;
  /**
   * What could not be read: the server refused it (`status`, such as 404), or
   * it is not iCalendar text.
   */
  readonly failed: ReadonlyArray<{
    readonly url: string;
    readonly message: string;
    readonly status?: number;
  }>;
  /** Whether the server left out some that match, because of a limit. */
  readonly isTruncated: boolean;
}

/**
 * A span of UTC times, such as `20240101T000000Z`.
 *
 * @since 0.16.0
 */
export type Span = Required<DavXml.TimeRange>;

/** What a write says about the object. */
type Written = Omit<StoredObject, "calendar">;

type WriteFailure = WebDav.DavError | CalendarUidConflict | CalDavError | Encoder.EncodeError;

// ---------------------------------------------------------------------------
// Calendars
// ---------------------------------------------------------------------------

/** The privileges that let a user add objects (RFC 3744 §3). */
const canAdd = (privileges: ReadonlyArray<{ readonly clark: string }>): boolean =>
  Arr.some(privileges, ({ clark }) =>
    Arr.contains(["{DAV:}all", "{DAV:}write", "{DAV:}bind"], clark),
  );

const readCalendar = (resource: WebDav.Resource): Result.Result<CalendarCollection, void> =>
  Option.exists(Objects.read(resource, DavXml.resourceType), ({ isCalendar }) => isCalendar)
    ? Result.succeed({
        url: resource.url,
        components: Option.getOrElse(Objects.read(resource, DavXml.supportedComponents), () => []),
        canWrite: Option.match(Objects.read(resource, DavXml.currentUserPrivileges), {
          onNone: () => true,
          onSome: canAdd,
        }),
        ...R.getSomes({
          displayName: Objects.read(resource, DavXml.displayName),
          description: Objects.read(resource, DavXml.calendarDescription),
          color: Objects.read(resource, DavXml.calendarColor),
          timezone: Objects.read(resource, DavXml.calendarTimezone),
          ctag: Objects.read(resource, DavXml.getCtag),
          syncToken: Objects.read(resource, DavXml.syncToken),
        }),
        ...R.getSomes({ order: Objects.read(resource, DavXml.calendarOrder) }),
      })
    : Result.failVoid;

/**
 * The calendars in a collection: usually a user's calendar home, one of the
 * URLs of `DavXml.calendarHomeSet`.
 *
 * @since 0.16.0
 */
export const listCalendars = Effect.fn("CalDav.listCalendars")(function* (
  home: string,
): Effect.fn.Return<ReadonlyArray<CalendarCollection>, Objects.ReadFailure, WebDav.WebDav> {
  const dav = yield* WebDav.WebDav;
  const { responses } = yield* dav.propfind(
    home,
    {
      prop: [
        DavXml.resourceType,
        DavXml.supportedComponents,
        DavXml.currentUserPrivileges,
        DavXml.displayName,
        DavXml.calendarDescription,
        DavXml.calendarColor,
        DavXml.calendarOrder,
        DavXml.calendarTimezone,
        DavXml.getCtag,
        DavXml.syncToken,
      ],
    },
    { depth: 1 },
  );
  return Arr.filterMap(responses, readCalendar);
});

const propertyValues = ({
  displayName,
  description,
  color,
  order,
  timezone,
}: CalendarProperties): ReadonlyArray<Xml.XmlElement> => [
  ...Objects.setValue(DavXml.displayName, displayName),
  ...Objects.setValue(DavXml.calendarDescription, description),
  ...Objects.setValue(DavXml.calendarColor, color),
  ...(order === undefined ? [] : Objects.setValue(DavXml.calendarOrder, `${order}`)),
  ...Objects.setValue(DavXml.calendarTimezone, timezone),
];

/** The component names that a calendar accepts, which can only be set when it is made. */
const componentValues = (components: ReadonlyArray<string>): ReadonlyArray<Xml.XmlElement> =>
  Arr.isReadonlyArrayEmpty(components)
    ? []
    : [
        DavXml.propertyValue(
          DavXml.supportedComponents.name,
          Arr.map(components, (name) =>
            Xml.element(DavXml.caldav("comp"), [Xml.attr("name", name)], []),
          ),
        ),
      ];

/** The `fetch` of Cloudflare Workers takes only the methods it knows, and throws this before it sends anything. */
const isRefusedByFetch = ({
  reason,
}: Extract<WebDav.DavError, { readonly _tag: "HttpClientError" }>): boolean =>
  P.isTagged(reason, "TransportError") &&
  reason.cause instanceof TypeError &&
  Str.includes("MKCALENDAR")(reason.cause.message);

const isUnsupportedMethod = (error: WebDav.DavError | DavXml.DavXmlError): boolean =>
  P.isTagged(error, "HttpClientError")
    ? isRefusedByFetch(error)
    : "conditions" in error && (error.status === 405 || error.status === 501);

/**
 * Make a calendar at a URL, usually one below the user's calendar home. It
 * accepts only the `components` given, or what the server chooses. A server
 * without `MKCALENDAR` is asked with extended `MKCOL` (RFC 5689) instead; some,
 * such as Google's, have neither. Cloudflare Workers' `fetch` can't send
 * `MKCALENDAR`, so there it is always `MKCOL`.
 *
 * @since 0.16.0
 */
export const makeCalendar = Effect.fn("CalDav.makeCalendar")(function* (
  url: string,
  {
    components = [],
    ...properties
  }: CalendarProperties & { readonly components?: ReadonlyArray<string> } = {},
): Effect.fn.Return<void, WebDav.DavError | DavXml.DavXmlError, WebDav.WebDav> {
  const dav = yield* WebDav.WebDav;
  const set = [...propertyValues(properties), ...componentValues(components)];
  yield* DavXml.mkcalendar(set).pipe(
    Effect.flatMap((body) => dav.execute("MKCALENDAR", url, { body })),
    Effect.asVoid,
    Effect.catchIf(isUnsupportedMethod, () =>
      dav.mkcol(url, [
        DavXml.propertyValue(DavXml.resourceType.name, [
          DavXml.dav("collection"),
          DavXml.caldav("calendar"),
        ]),
        ...set,
      ]),
    ),
  );
});

/**
 * Change the properties given and keep the others. When the server refuses
 * one, it changes none.
 *
 * @since 0.16.0
 */
export const updateCalendar = Effect.fn("CalDav.updateCalendar")(function* (
  url: string,
  properties: CalendarProperties,
): Effect.fn.Return<void, Objects.ReadFailure | CalDavError, WebDav.WebDav> {
  yield* Objects.setProperties(
    url,
    propertyValues(properties),
    (message) => new CalDavError({ message, url }),
  );
});

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

/**
 * A user, group, room or other resource on the server.
 *
 * @since 0.16.0
 */
export interface Principal {
  readonly url: string;
  readonly displayName?: string;
  /** What to write in `ATTENDEE`, such as `mailto:me@example.com`. */
  readonly addresses: ReadonlyArray<string>;
}

/**
 * Find people on the server, such as those to invite. `principal` is the URL of
 * the user's own principal. Each text matches a part of the property, and with
 * both, both must match. Servers may show only some people, or none.
 *
 * @example
 * ```ts
 * import * as CalDav from "@thomasfosterau/effect-ical/CalDav"
 *
 * const suggest = (principal: string, typed: string) =>
 *   CalDav.searchPrincipals(principal, { displayName: typed })
 * ```
 *
 * @since 0.16.0
 */
export const searchPrincipals = Effect.fn("CalDav.searchPrincipals")(function* (
  principal: string,
  { displayName, address }: { readonly displayName?: string; readonly address?: string },
): Effect.fn.Return<ReadonlyArray<Principal>, Objects.ReadFailure, WebDav.WebDav> {
  const match = [
    ...(displayName === undefined ? [] : [{ prop: DavXml.displayName, text: displayName }]),
    ...(address === undefined ? [] : [{ prop: DavXml.calendarUserAddresses, text: address }]),
  ];
  if (Arr.isReadonlyArrayEmpty(match)) {
    return [];
  }
  const dav = yield* WebDav.WebDav;
  const { responses } = yield* dav.report(
    principal,
    DavXml.principalPropertySearch({
      match,
      prop: [DavXml.displayName, DavXml.calendarUserAddresses],
    }),
  );
  return Arr.map(
    Arr.filter(responses, ({ status = 200 }) => status < 300),
    (resource) => ({
      url: resource.url,
      ...R.getSomes({ displayName: Objects.read(resource, DavXml.displayName) }),
      addresses: Option.getOrElse(Objects.read(resource, DavXml.calendarUserAddresses), () => []),
    }),
  );
});

// ---------------------------------------------------------------------------
// Reading objects
// ---------------------------------------------------------------------------

const reader: Objects.Reader<Model.VCalendar> = {
  property: DavXml.calendarData,
  parse: (_, text) => Parser.parseResult(text),
};

const toObjects = ({ objects, ...rest }: Objects.Found<Model.VCalendar>): CalendarObjects => ({
  objects: Arr.map(objects, ({ value, ...stored }) => ({ ...stored, calendar: value })),
  ...rest,
});

/** What to ask of each object. */
const objectProperties = [DavXml.getEtag, DavXml.scheduleTag, DavXml.calendarData];

/**
 * Read an object.
 *
 * @since 0.16.0
 */
export const getObject = Effect.fn("CalDav.getObject")(function* (
  url: string,
): Effect.fn.Return<StoredObject, WebDav.DavError | Parser.ParseError, WebDav.WebDav> {
  const dav = yield* WebDav.WebDav;
  const response = yield* dav.execute("GET", url);
  const calendar = yield* Parser.parse(yield* response.text);
  return { url, calendar, ...Objects.versionsOf(response) };
});

/**
 * Read several objects in one request. Give their URLs in full, as the other
 * operations return them. One that the server leaves out is in `failed`.
 *
 * @since 0.16.0
 */
export const getObjects = Effect.fn("CalDav.getObjects")(function* (
  calendar: string,
  urls: ReadonlyArray<string>,
): Effect.fn.Return<CalendarObjects, Objects.ReadFailure, WebDav.WebDav> {
  const found = yield* Objects.multiget(
    calendar,
    urls,
    (hrefs) => DavXml.calendarMultiget({ prop: objectProperties, hrefs }),
    reader,
  );
  return toObjects(found);
});

/** Asks for part of each object. */
const partialData = (kind: string, { start, end }: Span): Xml.XmlElement =>
  Xml.element(
    DavXml.calendarData.name,
    [],
    [Xml.element(DavXml.caldav(kind), [Xml.attr("start", start), Xml.attr("end", end)], [])],
  );

/**
 * What {@link queryObjects} looks for, and how much of each object it returns.
 *
 * @since 0.16.0
 */
export interface Query {
  /**
   * A condition on the component, such as
   * `{ name: "VEVENT", timeRange: { start, end } }`. Without one, every object
   * matches.
   */
  readonly filter?: DavXml.CompFilter;
  /**
   * Return each instance of a recurring event in this span as an event of its
   * own, in UTC and without its rule. The objects have no `etag`, because to
   * write one back would lose the recurrence.
   */
  readonly expand?: Span;
  /**
   * Return a recurring event with only the changed instances that affect this
   * span. The objects have no `etag`, because to write one back would lose the
   * others. Not together with `expand`.
   */
  readonly limitInstances?: Span;
  /** The zone for floating times, as `timezone` of a {@link CalendarCollection}. */
  readonly timezone?: string;
}

/**
 * Search a calendar on the server.
 *
 * @example
 * ```ts
 * import * as CalDav from "@thomasfosterau/effect-ical/CalDav"
 *
 * const january = { start: "20240101T000000Z", end: "20240201T000000Z" }
 *
 * const events = (calendar: CalDav.CalendarCollection) =>
 *   CalDav.queryObjects(calendar.url, { filter: { name: "VEVENT", timeRange: january } })
 * ```
 *
 * @since 0.16.0
 */
export const queryObjects = Effect.fn("CalDav.queryObjects")(function* (
  calendar: string,
  { filter, expand, limitInstances, timezone }: Query = {},
): Effect.fn.Return<CalendarObjects, Objects.ReadFailure, WebDav.WebDav> {
  const dav = yield* WebDav.WebDav;
  const partial = [
    ...(expand === undefined ? [] : [partialData("expand", expand)]),
    ...(limitInstances === undefined ? [] : [partialData("limit-recurrence-set", limitInstances)]),
  ];
  const { responses } = yield* dav.report(
    calendar,
    DavXml.calendarQuery({
      prop: Arr.isReadonlyArrayNonEmpty(partial) ? [Arr.headNonEmpty(partial)] : objectProperties,
      filter: { name: "VCALENDAR", compFilters: filter === undefined ? [] : [filter] },
      ...R.getSomes({ timezone: Option.fromUndefinedOr(timezone) }),
    }),
    { depth: 1 },
  );
  return toObjects(Objects.readObjects(responses, reader));
});

/**
 * When the user is busy, from the events in a calendar.
 *
 * @since 0.16.0
 */
export const freeBusy = Effect.fn("CalDav.freeBusy")(function* (
  calendar: string,
  span: Span,
): Effect.fn.Return<
  ReadonlyArray<Model.VFreeBusy>,
  WebDav.DavError | DavXml.DavXmlError | Parser.ParseError,
  WebDav.WebDav
> {
  const dav = yield* WebDav.WebDav;
  const body = yield* DavXml.freeBusyQuery(span);
  const response = yield* dav.execute("REPORT", calendar, { headers: { depth: "1" }, body });
  const { freebusys = [] } = yield* Parser.parse(yield* response.text);
  return freebusys;
});

// ---------------------------------------------------------------------------
// Writing objects
// ---------------------------------------------------------------------------

type Contents = Pick<Model.VCalendar, "events" | "todos" | "journals" | "freebusys" | "components">;

/** One component, and the type and `UID` that everything in its object has. */
interface Part {
  readonly name: string;
  readonly uid: Option.Option<string>;
  readonly contents: Contents;
}

const toPart = (
  { component, uid }: { readonly component: string; readonly uid?: string },
  contents: Contents,
): Part => ({
  name: component,
  uid: Option.filter(Option.fromUndefinedOr(uid), Str.isNonEmpty),
  contents,
});

const typedParts = ({
  events = [],
  todos = [],
  journals = [],
  freebusys = [],
}: Model.VCalendar): ReadonlyArray<Part> => [
  ...Arr.map(events, (event) => toPart(event, { events: [event] })),
  ...Arr.map(todos, (todo) => toPart(todo, { todos: [todo] })),
  ...Arr.map(journals, (journal) => toPart(journal, { journals: [journal] })),
  ...Arr.map(freebusys, (freebusy) => toPart(freebusy, { freebusys: [freebusy] })),
];

/** The components of a type that the model does not hold, such as `VAVAILABILITY`. */
const otherParts = ({ components = [] }: Model.VCalendar): ReadonlyArray<Part> =>
  Arr.map(components, (component) => ({
    name: component.component,
    uid: Option.filter(
      Option.map(
        Arr.findFirst(component.properties, ({ name }) => Str.toUpperCase(name) === "UID"),
        ({ value }) => value,
      ),
      Str.isNonEmpty,
    ),
    contents: { components: [component] },
  }));

/** The parts of each object: those with the same type and `UID`, or one without a `UID`. */
const objectsOf = (parts: ReadonlyArray<Part>): ReadonlyArray<Arr.NonEmptyReadonlyArray<Part>> =>
  Arr.map(
    R.values(
      Arr.groupBy(
        Arr.map(parts, (part, index) => ({ part, index })),
        ({ part: { name, uid }, index }) =>
          Option.match(uid, { onNone: () => `${index}:`, onSome: (value) => `${name}:${value}` }),
      ),
    ),
    Arr.map(({ part }) => part),
  );

/** Everything in a list of contents, without the kinds that none has. */
const joinContents = (all: ReadonlyArray<Contents>): Contents =>
  R.filter(
    {
      events: Arr.flatMap(all, ({ events = [] }) => events),
      todos: Arr.flatMap(all, ({ todos = [] }) => todos),
      journals: Arr.flatMap(all, ({ journals = [] }) => journals),
      freebusys: Arr.flatMap(all, ({ freebusys = [] }) => freebusys),
      components: Arr.flatMap(all, ({ components = [] }) => components),
    },
    (list: ReadonlyArray<unknown>) => Arr.isReadonlyArrayNonEmpty(list),
  );

/**
 * Split a calendar, such as an exported file, into the objects that a server
 * stores: one for each `UID`, with every instance of a recurring event
 * together. Each has all the time zones and the other properties of the
 * calendar, without its `METHOD`, which a stored object may not have.
 *
 * @example
 * ```ts
 * import type { Model } from "@thomasfosterau/effect-ical"
 * import * as CalDav from "@thomasfosterau/effect-ical/CalDav"
 * import * as Effect from "effect/Effect"
 *
 * const importAll = (calendar: string, file: Model.VCalendar) =>
 *   Effect.forEach(CalDav.splitByUid(file), (object) => CalDav.createObject(calendar, object), {
 *     concurrency: 4,
 *   })
 * ```
 *
 * @since 0.16.0
 */
export const splitByUid = (calendar: Model.VCalendar): ReadonlyArray<Model.VCalendar> => {
  const shared = Struct.omit(calendar, [
    "method",
    "events",
    "todos",
    "journals",
    "freebusys",
    "components",
  ]);
  return Arr.map(objectsOf([...typedParts(calendar), ...otherParts(calendar)]), (parts) => ({
    ...shared,
    ...joinContents(Arr.map(parts, ({ contents }) => contents)),
  }));
};

/** The `UID` of a calendar that can be stored as one object, or why it cannot. */
const objectUid = (calendar: Model.VCalendar): Result.Result<string, string> => {
  if (calendar.method !== undefined) {
    return Result.fail("A stored object cannot have a METHOD");
  }
  const typed = typedParts(calendar);
  const objects = objectsOf(Arr.isReadonlyArrayNonEmpty(typed) ? typed : otherParts(calendar));
  return Arr.matchLeft(objects, {
    onEmpty: () => Result.fail("The calendar has nothing to store"),
    onNonEmpty: ([{ uid }], others) =>
      Arr.isReadonlyArrayNonEmpty(others)
        ? Result.fail("The calendar has several objects: store each part of splitByUid")
        : Result.fromOption(uid, () => "The object needs a UID"),
  });
};

/** Fails for a calendar that cannot be stored as one object. */
const checkObject = (url: string, calendar: Model.VCalendar) =>
  Effect.fromResult(
    Result.mapError(objectUid(calendar), (message) => new CalDavError({ message, url })),
  );

const calendarType = "text/calendar; charset=utf-8";

const conflict = {
  name: /*#__PURE__*/ DavXml.caldav("no-uid-conflict"),
  toError: (fields: { readonly url: string; readonly existing?: string }) =>
    new CalendarUidConflict({
      message: "The calendar already has an object with this UID",
      ...fields,
    }),
};

const putObject = (
  url: string,
  calendar: Model.VCalendar,
  condition: { readonly ifMatch: string } | { readonly ifNoneMatch: "*" },
): Effect.Effect<Written, WriteFailure, WebDav.WebDav> =>
  Effect.flatMap(Encoder.encode(calendar), (text) =>
    Objects.putObject(url, text, { contentType: calendarType, ...condition }, conflict),
  );

/**
 * Add an object to a calendar, at a URL made from its `UID`. It never replaces
 * one: it fails with `DavPreconditionFailed` when there is an object at that
 * URL, and with {@link CalendarUidConflict} when one with that `UID` is at
 * another. A calendar with several objects goes through {@link splitByUid}
 * first.
 *
 * The result has no `etag` when the server may have changed the object it
 * stored; read it with {@link getObject} before you update it.
 *
 * @since 0.16.0
 */
export const createObject = Effect.fn("CalDav.createObject")(function* (
  calendar: string,
  object: Model.VCalendar,
): Effect.fn.Return<Written, WriteFailure, WebDav.WebDav> {
  const toError = (message: string) => new CalDavError({ message, url: calendar });
  const uid = yield* Effect.fromResult(Result.mapError(objectUid(object), toError));
  const url = yield* Effect.fromOption(Objects.memberUrl(calendar, uid, ".ics")).pipe(
    Effect.mapError(() => toError("No URL can be made from the UID")),
  );
  return yield* putObject(url, object, { ifNoneMatch: "*" });
});

/**
 * Replace an object, only if it still has the `etag` that you read. Otherwise
 * it fails with `DavPreconditionFailed`: read the object again and redo the
 * change. Change the `calendar` that you read rather than make a new one, so
 * that properties of other clients are kept.
 *
 * The result has no `etag` when the server may have changed the object it
 * stored, as iCloud does.
 *
 * @since 0.16.0
 */
export const updateObject = Effect.fn("CalDav.updateObject")(function* ({
  url,
  calendar,
  etag,
}: StoredObject & { readonly etag: string }): Effect.fn.Return<
  Written,
  WriteFailure,
  WebDav.WebDav
> {
  yield* checkObject(url, calendar);
  return yield* putObject(url, calendar, { ifMatch: etag });
});

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

/**
 * Replace the copy that an attendee has of an object, such as the `calendar`
 * of `Itip.reply`, only if the organizer has not changed it since you read it.
 * It succeeds where {@link updateObject} fails because someone else answered.
 *
 * Use it only when nothing but the user's own answer and alarms has changed.
 * On a server that does scheduling, this also sends the answer.
 *
 * It fails with `DavPreconditionFailed` when the organizer has changed the
 * object: read it again and redo the answer.
 *
 * @since 0.16.0
 */
export const updateParticipation = Effect.fn("CalDav.updateParticipation")(function* ({
  url,
  calendar,
  scheduleTag,
}: StoredObject & { readonly scheduleTag: string }): Effect.fn.Return<
  Written,
  WriteFailure,
  WebDav.WebDav
> {
  yield* checkObject(url, calendar);
  const dav = yield* WebDav.WebDav;
  const response = yield* dav.execute("PUT", url, {
    headers: { "if-schedule-tag-match": scheduleTag },
    contentType: calendarType,
    body: yield* Encoder.encode(calendar),
  });
  return { url, ...Objects.versionsOf(response) };
});

/**
 * What the server knows about when one person is busy.
 *
 * @since 0.16.0
 */
export interface Availability {
  /** Their address as the server writes it, such as `mailto:me@example.com`. */
  readonly attendee: string;
  /** A status of iTIP: `2.0;Success`, or why there is no answer. */
  readonly requestStatus: string;
  /** The answer, for `FreeBusy.read`. `None` when the server has none. */
  readonly freebusy: Option.Option<Model.VFreeBusy>;
}

/**
 * What {@link availability} asks. Addresses include their `mailto:`.
 *
 * @since 0.16.0
 */
export interface AvailabilityOptions {
  /** One of the user's own addresses. */
  readonly organizer: string;
  readonly attendees: ReadonlyArray<string>;
  readonly from: DateTime.DateTime;
  readonly to: DateTime.DateTime;
}

/** The first `VFREEBUSY` of an answer, or `None` also when it cannot be read. */
const readAnswer = (text: string): Option.Option<Model.VFreeBusy> =>
  Option.flatMap(Option.getSuccess(Parser.parseResult(text)), ({ freebusys = [] }) =>
    Arr.head(freebusys),
  );

/**
 * Ask the server when people are busy, for example to find a time for a
 * meeting. `outbox` is the user's scheduling outbox: `scheduleOutbox` of a
 * `DavDiscovery` account, which also has the user's `addresses`.
 *
 * There is an answer for each attendee, but for people on other servers it
 * usually has no `freebusy`: that does not mean that they are free.
 *
 * @example
 * ```ts
 * import * as CalDav from "@thomasfosterau/effect-ical/CalDav"
 * import * as DateTime from "effect/DateTime"
 *
 * const whenBusy = (outbox: string) =>
 *   CalDav.availability(outbox, {
 *     organizer: "mailto:me@example.com",
 *     attendees: ["mailto:ann@example.com", "mailto:bob@example.com"],
 *     from: DateTime.makeUnsafe("2024-01-15T00:00:00Z"),
 *     to: DateTime.makeUnsafe("2024-01-16T00:00:00Z"),
 *   })
 * ```
 *
 * @since 0.16.0
 */
export const availability = Effect.fn("CalDav.availability")(function* (
  outbox: string,
  { organizer, attendees, from, to }: AvailabilityOptions,
): Effect.fn.Return<
  ReadonlyArray<Availability>,
  WebDav.DavError | DavXml.DavXmlError | Encoder.EncodeError | ValueError,
  WebDav.WebDav
> {
  const dav = yield* WebDav.WebDav;
  const question = yield* FreeBusy.make([], {
    uid: `freebusy-${yield* Random.nextInt}`,
    from,
    to,
    organizer,
    attendee: [...attendees],
  });
  const body = yield* Encoder.encode({
    component: "VCALENDAR",
    version: "2.0",
    prodid: "-//thomasfosterau//effect-ical//EN",
    method: "REQUEST",
    freebusys: [question],
  });
  const response = yield* dav.execute("POST", outbox, { contentType: calendarType, body });
  const answers = yield* DavXml.parseScheduleResponse(yield* response.text);
  return Arr.map(answers, ({ recipient, requestStatus, calendarData = "" }) => ({
    attendee: recipient,
    requestStatus,
    freebusy: readAnswer(calendarData),
  }));
});

/**
 * Who sends the messages to someone: the server, the client itself, or nobody.
 *
 * @since 0.16.0
 */
export type ScheduleAgent = "SERVER" | "CLIENT" | "NONE";

/**
 * How messages to the organizer or an attendee are sent (RFC 6638 §7).
 *
 * @since 0.16.0
 */
export interface Delivery {
  /** Their address as the object has it. */
  readonly address: string;
  readonly agent: ScheduleAgent;
  /**
   * What became of the last message, as statuses of iTIP: `1.2` is delivered,
   * `3.7` an address that does not exist, `5.1` one that cannot be reached.
   * Empty when the server has not said.
   */
  readonly statuses: ReadonlyArray<string>;
}

type Component = Model.VEvent | Model.VTodo | Model.VJournal;

const toAgent = (agent: string): ScheduleAgent =>
  // RFC 6638 §7.1: one that is not known counts as NONE.
  Option.getOrElse(
    Arr.findFirst(["SERVER", "CLIENT"] as const, (known) => known === Str.toUpperCase(agent)),
    () => "NONE",
  );

/** The organizer, if there is one, and then the attendees. */
const people = (component: Component): ReadonlyArray<Scheduled.Attendee> => [
  ...Arr.map(Option.toArray(Option.fromUndefinedOr(component.organizer)), (address) => ({
    address,
    parameters: component.parameters?.["organizer"]?.[0] ?? [],
  })),
  ...Scheduled.attendeesOf(component),
];

const statusesOf = (person: Scheduled.Attendee): ReadonlyArray<string> =>
  Option.match(Scheduled.parameterOf(person, "SCHEDULE-STATUS"), {
    onNone: () => [],
    onSome: (list) => Arr.filter(Arr.map(Str.split(list, ","), Str.trim), Str.isNonEmpty),
  });

/**
 * How messages to the organizer and to each attendee of a component are sent,
 * and what became of the last one.
 *
 * @since 0.16.0
 */
export const deliveries = (component: Component): ReadonlyArray<Delivery> =>
  Arr.map(people(component), (person) => ({
    address: person.address,
    agent: Option.match(Scheduled.parameterOf(person, "SCHEDULE-AGENT"), {
      onNone: () => "SERVER",
      onSome: toAgent,
    }),
    statuses: statusesOf(person),
  }));

/**
 * Say who sends the messages about a component. On a server that does
 * scheduling, storing an event invites its attendees: with the agent `NONE`
 * nobody is told, such as for an imported event, and with `CLIENT` you send
 * the messages yourself, with `Itip`.
 *
 * `forceSend` has the server send a message again when you store the
 * component, although nothing in it has changed: `REQUEST` to an attendee, or
 * `REPLY` to the organizer.
 *
 * Without `to`, it is for the organizer and every attendee. A component that
 * does not have that address stays as it is.
 *
 * @since 0.16.0
 */
export const setDelivery = <A extends Component>(
  component: A,
  {
    to,
    agent,
    forceSend,
  }: {
    readonly to?: string;
    readonly agent?: ScheduleAgent;
    readonly forceSend?: "REQUEST" | "REPLY";
  },
): A => {
  const change = (person: Scheduled.Attendee): Scheduled.Attendee["parameters"] =>
    to !== undefined && !Scheduled.isSameAddress(person.address, to)
      ? person.parameters
      : Arr.reduce(
          [
            { name: "SCHEDULE-AGENT", value: agent },
            { name: "SCHEDULE-FORCE-SEND", value: forceSend },
          ],
          person,
          (changed, { name, value }) =>
            value === undefined
              ? changed
              : Scheduled.withParameter(changed, name, Option.some(value)),
        ).parameters;
  const [organizer, attendee] = [
    component.organizer === undefined ? [] : Arr.map(Arr.take(people(component), 1), change),
    Arr.map(Scheduled.attendeesOf(component), change),
  ];
  return {
    ...component,
    parameters: {
      ...component.parameters,
      ...(Arr.isArrayNonEmpty(organizer) && { organizer }),
      ...(Arr.isArrayNonEmpty(attendee) && { attendee }),
    },
  };
};
