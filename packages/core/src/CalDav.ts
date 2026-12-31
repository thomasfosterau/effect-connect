/**
 * CalDAV (RFC 4791) over a {@link WebDavClient.Client}: finding a user's
 * calendars (RFC 5397 principal, then `calendar-home-set`), listing them,
 * `calendar-query` and `calendar-multiget` reports, `MKCALENDAR`, free-busy,
 * and reading and writing calendar objects as {@link ICalendar} components.
 * Needs the optional peer `@thomasfosterau/effect-xml`.
 *
 * @module CalDav
 * @since 0.14.0
 */
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as String from "effect/String";
import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as ICalendar from "./ICalendar.ts";
import * as Dav from "./internal/davReports.ts";
import * as WebDav from "./WebDav.ts";
import type { Client, WebDavError, WriteOptions } from "./WebDavClient.ts";

/**
 * The CalDAV namespace URI.
 *
 * @since 0.14.0
 */
export const namespace = "urn:ietf:params:xml:ns:caldav";

const APPLE_ICAL = "http://apple.com/ns/ical/";

/**
 * The CalDAV properties this module reads, plus the two common extensions
 * (`getctag`, `calendar-color`).
 *
 * @since 0.14.0
 */
export const properties = {
  calendarHomeSet: WebDav.propertyName("calendar-home-set", namespace),
  calendarDescription: WebDav.propertyName("calendar-description", namespace),
  supportedComponents: WebDav.propertyName("supported-calendar-component-set", namespace),
  calendarData: WebDav.propertyName("calendar-data", namespace),
  ctag: Dav.ctag,
  color: WebDav.propertyName("calendar-color", APPLE_ICAL),
} as const;

const xml = Dav.xmlFor(namespace, [
  [WebDav.namespace, "D"],
  [namespace, "C"],
  [Dav.ctag.namespace, "CS"],
  [APPLE_ICAL, "I"],
]);
const { element, own, dav, document, prop } = xml;

/**
 * Where a user's calendars are: their principal's path, and the collections
 * that hold their calendars (`calendar-home-set`), as paths relative to the
 * client's base URL.
 *
 * @since 0.14.0
 */
export interface Discovery {
  readonly principal: string;
  readonly homes: ReadonlyArray<string>;
}

/**
 * Finds the signed-in user's principal and calendar homes, starting from
 * `path` (the base URL's root by default). Give the client a base URL whose
 * path holds every href the server answers with, such as the server's
 * origin (`https://caldav.fastmail.com`): a principal outside it fails with
 * `Protocol`. The client refuses redirects, so `/.well-known/caldav` is not
 * followed.
 *
 * @since 0.14.0
 */
export const discover = (client: Client, path = "/"): Effect.Effect<Discovery, WebDavError> =>
  Dav.discoverHomes(client, path, properties.calendarHomeSet, `CalDAV discovery ${path}`);

/**
 * A calendar collection: its path, what it says about itself, the
 * components it holds (`VEVENT`, `VTODO`, …; empty when the server does not
 * say), and the tokens that change with its contents.
 *
 * @since 0.14.0
 */
export interface Calendar {
  readonly path: string;
  readonly displayName: Option.Option<string>;
  readonly description: Option.Option<string>;
  readonly color: Option.Option<string>;
  readonly components: ReadonlyArray<string>;
  readonly syncToken: Option.Option<string>;
  readonly ctag: Option.Option<string>;
}

const calendarProperties = [
  WebDav.properties.displayName,
  WebDav.properties.syncToken,
  properties.calendarDescription,
  properties.supportedComponents,
  properties.color,
  properties.ctag,
];

/**
 * The calendars in a calendar home (`Depth: 1`), leaving out its other
 * members (an inbox, an outbox, plain collections).
 *
 * @since 0.14.0
 */
export const calendars = (
  client: Client,
  home: string,
): Effect.Effect<ReadonlyArray<Calendar>, WebDavError> =>
  Dav.collections(
    client,
    home,
    calendarProperties,
    WebDav.propertyName("calendar", namespace),
    (response, path) => ({
      path,
      displayName: Dav.text(response, WebDav.properties.displayName),
      description: Dav.text(response, properties.calendarDescription),
      color: Dav.text(response, properties.color),
      components: Array.getSomes(
        Array.map(
          Option.match(WebDav.property(response, properties.supportedComponents), {
            onNone: Array.empty<Xml.XmlElement>,
            onSome: (el) => el.childElements(Option.some(namespace), "comp"),
          }),
          (comp) => Option.map(comp.attribute("name"), String.toUpperCase),
        ),
      ),
      syncToken: Dav.text(response, WebDav.properties.syncToken),
      ctag: Dav.text(response, properties.ctag),
    }),
  );

/**
 * A calendar object resource: its path, entity tag, the text the server
 * sent, and that text parsed. One object that is not iCalendar fails only
 * its own `calendar`, so a listing still reads the rest.
 *
 * @since 0.14.0
 */
export interface CalendarObject {
  readonly path: string;
  readonly etag: Option.Option<string>;
  readonly data: string;
  readonly calendar: Result.Result<ICalendar.Component, ICalendar.ICalendarError>;
}

const toObject = ({
  path,
  etag,
  data,
  parsed,
}: Dav.DavObject<ICalendar.Component, ICalendar.ICalendarError>): CalendarObject => ({
  path,
  etag,
  data,
  calendar: parsed,
});

const objectsOf = (client: Client, label: string, body: string) =>
  Effect.map(
    Dav.objectsOf(client, label, body, properties.calendarData, ICalendar.parse),
    Array.map(toObject),
  );

const utc = (instant: DateTime.Utc) => ICalendar.timeProperty("X", { _tag: "Utc", instant }).value;

/**
 * A span of time, `start` inclusive and `end` exclusive.
 *
 * @since 0.14.0
 */
export interface TimeRange {
  readonly start: DateTime.Utc;
  readonly end: DateTime.Utc;
}

const rangeAttributes = (range: TimeRange) => [
  Xml.attr("start", utc(range.start)),
  Xml.attr("end", utc(range.end)),
];

/**
 * What {@link query} asks for: objects holding a `component` (`VEVENT` by
 * default) that overlaps `timeRange` when one is given. With `expand`, the
 * server answers each recurring event as its instances in the range, as UTC
 * `VEVENT`s with a `RECURRENCE-ID`, so the client never expands an `RRULE`.
 *
 * @since 0.14.0
 */
export interface QueryOptions {
  readonly component?: string;
  readonly timeRange?: TimeRange;
  readonly expand?: boolean;
}

/**
 * A `calendar-query` report body.
 *
 * @since 0.14.0
 */
export const queryBody = (options: QueryOptions = {}): string => {
  const range = Option.fromNullishOr(options.timeRange);
  const expand = options.expand === true ? Array.fromOption(range) : [];
  return document(
    own("calendar-query", [
      dav("prop", [
        element(WebDav.properties.etag),
        own(
          "calendar-data",
          Array.map(expand, (timeRange) => own("expand", [], rangeAttributes(timeRange))),
        ),
      ]),
      own("filter", [
        own(
          "comp-filter",
          [
            own(
              "comp-filter",
              Array.map(Array.fromOption(range), (timeRange) =>
                own("time-range", [], rangeAttributes(timeRange)),
              ),
              [Xml.attr("name", String.toUpperCase(options.component ?? "VEVENT"))],
            ),
          ],
          [Xml.attr("name", "VCALENDAR")],
        ),
      ]),
    ]),
  );
};

/**
 * The objects of a calendar that match `options` (a `calendar-query`
 * report, `Depth: 1`).
 *
 * @since 0.14.0
 */
export const query = (
  client: Client,
  calendar: string,
  options: QueryOptions = {},
): Effect.Effect<ReadonlyArray<CalendarObject>, WebDavError> =>
  Effect.flatMap(client.report(calendar, queryBody(options), "1"), (body) =>
    objectsOf(client, `CalDAV calendar-query ${calendar}`, body),
  );

/**
 * Several objects of a calendar by path, in one `calendar-multiget` report;
 * a path the server does not have is left out.
 *
 * @since 0.14.0
 */
export const multiget = (
  client: Client,
  calendar: string,
  paths: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<CalendarObject>, WebDavError> =>
  Effect.gen(function* () {
    const hrefs = yield* Dav.hrefsFor(client, paths);
    const body = yield* client.report(
      calendar,
      document(
        own("calendar-multiget", [
          prop([WebDav.properties.etag, properties.calendarData]),
          ...Array.map(hrefs, (href) => dav("href", [Xml.text(href)])),
        ]),
      ),
      "1",
    );
    return yield* objectsOf(client, `CalDAV calendar-multiget ${calendar}`, body);
  });

/**
 * One calendar object.
 *
 * @since 0.14.0
 */
export const getObject = (
  client: Client,
  path: string,
): Effect.Effect<CalendarObject, WebDavError> =>
  Effect.map(Dav.getObject(client, path, ICalendar.parse), toObject);

/**
 * Writes a calendar object (`text/calendar`), answering its new entity tag
 * when the server gives one. Guard an update with `ifMatch` and a creation
 * with `createOnly`.
 *
 * @since 0.14.0
 */
export const putObject = (
  client: Client,
  path: string,
  calendar: ICalendar.Component,
  options: WriteOptions = {},
): Effect.Effect<Option.Option<string>, WebDavError> =>
  client.put(path, ICalendar.print(calendar), {
    ...options,
    contentType: "text/calendar; charset=utf-8",
  });

/**
 * What a new calendar says about itself, which components it holds, and how
 * it is made: an extended `MKCOL` (RFC 5689) by default, or `MKCALENDAR` for a
 * server without extended `MKCOL`. Workers' `fetch` refuses the `MKCALENDAR`
 * method, so there only `MKCOL` works.
 *
 * @since 0.14.0
 */
export interface NewCalendar {
  readonly displayName?: string;
  readonly description?: string;
  readonly components?: ReadonlyArray<string>;
  readonly method?: "MKCOL" | "MKCALENDAR";
}

const set = (inner: ReadonlyArray<Xml.XmlElement>) => [dav("set", [dav("prop", inner)])];

/**
 * The body that makes a calendar: an extended `MKCOL` setting its resource
 * type to a calendar, or a `MKCALENDAR` body (none when there is nothing to
 * set).
 *
 * @since 0.14.0
 */
export const makeCalendarBody = (calendar: NewCalendar): Option.Option<string> => {
  const props = [
    ...Array.map(Array.fromNullishOr(calendar.displayName), (name) =>
      dav("displayname", [Xml.text(name)]),
    ),
    ...Array.map(Array.fromNullishOr(calendar.description), (description) =>
      own("calendar-description", [Xml.text(description)]),
    ),
    ...Array.map(Array.fromNullishOr(calendar.components), (components) =>
      own(
        "supported-calendar-component-set",
        Array.map(components, (name) =>
          own("comp", [], [Xml.attr("name", String.toUpperCase(name))]),
        ),
      ),
    ),
  ];
  if (calendar.method === "MKCALENDAR")
    return Array.isReadonlyArrayNonEmpty(props)
      ? Option.some(document(own("mkcalendar", set(props))))
      : Option.none();
  return Option.some(xml.mkcol("calendar", props));
};

/**
 * Creates a calendar at `path`; its parent must exist.
 *
 * @since 0.14.0
 */
export const makeCalendar = (
  client: Client,
  path: string,
  calendar: NewCalendar = {},
): Effect.Effect<void, WebDavError> => {
  const method = calendar.method ?? "MKCOL";
  return client.mkcol(
    path,
    Option.match(makeCalendarBody(calendar), {
      onNone: () => ({ method }),
      onSome: (body) => ({ method, body }),
    }),
  );
};

/**
 * When a calendar is busy in `range` (a `free-busy-query` report): the
 * server's `VCALENDAR` holding one `VFREEBUSY`.
 *
 * @since 0.14.0
 */
export const freeBusy = (
  client: Client,
  calendar: string,
  range: TimeRange,
): Effect.Effect<ICalendar.Component, WebDavError> =>
  Effect.flatMap(
    client.report(
      calendar,
      document(own("free-busy-query", [own("time-range", [], rangeAttributes(range))])),
      "1",
    ),
    (body) =>
      Effect.mapError(ICalendar.parse(body), (error) =>
        Dav.protocol(`CalDAV free-busy-query ${calendar}`, error.message),
      ),
  );
