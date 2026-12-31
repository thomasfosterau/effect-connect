/**
 * WebDAV (RFC 4918) and collection sync (RFC 6578) on the wire: the request
 * bodies and headers a client sends, and total parsers for what a server
 * answers. Pure: it sends nothing, so a client and a server share it. Needs
 * the optional peer `@thomasfosterau/effect-xml`.
 *
 * @module WebDav
 * @since 0.14.0
 */
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Name from "@thomasfosterau/effect-xml/Name";
import * as Xml from "@thomasfosterau/effect-xml/Xml";

/**
 * A server's answer is not the WebDAV the request expects: XML that does not
 * parse, a root other than the one the method answers with, or a response
 * without an `href`. `message` names what was wrong and never quotes the body.
 *
 * @since 0.14.0
 */
export class DavProtocolError extends Schema.TaggedError<
  DavProtocolError,
  { readonly brand: unique symbol }
>()("DavProtocolError", { message: Schema.String }) {}

/**
 * The `DAV:` namespace URI.
 *
 * @since 0.14.0
 */
export const namespace = "DAV:";

/**
 * A property's name: its namespace URI and local name. DAV's own properties
 * are in {@link namespace}; {@link properties} names the common ones.
 *
 * @since 0.14.0
 */
export interface PropertyName {
  readonly namespace: string;
  readonly name: string;
}

/**
 * A property name in `namespace` (by default `DAV:`).
 *
 * @since 0.14.0
 */
export const propertyName = (name: string, namespaceUri: string = namespace): PropertyName => ({
  namespace: namespaceUri,
  name,
});

/**
 * The live properties RFC 4918 defines, plus RFC 5397's
 * `current-user-principal` and RFC 6578's `sync-token`.
 *
 * @since 0.14.0
 */
export const properties = {
  creationDate: propertyName("creationdate"),
  displayName: propertyName("displayname"),
  contentLanguage: propertyName("getcontentlanguage"),
  contentLength: propertyName("getcontentlength"),
  contentType: propertyName("getcontenttype"),
  etag: propertyName("getetag"),
  lastModified: propertyName("getlastmodified"),
  lockDiscovery: propertyName("lockdiscovery"),
  resourceType: propertyName("resourcetype"),
  supportedLock: propertyName("supportedlock"),
  currentUserPrincipal: propertyName("current-user-principal"),
  syncToken: propertyName("sync-token"),
} as const;

/**
 * How far a request reaches: the resource, its members, or the whole tree.
 *
 * @since 0.14.0
 */
export type Depth = "0" | "1" | "infinity";

/**
 * The `Depth` header.
 *
 * @since 0.14.0
 */
export const depthHeader = (depth: Depth) => ({ Depth: depth });

/**
 * An entity tag in its quoted form: a bare tag is quoted, a quoted or weak
 * (`W/"…"`) one is kept.
 *
 * @since 0.14.0
 */
export const quoteEtag = (etag: string): string => {
  const trimmed = String.trim(etag);
  return String.startsWith('"')(trimmed) || String.startsWith('W/"')(trimmed)
    ? trimmed
    : `"${trimmed}"`;
};

/**
 * `If-Match` for one entity tag: the write applies only to that version.
 *
 * @since 0.14.0
 */
export const ifMatch = (etag: string) => ({
  "If-Match": quoteEtag(etag),
});

/**
 * `If-None-Match: *`: the write only creates, never overwrites.
 *
 * @since 0.14.0
 */
export const ifNoneMatchAny = { "If-None-Match": "*" };

/**
 * The `Destination` and `Overwrite` headers of a `COPY` or `MOVE`.
 * `overwrite: false` makes the server refuse an existing destination.
 *
 * @since 0.14.0
 */
export const destinationHeaders = (destination: string, overwrite: boolean) => ({
  Destination: destination,
  Overwrite: overwrite ? "T" : "F",
});

/**
 * A lock's `Timeout` header: `Second-n`, or `Infinite`.
 *
 * @since 0.14.0
 */
export const timeoutHeader = (timeout: Duration.Duration | "infinite") => ({
  Timeout:
    timeout === "infinite"
      ? "Infinite"
      : `Second-${Math.max(1, Math.floor(Duration.toSeconds(timeout)))}`,
});

/**
 * The lock token in a `Lock-Token` header (`<opaquelocktoken:…>`), without
 * its angle brackets.
 *
 * @since 0.14.0
 */
export const parseLockTokenHeader = (value: string): Option.Option<string> => {
  const trimmed = String.trim(value);
  return String.startsWith("<")(trimmed) && String.endsWith(">")(trimmed) && trimmed.length > 2
    ? Option.some(trimmed.slice(1, -1))
    : Option.none();
};

/**
 * The `If` header that submits a lock token, so a locked resource accepts the
 * write.
 *
 * @since 0.14.0
 */
export const ifLockToken = (token: string) => ({
  If: `(<${token}>)`,
});

/**
 * The status code of an HTTP status line (`HTTP/1.1 404 Not Found`).
 *
 * @since 0.14.0
 */
export const parseStatusLine = (line: string): Option.Option<number> =>
  Option.flatMap(
    Array.get(Array.filter(String.split(String.trim(line), " "), String.isNonEmpty), 1),
    (code) => (/^\d{3}$/.test(code) ? Number.parse(code) : Option.none()),
  );

/**
 * `href` as an absolute URL on `base`'s origin, or none when it is not a URL
 * or names another origin. A server's href is a path or a URL; a client
 * follows only those on the server it asked.
 *
 * @since 0.14.0
 */
export const resolveHref = (base: string, href: string): Option.Option<string> =>
  Option.flatMap(
    Option.liftThrowable((value: string, against: string) => new URL(value, against))(
      String.trim(href),
      base,
    ),
    (url) =>
      Option.map(
        Option.filter(
          Option.liftThrowable((value: string) => new URL(value))(base),
          (origin) => origin.origin === url.origin,
        ),
        () => url.href,
      ),
  );

/**
 * One `propstat` of a response: the status, and the property elements it
 * covers (empty elements when the request asked for names alone).
 *
 * @since 0.14.0
 */
export interface PropStat {
  readonly status: number;
  readonly properties: ReadonlyArray<Xml.XmlElement>;
}

/**
 * One `response` of a multistatus: the resource's `href` as the server wrote
 * it, its own status (a sync report's removed members, a `DELETE`'s
 * failures), its property groups, and any precondition it names.
 *
 * @since 0.14.0
 */
export interface DavResponse {
  readonly href: string;
  readonly status: Option.Option<number>;
  readonly propstats: ReadonlyArray<PropStat>;
  readonly conditions: ReadonlyArray<PropertyName>;
  readonly description: Option.Option<string>;
}

/**
 * A `207 Multi-Status` body: its responses, and the `sync-token` a
 * `sync-collection` report returns.
 *
 * @since 0.14.0
 */
export interface Multistatus {
  readonly responses: ReadonlyArray<DavResponse>;
  readonly syncToken: Option.Option<string>;
}

const dav = (local: string): Xml.NameLike => Xml.Ns.make(namespace)(local);

const isDav = (name: Name.QName, local: string): boolean =>
  name.local === local && Option.contains(name.namespace, namespace);

const nameOfElement = (element: Xml.XmlElement): PropertyName =>
  propertyName(
    element.name.local,
    Option.getOrElse(element.name.namespace, () => ""),
  );

const textOf = (element: Xml.XmlElement, local: string): Option.Option<string> =>
  Option.map(element.text(dav(local)), String.trim);

const parseRoot = (body: string, root: string): Effect.Effect<Xml.XmlElement, DavProtocolError> =>
  Xml.parse(body, { dropWhitespaceOnlyText: true }).pipe(
    Effect.mapError(() => new DavProtocolError({ message: "The body is not well-formed XML" })),
    Effect.flatMap((document) =>
      isDav(document.root.name, root)
        ? Effect.succeed(document.root)
        : Effect.fail(
            new DavProtocolError({
              message: `Expected a DAV:${root} root, got ${document.root.name.clark}`,
            }),
          ),
    ),
  );

const parsePropStat = (element: Xml.XmlElement): Effect.Effect<PropStat, DavProtocolError> =>
  Option.match(Option.flatMap(textOf(element, "status"), parseStatusLine), {
    onNone: () =>
      Effect.fail(new DavProtocolError({ message: "A propstat has no valid status line" })),
    onSome: (status) =>
      Effect.succeed({
        status,
        properties: Array.flatMap(element.childElements(dav("prop")), (prop) => prop.elements),
      }),
  });

const conditionsOf = (element: Xml.XmlElement): ReadonlyArray<PropertyName> =>
  Array.flatMap(element.childElements(dav("error")), (error) =>
    Array.map(error.elements, nameOfElement),
  );

const parseResponse = (element: Xml.XmlElement): Effect.Effect<DavResponse, DavProtocolError> =>
  Option.match(Option.filter(textOf(element, "href"), String.isNonEmpty), {
    onNone: () => Effect.fail(new DavProtocolError({ message: "A response has no href" })),
    onSome: (href) =>
      Effect.map(
        Effect.forEach(element.childElements(dav("propstat")), parsePropStat, {
          concurrency: 1,
        }),
        (propstats) => ({
          href,
          status: Option.flatMap(textOf(element, "status"), parseStatusLine),
          propstats,
          conditions: conditionsOf(element),
          description: textOf(element, "responsedescription"),
        }),
      ),
  });

/**
 * Parses a `207 Multi-Status` body. Fails with {@link DavProtocolError} on
 * anything but a `DAV:multistatus` whose responses each carry an `href` and
 * whose propstats carry a status.
 *
 * @since 0.14.0
 */
export const parseMultistatus = (body: string): Effect.Effect<Multistatus, DavProtocolError> =>
  Effect.flatMap(parseRoot(body, "multistatus"), (root) =>
    Effect.map(
      Effect.forEach(root.childElements(dav("response")), parseResponse, { concurrency: 1 }),
      (responses) => ({
        responses,
        syncToken: Option.filter(textOf(root, "sync-token"), String.isNonEmpty),
      }),
    ),
  );

/**
 * The preconditions or postconditions a `DAV:error` body names (RFC 4918
 * §16), such as RFC 6578's `valid-sync-token`. Empty for a body that is not
 * one, so an error status with an HTML page reads as no condition.
 *
 * @since 0.14.0
 */
export const parseErrorConditions = (body: string): Effect.Effect<ReadonlyArray<PropertyName>> =>
  parseRoot(body, "error").pipe(
    Effect.map((root) => Array.map(root.elements, nameOfElement)),
    Effect.orElseSucceed(Array.empty<PropertyName>),
  );

/**
 * Whether `conditions` holds `DAV:name`.
 *
 * @since 0.14.0
 */
export const hasCondition = (conditions: ReadonlyArray<PropertyName>, name: string): boolean =>
  Array.some(
    conditions,
    (condition) => condition.namespace === namespace && condition.name === name,
  );

/**
 * A response's property, from a propstat with a 2xx status.
 *
 * @since 0.14.0
 */
export const property = (
  response: DavResponse,
  name: PropertyName,
): Option.Option<Xml.XmlElement> =>
  Array.findFirst(
    Array.flatMap(
      Array.filter(
        response.propstats,
        (propstat: PropStat) => propstat.status >= 200 && propstat.status < 300,
      ),
      (propstat: PropStat) => propstat.properties,
    ),
    (element: Xml.XmlElement) =>
      element.name.local === name.name && Option.contains(element.name.namespace, name.namespace),
  );

/**
 * What a listing says about one resource, read from its live properties.
 *
 * @since 0.14.0
 */
export interface Resource {
  readonly href: string;
  readonly collection: boolean;
  readonly etag: Option.Option<string>;
  readonly contentType: Option.Option<string>;
  readonly contentLength: Option.Option<number>;
  readonly lastModified: Option.Option<DateTime.Utc>;
  readonly displayName: Option.Option<string>;
}

const textProperty = (response: DavResponse, name: PropertyName): Option.Option<string> =>
  Option.filter(
    Option.map(property(response, name), (element) => String.trim(element.textContent)),
    String.isNonEmpty,
  );

/**
 * Reads a {@link Resource} from a response's properties; one the server did
 * not return, or returned malformed, is none.
 *
 * @since 0.14.0
 */
export const resourceOf = (response: DavResponse): Resource => ({
  href: response.href,
  collection: Option.isSome(
    Option.flatMap(property(response, properties.resourceType), (element) =>
      element.child(dav("collection")),
    ),
  ),
  etag: textProperty(response, properties.etag),
  contentType: textProperty(response, properties.contentType),
  contentLength: Option.filter(
    Option.flatMap(textProperty(response, properties.contentLength), Number.parse),
    (length) => globalThis.Number.isSafeInteger(length) && length >= 0,
  ),
  lastModified: Option.map(
    Option.flatMap(textProperty(response, properties.lastModified), (text) => DateTime.make(text)),
    DateTime.toUtc,
  ),
  displayName: textProperty(response, properties.displayName),
});

const prefix = Option.some("D");
const davName = (local: string): Name.QName =>
  new Name.QName({ prefix, local, namespace: Option.some(namespace) });

/**
 * An element in the `DAV:` namespace, written with the `D:` prefix that every
 * body this module builds declares on its root.
 *
 * @since 0.14.0
 */
export const davElement = (
  local: string,
  children: ReadonlyArray<Xml.XmlNode> = [],
  attributes: ReadonlyArray<Xml.XmlAttribute> = [],
): Xml.XmlElement => Xml.element(davName(local), attributes, children);

const propertyElement = (name: PropertyName): Xml.XmlElement =>
  name.namespace === namespace
    ? davElement(name.name)
    : Xml.element(
        new Name.QName({
          prefix: Option.some("P"),
          local: name.name,
          namespace: Option.some(name.namespace),
        }),
        [Xml.attr("xmlns:P", name.namespace)],
      );

const document = (root: string, children: ReadonlyArray<Xml.XmlNode>): string =>
  `<?xml version="1.0" encoding="utf-8"?>${Xml.serialize(
    davElement(root, children, [Xml.attr("xmlns:D", namespace)]),
  )}`;

const propElement = (names: ReadonlyArray<PropertyName>): Xml.XmlElement =>
  davElement("prop", Array.map(names, propertyElement));

/**
 * What a `PROPFIND` asks for: every live and dead property, only their
 * names, or the listed properties.
 *
 * @since 0.14.0
 */
export type PropfindRequest = "allprop" | "propname" | ReadonlyArray<PropertyName>;

/**
 * A `PROPFIND` body.
 *
 * @since 0.14.0
 */
export const propfindBody = (request: PropfindRequest): string =>
  document("propfind", [
    request === "allprop"
      ? davElement("allprop")
      : request === "propname"
        ? davElement("propname")
        : propElement(request),
  ]);

/**
 * A `sync-collection` report (RFC 6578): changes since `token`, or the whole
 * collection without one. `limit` asks the server to page its answer.
 *
 * @since 0.14.0
 */
export interface SyncRequest {
  readonly token: Option.Option<string>;
  readonly properties: ReadonlyArray<PropertyName>;
  readonly depth?: "1" | "infinity";
  readonly limit?: number;
}

/**
 * A `REPORT` body for a `sync-collection` request.
 *
 * @since 0.14.0
 */
export const syncCollectionBody = (request: SyncRequest): string =>
  document("sync-collection", [
    davElement("sync-token", Array.map(Array.fromOption(request.token), Xml.text)),
    davElement("sync-level", [Xml.text(request.depth === "infinity" ? "infinite" : "1")]),
    ...(request.limit === undefined
      ? []
      : [
          davElement("limit", [
            davElement("nresults", [Xml.text(`${Math.max(1, Math.floor(request.limit))}`)]),
          ]),
        ]),
    propElement(request.properties),
  ]);

/**
 * A `LOCK` request: an exclusive or shared write lock, and who holds it.
 *
 * @since 0.14.0
 */
export interface LockRequest {
  readonly scope: "exclusive" | "shared";
  readonly owner?: string;
}

/**
 * A `LOCK` body (`lockinfo`).
 *
 * @since 0.14.0
 */
export const lockInfoBody = (request: LockRequest): string =>
  document("lockinfo", [
    davElement("lockscope", [davElement(request.scope)]),
    davElement("locktype", [davElement("write")]),
    ...(request.owner === undefined ? [] : [davElement("owner", [Xml.text(request.owner)])]),
  ]);

/**
 * The lock tokens a `LOCK` answer's `DAV:prop` body reports in
 * `lockdiscovery`.
 *
 * @since 0.14.0
 */
export const parseLockDiscovery = (
  body: string,
): Effect.Effect<ReadonlyArray<string>, DavProtocolError> =>
  Effect.map(parseRoot(body, "prop"), (root) =>
    Array.filter(
      Array.map(
        Array.flatMap(root.childElements(dav("lockdiscovery")), (discovery) =>
          Array.flatMap(discovery.childElements(dav("activelock")), (lock) =>
            Array.flatMap(lock.childElements(dav("locktoken")), (token) =>
              token.childElements(dav("href")),
            ),
          ),
        ),
        (href) => String.trim(href.textContent),
      ),
      String.isNonEmpty,
    ),
  );

/**
 * A lock's `Timeout` header as a duration, or `"infinite"`: the first value
 * the server understands, none when there is none.
 *
 * @since 0.14.0
 */
export const parseTimeoutHeader = (value: string): Option.Option<Duration.Duration | "infinite"> =>
  Array.findFirst(
    Array.map(String.split(value, ","), String.trim),
    (part): Option.Option<Duration.Duration | "infinite"> =>
      String.toLowerCase(part) === "infinite"
        ? Option.some("infinite")
        : /^Second-\d{1,10}$/i.test(part)
          ? Option.map(Number.parse(part.slice("Second-".length)), Duration.seconds)
          : Option.none(),
  );

/**
 * The lock tokens an `If` header submits: each coded URL in a condition list
 * that is not negated with `Not`. Entity tag conditions and resource tags are
 * not evaluated.
 *
 * @since 0.14.0
 */
export const submittedLockTokens = (value: string): ReadonlyArray<string> =>
  Array.dedupe(
    Array.flatMap(Array.fromIterable(value.matchAll(/\(([^)]*)\)/g)), (list) =>
      Array.map(
        Array.filter(
          Array.fromIterable((list[1] ?? "").matchAll(/(Not\s+)?<([^>]+)>/gi)),
          (match) => match[1] === undefined,
        ),
        (match) => match[2] ?? "",
      ),
    ),
  );

const reasons: ReadonlyArray<readonly [number, string]> = [
  [200, "OK"],
  [201, "Created"],
  [204, "No Content"],
  [400, "Bad Request"],
  [403, "Forbidden"],
  [404, "Not Found"],
  [409, "Conflict"],
  [412, "Precondition Failed"],
  [423, "Locked"],
  [424, "Failed Dependency"],
  [507, "Insufficient Storage"],
];

/**
 * The status line a multistatus writes for `status` (`HTTP/1.1 404 Not Found`).
 *
 * @since 0.14.0
 */
export const statusLine = (status: number): string =>
  `HTTP/1.1 ${status} ${Option.getOrElse(
    Option.map(
      Array.findFirst(reasons, ([code]) => code === status),
      ([, reason]) => reason,
    ),
    () => "Status",
  )}`;

const statusElement = (status: number) => davElement("status", [Xml.text(statusLine(status))]);

const responseElement = (response: DavResponse): Xml.XmlElement =>
  davElement("response", [
    davElement("href", [Xml.text(response.href)]),
    ...Array.map(Array.fromOption(response.status), statusElement),
    ...Array.map(response.propstats, (propstat) =>
      davElement("propstat", [
        davElement("prop", propstat.properties),
        statusElement(propstat.status),
      ]),
    ),
    ...(Array.isReadonlyArrayNonEmpty(response.conditions)
      ? [davElement("error", Array.map(response.conditions, propertyElement))]
      : []),
    ...Array.map(Array.fromOption(response.description), (description) =>
      davElement("responsedescription", [Xml.text(description)]),
    ),
  ]);

/**
 * A `207 Multi-Status` body, the inverse of {@link parseMultistatus}.
 *
 * @since 0.14.0
 */
export const multistatusBody = (multistatus: Multistatus): string =>
  document("multistatus", [
    ...Array.map(multistatus.responses, responseElement),
    ...Array.map(Array.fromOption(multistatus.syncToken), (token) =>
      davElement("sync-token", [Xml.text(token)]),
    ),
  ]);

/**
 * A `DAV:error` body naming the preconditions a request failed.
 *
 * @since 0.14.0
 */
export const errorBody = (conditions: ReadonlyArray<PropertyName>): string =>
  document("error", Array.map(conditions, propertyElement));

/**
 * A `DAV:prop` body, as a `LOCK` answers with its `lockdiscovery`.
 *
 * @since 0.14.0
 */
export const propBody = (elements: ReadonlyArray<Xml.XmlElement>): string =>
  document("prop", elements);

const isBlank = (body: string) => String.isEmpty(String.trim(body));

const propertiesIn = (element: Xml.XmlElement): ReadonlyArray<Xml.XmlElement> =>
  Array.flatMap(element.childElements(dav("prop")), (prop) => prop.elements);

/**
 * Reads a `PROPFIND` body, the inverse of {@link propfindBody}. An empty body
 * asks for `allprop`, as RFC 4918 says.
 *
 * @since 0.14.0
 */
export const parsePropfind = (body: string): Effect.Effect<PropfindRequest, DavProtocolError> =>
  isBlank(body)
    ? Effect.succeed("allprop")
    : Effect.flatMap(
        parseRoot(body, "propfind"),
        (root): Effect.Effect<PropfindRequest, DavProtocolError> =>
          Option.isSome(root.child(dav("propname")))
            ? Effect.succeed("propname")
            : Option.isSome(root.child(dav("prop")))
              ? Effect.succeed(Array.map(propertiesIn(root), nameOfElement))
              : Option.isSome(root.child(dav("allprop")))
                ? Effect.succeed("allprop")
                : Effect.fail(
                    new DavProtocolError({
                      message: "A propfind names no prop, propname or allprop",
                    }),
                  ),
      );

/**
 * What a `PROPPATCH` asks for: properties to set, each as its element, and
 * properties to remove.
 *
 * @since 0.14.0
 */
export interface PropertyUpdate {
  readonly set: ReadonlyArray<Xml.XmlElement>;
  readonly remove: ReadonlyArray<PropertyName>;
}

/**
 * A `PROPPATCH` body (`propertyupdate`): the sets, then the removals.
 *
 * @since 0.14.0
 */
export const propertyUpdateBody = (update: PropertyUpdate): string =>
  document("propertyupdate", [
    ...(Array.isReadonlyArrayNonEmpty(update.set)
      ? [davElement("set", [davElement("prop", update.set)])]
      : []),
    ...(Array.isReadonlyArrayNonEmpty(update.remove)
      ? [davElement("remove", [propElement(update.remove)])]
      : []),
  ]);

/**
 * Reads a `PROPPATCH` body, the inverse of {@link propertyUpdateBody}.
 *
 * @since 0.14.0
 */
export const parsePropertyUpdate = (
  body: string,
): Effect.Effect<PropertyUpdate, DavProtocolError> =>
  Effect.map(parseRoot(body, "propertyupdate"), (root) => ({
    set: Array.flatMap(root.childElements(dav("set")), propertiesIn),
    remove: Array.map(
      Array.flatMap(root.childElements(dav("remove")), propertiesIn),
      nameOfElement,
    ),
  }));

const choiceOf = <A extends string>(
  element: Xml.XmlElement,
  local: string,
  choices: ReadonlyArray<A>,
): Option.Option<A> =>
  Option.flatMap(element.child(dav(local)), (holder) =>
    Array.findFirst(choices, (choice) => Option.isSome(holder.child(dav(choice)))),
  );

/**
 * Reads a `LOCK` body, the inverse of {@link lockInfoBody}: none for an empty
 * body, which refreshes a lock. Only write locks exist.
 *
 * @since 0.14.0
 */
export const parseLockInfo = (
  body: string,
): Effect.Effect<Option.Option<LockRequest>, DavProtocolError> =>
  isBlank(body)
    ? Effect.succeedNone
    : Effect.flatMap(parseRoot(body, "lockinfo"), (root) =>
        Option.match(
          Option.filter(choiceOf(root, "lockscope", ["exclusive", "shared"] as const), () =>
            Option.isSome(choiceOf(root, "locktype", ["write"] as const)),
          ),
          {
            onNone: () =>
              Effect.fail(
                new DavProtocolError({
                  message: "A lockinfo needs a lock scope and a write lock type",
                }),
              ),
            onSome: (scope) =>
              Effect.succeedSome(
                Option.match(
                  Option.filter(
                    Option.map(root.child(dav("owner")), (owner) => String.trim(owner.textContent)),
                    String.isNonEmpty,
                  ),
                  {
                    onNone: (): LockRequest => ({ scope }),
                    onSome: (owner): LockRequest => ({ scope, owner }),
                  },
                ),
              ),
          },
        ),
      );

/**
 * Reads a `sync-collection` `REPORT` body, the inverse of
 * {@link syncCollectionBody}. Fails on another report, which the caller
 * answers with `DAV:supported-report`.
 *
 * @since 0.14.0
 */
export const parseSyncCollection = (body: string): Effect.Effect<SyncRequest, DavProtocolError> =>
  Effect.flatMap(parseRoot(body, "sync-collection"), (root) => {
    const level = textOf(root, "sync-level");
    const limit = Option.filter(
      Option.flatMap(
        Option.flatMap(root.child(dav("limit")), (holder) => textOf(holder, "nresults")),
        Number.parse,
      ),
      (count) => globalThis.Number.isSafeInteger(count) && count > 0,
    );
    const base = {
      token: Option.filter(textOf(root, "sync-token"), String.isNonEmpty),
      properties: Array.map(propertiesIn(root), nameOfElement),
    };
    return Option.match(
      Option.flatMap(level, (text) =>
        text === "1"
          ? Option.some<"1" | "infinity">("1")
          : text === "infinite"
            ? Option.some<"1" | "infinity">("infinity")
            : Option.none(),
      ),
      {
        onNone: () =>
          Effect.fail(new DavProtocolError({ message: "A sync-collection needs a sync-level" })),
        onSome: (depth) =>
          Effect.succeed(
            Option.match(limit, {
              onNone: (): SyncRequest => ({ ...base, depth }),
              onSome: (count): SyncRequest => ({ ...base, depth, limit: count }),
            }),
          ),
      },
    );
  });
