/**
 * The other side of `DavXml`, for a server: readers for the bodies of
 * requests, and writers for those of responses.
 */

import * as Xml from "@thomasfosterau/effect-xml/Xml";
import type { QName } from "@thomasfosterau/effect-xml/Name";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Num from "effect/Number";
import * as Option from "effect/Option";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import * as DavXml from "./DavXml.js";

const { dav } = DavXml;

type Elements = ReadonlyArray<Xml.XmlElement>;

export const isNamed =
  (name: QName) =>
  (other: Xml.XmlElement): boolean =>
    other.name.clark === name.clark;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const failure = ({ message }: { readonly message: string }) => new DavXml.DavXmlError({ message });

const parse = (xml: string): Effect.Effect<Xml.XmlElement, DavXml.DavXmlError> =>
  Effect.mapBoth(Xml.parse(xml), { onFailure: failure, onSuccess: ({ root }) => root });

const parseAs = (xml: string, name: QName): Effect.Effect<Xml.XmlElement, DavXml.DavXmlError> =>
  Effect.filterOrFail(parse(xml), isNamed(name), (root) =>
    failure({ message: `Expected a ${name.clark} document, got ${root.name.clark}` }),
  );

const textIn = (element: Xml.XmlElement, name: QName): Option.Option<string> =>
  Option.map(element.child(name), ({ textContent }) => Str.trim(textContent));

/** Which properties a request asks for. */
export type Wanted =
  | { readonly kind: "prop"; readonly prop: Elements }
  | { readonly kind: "allprop"; readonly include: Elements }
  | { readonly kind: "propname" };

const allprop: Wanted = { kind: "allprop", include: [] };

const propIn = (element: Xml.XmlElement, name: QName): Elements =>
  Arr.flatMap(element.childElements(name), ({ elements }) => elements);

const wantedOf = (element: Xml.XmlElement): Wanted => {
  if (Option.isSome(element.child(dav("propname")))) {
    return { kind: "propname" };
  }
  return Option.isSome(element.child(dav("allprop")))
    ? { kind: "allprop", include: propIn(element, dav("include")) }
    : { kind: "prop", prop: propIn(element, dav("prop")) };
};

/** Reads a `PROPFIND` body; an empty one asks for everything. */
export const parsePropfind = (xml: string): Effect.Effect<Wanted, DavXml.DavXmlError> =>
  Str.isEmpty(Str.trim(xml))
    ? Effect.succeed(allprop)
    : Effect.map(parseAs(xml, dav("propfind")), wantedOf);

/** A property to set to an element, or to remove. */
export type Update = Result.Result<Xml.XmlElement, QName>;

/** Reads a `PROPPATCH` body, in the order in which it is to be done. */
export const parsePropertyUpdate = (
  xml: string,
): Effect.Effect<ReadonlyArray<Update>, DavXml.DavXmlError> =>
  Effect.map(parseAs(xml, dav("propertyupdate")), ({ elements }) =>
    Arr.flatMap(elements, (instruction): ReadonlyArray<Update> => {
      const properties = propIn(instruction, dav("prop"));
      if (isNamed(dav("set"))(instruction)) {
        return Arr.map(properties, (property) => Result.succeed(property));
      }
      return isNamed(dav("remove"))(instruction)
        ? Arr.map(properties, ({ name }) => Result.fail(name))
        : [];
    }),
  );

/** Reads the properties in a `MKCOL` or `MKCALENDAR` body, which may be empty. */
export const parseMake = (xml: string, root: QName): Effect.Effect<Elements, DavXml.DavXmlError> =>
  Str.isEmpty(Str.trim(xml))
    ? Effect.succeed([])
    : Effect.map(parseAs(xml, root), (element) =>
        Arr.flatMap(element.childElements(dav("set")), (set) => propIn(set, dav("prop"))),
      );

/** A report that the server has, or `None` for another one. */
export type Report =
  | {
      readonly kind: "multiget";
      readonly of: "calendar" | "addressBook";
      readonly wanted: Wanted;
      readonly hrefs: ReadonlyArray<string>;
    }
  | {
      readonly kind: "sync";
      readonly wanted: Wanted;
      /** `""` for the first time. */
      readonly token: string;
      readonly limit: Option.Option<number>;
    };

const multiget =
  (of: "calendar" | "addressBook") =>
  (root: Xml.XmlElement): Report => ({
    kind: "multiget",
    of,
    wanted: wantedOf(root),
    hrefs: Arr.map(root.childElements(dav("href")), ({ textContent }) => Str.trim(textContent)),
  });

const sync = (root: Xml.XmlElement): Report => ({
  kind: "sync",
  wanted: wantedOf(root),
  token: Option.getOrElse(textIn(root, dav("sync-token")), () => ""),
  limit: Option.flatMap(root.child(dav("limit")), (limit) =>
    Option.filter(
      Option.flatMap(textIn(limit, dav("nresults")), Num.parse),
      (count) => Number.isSafeInteger(count) && count > 0,
    ),
  ),
});

const reports = {
  "{urn:ietf:params:xml:ns:caldav}calendar-multiget": /*#__PURE__*/ multiget("calendar"),
  "{urn:ietf:params:xml:ns:carddav}addressbook-multiget": /*#__PURE__*/ multiget("addressBook"),
  "{DAV:}sync-collection": sync,
};

export const parseReport = (
  xml: string,
): Effect.Effect<Option.Option<Report>, DavXml.DavXmlError> =>
  Effect.map(parse(xml), (root) =>
    Option.map(R.get<string, (root: Xml.XmlElement) => Report>(reports, root.name.clark), (read) =>
      read(root),
    ),
  );

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

/** A property's element: text, or elements by name or as they are. */
export const { propertyValue: value } = DavXml;

const reasons = {
  200: "OK",
  403: "Forbidden",
  404: "Not Found",
  424: "Failed Dependency",
  507: "Insufficient Storage",
};

const statusElement = (status: number) =>
  value(
    dav("status"),
    `HTTP/1.1 ${status} ${Option.getOrElse(R.get<string, string>(reasons, `${status}`), () => "Unknown")}`,
  );

const errorElement = (conditions: ReadonlyArray<QName | Xml.XmlElement>) =>
  value(dav("error"), conditions);

/**
 * Writes a body. A character that XML cannot hold is
 * replaced, so that one bad object does not hide the others.
 */
const write = (root: Xml.XmlElement): Effect.Effect<string, DavXml.DavXmlError> =>
  Effect.mapError(
    Xml.Writer.serialize(root, {
      declaration: true,
      invalid: "replace",
      prefixes: {
        D: "DAV:",
        C: "urn:ietf:params:xml:ns:caldav",
        CR: "urn:ietf:params:xml:ns:carddav",
        CS: "http://calendarserver.org/ns/",
      },
    }),
    failure,
  );

/** The text of a property that a client set, to keep it. */
export const writeProperty = (element: Xml.XmlElement) =>
  Effect.mapError(Xml.Writer.serialize(element), failure);

export const parseProperty = parse;

const responseElement = ({ href, propstats, status, error }: DavXml.Response): Xml.XmlElement =>
  value(dav("response"), [
    value(dav("href"), href),
    ...Arr.map(propstats, (propstat) =>
      value(dav("propstat"), [
        value(dav("prop"), propstat.props),
        statusElement(propstat.status),
        ...(propstat.error === undefined ? [] : [errorElement(propstat.error)]),
      ]),
    ),
    ...(status === undefined ? [] : [statusElement(status)]),
    ...(error === undefined ? [] : [errorElement(error)]),
  ]);

export const multistatus = ({ responses, syncToken }: DavXml.Multistatus) =>
  write(
    value(dav("multistatus"), [
      ...Arr.map(responses, responseElement),
      ...(syncToken === undefined ? [] : [value(dav("sync-token"), syncToken)]),
    ]),
  );

export const errorBody = (conditions: ReadonlyArray<QName | Xml.XmlElement>) =>
  write(errorElement(conditions));

const named = (elements: Elements, name: QName) => Arr.findFirst(elements, isNamed(name));

const emptied = (elements: Elements): Elements => Arr.map(elements, ({ name }) => value(name, []));

/**
 * What a response says about the properties of a resource. `common` are those
 * that a request for all of them gets.
 */
export const propstatsFor = (
  wanted: Wanted,
  has: Elements,
  isCommon: (element: Xml.XmlElement) => boolean,
): ReadonlyArray<DavXml.Propstat> => {
  if (wanted.kind === "propname") {
    return [{ props: emptied(has), status: 200 }];
  }
  if (wanted.kind === "allprop") {
    const others = Arr.filter(has, (element) => !isCommon(element));
    return [
      {
        props: [
          ...Arr.filter(has, isCommon),
          ...Arr.getSomes(Arr.map(wanted.include, ({ name }) => named(others, name))),
        ],
        status: 200,
      },
    ];
  }
  const [missing, props] = Arr.partition(wanted.prop, ({ name }) =>
    Option.match(named(has, name), {
      onNone: () => Result.succeed(value(name, [])),
      onSome: (element) => Result.fail(element),
    }),
  );
  return [
    ...(Arr.isReadonlyArrayNonEmpty(props) || Arr.isReadonlyArrayEmpty(missing)
      ? [{ props, status: 200 }]
      : []),
    ...(Arr.isReadonlyArrayNonEmpty(missing) ? [{ props: missing, status: 404 }] : []),
  ];
};
