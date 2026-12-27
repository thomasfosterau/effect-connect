/**
 * The XML bodies of WebDAV (RFC 4918) and of its CalDAV (RFC 4791), CardDAV
 * (RFC 6352) and collection-sync (RFC 6578) extensions: readers for the
 * responses, writers for the requests, and decoders for common properties.
 * It does no I/O.
 *
 * Names are compared by namespace and local name, never by prefix. A
 * property's value is kept as the XML element it was read from, so one this
 * module does not know is not lost.
 *
 * This module needs `@thomasfosterau/effect-xml`, an optional peer dependency.
 * Import it from `@thomasfosterau/effect-ical/DavXml`; the package root does
 * not export it.
 *
 * @module
 */

import * as Ascii from "@thomasfosterau/effect-parse/Ascii";
import * as Compiler from "@thomasfosterau/effect-parse/Compiler";
import * as Parser from "@thomasfosterau/effect-parse/Parser";
import * as Token from "@thomasfosterau/effect-parse/Token";
import type { QName } from "@thomasfosterau/effect-xml/Name";
import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

/**
 * A body could not be read or written: it is not well-formed XML, lacks an
 * element its format requires, holds a value of the wrong type, or would hold
 * a character that XML does not allow. `message` says which.
 *
 * @category errors
 */
export class DavXmlError extends Schema.TaggedError<
  DavXmlError,
  { readonly brand: unique symbol }
>()("DavXmlError", {
  message: Schema.String,
}) {}

const failure = ({ message }: { readonly message: string }): DavXmlError =>
  new DavXmlError({ message });

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

const uris = {
  D: "DAV:",
  C: "urn:ietf:params:xml:ns:caldav",
  CR: "urn:ietf:params:xml:ns:carddav",
  CS: "http://calendarserver.org/ns/",
  A: "http://apple.com/ns/ical/",
};

/**
 * Names in the `DAV:` namespace: `dav("getetag")`.
 *
 * @category names
 */
export const dav: Xml.Ns.Namespace = /*#__PURE__*/ Xml.Ns.make(uris.D);

/**
 * Names in the CalDAV namespace, `urn:ietf:params:xml:ns:caldav`.
 *
 * @category names
 */
export const caldav: Xml.Ns.Namespace = /*#__PURE__*/ Xml.Ns.make(uris.C);

/**
 * Names in the CardDAV namespace, `urn:ietf:params:xml:ns:carddav`.
 *
 * @category names
 */
export const carddav: Xml.Ns.Namespace = /*#__PURE__*/ Xml.Ns.make(uris.CR);

/**
 * Names in the CalendarServer namespace, `http://calendarserver.org/ns/`.
 *
 * @category names
 */
export const calendarServer: Xml.Ns.Namespace = /*#__PURE__*/ Xml.Ns.make(uris.CS);

/**
 * Names in the namespace of Apple's calendar, `http://apple.com/ns/ical/`.
 *
 * @category names
 */
export const appleIcal: Xml.Ns.Namespace = /*#__PURE__*/ Xml.Ns.make(uris.A);

const isNamed =
  (name: Xml.NameLike) =>
  (other: Xml.NameLike): boolean =>
    name.local === other.local &&
    Option.getOrElse(name.namespace, () => "") === Option.getOrElse(other.namespace, () => "");

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

/**
 * Some properties of a resource, and the HTTP status that applies to them.
 *
 * @category models
 */
export interface Propstat {
  /** The properties, each as its element: `<D:getetag>"1"</D:getetag>`. */
  readonly props: ReadonlyArray<Xml.XmlElement>;
  /** The status code: 200, 404, … */
  readonly status: number;
  /** The preconditions that failed, if the server names any. */
  readonly error?: ReadonlyArray<Xml.XmlElement>;
  readonly responseDescription?: string;
}

/**
 * What a multistatus says about one resource: a status for each group of
 * properties, or one `status` for the resource (a member that a
 * `sync-collection` reports as deleted has 404).
 *
 * @category models
 */
export interface Response {
  /** As the server wrote it: a path or an absolute URL, percent-encoded or not. */
  readonly href: string;
  readonly propstats: ReadonlyArray<Propstat>;
  readonly status?: number;
  /** The preconditions that failed, if the server names any. */
  readonly error?: ReadonlyArray<Xml.XmlElement>;
  readonly responseDescription?: string;
}

/**
 * The body of a `207 Multi-Status` response (RFC 4918 §13).
 *
 * @category models
 */
export interface Multistatus {
  readonly responses: ReadonlyArray<Response>;
  /** The token for the next `sync-collection` (RFC 6578 §6.4). */
  readonly syncToken?: string;
  readonly responseDescription?: string;
}

const textOf = (element: Xml.XmlElement): string => element.textContent.trim();

const childText = (element: Xml.XmlElement, name: QName): Option.Option<string> =>
  Option.map(element.child(name), textOf);

/** The root element of a document, which must have this name. */
const parseRoot = (xml: string, name: QName): Effect.Effect<Xml.XmlElement, DavXmlError> =>
  Xml.parse(xml).pipe(
    Effect.mapError(failure),
    Effect.flatMap(({ root }) =>
      isNamed(name)(root.name)
        ? Effect.succeed(root)
        : Effect.fail(
            failure({ message: `Expected a ${name.clark} document, got ${root.name.clark}` }),
          ),
    ),
  );

/** The code of an HTTP status line: `HTTP/1.1 200 OK`. */
const statusLine = /*#__PURE__*/ Compiler.jit(
  /*#__PURE__*/ Parser.map(
    /*#__PURE__*/ Parser.seq(
      /*#__PURE__*/ Ascii.caseless("HTTP/"),
      /*#__PURE__*/ Token.takeWhile("0123456789.", { min: 1 }),
      /*#__PURE__*/ Token.takeWhile(" ", { min: 1 }),
      /*#__PURE__*/ Token.takeWhile(Ascii.isDigit, { min: 3, max: 3 }),
      /*#__PURE__*/ Parser.alt(/*#__PURE__*/ Token.literal(" "), Parser.eof),
      Token.rest,
    ),
    ([, , , code]) => Number(code),
  ),
);

const statusCode = (line: string): Result.Result<number, DavXmlError> =>
  Result.mapError(Parser.parse(statusLine, line), () =>
    failure({ message: `Not an HTTP status line: "${line}"` }),
  );

const statusOf = (element: Xml.XmlElement): Option.Option<Result.Result<number, DavXmlError>> =>
  Option.map(childText(element, dav("status")), statusCode);

/** The `error` and `responsedescription` a `response` or a `propstat` may have. */
const details = (element: Xml.XmlElement) => ({
  ...R.getSomes({ error: Option.map(element.child(dav("error")), ({ elements }) => elements) }),
  ...R.getSomes({ responseDescription: childText(element, dav("responsedescription")) }),
});

const toPropstat = (element: Xml.XmlElement): Result.Result<Propstat, DavXmlError> =>
  Result.map(
    Option.getOrElse(statusOf(element), () =>
      Result.fail(failure({ message: "A propstat has no status" })),
    ),
    (status) => ({
      props: Arr.flatMap(element.childElements(dav("prop")), ({ elements }) => elements),
      status,
      ...details(element),
    }),
  );

/** One {@link Response} for each `href`: several may share a status. */
const toResponses = (
  element: Xml.XmlElement,
): Result.Result<ReadonlyArray<Response>, DavXmlError> => {
  const hrefs = Arr.map(element.childElements(dav("href")), textOf);
  return Arr.isReadonlyArrayNonEmpty(hrefs)
    ? Result.map(
        Result.all({
          propstats: Result.all(Arr.map(element.childElements(dav("propstat")), toPropstat)),
          status: Result.transposeOption(statusOf(element)),
        }),
        ({ propstats, status }) =>
          Arr.map(hrefs, (href) => ({
            href,
            propstats,
            ...R.getSomes({ status }),
            ...details(element),
          })),
      )
    : Result.fail(failure({ message: "A response has no href" }));
};

/**
 * Read a `DAV:multistatus` body.
 *
 * Fails when the text is not well-formed XML, when its root is another
 * element, when a `response` lacks an `href` or a `propstat` a `status`, or
 * when a status is not an HTTP status line. Elements it does not know are
 * ignored, as RFC 4918 §17 asks.
 *
 * @example
 * ```ts
 * import * as DavXml from "@thomasfosterau/effect-ical/DavXml"
 * import * as Effect from "effect/Effect"
 *
 * const etags = (body: string) =>
 *   DavXml.parseMultistatus(body).pipe(
 *     Effect.flatMap(({ responses }) =>
 *       Effect.forEach(responses, (response) =>
 *         Effect.fromResult(DavXml.readProperty(response, DavXml.getEtag)),
 *       ),
 *     ),
 *   )
 * ```
 *
 * @category reading
 */
export const parseMultistatus = (xml: string): Effect.Effect<Multistatus, DavXmlError> =>
  Effect.flatMap(parseRoot(xml, dav("multistatus")), (root) =>
    Effect.fromResult(
      Result.map(
        Result.all(Arr.map(root.childElements(dav("response")), toResponses)),
        (responses) => ({
          responses: Arr.flatten(responses),
          ...R.getSomes({
            syncToken: childText(root, dav("sync-token")),
            responseDescription: childText(root, dav("responsedescription")),
          }),
        }),
      ),
    ),
  );

/**
 * Read a `DAV:error` body (RFC 4918 §14.5): the preconditions and
 * postconditions the request broke, such as `DAV:valid-sync-token` or
 * `CALDAV:no-uid-conflict`, as elements.
 *
 * @category reading
 */
export const parseError = (
  xml: string,
): Effect.Effect<ReadonlyArray<Xml.XmlElement>, DavXmlError> =>
  Effect.map(parseRoot(xml, dav("error")), ({ elements }) => elements);

/**
 * Whether an error names a condition.
 *
 * @example
 * ```ts
 * import * as DavXml from "@thomasfosterau/effect-ical/DavXml"
 * import * as Effect from "effect/Effect"
 *
 * const isTokenExpired = (body: string) =>
 *   DavXml.parseError(body).pipe(
 *     Effect.map((error) => DavXml.hasCondition(error, DavXml.dav("valid-sync-token"))),
 *   )
 * ```
 *
 * @category reading
 */
export const hasCondition = (error: ReadonlyArray<Xml.XmlElement>, name: Xml.NameLike): boolean =>
  Arr.some(error, (condition) => isNamed(name)(condition.name));

/**
 * What a `CALDAV:schedule-response` says about one recipient (RFC 6638 §10.2).
 *
 * @category models
 */
export interface ScheduleAnswer {
  /** The address that was asked about, such as `mailto:me@example.com`. */
  readonly recipient: string;
  /** A status of iTIP, such as `2.0;Success` or `3.7;Invalid calendar user`. */
  readonly requestStatus: string;
  /** The answer, an iCalendar object, if there is one. */
  readonly calendarData?: string;
  readonly responseDescription?: string;
}

/**
 * Read a `CALDAV:schedule-response` body: what a server answers to a request
 * sent to the scheduling outbox.
 *
 * @category reading
 */
export const parseScheduleResponse = (
  xml: string,
): Effect.Effect<ReadonlyArray<ScheduleAnswer>, DavXmlError> =>
  Effect.flatMap(parseRoot(xml, caldav("schedule-response")), (root) =>
    Effect.fromResult(
      Result.all(
        Arr.map(root.childElements(caldav("response")), (response) =>
          Result.map(
            Result.fromOption(
              Option.all({
                recipient: Option.flatMap(response.child(caldav("recipient")), (recipient) =>
                  childText(recipient, dav("href")),
                ),
                requestStatus: childText(response, caldav("request-status")),
              }),
              () => failure({ message: "A response has no recipient or no request-status" }),
            ),
            (answer): ScheduleAnswer => ({
              ...answer,
              ...R.getSomes({
                calendarData: Option.map(
                  response.child(caldav("calendar-data")),
                  ({ textContent }) => textContent,
                ),
                responseDescription: childText(response, dav("responsedescription")),
              }),
            }),
          ),
        ),
      ),
    ),
  );

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

/**
 * A property whose value this module can decode. Pass it to
 * {@link readProperty}, or by itself where a request asks for properties. Make
 * your own for a property that is not here.
 *
 * @category models
 */
export interface Property<out A> {
  readonly name: QName;
  readonly decode: (element: Xml.XmlElement) => Result.Result<A, DavXmlError>;
}

const property = <A>(name: QName, decode: (element: Xml.XmlElement) => A): Property<A> => ({
  name,
  decode: (element) => Result.succeed(decode(element)),
});

const textProperty = (name: QName): Property<string> => property(name, textOf);

const hrefsOf = (element: Xml.XmlElement): ReadonlyArray<string> =>
  Arr.map(element.childElements(dav("href")), textOf);

const integerProperty = (name: QName): Property<number> => ({
  name,
  decode: (element) => {
    const text = textOf(element);
    const value = Number(text);
    return text !== "" && Number.isSafeInteger(value)
      ? Result.succeed(value)
      : Result.fail(failure({ message: `${name.local} is not an integer: "${text}"` }));
  },
});

/**
 * `DAV:displayname`: the name to show for a resource.
 *
 * @category properties
 */
export const displayName: Property<string> = /*#__PURE__*/ textProperty(
  /*#__PURE__*/ dav("displayname"),
);

/**
 * The kinds of resource {@link resourceType} tells apart, and every type the
 * server gave.
 *
 * @category models
 */
export interface ResourceType {
  readonly isCollection: boolean;
  readonly isCalendar: boolean;
  readonly isAddressBook: boolean;
  readonly isPrincipal: boolean;
  readonly types: ReadonlyArray<QName>;
}

/**
 * `DAV:resourcetype`: what a resource is. A plain file has no types.
 *
 * @category properties
 */
export const resourceType: Property<ResourceType> = /*#__PURE__*/ property(
  /*#__PURE__*/ dav("resourcetype"),
  ({ elements }) => {
    const types = Arr.map(elements, ({ name }) => name);
    const is = (name: QName) => Arr.some(types, isNamed(name));
    return {
      isCollection: is(dav("collection")),
      isCalendar: is(caldav("calendar")),
      isAddressBook: is(carddav("addressbook")),
      isPrincipal: is(dav("principal")),
      types,
    };
  },
);

/**
 * `DAV:getetag`: the resource's version, with its quotes, as `If-Match` takes it.
 *
 * @category properties
 */
export const getEtag: Property<string> = /*#__PURE__*/ textProperty(/*#__PURE__*/ dav("getetag"));

/**
 * `DAV:getcontenttype`: the resource's media type.
 *
 * @category properties
 */
export const getContentType: Property<string> = /*#__PURE__*/ textProperty(
  /*#__PURE__*/ dav("getcontenttype"),
);

/**
 * `DAV:getlastmodified`: when the resource last changed.
 *
 * @category properties
 */
export const getLastModified: Property<DateTime.Utc> = {
  name: /*#__PURE__*/ dav("getlastmodified"),
  decode: (element) =>
    Result.fromOption(DateTime.make(textOf(element)), () =>
      failure({ message: `getlastmodified is not a date: "${textOf(element)}"` }),
    ),
};

/**
 * `DAV:current-user-principal` (RFC 5397): the `href` of the user's
 * principal, or `None` when the request was not authenticated.
 *
 * @category properties
 */
export const currentUserPrincipal: Property<Option.Option<string>> = /*#__PURE__*/ property(
  /*#__PURE__*/ dav("current-user-principal"),
  (element) => Arr.head(hrefsOf(element)),
);

/**
 * `CALDAV:calendar-home-set`: the `href`s of the collections that hold the
 * user's calendars.
 *
 * @category properties
 */
export const calendarHomeSet: Property<ReadonlyArray<string>> = /*#__PURE__*/ property(
  /*#__PURE__*/ caldav("calendar-home-set"),
  hrefsOf,
);

/**
 * `CARDDAV:addressbook-home-set`: the `href`s of the collections that hold
 * the user's address books.
 *
 * @category properties
 */
export const addressBookHomeSet: Property<ReadonlyArray<string>> = /*#__PURE__*/ property(
  /*#__PURE__*/ carddav("addressbook-home-set"),
  hrefsOf,
);

/**
 * `CALDAV:calendar-user-address-set` (RFC 6638): the addresses that name the
 * user in a calendar's `ATTENDEE` and `ORGANIZER`, such as
 * `mailto:me@example.com`.
 *
 * @category properties
 */
export const calendarUserAddresses: Property<ReadonlyArray<string>> = /*#__PURE__*/ property(
  /*#__PURE__*/ caldav("calendar-user-address-set"),
  hrefsOf,
);

/**
 * `CALDAV:schedule-inbox-URL` (RFC 6638): the `href` of the collection that
 * receives the user's scheduling messages.
 *
 * @category properties
 */
export const scheduleInbox: Property<Option.Option<string>> = /*#__PURE__*/ property(
  /*#__PURE__*/ caldav("schedule-inbox-URL"),
  (element) => Arr.head(hrefsOf(element)),
);

/**
 * `CALDAV:schedule-outbox-URL` (RFC 6638): the `href` to send the user's
 * scheduling messages and free-busy requests to.
 *
 * @category properties
 */
export const scheduleOutbox: Property<Option.Option<string>> = /*#__PURE__*/ property(
  /*#__PURE__*/ caldav("schedule-outbox-URL"),
  (element) => Arr.head(hrefsOf(element)),
);

/**
 * `CALDAV:schedule-tag` (RFC 6638): the version of an object that others are
 * invited to. Unlike the ETag, it stays the same when only the answers of
 * attendees change.
 *
 * @category properties
 */
export const scheduleTag: Property<string> = /*#__PURE__*/ textProperty(
  /*#__PURE__*/ caldav("schedule-tag"),
);

/**
 * `CARDDAV:addressbook-description`: what an address book is for.
 *
 * @category properties
 */
export const addressBookDescription: Property<string> = /*#__PURE__*/ textProperty(
  /*#__PURE__*/ carddav("addressbook-description"),
);

/**
 * `CARDDAV:max-resource-size`: the size of the largest card an address book
 * accepts, in octets.
 *
 * @category properties
 */
export const maxResourceSize: Property<number> = /*#__PURE__*/ integerProperty(
  /*#__PURE__*/ carddav("max-resource-size"),
);

/**
 * `CARDDAV:supported-address-data`: the formats an address book accepts, such
 * as `text/vcard` `4.0`.
 *
 * @category properties
 */
export const supportedAddressData: Property<
  ReadonlyArray<{ readonly contentType: string; readonly version: string }>
> = /*#__PURE__*/ property(/*#__PURE__*/ carddav("supported-address-data"), (element) =>
  Arr.map(element.childElements(carddav("address-data-type")), (type) => ({
    contentType: Option.getOrElse(type.attribute("content-type"), () => "text/vcard"),
    version: Option.getOrElse(type.attribute("version"), () => "3.0"),
  })),
);

/**
 * `CALDAV:supported-calendar-component-set`: the component names a calendar
 * accepts, upper-cased (`VEVENT`, `VTODO`).
 *
 * @category properties
 */
export const supportedComponents: Property<ReadonlyArray<string>> = /*#__PURE__*/ property(
  /*#__PURE__*/ caldav("supported-calendar-component-set"),
  (element) =>
    Arr.map(
      Arr.getSomes(
        Arr.map(element.childElements(caldav("comp")), (component) => component.attribute("name")),
      ),
      Str.toUpperCase,
    ),
);

/**
 * `CALDAV:calendar-description`: what a calendar is for.
 *
 * @category properties
 */
export const calendarDescription: Property<string> = /*#__PURE__*/ textProperty(
  /*#__PURE__*/ caldav("calendar-description"),
);

/**
 * `CALDAV:calendar-timezone`: the zone of the floating times in a calendar, as
 * the text of an iCalendar object with one `VTIMEZONE`.
 *
 * @category properties
 */
export const calendarTimezone: Property<string> = /*#__PURE__*/ property(
  /*#__PURE__*/ caldav("calendar-timezone"),
  ({ textContent }) => textContent,
);

/**
 * `calendar-order`, Apple's: the calendar's place in a list, lowest first.
 *
 * @category properties
 */
export const calendarOrder: Property<number> = /*#__PURE__*/ integerProperty(
  /*#__PURE__*/ appleIcal("calendar-order"),
);

/**
 * `calendar-color`, Apple's: usually `#RRGGBBAA`.
 *
 * @category properties
 */
export const calendarColor: Property<string> = /*#__PURE__*/ textProperty(
  /*#__PURE__*/ appleIcal("calendar-color"),
);

/**
 * `getctag`, CalendarServer's: it changes when anything in the collection does.
 *
 * @category properties
 */
export const getCtag: Property<string> = /*#__PURE__*/ textProperty(
  /*#__PURE__*/ calendarServer("getctag"),
);

/**
 * `DAV:sync-token` (RFC 6578): the collection's state, for `sync-collection`.
 *
 * @category properties
 */
export const syncToken: Property<string> = /*#__PURE__*/ textProperty(
  /*#__PURE__*/ dav("sync-token"),
);

const privilegesOf = (element: Xml.XmlElement): ReadonlyArray<QName> =>
  Arr.flatMap(element.childElements(dav("privilege")), ({ elements }) =>
    Arr.map(elements, ({ name }) => name),
  );

/**
 * `DAV:current-user-privilege-set` (RFC 3744): what the user may do, as the
 * names of the privileges (`DAV:read`, `DAV:write-content`, …).
 *
 * @category properties
 */
export const currentUserPrivileges: Property<ReadonlyArray<QName>> = /*#__PURE__*/ property(
  /*#__PURE__*/ dav("current-user-privilege-set"),
  privilegesOf,
);

/**
 * `DAV:owner` (RFC 3744): the `href` of the principal that a resource belongs
 * to, if it belongs to anyone.
 *
 * @category properties
 */
export const owner: Property<Option.Option<string>> = /*#__PURE__*/ property(
  /*#__PURE__*/ dav("owner"),
  (element) => Arr.head(hrefsOf(element)),
);

/**
 * `DAV:principal-collection-set` (RFC 3744): the `href`s of the collections
 * that hold the server's users and groups.
 *
 * @category properties
 */
export const principalCollections: Property<ReadonlyArray<string>> = /*#__PURE__*/ property(
  /*#__PURE__*/ dav("principal-collection-set"),
  hrefsOf,
);

/**
 * Whom a rule of an access control list is for: one principal (a user or a
 * group), everyone, everyone who is signed in or is not, the resource itself
 * when it is a principal, or the principals that a property of the resource
 * names, such as `DAV:owner`.
 *
 * @category models
 */
export type AccessPrincipal =
  | { readonly kind: "href"; readonly href: string }
  | { readonly kind: "all" | "authenticated" | "unauthenticated" | "self" }
  | { readonly kind: "property"; readonly property: QName };

/**
 * A rule of an access control list (RFC 3744 §5.5).
 *
 * @category models
 */
export interface AccessRule {
  readonly principal: AccessPrincipal;
  /** Whether the rule is for everyone except `principal`. */
  readonly isInverted: boolean;
  /** Whether it allows the privileges or forbids them. */
  readonly isGrant: boolean;
  /** The names of the privileges (`DAV:read`, `DAV:write-content`, …). */
  readonly privileges: ReadonlyArray<QName>;
  /** Whether nobody can change the rule. */
  readonly isProtected: boolean;
  /** The `href` of the resource that the rule comes from, if it is another. */
  readonly inheritedFrom?: string;
}

const readPrincipal = (element: Xml.XmlElement): Option.Option<AccessPrincipal> =>
  Option.firstSomeOf([
    Option.map(childText(element, dav("href")), (href): AccessPrincipal => ({
      kind: "href",
      href,
    })),
    Option.map(
      Option.flatMap(element.child(dav("property")), ({ elements }) => Arr.head(elements)),
      ({ name }): AccessPrincipal => ({ kind: "property", property: name }),
    ),
    Option.map(
      Arr.findFirst(["all", "authenticated", "unauthenticated", "self"] as const, (kind) =>
        Option.isSome(element.child(dav(kind))),
      ),
      (kind): AccessPrincipal => ({ kind }),
    ),
  ]);

const toAccessRule = (ace: Xml.XmlElement): Result.Result<AccessRule, DavXmlError> => {
  const inverted = ace.child(dav("invert"));
  const rule = Option.all({
    principal: Option.flatMap(
      Option.getOrElse(inverted, () => ace).child(dav("principal")),
      readPrincipal,
    ),
    action: Option.orElse(ace.child(dav("grant")), () => ace.child(dav("deny"))),
  });
  return Result.map(
    // A rule that is not understood must not look as if it were not there.
    Result.fromOption(rule, () => failure({ message: "An ace has no principal or no privileges" })),
    ({ principal, action }) => ({
      principal,
      isInverted: Option.isSome(inverted),
      isGrant: isNamed(dav("grant"))(action.name),
      privileges: privilegesOf(action),
      isProtected: Option.isSome(ace.child(dav("protected"))),
      ...R.getSomes({
        inheritedFrom: Option.flatMap(ace.child(dav("inherited")), (inherited) =>
          childText(inherited, dav("href")),
        ),
      }),
    }),
  );
};

/**
 * `DAV:acl` (RFC 3744): who may do what with a resource. To know what the user
 * may do, read {@link currentUserPrivileges} instead.
 *
 * @category properties
 */
export const acl: Property<ReadonlyArray<AccessRule>> = {
  name: /*#__PURE__*/ dav("acl"),
  decode: (element) => Result.all(Arr.map(element.childElements(dav("ace")), toAccessRule)),
};

/**
 * `DAV:quota-available-bytes` (RFC 4331). Some servers give a negative number
 * for an unlimited or unknown quota.
 *
 * @category properties
 */
export const quotaAvailableBytes: Property<number> = /*#__PURE__*/ integerProperty(
  /*#__PURE__*/ dav("quota-available-bytes"),
);

/**
 * `DAV:quota-used-bytes` (RFC 4331).
 *
 * @category properties
 */
export const quotaUsedBytes: Property<number> = /*#__PURE__*/ integerProperty(
  /*#__PURE__*/ dav("quota-used-bytes"),
);

/**
 * A lock on a resource (RFC 4918 §14.1).
 *
 * @category models
 */
export interface ActiveLock {
  /** Whether nobody else can have a lock at the same time. */
  readonly isExclusive: boolean;
  /** Whether it also covers everything below the resource. */
  readonly isDeep: boolean;
  /** What names the lock. A server may show it only to who has the lock. */
  readonly token?: string;
  /** Who has it, in words they chose. */
  readonly owner?: string;
  /** How long it lasts without a refresh, in seconds. Without one, it does not end. */
  readonly timeout?: number;
  /** The `href` of the resource that was locked. */
  readonly root?: string;
}

/** The seconds of a `Second-600`. `Infinite` has none. */
const lockSeconds = /*#__PURE__*/ Compiler.jit(
  /*#__PURE__*/ Parser.map(
    /*#__PURE__*/ Parser.seq(
      /*#__PURE__*/ Ascii.caseless("Second-"),
      /*#__PURE__*/ Token.takeWhile(Ascii.isDigit, { min: 1, max: 10 }),
      Parser.eof,
    ),
    ([, seconds]) => Number(seconds),
  ),
);

const toActiveLock = (lock: Xml.XmlElement): ActiveLock => {
  const has = (parent: QName, name: QName) =>
    Option.exists(lock.child(parent), (element) => Option.isSome(element.child(name)));
  const hrefIn = (name: QName) =>
    Option.flatMap(lock.child(name), (element) => Arr.head(hrefsOf(element)));
  return {
    isExclusive: has(dav("lockscope"), dav("exclusive")),
    isDeep: !Option.contains(childText(lock, dav("depth")), "0"),
    ...R.getSomes({
      token: hrefIn(dav("locktoken")),
      owner: Option.filter(childText(lock, dav("owner")), Str.isNonEmpty),
      root: hrefIn(dav("lockroot")),
    }),
    ...R.getSomes({
      timeout: Option.flatMap(childText(lock, dav("timeout")), (text) =>
        Result.getSuccess(Parser.parse(lockSeconds, text)),
      ),
    }),
  };
};

/**
 * `DAV:lockdiscovery`: the locks on a resource.
 *
 * @category properties
 */
export const lockDiscovery: Property<ReadonlyArray<ActiveLock>> = /*#__PURE__*/ property(
  /*#__PURE__*/ dav("lockdiscovery"),
  (element) => Arr.map(element.childElements(dav("activelock")), toActiveLock),
);

/**
 * Read the body of a `LOCK` response: the locks that are now on the resource.
 *
 * @category reading
 */
export const parseLocks = (xml: string): Effect.Effect<ReadonlyArray<ActiveLock>, DavXmlError> =>
  Effect.map(parseRoot(xml, dav("prop")), (root) =>
    Arr.map(
      Arr.flatMap(root.childElements(dav("lockdiscovery")), (found) =>
        found.childElements(dav("activelock")),
      ),
      toActiveLock,
    ),
  );

/**
 * `CALDAV:calendar-data`: the iCalendar text a report returns.
 *
 * @category properties
 */
export const calendarData: Property<string> = /*#__PURE__*/ property(
  /*#__PURE__*/ caldav("calendar-data"),
  ({ textContent }) => textContent,
);

/**
 * `CARDDAV:address-data`: the vCard text a report returns.
 *
 * @category properties
 */
export const addressData: Property<string> = /*#__PURE__*/ property(
  /*#__PURE__*/ carddav("address-data"),
  ({ textContent }) => textContent,
);

/**
 * Decode a property of a resource, or `None` when the server did not return
 * it with a success status.
 *
 * @category reading
 */
export const readProperty = <A>(
  response: Response,
  { name, decode }: Property<A>,
): Result.Result<Option.Option<A>, DavXmlError> =>
  Result.transposeOption(
    Option.map(
      Arr.findFirst(
        Arr.flatMap(response.propstats, ({ props, status }) =>
          status >= 200 && status < 300 ? props : [],
        ),
        (element) => isNamed(name)(element.name),
      ),
      decode,
    ),
  );

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/**
 * A property to ask for: its name, a {@link Property}, or an element, for a
 * request that says more than the name (`CALDAV:calendar-data` with an
 * `expand`).
 *
 * @category models
 */
export type Requested = QName | Property<unknown> | Xml.XmlElement;

type Content = ReadonlyArray<Xml.XmlElement>;

const isElement = P.isTagged("XmlElement");

type Attributes = ReadonlyArray<Xml.XmlAttribute>;

/** An attribute, if it has a value. */
const attribute = (name: string, value?: string): Attributes =>
  value === undefined ? [] : [Xml.attr(name, value)];

const element = (name: QName, children: Content = [], attributes: Attributes = []) =>
  Xml.element(name, attributes, children);

const textElement = (name: QName, text: string, attributes: Attributes = []) =>
  Xml.element(name, attributes, [Xml.text(text)]);

const prop = (requested: ReadonlyArray<Requested>): Xml.XmlElement =>
  element(
    dav("prop"),
    Arr.map(requested, (item) =>
      isElement(item) ? item : element("decode" in item ? item.name : item),
    ),
  );

const hrefElement = (href: string): Xml.XmlElement => textElement(dav("href"), href);

const uses =
  (uri: string) =>
  ({ name, elements }: Xml.XmlElement): boolean =>
    Option.contains(name.namespace, uri) || Arr.some(elements, uses(uri));

/** A request body, with the prefixes the RFCs use. */
const write = (root: Xml.XmlElement): Effect.Effect<string, DavXmlError> =>
  Effect.mapError(
    Xml.Writer.serialize(root, {
      declaration: true,
      prefixes: R.filter(uris, (uri) => uses(uri)(root)),
    }),
    failure,
  );

/**
 * A property's element, for {@link propertyUpdate}, {@link mkcol} and
 * {@link mkcalendar}: its value is text, or empty elements with these names
 * and any elements given.
 *
 * @example
 * ```ts
 * import * as DavXml from "@thomasfosterau/effect-ical/DavXml"
 *
 * const { dav, carddav } = DavXml
 * const body = DavXml.mkcol([
 *   DavXml.propertyValue(dav("displayname"), "Friends"),
 *   DavXml.propertyValue(dav("resourcetype"), [dav("collection"), carddav("addressbook")]),
 * ])
 * ```
 *
 * @category writing
 */
export const propertyValue = (
  name: QName,
  value: string | ReadonlyArray<QName | Xml.XmlElement>,
): Xml.XmlElement =>
  P.isString(value)
    ? textElement(name, value)
    : element(
        name,
        Arr.map(value, (item) => (isElement(item) ? item : element(item))),
      );

/**
 * Write a `PROPFIND` body (RFC 4918 §14.20): for the properties given, all
 * the properties the server chooses to return, or only the names of those the
 * resource has.
 *
 * @example
 * ```ts
 * import * as DavXml from "@thomasfosterau/effect-ical/DavXml"
 *
 * const body = DavXml.propfind({ prop: [DavXml.displayName, DavXml.dav("getcontentlength")] })
 * ```
 *
 * @category writing
 */
export const propfind = (
  request: { readonly prop: ReadonlyArray<Requested> } | "allprop" | "propname",
): Effect.Effect<string, DavXmlError> =>
  write(
    element(dav("propfind"), [P.isString(request) ? element(dav(request)) : prop(request.prop)]),
  );

const setElement = (values: Content): Xml.XmlElement =>
  element(dav("set"), [element(dav("prop"), values)]);

/**
 * Write a `PROPPATCH` body (RFC 4918 §14.19) that sets some properties, then
 * removes others.
 *
 * @category writing
 */
export const propertyUpdate = (
  set: ReadonlyArray<Xml.XmlElement>,
  remove: ReadonlyArray<QName> = [],
): Effect.Effect<string, DavXmlError> =>
  write(
    element(dav("propertyupdate"), [
      ...(Arr.isReadonlyArrayNonEmpty(set) ? [setElement(set)] : []),
      ...(Arr.isReadonlyArrayNonEmpty(remove) ? [element(dav("remove"), [prop(remove)])] : []),
    ]),
  );

/**
 * Write an extended `MKCOL` body (RFC 5689), which makes a collection with
 * these properties. A `resourcetype` among them says what kind.
 *
 * @category writing
 */
export const mkcol = (set: ReadonlyArray<Xml.XmlElement>): Effect.Effect<string, DavXmlError> =>
  write(element(dav("mkcol"), [setElement(set)]));

/**
 * Write a `LOCK` body (RFC 4918 §14.11), for a new lock. `owner` tells others
 * who has it.
 *
 * @category writing
 */
export const lockInfo = ({
  isExclusive = true,
  owner: name,
}: {
  readonly isExclusive?: boolean;
  readonly owner?: string;
} = {}): Effect.Effect<string, DavXmlError> =>
  write(
    element(dav("lockinfo"), [
      element(dav("lockscope"), [element(dav(isExclusive ? "exclusive" : "shared"))]),
      element(dav("locktype"), [element(dav("write"))]),
      ...(name === undefined ? [] : [textElement(dav("owner"), name)]),
    ]),
  );

/**
 * Write a `MKCALENDAR` body (RFC 4791 §5.3.1), which makes a calendar with
 * these properties.
 *
 * @category writing
 */
export const mkcalendar = (
  set: ReadonlyArray<Xml.XmlElement>,
): Effect.Effect<string, DavXmlError> => write(element(caldav("mkcalendar"), [setElement(set)]));

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

/**
 * A span of time, from `start` up to `end`, each a UTC `DATE-TIME`
 * (`20240101T000000Z`). Without one of them it is open on that side; the RFC
 * requires at least one.
 *
 * @category filters
 */
export interface TimeRange {
  readonly start?: string;
  readonly end?: string;
}

/**
 * A condition on text: that it contains `text`, ignoring case unless
 * `collation` says otherwise, or with `negate` that it does not.
 *
 * @category filters
 */
export interface TextMatch {
  readonly text: string;
  readonly collation?: string;
  readonly negate?: boolean;
}

/**
 * A condition on a parameter: that it exists and matches, or with
 * `isNotDefined` that it does not exist.
 *
 * @category filters
 */
export interface ParamFilter<Match extends TextMatch = TextMatch> {
  readonly name: string;
  readonly isNotDefined?: boolean;
  readonly textMatch?: Match;
}

/**
 * A condition on a component's property (RFC 4791 §9.7.2): that it exists and
 * matches all of these, or with `isNotDefined` that it does not exist.
 *
 * @category filters
 */
export interface PropFilter {
  readonly name: string;
  readonly isNotDefined?: boolean;
  /** Not together with `textMatch`. */
  readonly timeRange?: TimeRange;
  readonly textMatch?: TextMatch;
  readonly paramFilters?: ReadonlyArray<ParamFilter>;
}

/**
 * A condition on a component (RFC 4791 §9.7.1): that it exists and matches
 * all of these, or with `isNotDefined` that it does not exist.
 *
 * @category filters
 */
export interface CompFilter {
  readonly name: string;
  readonly isNotDefined?: boolean;
  readonly timeRange?: TimeRange;
  readonly propFilters?: ReadonlyArray<PropFilter>;
  readonly compFilters?: ReadonlyArray<CompFilter>;
}

/**
 * A {@link TextMatch} for a card, which may also match a whole value, its
 * start or its end (RFC 6352 §10.5.4). The default is `contains`.
 *
 * @category filters
 */
export interface CardTextMatch extends TextMatch {
  readonly matchType?: "equals" | "contains" | "starts-with" | "ends-with";
}

/**
 * A condition on a card's property (RFC 6352 §10.5.1): that it exists and
 * matches `anyof` (the default) or `allof` these, or with `isNotDefined` that
 * it does not exist.
 *
 * @category filters
 */
export interface CardPropFilter {
  readonly name: string;
  readonly test?: "anyof" | "allof";
  readonly isNotDefined?: boolean;
  readonly textMatches?: ReadonlyArray<CardTextMatch>;
  readonly paramFilters?: ReadonlyArray<ParamFilter<CardTextMatch>>;
}

/** An element for a value, if there is one. */
const optional = <A>(toElement: (value: A) => Xml.XmlElement, value?: A): Content =>
  value === undefined ? [] : [toElement(value)];

const timeRangeElement = ({ start, end }: TimeRange): Xml.XmlElement =>
  element(caldav("time-range"), [], [...attribute("start", start), ...attribute("end", end)]);

const textMatchElement =
  (ns: Xml.Ns.Namespace) =>
  ({ text, collation, negate, matchType }: CardTextMatch): Xml.XmlElement =>
    textElement(ns("text-match"), text, [
      ...attribute("collation", collation),
      ...(negate === true ? [Xml.attr("negate-condition", "yes")] : []),
      ...attribute("match-type", matchType),
    ]);

/** A filter's element: `is-not-defined`, or its conditions. */
const filterElement = (
  ns: Xml.Ns.Namespace,
  kind: string,
  filter: {
    readonly name: string;
    readonly test?: string;
    readonly isNotDefined?: boolean;
  },
  conditions: Content,
): Xml.XmlElement =>
  element(ns(kind), filter.isNotDefined === true ? [element(ns("is-not-defined"))] : conditions, [
    Xml.attr("name", filter.name),
    ...attribute("test", filter.test),
  ]);

const paramFilterElement =
  (ns: Xml.Ns.Namespace) =>
  (filter: ParamFilter<CardTextMatch>): Xml.XmlElement =>
    filterElement(ns, "param-filter", filter, optional(textMatchElement(ns), filter.textMatch));

const propFilterElement = (filter: PropFilter): Xml.XmlElement =>
  filterElement(caldav, "prop-filter", filter, [
    ...optional(timeRangeElement, filter.timeRange),
    ...optional(textMatchElement(caldav), filter.textMatch),
    ...Arr.map(filter.paramFilters ?? [], paramFilterElement(caldav)),
  ]);

const compFilterElement = (filter: CompFilter): Xml.XmlElement =>
  filterElement(caldav, "comp-filter", filter, [
    ...optional(timeRangeElement, filter.timeRange),
    ...Arr.map(filter.propFilters ?? [], propFilterElement),
    ...Arr.map(filter.compFilters ?? [], compFilterElement),
  ]);

const cardFilterElement = (filter: CardPropFilter): Xml.XmlElement =>
  filterElement(carddav, "prop-filter", filter, [
    ...Arr.map(filter.textMatches ?? [], textMatchElement(carddav)),
    ...Arr.map(filter.paramFilters ?? [], paramFilterElement(carddav)),
  ]);

/**
 * Write a `calendar-query` report (RFC 4791 §7.8): the objects in a calendar
 * that match `filter`, whose outermost component is `VCALENDAR`. `timezone` is
 * the text of a calendar with one `VTIMEZONE`, the zone of floating times.
 *
 * @example
 * ```ts
 * import * as DavXml from "@thomasfosterau/effect-ical/DavXml"
 *
 * const body = DavXml.calendarQuery({
 *   prop: [DavXml.getEtag, DavXml.calendarData],
 *   filter: {
 *     name: "VCALENDAR",
 *     compFilters: [
 *       { name: "VEVENT", timeRange: { start: "20240101T000000Z", end: "20240201T000000Z" } },
 *     ],
 *   },
 * })
 * ```
 *
 * @category reports
 */
export const calendarQuery = (query: {
  readonly prop: ReadonlyArray<Requested>;
  readonly filter: CompFilter;
  readonly timezone?: string;
}): Effect.Effect<string, DavXmlError> =>
  write(
    element(caldav("calendar-query"), [
      prop(query.prop),
      element(caldav("filter"), [compFilterElement(query.filter)]),
      ...optional((text: string) => textElement(caldav("timezone"), text), query.timezone),
    ]),
  );

/**
 * Write an `addressbook-query` report (RFC 6352 §8.6): the cards that match
 * `anyof` (the default) or `allof` the filters, at most `limit` of them.
 *
 * @category reports
 */
export const addressBookQuery = (query: {
  readonly prop: ReadonlyArray<Requested>;
  readonly filters: ReadonlyArray<CardPropFilter>;
  readonly test?: "anyof" | "allof";
  readonly limit?: number;
}): Effect.Effect<string, DavXmlError> =>
  write(
    element(carddav("addressbook-query"), [
      prop(query.prop),
      element(
        carddav("filter"),
        Arr.map(query.filters, cardFilterElement),
        attribute("test", query.test),
      ),
      ...optional(limitElement(carddav), query.limit),
    ]),
  );

const limitElement =
  (ns: Xml.Ns.Namespace) =>
  (limit: number): Xml.XmlElement =>
    element(ns("limit"), [textElement(ns("nresults"), `${limit}`)]);

const multiget =
  (name: QName) =>
  (query: {
    readonly prop: ReadonlyArray<Requested>;
    readonly hrefs: ReadonlyArray<string>;
  }): Effect.Effect<string, DavXmlError> =>
    write(element(name, [prop(query.prop), ...Arr.map(query.hrefs, hrefElement)]));

/**
 * Write a `calendar-multiget` report (RFC 4791 §7.9): the calendar objects at
 * these `href`s.
 *
 * @category reports
 */
export const calendarMultiget = /*#__PURE__*/ multiget(/*#__PURE__*/ caldav("calendar-multiget"));

/**
 * Write an `addressbook-multiget` report (RFC 6352 §8.7): the cards at these
 * `href`s.
 *
 * @category reports
 */
export const addressBookMultiget = /*#__PURE__*/ multiget(
  /*#__PURE__*/ carddav("addressbook-multiget"),
);

/**
 * Write a `sync-collection` report (RFC 6578 §3.2): what changed since
 * `syncToken`, or everything without one. `level` is how deep to look: the
 * collection's own members (`1`, the default), or everything under it.
 *
 * @category reports
 */
export const syncCollection = (query: {
  readonly prop: ReadonlyArray<Requested>;
  readonly syncToken?: string;
  readonly level?: "1" | "infinite";
  readonly limit?: number;
}): Effect.Effect<string, DavXmlError> =>
  write(
    element(dav("sync-collection"), [
      textElement(dav("sync-token"), query.syncToken ?? ""),
      textElement(dav("sync-level"), query.level ?? "1"),
      ...optional(limitElement(dav), query.limit),
      prop(query.prop),
    ]),
  );

/**
 * Write a `free-busy-query` report (RFC 4791 §7.10), whose response is a
 * `VFREEBUSY` in iCalendar text, not XML.
 *
 * @category reports
 */
export const freeBusyQuery = (timeRange: TimeRange): Effect.Effect<string, DavXmlError> =>
  write(element(caldav("free-busy-query"), [timeRangeElement(timeRange)]));

/**
 * Write a `principal-property-search` (RFC 3744 §9.4): the users and groups
 * whose properties contain these texts, in all the collections of the server
 * that have some. All of the `match`es must hold.
 *
 * @category writing
 */
export const principalPropertySearch = ({
  match,
  prop: requested,
}: {
  readonly match: ReadonlyArray<{ readonly prop: Requested; readonly text: string }>;
  readonly prop: ReadonlyArray<Requested>;
}): Effect.Effect<string, DavXmlError> =>
  write(
    element(dav("principal-property-search"), [
      ...Arr.map(match, (each) =>
        element(dav("property-search"), [prop([each.prop]), textElement(dav("match"), each.text)]),
      ),
      prop(requested),
      element(dav("apply-to-principal-collection-set")),
    ]),
  );
