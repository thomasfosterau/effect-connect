/**
 * A CalDAV (RFC 4791) and CardDAV (RFC 6352) server for one route of
 * `effect/http`: calendar and contact programs can sync with it. What it
 * serves is in a `DavStorage`, which you can keep in your own database.
 *
 * Your program signs the user in first and tells {@link respond} who it is; a
 * user sees only what is theirs. The server gives each user a home for
 * calendars and one for address books:
 *
 * ```
 * /dav/{user}/                      the user
 * /dav/{user}/calendars/work/       a calendar
 * /dav/{user}/addressbooks/friends/ an address book
 * ```
 *
 * It has no locks, scheduling, sharing, `COPY` or `MOVE`.
 *
 * This module needs `@thomasfosterau/effect-xml`, an optional peer dependency.
 * Import it from `@thomasfosterau/effect-ical/DavServer`; the package root
 * does not export it.
 *
 * @module
 * @since 0.16.0
 */

import type { QName } from "@thomasfosterau/effect-xml/Name";
import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as Array from "effect/Array";
import * as ByteSize from "effect/ByteSize";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Url from "effect/http/Url";
import * as HashMap from "effect/HashMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Random from "effect/Random";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Conformance from "./Conformance.ts";
import * as ServerXml from "./internal/davServerXml.ts";
import * as Search from "./internal/davSearch.ts";
import * as DavStorage from "./DavStorage.ts";
import * as DavXml from "./DavXml.ts";
import * as Encoder from "./Encoder.ts";
import * as FreeBusy from "./FreeBusy.ts";
import * as Parser from "./Parser.ts";
import * as TimeZone from "./TimeZone.ts";
import * as VCard from "./VCard.ts";

const { dav, caldav, carddav, calendarServer } = DavXml;
const { value } = ServerXml;

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

/**
 * The user who sent a request.
 *
 * @since 0.16.0
 */
export interface User {
  /**
   * Names the user in the storage and in URLs, so it must stay the same: a
   * number or a user name, not an address that may change.
   */
  readonly id: string;
  readonly displayName?: string;
  /**
   * The addresses that name the user in events, such as
   * `mailto:me@example.com`.
   */
  readonly addresses?: ReadonlyArray<string>;
}

/**
 * How to answer a request.
 *
 * @since 0.16.0
 */
export interface Options {
  /** The path of the route, as programs see it: `/dav`. */
  readonly path: string;
  /** Who sent the request. The server does not check it. */
  readonly user: User;
  /** The size of the largest body to accept, in octets: 10 MiB by default. */
  readonly maxSize?: number;
}

type Kind = DavStorage.CollectionId["kind"];

/** What a URL names. */
type Target =
  | { readonly _tag: "Root" }
  | { readonly _tag: "Principal" }
  | { readonly _tag: "Home"; readonly kind: Kind }
  | { readonly _tag: "Collection"; readonly id: DavStorage.CollectionId }
  | { readonly _tag: "Object"; readonly id: DavStorage.CollectionId; readonly name: string };

const Target = /*#__PURE__*/ Data.taggedEnum<Target>();

type At<Tag extends Target["_tag"]> = Extract<Target, { readonly _tag: Tag }>;

type Elements = ReadonlyArray<Xml.XmlElement>;

/** Ends a request with a status, and the conditions that it broke. */
class Refused extends Schema.TaggedError<Refused, { readonly brand: unique symbol }>()("Refused", {
  status: Schema.Int,
  conditions: Schema.Array(Xml.XmlElement),
  allow: Schema.optionalKey(Schema.String),
}) {}

const refuse = (status: number, ...conditions: ReadonlyArray<QName | Xml.XmlElement>) =>
  new Refused({
    status,
    conditions: Array.map(conditions, (condition) =>
      Predicate.isTagged(condition, "XmlElement") ? condition : value(condition, []),
    ),
  });

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

const segments = { calendar: "calendars", addressBook: "addressbooks" } as const;

const decode = (segment: string): Option.Option<string> =>
  Result.getSuccess(Result.try({ try: () => decodeURIComponent(segment), catch: () => segment }));

const kindOf = (segment: string): Option.Option<Kind> =>
  Array.findFirst(["calendar", "addressBook"] as const, (kind) => segments[kind] === segment);

/** The path of the route, with a `/` at the end. */
const baseOf = ({ path }: Pick<Options, "path">): string =>
  String.endsWith("/")(path) ? path : `${path}/`;

/** What a path names, if it can be something of this user. */
const targetOf = (pathname: string, options: Options): Option.Option<Target> => {
  const base = baseOf(options);
  const path = String.endsWith("/")(pathname) ? pathname : `${pathname}/`;
  if (!String.startsWith(base)(path)) {
    return Option.none();
  }
  const rest = path.slice(base.length, -1);
  return Option.flatMap(
    Option.all(Array.map(String.isEmpty(rest) ? [] : String.split(rest, "/"), decode)),
    ([owner, segment, name, object, ...more]): Option.Option<Target> => {
      if (owner === undefined) {
        return Option.some(Target.Root());
      }
      if (owner !== options.user.id || Array.isReadonlyArrayNonEmpty(more)) {
        return Option.none();
      }
      if (segment === undefined) {
        return Option.some(Target.Principal());
      }
      return Option.map(kindOf(segment), (kind): Target => {
        if (name === undefined) {
          return Target.Home({ kind });
        }
        const id = { owner, kind, name };
        return object === undefined
          ? Target.Collection({ id })
          : Target.Object({ id, name: object });
      });
    },
  );
};

const hrefOf = (target: Target, options: Options): string => {
  const principal = `${baseOf(options)}${encodeURIComponent(options.user.id)}/`;
  const collection = ({ kind, name }: DavStorage.CollectionId) =>
    `${principal}${segments[kind]}/${encodeURIComponent(name)}/`;
  return Target.$match(target, {
    Root: () => baseOf(options),
    Principal: () => principal,
    Home: ({ kind }) => `${principal}${segments[kind]}/`,
    Collection: ({ id }) => collection(id),
    Object: ({ id, name }) => `${collection(id)}${encodeURIComponent(name)}`,
  });
};

/** The path of a URL, which may be a path already. */
const pathnameOf = (url: string): string =>
  Result.match(Url.fromString(url, "http://localhost"), {
    onFailure: () => "",
    onSuccess: ({ pathname }) => pathname,
  });

/**
 * A name that a storage in files, or a client, could take for something else:
 * it has a separator of paths or a control character, or only dots.
 */
const unsafeName = /[\\/\p{Cc}]|^\.*$/u;

const checkName = (name: string) =>
  unsafeName.test(name) ? Effect.fail(refuse(403)) : Effect.void;

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

const hrefElement = (href: string) => value(dav("href"), href);

const reportSet = (reports: ReadonlyArray<QName>) =>
  value(
    dav("supported-report-set"),
    Array.map(reports, (report) =>
      value(dav("supported-report"), [value(dav("report"), [report])]),
    ),
  );

const privileges = (names: ReadonlyArray<string>) =>
  value(
    dav("current-user-privilege-set"),
    Array.map(names, (name) => value(dav("privilege"), [dav(name)])),
  );

const componentElement = (name: string) =>
  Xml.element(caldav("comp"), [Xml.attr("name", name)], []);

const dataType = (name: QName, contentType: string, version: string) =>
  Xml.element(name, [Xml.attr("content-type", contentType), Xml.attr("version", version)], []);

/** What is particular to calendars and to address books. */
const kinds = {
  calendar: {
    type: /*#__PURE__*/ caldav("calendar"),
    contentTypes: ["text/calendar"],
    data: /*#__PURE__*/ caldav("calendar-data"),
    reports: [
      /*#__PURE__*/ caldav("calendar-query"),
      /*#__PURE__*/ caldav("calendar-multiget"),
      /*#__PURE__*/ caldav("free-busy-query"),
    ],
    ns: caldav,
    supported: () => [
      value(caldav("supported-calendar-data"), [
        dataType(caldav("calendar-data"), "text/calendar", "2.0"),
      ]),
    ],
    uidConflict: /*#__PURE__*/ caldav("no-uid-conflict"),
    invalid: /*#__PURE__*/ caldav("valid-calendar-data"),
    unsupported: /*#__PURE__*/ caldav("supported-calendar-data"),
  },
  addressBook: {
    type: /*#__PURE__*/ carddav("addressbook"),
    contentTypes: ["text/vcard", "text/x-vcard", "text/directory"],
    data: /*#__PURE__*/ carddav("address-data"),
    reports: [
      /*#__PURE__*/ carddav("addressbook-query"),
      /*#__PURE__*/ carddav("addressbook-multiget"),
    ],
    ns: carddav,
    supported: () => [
      value(
        carddav("supported-address-data"),
        Array.map(["3.0", "4.0"], (version) =>
          dataType(carddav("address-data-type"), "text/vcard", version),
        ),
      ),
    ],
    uidConflict: /*#__PURE__*/ carddav("no-uid-conflict"),
    invalid: /*#__PURE__*/ carddav("valid-address-data"),
    unsupported: /*#__PURE__*/ carddav("supported-address-data"),
  },
};

/** What a calendar accepts when whoever made it did not say. */
const allComponents = ["VEVENT", "VTODO", "VJOURNAL", "VFREEBUSY"];

const componentSet = "supported-calendar-component-set";

const tokenPrefix = "urn:x-effect-ical:sync:";

const etagOf = (version: string): string => `"${version}"`;

const maxSizeOf = ({ maxSize = 10_485_760 }: Options): number => maxSize;

/** The properties that every resource of a user has. */
const sharedProperties = (options: Options): Elements => {
  const principal = hrefElement(hrefOf(Target.Principal(), options));
  return [value(dav("current-user-principal"), [principal]), value(dav("owner"), [principal])];
};

const principalProperties = (options: Options): Elements => {
  const { id, displayName = id, addresses = [] } = options.user;
  const home = (kind: Kind) => [hrefElement(hrefOf(Target.Home({ kind }), options))];
  return [
    value(dav("resourcetype"), [dav("collection"), dav("principal")]),
    value(dav("displayname"), displayName),
    value(dav("principal-URL"), [hrefElement(hrefOf(Target.Principal(), options))]),
    value(caldav("calendar-home-set"), home("calendar")),
    value(carddav("addressbook-home-set"), home("addressBook")),
    value(caldav("calendar-user-address-set"), Array.map(addresses, hrefElement)),
    privileges(["read"]),
    reportSet([]),
  ];
};

const objectProperties = (
  { version, size, modified }: DavStorage.ObjectInfo,
  kind: Kind,
  text: Option.Option<string>,
): Elements => [
  value(dav("resourcetype"), []),
  value(dav("getetag"), etagOf(version)),
  value(dav("getcontenttype"), `${kinds[kind].contentTypes[0]}; charset=utf-8`),
  value(dav("getcontentlength"), `${size}`),
  value(dav("getlastmodified"), Headers.formatHttpDate(modified)),
  privileges(["read", "write", "write-properties", "write-content"]),
  ...Option.toArray(Option.map(text, (data) => value(kinds[kind].data, data))),
];

/** What the server itself says about a collection. */
const liveProperties = (kind: Kind, revision: string, options: Options): Elements => [
  value(dav("resourcetype"), [dav("collection"), kinds[kind].type]),
  ...kinds[kind].supported(),
  value(kinds[kind].ns("max-resource-size"), `${maxSizeOf(options)}`),
  value(calendarServer("getctag"), etagOf(revision)),
  value(dav("sync-token"), `${tokenPrefix}${encodeURIComponent(revision)}`),
  privileges(["read", "write", "write-properties", "write-content", "bind", "unbind"]),
  value(
    kinds[kind].ns("supported-collation-set"),
    Array.map(["i;ascii-casemap", "i;octet", "i;unicode-casemap"], (collation) =>
      value(kinds[kind].ns("supported-collation"), collation),
    ),
  ),
  reportSet([...kinds[kind].reports, dav("sync-collection")]),
];

const collectionProperties = (
  kind: Kind,
  { properties, revision }: DavStorage.StoredCollection,
  options: Options,
): Effect.Effect<Elements, DavXml.DavXmlError> =>
  Effect.map(
    Effect.forEach(properties, ({ xml }) => ServerXml.parseProperty(xml), { concurrency: 1 }),
    (stored) => [
      ...liveProperties(kind, revision, options),
      ...(kind === "calendar" && !Array.some(stored, ServerXml.isNamed(caldav(componentSet)))
        ? [value(caldav(componentSet), Array.map(allComponents, componentElement))]
        : []),
      ...stored,
    ],
  );

const documented = ["displayname", "resourcetype", "creationdate"];

/** What `allprop` gives: what RFC 4918 defines, and what clients have set. */
const isCommon = ({ name }: Xml.XmlElement): boolean => {
  const isDav = Option.contains(name.namespace, "DAV:");
  return isDav
    ? Array.contains(documented, name.local) || String.startsWith("get")(name.local)
    : !isProtected(name);
};

/** The properties outside `DAV:` that a client cannot set. */
const protectedNames = {
  "http://calendarserver.org/ns/": ["getctag"],
  "urn:ietf:params:xml:ns:caldav": [
    "supported-calendar-component-set",
    "supported-calendar-data",
    "supported-collation-set",
    "max-resource-size",
    "calendar-home-set",
    "calendar-user-address-set",
    "calendar-data",
  ],
  "urn:ietf:params:xml:ns:carddav": [
    "supported-address-data",
    "supported-collation-set",
    "max-resource-size",
    "addressbook-home-set",
    "address-data",
  ],
};

const isProtected = ({ local, namespace }: QName): boolean =>
  Option.contains(namespace, "DAV:")
    ? local !== "displayname"
    : Option.exists(
        Option.flatMap(namespace, (uri) =>
          Record.get<string, ReadonlyArray<string>>(protectedNames, uri),
        ),
        Array.contains(local),
      );

/** Whether a time zone for a calendar is a calendar with one `VTIMEZONE`. */
const isValidProperty = (element: Xml.XmlElement): boolean =>
  !ServerXml.isNamed(caldav("calendar-timezone"))(element) ||
  Result.match(Parser.parseResult(element.textContent), {
    onFailure: () => false,
    onSuccess: ({ timezones = [] }) => timezones.length === 1,
  });

const toStored = (
  element: Xml.XmlElement,
): Effect.Effect<DavStorage.StoredProperty, DavXml.DavXmlError> =>
  Effect.map(ServerXml.writeProperty(element), (xml) => ({ name: element.name.clark, xml }));

// ---------------------------------------------------------------------------
// Conditions and content
// ---------------------------------------------------------------------------

/** The ETag of what is there now; `""` for a collection, which has none. */
type Current = Option.Option<string>;

const tagsIn = (header: string): ReadonlyArray<string> =>
  Array.map(String.split(header, ","), String.trim);

/** Whether a list of ETags in a header has the one of what is there. */
const matches =
  (current: Current) =>
  (header: string): boolean =>
    Array.some(tagsIn(header), (tag) =>
      tag === "*" ? Option.isSome(current) : Option.contains(current, tag),
    );

/** The same for `If-None-Match`, for which a weak ETag will do. */
const matchesWeakly = (current: Current) => (header: string) =>
  matches(current)(header.replaceAll("W/", ""));

/**
 * Checks `If-Match` and `If-None-Match`. An `If` header asks about locks,
 * which this server does not have, so what it asks for does not hold.
 */
const checkConditions = (
  headers: Headers.Headers,
  current: Current,
): Effect.Effect<void, Refused> =>
  Option.isSome(Headers.get(headers, "if")) ||
  Option.exists(Headers.get(headers, "if-match"), (tags) => !matches(current)(tags)) ||
  Option.exists(Headers.get(headers, "if-none-match"), matchesWeakly(current))
    ? Effect.fail(refuse(412))
    : Effect.void;

const readBody = (options: Options) =>
  Effect.flatMap(HttpServerRequest.HttpServerRequest, ({ text }) =>
    text.pipe(
      Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(maxSizeOf(options))),
      Effect.mapError(({ reason }) =>
        refuse(
          Predicate.isTagged(reason, "RequestParseError") && reason.reason === "BodyTooLarge"
            ? 413
            : 400,
        ),
      ),
    ),
  );

/** Reads an XML body, and refuses one that is not what it should be. */
const readXml = <A>(
  options: Options,
  parse: (xml: string) => Effect.Effect<A, DavXml.DavXmlError>,
) => Effect.flatMap(readBody(options), (xml) => Effect.mapError(parse(xml), () => refuse(400)));

/** What XML cannot hold, so that no report could give it back. */
const notInXml = /(?![\t\n\r\x7f-\x9f])\p{Cc}|[\ufffe\uffff]/u;

/** Says in the log why an object was refused, which the response cannot. */
const invalid = (condition: QName, reason: string) =>
  Effect.andThen(
    Effect.logDebug(`Refused an object: ${reason}`),
    Effect.fail(refuse(403, condition)),
  );

const reasonsIn = (issues: ReadonlyArray<Conformance.Issue>): ReadonlyArray<Conformance.Issue> =>
  Array.filter(issues, ({ severity }) => severity === "error");

const messageOf = (issues: ReadonlyArray<Conformance.Issue>): string =>
  Array.join(
    Array.map(issues, ({ message }) => message),
    "; ",
  );

/** Checks an object for a calendar, and gives its `UID`. */
const readCalendarObject = (text: string, accepts: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const calendar = yield* Effect.catchTag(
      Effect.fromResult(Parser.parseResult(text)),
      "ParseError",
      ({ message }) => invalid(caldav("valid-calendar-data"), message),
    );
    const problems = reasonsIn(Conformance.validate(calendar, { caldav: true }));
    if (Array.isReadonlyArrayNonEmpty(problems)) {
      const isAboutObject = Array.every(problems, ({ section }) =>
        String.startsWith("RFC 4791")(section),
      );
      return yield* invalid(
        caldav(isAboutObject ? "valid-calendar-object-resource" : "valid-calendar-data"),
        messageOf(problems),
      );
    }
    const { events = [], todos = [], journals = [], freebusys = [] } = calendar;
    const first = Array.head([...events, ...todos, ...journals, ...freebusys]);
    if (Option.isNone(first) || !Array.contains(accepts, first.value.component)) {
      return yield* invalid(
        caldav("supported-calendar-component"),
        `the calendar holds only ${Array.join(accepts, ", ")}`,
      );
    }

    const { uid } = first.value;
    return uid === undefined
      ? yield* invalid(caldav("valid-calendar-object-resource"), "it has no UID")
      : uid.value;
  });

/** Checks an object for an address book, and gives its `UID`. */
const readCard = (text: string) =>
  Effect.gen(function* () {
    const condition = carddav("valid-address-data");
    const cards = yield* Effect.catchTag(
      Effect.fromResult(VCard.parseResult(text)),
      "VCardParseError",
      ({ message }) => invalid(condition, message),
    );
    const [card] = cards;
    if (card === undefined || cards.length > 1) {
      return yield* invalid(condition, "it must hold one card");
    }
    const problems = reasonsIn(Conformance.validateCard(card));
    if (Array.isReadonlyArrayNonEmpty(problems)) {
      return yield* invalid(condition, messageOf(problems));
    }

    const uid = card.uid?.value ?? "";
    return String.isEmpty(uid) ? yield* invalid(condition, "it has no UID") : uid;
  });

const checkContentType = (headers: Headers.Headers, kind: Kind) => {
  const { contentTypes, unsupported } = kinds[kind];
  const [type, ...parameters] = Array.map(
    String.split(
      Option.getOrElse(Headers.get(headers, "content-type"), () => ""),
      ";",
    ),
    (part) => String.toLowerCase(String.trim(part)),
  );
  const isUtf8 = Array.every(
    parameters,
    (parameter) =>
      !String.startsWith("charset=")(parameter) ||
      /^charset="?(utf-?8|us-ascii)"?$/.test(parameter),
  );
  return isUtf8 && (String.isEmpty(type) || Array.contains(contentTypes, type))
    ? Effect.void
    : Effect.fail(refuse(415, unsupported));
};

// ---------------------------------------------------------------------------
// Methods
// ---------------------------------------------------------------------------

type Answer = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Refused | DavStorage.DavStorageError | DavXml.DavXmlError,
  DavStorage.DavStorage | HttpServerRequest.HttpServerRequest
>;

type Handler = (target: Target, options: Options) => Answer;

const headersOf = /*#__PURE__*/ Effect.map(
  HttpServerRequest.HttpServerRequest,
  ({ headers }) => headers,
);

const respondXml = (status: number, body: string) =>
  HttpServerResponse.text(body, { status, contentType: "application/xml; charset=utf-8" });

const multistatus = (content: DavXml.Multistatus) =>
  Effect.map(ServerXml.multistatus(content), (body) => respondXml(207, body));

/**
 * Reads, decides and writes, again from the start when something else has
 * written in between.
 */
const untilSettled = <A, S>(
  attempt: Effect.Effect<
    A,
    Refused | DavStorage.DavStorageError | DavStorage.DavStorageConflict,
    S
  >,
) =>
  attempt.pipe(
    Effect.retry({ while: Predicate.isTagged("DavStorageConflict"), times: 5 }),
    Effect.catchTag("DavStorageConflict", () => Effect.fail(refuse(503))),
  );

const storedCollection = (id: DavStorage.CollectionId) =>
  Effect.flatMap(DavStorage.DavStorage, (storage) => storage.collection(id));

const existing = (id: DavStorage.CollectionId) =>
  Effect.flatMap(
    storedCollection(id),
    Option.match({ onNone: () => Effect.fail(refuse(404)), onSome: Effect.succeed }),
  );

const storedObject = ({ id, name }: At<"Object">) =>
  Effect.flatMap(DavStorage.DavStorage, (storage) =>
    Effect.map(storage.read(id, [name]), Array.head),
  );

const allowed = {
  Root: "OPTIONS, PROPFIND",
  Principal: "OPTIONS, PROPFIND",
  Home: "OPTIONS, PROPFIND",
  Collection: "OPTIONS, PROPFIND, PROPPATCH, REPORT, MKCOL, MKCALENDAR, DELETE",
  Object: "OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND",
};

const notAllowed = ({ _tag }: Target) =>
  Effect.fail(new Refused({ status: 405, conditions: [], allow: allowed[_tag] }));

const capabilities: Handler = ({ _tag }) =>
  Effect.succeed(
    HttpServerResponse.empty({
      headers: {
        allow: allowed[_tag],
        dav: "1, 3, extended-mkcol, calendar-access, addressbook",
      },
    }),
  );

const get: Handler = (target) =>
  Target.$is("Object")(target)
    ? Effect.gen(function* () {
        const object = yield* storedObject(target);
        if (Option.isNone(object)) {
          return yield* refuse(404);
        }
        const { version, modified, text } = object.value;
        const headers = yield* headersOf;
        const etag = etagOf(version);
        const shared = {
          etag,
          "last-modified": Headers.formatHttpDate(modified),
          "cache-control": "private, no-cache",
          "x-content-type-options": "nosniff",
        };
        const hasIt = Option.exists(
          Headers.get(headers, "if-none-match"),
          matchesWeakly(Option.some(etag)),
        );
        yield* checkConditions(Headers.remove(headers, "if-none-match"), Option.some(etag));

        return hasIt
          ? HttpServerResponse.empty({ status: 304, headers: shared })
          : HttpServerResponse.text(text, {
              contentType: `${kinds[target.id.kind].contentTypes[0]}; charset=utf-8`,
              headers: shared,
            });
      })
    : notAllowed(target);

/** Refuses a `UID` that another object has, and says where that is. */
const uidConflict = (id: DavStorage.CollectionId, name: string, options: Options) =>
  refuse(
    409,
    value(kinds[id.kind].uidConflict, [hrefElement(hrefOf(Target.Object({ id, name }), options))]),
  );

const componentsOf = ({ properties }: DavStorage.StoredCollection) =>
  Effect.map(
    Effect.forEach(properties, ({ xml }) => ServerXml.parseProperty(xml), { concurrency: 1 }),
    (elements) =>
      Option.getOrElse(
        Option.flatMap(
          Array.findFirst(elements, ServerXml.isNamed(caldav(componentSet))),
          (element) => Result.getSuccess(DavXml.supportedComponents.decode(element)),
        ),
        () => allComponents,
      ),
  );

const put: Handler = (target, options) =>
  Target.$is("Object")(target)
    ? Effect.gen(function* () {
        const { id, name } = target;
        yield* checkName(name);
        const storage = yield* DavStorage.DavStorage;
        const headers = yield* headersOf;
        const collection = yield* storage.collection(id);
        if (Option.isNone(collection)) {
          return yield* refuse(409);
        }
        yield* checkContentType(headers, id.kind);
        const text = yield* readBody(options);
        if (notInXml.test(text)) {
          return yield* invalid(kinds[id.kind].invalid, "it has a control character");
        }
        const uid =
          id.kind === "calendar"
            ? yield* readCalendarObject(text, yield* componentsOf(collection.value))
            : yield* readCard(text);
        const object = { name, text, uid, size: HttpBody.text(text).body.length };
        return yield* untilSettled(
          Effect.gen(function* () {
            const current = yield* storedObject(target);
            const version = Option.map(current, (stored) => stored.version);
            yield* checkConditions(headers, Option.map(version, etagOf));
            if (Option.exists(current, (stored) => stored.uid !== uid)) {
              return yield* uidConflict(id, name, options);
            }
            const written = yield* storage
              .write(id, object, version)
              .pipe(
                Effect.catchTag("DavStorageUidConflict", (error) =>
                  Effect.fail(uidConflict(id, error.existing, options)),
                ),
              );

            return HttpServerResponse.empty({
              status: Option.isSome(current) ? 204 : 201,
              headers: { etag: etagOf(written) },
            });
          }),
        );
      })
    : notAllowed(target);

const deleteTarget: Handler = (target) =>
  Effect.gen(function* () {
    const storage = yield* DavStorage.DavStorage;
    const headers = yield* headersOf;
    if (Target.$is("Collection")(target)) {
      yield* existing(target.id);
      yield* checkConditions(headers, Option.some(""));
      yield* storage.deleteCollection(target.id);
    } else if (Target.$is("Object")(target)) {
      yield* untilSettled(
        Effect.gen(function* () {
          const current = yield* storedObject(target);
          if (Option.isNone(current)) {
            return yield* refuse(404);
          }
          const { version } = current.value;
          yield* checkConditions(headers, Option.some(etagOf(version)));
          return yield* storage.remove(target.id, target.name, version);
        }),
      );
    } else {
      return yield* notAllowed(target);
    }

    return HttpServerResponse.empty();
  });

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

/** The kind of collection that a `resourcetype` asks for. */
const kindIn = (properties: Elements): Option.Option<Kind> =>
  Option.flatMap(Array.findFirst(properties, ServerXml.isNamed(dav("resourcetype"))), (type) =>
    Array.findFirst(["calendar", "addressBook"] as const, (kind) =>
      Array.some(type.elements, ServerXml.isNamed(kinds[kind].type)),
    ),
  );

const make =
  (method: "MKCOL" | "MKCALENDAR"): Handler =>
  (target, options) =>
    Effect.gen(function* () {
      if (!Target.$is("Collection")(target)) {
        return yield* Target.$is("Object")(target) ? Effect.fail(refuse(403)) : notAllowed(target);
      }
      const { id } = target;
      yield* checkName(id.name);
      const alreadyThere =
        method === "MKCOL"
          ? notAllowed(target)
          : Effect.fail(refuse(403, dav("resource-must-be-null")));
      if (Option.isSome(yield* storedCollection(id))) {
        return yield* alreadyThere;
      }
      const root = method === "MKCOL" ? dav("mkcol") : caldav("mkcalendar");
      const properties = yield* readXml(options, (xml) => ServerXml.parseMake(xml, root));
      const kind = method === "MKCOL" ? kindIn(properties) : Option.some<Kind>("calendar");
      if (!Option.contains(kind, id.kind)) {
        return yield* refuse(
          403,
          method === "MKCOL"
            ? dav("valid-resourcetype")
            : caldav("calendar-collection-location-ok"),
        );
      }
      const own = Array.filter(
        properties,
        (property) => !ServerXml.isNamed(dav("resourcetype"))(property),
      );
      const isRefused = (property: Xml.XmlElement): boolean =>
        isProtected(property.name) &&
        !(id.kind === "calendar" && ServerXml.isNamed(caldav(componentSet))(property));
      if (Array.some(own, isRefused)) {
        return yield* refuse(403, dav("cannot-modify-protected-property"));
      }
      if (!Array.every(own, isValidProperty)) {
        return yield* refuse(403, caldav("valid-calendar-data"));
      }
      const stored = yield* Effect.forEach(own, toStored, { concurrency: 1 });
      const storage = yield* DavStorage.DavStorage;
      yield* Effect.catchTag(
        storage.makeCollection(id, stored),
        "DavStorageConflict",
        () => alreadyThere,
      );

      return HttpServerResponse.empty({ status: 201 });
    });

const nameOf = (update: ServerXml.Update): QName =>
  Result.match(update, { onFailure: (name) => name, onSuccess: ({ name }) => name });

const isRefusedUpdate = (update: ServerXml.Update): boolean =>
  isProtected(nameOf(update)) ||
  Result.match(update, {
    onFailure: () => false,
    onSuccess: (element) => !isValidProperty(element),
  });

const proppatch: Handler = (target, options) =>
  Effect.gen(function* () {
    if (!Target.$is("Collection")(target)) {
      return yield* notAllowed(target);
    }
    yield* existing(target.id);
    yield* checkConditions(yield* headersOf, Option.some(""));
    const updates = yield* readXml(options, ServerXml.parsePropertyUpdate);
    const [refusedNames, allowedNames] = Array.partition(updates, (update) => {
      const empty = value(nameOf(update), []);
      return isRefusedUpdate(update) ? Result.succeed(empty) : Result.fail(empty);
    });
    const href = hrefOf(target, options);
    if (Array.isReadonlyArrayNonEmpty(refusedNames)) {
      return yield* multistatus({
        responses: [
          {
            href,
            propstats: [
              { props: refusedNames, status: 403 },
              ...(Array.isReadonlyArrayNonEmpty(allowedNames)
                ? [{ props: allowedNames, status: 424 }]
                : []),
            ],
          },
        ],
      });
    }
    // The last instruction for a property is the one that counts.
    const last = Array.dedupeWith(
      Array.reverse(updates),
      (self, that) => nameOf(self).clark === nameOf(that).clark,
    );
    const [set, remove] = Array.partition(last, (update) => update);
    const storage = yield* DavStorage.DavStorage;
    yield* Effect.catchTag(
      storage.updateProperties(target.id, {
        set: yield* Effect.forEach(set, toStored, { concurrency: 1 }),
        remove: Array.map(remove, ({ clark }) => clark),
      }),
      "DavStorageConflict",
      () => Effect.fail(refuse(404)),
    );
    return yield* multistatus({
      responses: [{ href, propstats: [{ props: allowedNames, status: 200 }] }],
    });
  });

// ---------------------------------------------------------------------------
// Reading properties
// ---------------------------------------------------------------------------

/** A resource, and all of its properties. */
interface Described {
  readonly target: Target;
  readonly properties: Elements;
}

const describeCollection = (
  owner: string,
  kind: Kind,
  collection: DavStorage.StoredCollection,
  options: Options,
) =>
  Effect.map(collectionProperties(kind, collection, options), (properties): Described => ({
    target: Target.Collection({ id: { owner, kind, name: collection.name } }),
    properties,
  }));

const describeObject =
  (id: DavStorage.CollectionId) =>
  (info: DavStorage.ObjectInfo, text: Option.Option<string> = Option.none()): Described => ({
    target: Target.Object({ id, name: info.name }),
    properties: objectProperties(info, id.kind, text),
  });

const principalOf = (options: Options): Described => ({
  target: Target.Principal(),
  properties: principalProperties(options),
});

const homeOf = (kind: Kind): Described => ({
  target: Target.Home({ kind }),
  properties: [
    value(dav("resourcetype"), [dav("collection")]),
    privileges(["read", "bind", "unbind"]),
    reportSet([]),
  ],
});

const none: Effect.Effect<ReadonlyArray<never>> = /*#__PURE__*/ Effect.succeed([]);

/** A resource, and with `deep` the ones in it. */
const describe = (target: Target, deep: boolean, options: Options) =>
  Effect.flatMap(DavStorage.DavStorage, (storage) => {
    return Target.$match(target, {
      Root: () =>
        Effect.succeed([
          {
            target,
            properties: [value(dav("resourcetype"), [dav("collection")]), privileges(["read"])],
          },
          ...(deep ? [principalOf(options)] : []),
        ]),
      Principal: () =>
        Effect.succeed([
          principalOf(options),
          ...(deep ? [homeOf("calendar"), homeOf("addressBook")] : []),
        ]),
      Home: ({ kind }) =>
        Effect.gen(function* () {
          const owner = options.user.id;
          const collections = yield* Effect.forEach(
            yield* deep ? storage.collections(owner, kind) : none,
            (collection) => describeCollection(owner, kind, collection, options),
            { concurrency: 1 },
          );

          return [homeOf(kind), ...collections];
        }),
      Collection: ({ id }) =>
        Effect.gen(function* () {
          const collection = yield* existing(id);
          const objects = yield* deep ? storage.list(id) : none;

          return [
            yield* describeCollection(id.owner, id.kind, collection, options),
            ...Array.map(objects, (info) => describeObject(id)(info)),
          ];
        }),
      Object: (object) =>
        Effect.flatMap(
          storedObject(object),
          Option.match({
            onNone: () => Effect.fail(refuse(404)),
            onSome: (info) => Effect.succeed([describeObject(object.id)(info)]),
          }),
        ),
    } satisfies {
      readonly [Tag in Target["_tag"]]: (
        at: At<Tag>,
      ) => Effect.Effect<
        ReadonlyArray<Described>,
        Refused | DavStorage.DavStorageError | DavXml.DavXmlError,
        DavStorage.DavStorage
      >;
    });
  });

const toResponse =
  (wanted: ServerXml.Wanted, options: Options) =>
  ({ target, properties }: Described): DavXml.Response => ({
    href: hrefOf(target, options),
    propstats: ServerXml.propstatsFor(
      wanted,
      [...properties, ...sharedProperties(options)],
      isCommon,
    ),
  });

const propfind: Handler = (target, options) =>
  Effect.gen(function* () {
    const depth = Option.getOrElse(Headers.get(yield* headersOf, "depth"), () => "infinity");
    if (!Array.contains(["0", "1"], depth)) {
      return yield* refuse(403, dav("propfind-finite-depth"));
    }
    const wanted = yield* readXml(options, ServerXml.parsePropfind);
    const described = yield* describe(target, depth === "1", options);
    return yield* multistatus({ responses: Array.map(described, toResponse(wanted, options)) });
  });

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

type ReportOf<K extends ServerXml.Report["kind"]> = Extract<ServerXml.Report, { readonly kind: K }>;

const missing = (href: string): DavXml.Response => ({ href, propstats: [], status: 404 });

const readObjects = (id: DavStorage.CollectionId, names: ReadonlyArray<string>) =>
  Effect.map(
    Effect.flatMap(DavStorage.DavStorage, (storage) => storage.read(id, Array.dedupe(names))),
    (objects) =>
      HashMap.fromIterable(Array.map(objects, (object) => [object.name, object] as const)),
  );

const utc = /*#__PURE__*/ TimeZone.fromZone(/*#__PURE__*/ DateTime.zoneMakeOffset(0));

/** The zone of times without one: what the request says, or the calendar, or UTC. */
const zoneFor = (id: DavStorage.CollectionId, asked: Option.Option<string> = Option.none()) =>
  Effect.gen(function* () {
    const { properties } = yield* existing(id);
    const own = Array.findFirst(
      properties,
      ({ name }) => name === DavXml.calendarTimezone.name.clark,
    );
    const elements = yield* Effect.forEach(
      Option.toArray(own),
      ({ xml }) => ServerXml.parseProperty(xml),
      { concurrency: 1 },
    );

    const texts = [
      ...Option.toArray(asked),
      ...Array.map(elements, ({ textContent }) => textContent),
    ];
    return Option.getOrElse(Array.head(Array.getSomes(Array.map(texts, Search.zoneIn))), () => utc);
  });

/** Gives up on an object whose dates make no sense, and says so in the log. */
const orElseWhole =
  <A>(whole: A) =>
  <E extends { readonly message: string }, S>(self: Effect.Effect<A, E, S>) =>
    self.pipe(
      Effect.catch((error) =>
        Effect.as(Effect.logDebug(`Cannot work out an object: ${error.message}`), whole),
      ),
    );

/** Refuses the request if there is nothing, because there was too much. */
const unlessTooMany = <A, S>(self: Effect.Effect<Option.Option<A>, never, S>) =>
  Effect.flatMap(self, (made) =>
    Effect.mapError(Effect.fromOption(made), () =>
      refuse(403, dav("number-of-matches-within-limits")),
    ),
  );

const parseStored = (text: string, local: TimeZone.TimeZone) =>
  Effect.fromResult(Search.parseObject(text, local));

/** Makes what the request wants of each object: all of it, or a part. */
const partsFor = (
  wanted: ServerXml.Wanted,
  local: TimeZone.TimeZone,
): Effect.Effect<(text: string) => Effect.Effect<string, Refused>, Refused> =>
  Option.match(ServerXml.partIn(wanted), {
    onNone: () => Effect.succeed(Effect.succeed),
    onSome: ({ kind, timeRange }) =>
      Option.match(Search.spanOf(timeRange, false), {
        onNone: () => Effect.fail(refuse(403, caldav("valid-filter"))),
        onSome: (span) =>
          Effect.succeed((text: string) =>
            Effect.gen(function* () {
              const object = yield* parseStored(text, local);
              if (kind === "limit-recurrence-set") {
                return Option.some(
                  yield* Encoder.encode(yield* Search.limitInstances(object, span)),
                );
              }

              return (yield* Search.hasTooMany(object, span))
                ? Option.none()
                : Option.some(yield* Encoder.encode(yield* Search.expand(object, span)));
            }).pipe(orElseWhole(Option.some(text)), unlessTooMany),
          ),
      }),
  });

/** How many objects to have in memory at a time. */
const batchSize = 100;

/** Reads all the objects in a collection, and keeps what `transform` makes of them. */
const collectObjects = <A, E>(
  id: DavStorage.CollectionId,
  transform: (object: DavStorage.StoredObject) => Effect.Effect<Option.Option<A>, E>,
) =>
  Effect.gen(function* () {
    const storage = yield* DavStorage.DavStorage;
    const names = Array.map(yield* storage.list(id), ({ name }) => name);
    const found = yield* Effect.forEach(
      Array.chunksOf(names, batchSize),
      (batch) =>
        Effect.flatMap(storage.read(id, batch), (objects) =>
          Effect.map(Effect.forEach(objects, transform, { concurrency: 1 }), Array.getSomes),
        ),
      { concurrency: 1 },
    );

    return Array.flatten(found);
  });

const calendarQuery = (
  id: DavStorage.CollectionId,
  { wanted, filter, timezone }: ReportOf<"calendarQuery">,
  options: Options,
) =>
  Effect.gen(function* () {
    const local = yield* zoneFor(id, timezone);
    const isMatch = yield* Effect.mapError(
      Effect.fromResult(
        Result.flatMap(
          Result.fromOption(filter, () => "valid-filter" as const),
          Search.calendarFilter,
        ),
      ),
      (condition) => refuse(403, caldav(condition)),
    );
    const partOf = yield* partsFor(wanted, local);
    const responses = yield* collectObjects(id, (stored) =>
      Effect.gen(function* () {
        // One that cannot be worked out is given, so that the program can see it.
        const isWanted = yield* parseStored(stored.text, local).pipe(
          Effect.flatMap(isMatch),
          orElseWhole(true),
        );

        return isWanted
          ? Option.some(
              toResponse(
                wanted,
                options,
              )(describeObject(id)(stored, Option.some(yield* partOf(stored.text)))),
            )
          : Option.none();
      }),
    );
    return yield* multistatus({ responses });
  });

/** Says that there is more than the response has. */
const cutShort = (id: DavStorage.CollectionId, options: Options): DavXml.Response => ({
  href: hrefOf(Target.Collection({ id }), options),
  propstats: [],
  status: 507,
  error: [value(dav("number-of-matches-within-limits"), [])],
});

const cardQuery = (
  id: DavStorage.CollectionId,
  { wanted, filters, test, limit }: ReportOf<"cardQuery">,
  options: Options,
) =>
  Effect.gen(function* () {
    const isMatch = yield* Effect.mapError(
      Effect.fromResult(
        Result.flatMap(
          Result.fromOption(filters, () => "valid-filter" as const),
          (all) => Search.cardFilter(all, test),
        ),
      ),
      (condition) =>
        refuse(403, carddav(condition === "valid-filter" ? "supported-filter" : condition)),
    );
    const all = yield* collectObjects(id, (stored) =>
      Effect.succeed(
        isMatch(stored.text)
          ? Option.some(
              toResponse(wanted, options)(describeObject(id)(stored, Option.some(stored.text))),
            )
          : Option.none(),
      ),
    );
    const responses = Array.take(
      all,
      Option.getOrElse(limit, () => all.length),
    );
    return yield* multistatus({
      responses: responses.length < all.length ? [...responses, cutShort(id, options)] : responses,
    });
  });

const freeBusy = (id: DavStorage.CollectionId, { timeRange }: ReportOf<"freeBusy">) =>
  Effect.gen(function* () {
    const span = yield* Effect.mapError(Effect.fromOption(Search.spanOf(timeRange, false)), () =>
      refuse(403, caldav("valid-filter")),
    );
    const local = yield* zoneFor(id);
    const busy = yield* collectObjects(id, ({ text }) =>
      Effect.gen(function* () {
        const object = yield* parseStored(text, local);
        if (yield* Search.hasTooMany(object, span)) {
          return Option.none();
        }
        const periods = yield* FreeBusy.fromCalendar(object.calendar, {
          ...span,
          local,
          unknownAsFloating: true,
        });

        return Option.some(periods);
      }).pipe(
        orElseWhole(Option.some<ReadonlyArray<FreeBusy.Period>>([])),
        unlessTooMany,
        Effect.asSome,
      ),
    );
    const body = yield* FreeBusy.make(Array.flatten(busy), {
      uid: `freebusy-${yield* Random.nextInt}`,
      ...span,
    }).pipe(
      Effect.flatMap((component) =>
        Encoder.encode({
          component: "VCALENDAR",
          version: "2.0",
          prodid: { value: "-//thomasfosterau//effect-ical//EN" },
          freebusys: [component],
        }),
      ),
      // The times are from the request, which has been checked.
      Effect.orDie,
    );

    return HttpServerResponse.text(body, { contentType: "text/calendar; charset=utf-8" });
  });

const multiget = (
  id: DavStorage.CollectionId,
  { hrefs, wanted }: ReportOf<"multiget">,
  options: Options,
) =>
  Effect.gen(function* () {
    // Only objects in this collection: the others are not found.
    const asked = Array.map(hrefs, (href) => ({
      href,
      name: Option.flatMap(targetOf(pathnameOf(href), options), (target) =>
        Target.$is("Object")(target) && target.id.name === id.name && target.id.kind === id.kind
          ? Option.some(target.name)
          : Option.none(),
      ),
    }));
    const objects = yield* readObjects(id, Array.getSomes(Array.map(asked, ({ name }) => name)));
    const partOf = yield* partsFor(wanted, yield* zoneFor(id));
    const responses = yield* Effect.forEach(
      asked,
      ({ href, name }) =>
        Option.match(
          Option.flatMap(name, (each) => HashMap.get(objects, each)),
          {
            onNone: () => Effect.succeed(missing(href)),
            onSome: (object) =>
              Effect.map(partOf(object.text), (text) =>
                toResponse(wanted, options)(describeObject(id)(object, Option.some(text))),
              ),
          },
        ),
      { concurrency: 1 },
    );
    return yield* multistatus({ responses });
  });

const wantsData = (wanted: ServerXml.Wanted, kind: Kind): boolean =>
  wanted.kind === "prop" && Array.some(wanted.prop, ServerXml.isNamed(kinds[kind].data));

const revisionIn = (token: string): Option.Option<string> =>
  String.startsWith(tokenPrefix)(token) ? decode(token.slice(tokenPrefix.length)) : Option.none();

const invalidToken = () => Effect.fail(refuse(403, dav("valid-sync-token")));

const sync = (
  id: DavStorage.CollectionId,
  { wanted, token, limit }: ReportOf<"sync">,
  options: Options,
) =>
  Effect.gen(function* () {
    const since = String.isEmpty(token)
      ? Option.none()
      : Option.some(
          yield* Option.match(revisionIn(token), {
            onNone: invalidToken,
            onSome: Effect.succeed,
          }),
        );
    const storage = yield* DavStorage.DavStorage;
    const changes = yield* storage.changes(id, since, Option.getOrUndefined(limit));
    if (Option.isNone(changes)) {
      return yield* invalidToken();
    }
    const { changed, deleted, revision, isTruncated } = changes.value;
    const objects = wantsData(wanted, id.kind)
      ? yield* readObjects(
          id,
          Array.map(changed, ({ name }) => name),
        )
      : HashMap.empty<string, DavStorage.StoredObject>();
    const described = Array.map(changed, (info) =>
      Option.match(HashMap.get(objects, info.name), {
        onNone: () => describeObject(id)(info),
        onSome: (object) => describeObject(id)(object, Option.some(object.text)),
      }),
    );
    return yield* multistatus({
      responses: [
        ...Array.map(described, toResponse(wanted, options)),
        ...Array.map(deleted, (name) => missing(hrefOf(Target.Object({ id, name }), options))),
        ...(isTruncated ? [cutShort(id, options)] : []),
      ],
      syncToken: `${tokenPrefix}${encodeURIComponent(revision)}`,
    });
  });

const report: Handler = (target, options) =>
  Effect.gen(function* () {
    if (!Target.$is("Collection")(target)) {
      return yield* notAllowed(target);
    }
    const { id } = target;
    yield* existing(id);
    const asked = yield* readXml(options, ServerXml.parseReport);
    const unsupported: Answer = Effect.fail(refuse(403, dav("supported-report")));
    return yield* Option.match(asked, {
      onNone: () => unsupported,
      onSome: (each): Answer => {
        if (each.kind === "sync") {
          return sync(id, each, options);
        }
        if (each.kind === "multiget") {
          return each.of === id.kind ? multiget(id, each, options) : unsupported;
        }
        if (each.kind === "cardQuery") {
          return id.kind === "addressBook" ? cardQuery(id, each, options) : unsupported;
        }
        if (id.kind !== "calendar") {
          return unsupported;
        }
        return each.kind === "calendarQuery"
          ? calendarQuery(id, each, options)
          : freeBusy(id, each);
      },
    });
  });

// ---------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------

const methods = {
  OPTIONS: capabilities,
  GET: get,
  HEAD: get,
  PUT: put,
  DELETE: deleteTarget,
  PROPFIND: propfind,
  PROPPATCH: proppatch,
  REPORT: report,
  MKCOL: /*#__PURE__*/ make("MKCOL"),
  MKCALENDAR: /*#__PURE__*/ make("MKCALENDAR"),
};

const answer = Effect.fn(function* (method: string, url: string, config: Options) {
  const target = yield* Effect.mapError(Effect.fromOption(targetOf(pathnameOf(url), config)), () =>
    refuse(404),
  );
  const handler = Option.getOrElse(Record.get<string, Handler>(methods, method), () => notAllowed);
  return yield* handler(target, config);
});

const respondRefused = ({ status, conditions, allow }: Refused) => {
  const headers = allow === undefined ? {} : { allow };
  return Array.isReadonlyArrayNonEmpty(conditions)
    ? Effect.map(ServerXml.errorBody(conditions), (body) =>
        HttpServerResponse.setHeaders(respondXml(status, body), headers),
      )
    : Effect.succeed(HttpServerResponse.empty({ status, headers }));
};

/**
 * Answer a request of a calendar or contact program. Sign the user in before:
 * a program that gets `401` with a `WWW-Authenticate` header asks its user for
 * a password.
 *
 * Objects are checked when they are written: text that is not a calendar or a
 * card, or breaks a rule of {@link Conformance.validate}, is refused. Why is in
 * the log, at the level `Debug`.
 *
 * It fails only when the storage does.
 *
 * @example
 * ```ts
 * import * as DavServer from "@thomasfosterau/effect-ical/DavServer"
 * import * as DavStorage from "@thomasfosterau/effect-ical/DavStorage"
 * import * as Effect from "effect/Effect"
 * import * as HttpRouter from "effect/http/HttpRouter"
 * import * as HttpServerResponse from "effect/http/HttpServerResponse"
 * import type { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as Layer from "effect/Layer"
 *
 * // Check who asks here: look at the request's `Authorization` header.
 * const signIn: Effect.Effect<DavServer.User, "wrong", HttpServerRequest> = Effect.fail("wrong")
 *
 * const signInFirst = HttpServerResponse.empty({
 *   status: 401,
 *   headers: { "www-authenticate": 'Basic realm="Calendars", charset="UTF-8"' },
 * })
 *
 * const routes = Layer.mergeAll(
 *   HttpRouter.add(
 *     "*",
 *     "/dav/*",
 *     Effect.matchEffect(signIn, {
 *       onFailure: () => Effect.succeed(signInFirst),
 *       onSuccess: (user) => DavServer.respond({ path: "/dav", user }),
 *     }),
 *   ),
 *   DavServer.wellKnown("/dav"),
 * ).pipe(HttpRouter.provideRequest(DavStorage.layerMemory))
 * ```
 *
 * @since 0.16.0
 */
export const respond: (
  options: Options,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  DavStorage.DavStorageError,
  DavStorage.DavStorage | HttpServerRequest.HttpServerRequest
> = /*#__PURE__*/ Effect.fn("DavServer.respond")(function* (config: Options) {
  const { method, originalUrl } = yield* HttpServerRequest.HttpServerRequest;
  return yield* answer(method, originalUrl, config).pipe(
    Effect.catchTag("Refused", respondRefused),
    Effect.catchTag("DavXmlError", ({ message }) =>
      Effect.fail(
        new DavStorage.DavStorageError({ message: `The storage holds a bad property: ${message}` }),
      ),
    ),
  );
});

/**
 * Two routes that lead a program to the server when its user gives only a
 * domain: `/.well-known/caldav` and `/.well-known/carddav` (RFC 6764).
 *
 * @since 0.16.0
 */
export const wellKnown = (path: string): Layer.Layer<never, never, HttpRouter.HttpRouter> => {
  const toServer = HttpServerResponse.redirect(baseOf({ path }), { status: 307 });
  return Layer.mergeAll(
    HttpRouter.add("*", "/.well-known/caldav", toServer),
    HttpRouter.add("*", "/.well-known/carddav", toServer),
  );
};
