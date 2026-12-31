/**
 * What the CalDAV and CardDAV clients share: collections whose members each
 * hold one object with a `UID`.
 */

import type * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HashSet from "effect/HashSet";
import * as Headers from "effect/http/Headers";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import * as Url from "effect/http/Url";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as String from "effect/String";
import * as DavXml from "../DavXml.ts";
import * as WebDav from "../WebDav.ts";

/** The failures of a request whose response is a multistatus. */
export type ReadFailure = WebDav.DavError | WebDav.DavMalformedResponse | DavXml.DavXmlError;

/** Where an object is, and its version if the server says. */
export interface Stored {
  readonly url: string;
  readonly etag?: string;
  readonly scheduleTag?: string;
}

/** A member that could not be read. */
export interface Failed {
  readonly url: string;
  readonly message: string;
  readonly status?: number;
}

/** A property, or `None` also when the server gave something that it cannot be. */
export const read = <A>(
  response: DavXml.Response,
  property: DavXml.Property<A>,
): Option.Option<A> => Result.getOrElse(DavXml.readProperty(response, property), Option.none);

/** The element that sets a property, if there is a value. */
export const setValue = (
  { name }: DavXml.Property<unknown>,
  value?: Parameters<typeof DavXml.propertyValue>[1],
): ReadonlyArray<Xml.XmlElement> =>
  value === undefined ? [] : [DavXml.propertyValue(name, value)];

/** Sets properties of a collection, failing with a message that names those refused. */
export const setProperties = <E>(
  url: string,
  set: ReadonlyArray<Xml.XmlElement>,
  toError: (message: string) => E,
): Effect.Effect<void, ReadFailure | E, WebDav.WebDav> =>
  Effect.gen(function* () {
    if (Array.isReadonlyArrayEmpty(set)) {
      return;
    }
    const dav = yield* WebDav.WebDav;
    const { responses } = yield* dav.proppatch(url, set);
    const refused = Array.flatMap(responses, ({ propstats, status = 200 }) => [
      ...(status >= 300 ? [`status ${status}`] : []),
      ...Array.flatMap(propstats, (propstat) =>
        propstat.status >= 300
          ? Array.map(propstat.props, ({ name }) => `${name.local} (${propstat.status})`)
          : [],
      ),
    ]);
    yield* Array.isReadonlyArrayNonEmpty(refused)
      ? Effect.fail(toError(`The server refused the change: ${Array.join(refused, ", ")}`))
      : Effect.void;
  });

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** How to read the objects in a report. */
export interface Reader<A> {
  /** The property that has their text. */
  readonly property: DavXml.Property<string>;
  readonly parse: (url: string, text: string) => Result.Result<A, { readonly message: string }>;
}

/** The objects in a report, those that could not be read, and whether there are more. */
export interface Found<A> {
  readonly objects: ReadonlyArray<Stored & { readonly value: A }>;
  readonly failed: ReadonlyArray<Failed>;
  readonly isTruncated: boolean;
}

/** `{ etag }`, if there is one. */
export const withEtag = (etag: Option.Option<string>): Pick<Stored, "etag"> =>
  Record.getSomes({ etag });

/** The versions that the headers of a response give. */
export const versionsOf = ({ headers }: HttpClientResponse): Pick<Stored, "etag" | "scheduleTag"> =>
  Record.getSomes({
    etag: Headers.get(headers, "etag"),
    scheduleTag: Headers.get(headers, "schedule-tag"),
  });

const versionsIn = (resource: WebDav.Resource): Pick<Stored, "etag" | "scheduleTag"> =>
  Record.getSomes({
    etag: read(resource, DavXml.getEtag),
    scheduleTag: read(resource, DavXml.scheduleTag),
  });

const readObject =
  <A>({ property, parse }: Reader<A>) =>
  (resource: WebDav.Resource): Result.Result<Stored & { readonly value: A }, Failed> => {
    const { url, status = 200 } = resource;
    if (status >= 300) {
      return Result.fail({ url, status, message: `The server answered with status ${status}` });
    }
    return Option.match(read(resource, property), {
      onNone: () => Result.fail({ url, message: "The server gave no content" }),
      onSome: (text) =>
        Result.mapBoth(parse(url, text), {
          onFailure: ({ message }) => ({ url, message }),
          onSuccess: (value) => ({ url, value, ...versionsIn(resource) }),
        }),
    });
  };

// A 507 is for the collection itself, and says that the results are cut short.
const isLimit = ({ status }: WebDav.Resource): boolean => status === 507;

export const readObjects = <A>(
  responses: ReadonlyArray<WebDav.Resource>,
  reader: Reader<A>,
): Found<A> => {
  const [objects, failed] = Array.partition(
    Array.filter(responses, (response) => !isLimit(response)),
    readObject(reader),
  );
  return { objects, failed, isTruncated: Array.some(responses, isLimit) };
};

/** The path of a URL, which is how servers expect the members of a multiget. */
export const pathOf = (url: string): string =>
  Result.match(Url.fromString(url), {
    onFailure: () => url,
    onSuccess: ({ pathname, search }) => `${pathname}${search}`,
  });

/** Reads several objects with a multiget. One that the response leaves out has failed. */
export const multiget = <A>(
  collection: string,
  urls: ReadonlyArray<string>,
  toBody: (hrefs: ReadonlyArray<string>) => Effect.Effect<string, DavXml.DavXmlError>,
  reader: Reader<A>,
): Effect.Effect<Found<A>, ReadFailure, WebDav.WebDav> =>
  Effect.gen(function* () {
    if (Array.isReadonlyArrayEmpty(urls)) {
      return { objects: [], failed: [], isTruncated: false };
    }
    const dav = yield* WebDav.WebDav;
    const { responses } = yield* dav.report(collection, toBody(Array.map(urls, pathOf)));

    const found = readObjects(responses, reader);
    const answered = HashSet.fromIterable(
      Array.map(responses, ({ url }) => WebDav.normalizeUrl(url)),
    );
    const missing = Array.filter(urls, (url) => !HashSet.has(answered, WebDav.normalizeUrl(url)));
    return {
      ...found,
      failed: [
        ...found.failed,
        ...Array.map(missing, (url) => ({ url, message: "The server left it out" })),
      ],
    };
  });

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** `None` for text that is not well-formed, which no URL can hold. */
const encodeComponent = (text: string): Option.Option<string> =>
  Result.getSuccess(Result.try({ try: () => encodeURIComponent(text), catch: () => text }));

/**
 * What servers refuse in a name even when it is percent-encoded: a separator
 * of paths, and the dot that hides a file.
 */
const unsafeInName = /[/\\]|^\./g;

/**
 * The URL in a collection for an object with this `UID`, without the prefix
 * that a URN has. `None` when there is nothing to name it by.
 */
export const memberUrl = (
  collection: string,
  uid: string,
  extension: string,
): Option.Option<string> => {
  const name = String.startsWith("urn:uuid:")(String.toLowerCase(uid)) ? uid.slice(9) : uid;
  const base = String.endsWith("/")(collection) ? collection : `${collection}/`;
  return String.isNonEmpty(name)
    ? Option.map(
        encodeComponent(name.replace(unsafeInName, "_")),
        (encoded) => `${base}${encoded}${extension}`,
      )
    : Option.none();
};

/** The URL that a `no-uid-conflict` names. */
const existingUrl = ({ body, url }: WebDav.DavRefusal): Effect.Effect<Option.Option<string>> =>
  Effect.map(
    Effect.orElseSucceed(DavXml.parseError(body), () => []),
    (conditions) =>
      Option.map(
        Array.head(
          Array.flatMap(conditions, (condition) => condition.childElements(DavXml.dav("href"))),
        ),
        ({ textContent }) => WebDav.resolveUrl(String.trim(textContent), url),
      ),
  );

/** Writes an object, telling a `UID` that is already in use from other refusals. */
export const putObject = <E>(
  url: string,
  text: string,
  options: Parameters<WebDav.Service["put"]>[2],
  conflict: {
    readonly name: Parameters<typeof WebDav.hasCondition>[1];
    readonly toError: (fields: { readonly url: string; readonly existing?: string }) => E;
  },
): Effect.Effect<Stored, WebDav.DavError | E, WebDav.WebDav> =>
  Effect.gen(function* () {
    const dav = yield* WebDav.WebDav;
    const etag = yield* dav.put(url, text, options).pipe(
      Effect.catchIf(
        (error): error is WebDav.DavRefusal =>
          "conditions" in error && WebDav.hasCondition(error, conflict.name),
        (error) =>
          Effect.flatMap(existingUrl(error), (existing) =>
            Effect.fail(conflict.toError({ url: error.url, ...Record.getSomes({ existing }) })),
          ),
      ),
    );

    return { url, ...withEtag(etag) };
  });
