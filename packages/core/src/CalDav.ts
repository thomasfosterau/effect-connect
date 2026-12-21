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
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import * as Name from "@thomasfosterau/effect-xml/Name";
import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as ICalendar from "./ICalendar.ts";
import * as WebDav from "./WebDav.ts";
import { WebDavError, type Client, type WriteOptions } from "./WebDavClient.ts";

/**
 * The CalDAV namespace URI.
 *
 * @since 0.14.0
 */
export const namespace = "urn:ietf:params:xml:ns:caldav";

const CALENDAR_SERVER = "http://calendarserver.org/ns/";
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
  ctag: WebDav.propertyName("getctag", CALENDAR_SERVER),
  color: WebDav.propertyName("calendar-color", APPLE_ICAL),
} as const;

const prefixes: ReadonlyArray<readonly [string, string]> = [
  [WebDav.namespace, "D"],
  [namespace, "C"],
  [CALENDAR_SERVER, "CS"],
  [APPLE_ICAL, "I"],
];

const element = (
  name: WebDav.PropertyName,
  children: ReadonlyArray<Xml.XmlNode> = [],
  attributes: ReadonlyArray<Xml.XmlAttribute> = [],
): Xml.XmlElement =>
  Xml.element(
    new Name.QName({
      prefix: Option.map(
        Arr.findFirst(prefixes, ([uri]) => uri === name.namespace),
        ([, prefix]) => prefix,
      ),
      local: name.name,
      namespace: Option.some(name.namespace),
    }),
    attributes,
    children,
  );

const c = (
  local: string,
  children: ReadonlyArray<Xml.XmlNode> = [],
  attributes: ReadonlyArray<Xml.XmlAttribute> = [],
) => element(WebDav.propertyName(local, namespace), children, attributes);

const d = (local: string, children: ReadonlyArray<Xml.XmlNode> = []) =>
  element(WebDav.propertyName(local), children);

const document = (root: Xml.XmlElement): string =>
  `<?xml version="1.0" encoding="utf-8"?>${Xml.serialize(
    Xml.element(
      root.name,
      [
        ...Arr.map(prefixes, ([uri, prefix]) => Xml.attr(`xmlns:${prefix}`, uri)),
        ...root.attributes,
      ],
      root.children,
    ),
  )}`;

const prop = (names: ReadonlyArray<WebDav.PropertyName>) =>
  d(
    "prop",
    Arr.map(names, (name) => element(name)),
  );

const protocol = (label: string, message: string) =>
  new WebDavError({ reason: "Protocol", message: `${label}: ${message}`, status: Option.none() });

const multistatus = (label: string, body: string) =>
  Effect.mapError(WebDav.parseMultistatus(body), (error) => protocol(label, error.message));

const isMember = (response: WebDav.DavResponse) => Option.isNone(response.status);

const text = (response: WebDav.DavResponse, name: WebDav.PropertyName): Option.Option<string> =>
  Option.filter(
    Option.map(WebDav.property(response, name), (el) => Str.trim(el.textContent)),
    Str.isNonEmpty,
  );

const hrefsIn = (client: Client, response: WebDav.DavResponse, name: WebDav.PropertyName) =>
  Arr.getSomes(
    Arr.map(
      Option.match(WebDav.property(response, name), {
        onNone: Arr.empty<Xml.XmlElement>,
        onSome: (el) => el.childElements(Option.some(WebDav.namespace), "href"),
      }),
      (href) => client.resolve(Str.trim(href.textContent)),
    ),
  );

const pathOf = (client: Client, label: string, response: WebDav.DavResponse) =>
  Effect.fromOption(client.resolve(response.href), () =>
    protocol(label, "an href is outside the base URL"),
  );

const propfindOne = (client: Client, path: string, names: ReadonlyArray<WebDav.PropertyName>) =>
  Effect.flatMap(client.propfind(path, names, "0"), (status) =>
    Effect.fromOption(Arr.findFirst(status.responses, isMember), () =>
      protocol(`WebDAV PROPFIND ${path}`, "the answer is empty"),
    ),
  );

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
  Effect.gen(function* () {
    const label = `CalDAV discovery ${path}`;
    const start = yield* propfindOne(client, path, [WebDav.properties.currentUserPrincipal]);
    const principal = yield* Effect.fromOption(
      Arr.head(hrefsIn(client, start, WebDav.properties.currentUserPrincipal)),
      () => protocol(label, "no current-user-principal on the base URL"),
    );
    const found = yield* propfindOne(client, principal, [properties.calendarHomeSet]);
    const homes = hrefsIn(client, found, properties.calendarHomeSet);
    return Arr.isReadonlyArrayNonEmpty(homes)
      ? { principal, homes }
      : yield* protocol(label, "the principal has no calendar-home-set");
  });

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
  WebDav.properties.resourceType,
  WebDav.properties.displayName,
  WebDav.properties.syncToken,
  properties.calendarDescription,
  properties.supportedComponents,
  properties.color,
  properties.ctag,
];

const isCalendar = (response: WebDav.DavResponse) =>
  Option.isSome(
    Option.flatMap(WebDav.property(response, WebDav.properties.resourceType), (el) =>
      el.child(Option.some(namespace), "calendar"),
    ),
  );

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
  Effect.flatMap(client.propfind(home, calendarProperties, "1"), (status) =>
    Effect.forEach(
      Arr.filter(status.responses, (r) => isMember(r) && isCalendar(r)),
      (response) =>
        Effect.map(pathOf(client, `WebDAV PROPFIND ${home}`, response), (path) => ({
          path,
          displayName: text(response, WebDav.properties.displayName),
          description: text(response, properties.calendarDescription),
          color: text(response, properties.color),
          components: Arr.getSomes(
            Arr.map(
              Option.match(WebDav.property(response, properties.supportedComponents), {
                onNone: Arr.empty<Xml.XmlElement>,
                onSome: (el) => el.childElements(Option.some(namespace), "comp"),
              }),
              (comp) => Option.map(comp.attribute("name"), Str.toUpperCase),
            ),
          ),
          syncToken: text(response, WebDav.properties.syncToken),
          ctag: text(response, properties.ctag),
        })),
      { concurrency: 1 },
    ),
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

const parsed = (data: string) => Effect.result(ICalendar.parse(data));

const objectsOf = (client: Client, label: string, body: string) =>
  Effect.flatMap(multistatus(label, body), (status) =>
    Effect.forEach(
      Arr.filter(
        status.responses,
        (r) => isMember(r) && Option.isSome(text(r, properties.calendarData)),
      ),
      (response) =>
        Effect.gen(function* () {
          const path = yield* pathOf(client, label, response);
          const data = Option.getOrElse(
            Option.map(WebDav.property(response, properties.calendarData), (el) => el.textContent),
            () => "",
          );
          return {
            path,
            etag: text(response, WebDav.properties.etag),
            data,
            calendar: yield* parsed(data),
          };
        }),
      { concurrency: 1 },
    ),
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
  const expand = options.expand === true ? Arr.fromOption(range) : [];
  return document(
    c("calendar-query", [
      d("prop", [
        element(WebDav.properties.etag),
        c(
          "calendar-data",
          Arr.map(expand, (r) => c("expand", [], rangeAttributes(r))),
        ),
      ]),
      c("filter", [
        c(
          "comp-filter",
          [
            c(
              "comp-filter",
              Arr.map(Arr.fromOption(range), (r) => c("time-range", [], rangeAttributes(r))),
              [Xml.attr("name", Str.toUpperCase(options.component ?? "VEVENT"))],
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
    const hrefs = yield* Effect.forEach(
      paths,
      (path) => Effect.map(client.url(path), (url) => new URL(url).pathname),
      { concurrency: 1 },
    );
    const body = yield* client.report(
      calendar,
      document(
        c("calendar-multiget", [
          prop([WebDav.properties.etag, properties.calendarData]),
          ...Arr.map(hrefs, (href) => d("href", [Xml.text(href)])),
        ]),
      ),
      "1",
    );
    return yield* objectsOf(client, `CalDAV calendar-multiget ${calendar}`, body);
  });

const decoder = new TextDecoder();

/**
 * One calendar object.
 *
 * @since 0.14.0
 */
export const getObject = (
  client: Client,
  path: string,
): Effect.Effect<CalendarObject, WebDavError> =>
  Effect.flatMap(client.get(path), (file) => {
    const data = decoder.decode(file.body);
    return Effect.map(parsed(data), (calendar) => ({ path, etag: file.etag, data, calendar }));
  });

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

/**
 * The body that makes a calendar: an extended `MKCOL` setting its resource
 * type to a calendar, or a `MKCALENDAR` body (none when there is nothing to
 * set).
 *
 * @since 0.14.0
 */
export const makeCalendarBody = (calendar: NewCalendar): Option.Option<string> => {
  const props = [
    ...Arr.map(Arr.fromNullishOr(calendar.displayName), (name) =>
      d("displayname", [Xml.text(name)]),
    ),
    ...Arr.map(Arr.fromNullishOr(calendar.description), (description) =>
      c("calendar-description", [Xml.text(description)]),
    ),
    ...Arr.map(Arr.fromNullishOr(calendar.components), (components) =>
      c(
        "supported-calendar-component-set",
        Arr.map(components, (name) => c("comp", [], [Xml.attr("name", Str.toUpperCase(name))])),
      ),
    ),
  ];
  const set = (inner: ReadonlyArray<Xml.XmlElement>) => [d("set", [d("prop", inner)])];
  if (calendar.method === "MKCALENDAR")
    return Arr.isReadonlyArrayNonEmpty(props)
      ? Option.some(document(c("mkcalendar", set(props))))
      : Option.none();
  return Option.some(
    document(d("mkcol", set([d("resourcetype", [d("collection"), c("calendar")]), ...props]))),
  );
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
      document(c("free-busy-query", [c("time-range", [], rangeAttributes(range))])),
      "1",
    ),
    (body) =>
      Effect.mapError(ICalendar.parse(body), (error) =>
        protocol(`CalDAV free-busy-query ${calendar}`, error.message),
      ),
  );
