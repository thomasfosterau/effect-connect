/**
 * The other side of `DavXml`, for a server: readers for the bodies of
 * requests, and writers for those of responses.
 */

import * as Xml from "@thomasfosterau/effect-xml/Xml";
import type { QName } from "@thomasfosterau/effect-xml/Name";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as String from "effect/String";
import * as DavXml from "../DavXml.ts";

const { dav, caldav, carddav } = DavXml;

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
  Option.map(element.child(name), ({ textContent }) => String.trim(textContent));

/** Which properties a request asks for. */
export type Wanted =
  | { readonly kind: "prop"; readonly prop: Elements }
  | { readonly kind: "allprop"; readonly include: Elements }
  | { readonly kind: "propname" };

const allprop: Wanted = { kind: "allprop", include: [] };

const propIn = (element: Xml.XmlElement, name: QName): Elements =>
  Array.flatMap(element.childElements(name), ({ elements }) => elements);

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
  String.isEmpty(String.trim(xml))
    ? Effect.succeed(allprop)
    : Effect.map(parseAs(xml, dav("propfind")), wantedOf);

/** A property to set to an element, or to remove. */
export type Update = Result.Result<Xml.XmlElement, QName>;

/** Reads a `PROPPATCH` body, in the order in which it is to be done. */
export const parsePropertyUpdate = (
  xml: string,
): Effect.Effect<ReadonlyArray<Update>, DavXml.DavXmlError> =>
  Effect.map(parseAs(xml, dav("propertyupdate")), ({ elements }) =>
    Array.flatMap(elements, (instruction): ReadonlyArray<Update> => {
      const properties = propIn(instruction, dav("prop"));
      if (isNamed(dav("set"))(instruction)) {
        return Array.map(properties, (property) => Result.succeed(property));
      }
      return isNamed(dav("remove"))(instruction)
        ? Array.map(properties, ({ name }) => Result.fail(name))
        : [];
    }),
  );

/** Reads the properties in a `MKCOL` or `MKCALENDAR` body, which may be empty. */
export const parseMake = (xml: string, root: QName): Effect.Effect<Elements, DavXml.DavXmlError> =>
  String.isEmpty(String.trim(xml))
    ? Effect.succeed([])
    : Effect.map(parseAs(xml, root), (element) =>
        Array.flatMap(element.childElements(dav("set")), (set) => propIn(set, dav("prop"))),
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
    }
  | {
      readonly kind: "calendarQuery";
      readonly wanted: Wanted;
      /** `None` when it is not written as it should be. */
      readonly filter: Option.Option<DavXml.CompFilter>;
      readonly timezone: Option.Option<string>;
    }
  | {
      readonly kind: "cardQuery";
      readonly wanted: Wanted;
      /** `None` when they are not written as they should be. */
      readonly filters: Option.Option<ReadonlyArray<DavXml.CardPropFilter>>;
      readonly test: "anyof" | "allof";
      readonly limit: Option.Option<number>;
    }
  | { readonly kind: "freeBusy"; readonly timeRange: DavXml.TimeRange };

const multiget =
  (of: "calendar" | "addressBook") =>
  (root: Xml.XmlElement): Report => ({
    kind: "multiget",
    of,
    wanted: wantedOf(root),
    hrefs: Array.map(root.childElements(dav("href")), ({ textContent }) =>
      String.trim(textContent),
    ),
  });

const limitIn = (root: Xml.XmlElement, ns: Xml.Ns.Namespace): Option.Option<number> =>
  Option.flatMap(root.child(ns("limit")), (limit) =>
    Option.filter(
      Option.flatMap(textIn(limit, ns("nresults")), Number.parse),
      (count) => globalThis.Number.isSafeInteger(count) && count > 0,
    ),
  );

const sync = (root: Xml.XmlElement): Report => ({
  kind: "sync",
  wanted: wantedOf(root),
  token: Option.getOrElse(textIn(root, dav("sync-token")), () => ""),
  limit: limitIn(root, dav),
});

// Filters. A `None` anywhere makes the whole filter one.

const nameOf = (element: Xml.XmlElement): Option.Option<string> => element.attribute("name");

/** Reads every one of the elements with this name. */
const readAll = <A>(
  parent: Xml.XmlElement,
  name: QName,
  read: (element: Xml.XmlElement) => Option.Option<A>,
): Option.Option<ReadonlyArray<A>> => Option.all(Array.map(parent.childElements(name), read));

/** `Some` of nothing without the element, and `None` for one that is wrong. */
const readOne = <A>(
  parent: Xml.XmlElement,
  name: QName,
  read: (element: Xml.XmlElement) => Option.Option<A>,
): Option.Option<Option.Option<A>> =>
  Option.match(parent.child(name), {
    onNone: () => Option.some(Option.none()),
    onSome: (element) => Option.map(read(element), Option.some),
  });

const timeRangeOf = (element: Xml.XmlElement): DavXml.TimeRange =>
  Record.getSomes({ start: element.attribute("start"), end: element.attribute("end") });

const readRange = (parent: Xml.XmlElement) =>
  readOne(parent, caldav("time-range"), (element) => Option.some(timeRangeOf(element)));

/** `false` is left out: it is what the filter means without it. */
const isNotDefined = (parent: Xml.XmlElement, ns: Xml.Ns.Namespace) =>
  Option.isSome(parent.child(ns("is-not-defined"))) ? { isNotDefined: true } : {};

const matchTypes = ["equals", "contains", "starts-with", "ends-with"] as const;

const textMatchOf = (element: Xml.XmlElement): Option.Option<DavXml.CardTextMatch> =>
  Option.map(
    Option.match(element.attribute("match-type"), {
      onNone: () => Option.some<(typeof matchTypes)[number]>("contains"),
      onSome: (type) => Array.findFirst(matchTypes, (known) => known === type),
    }),
    (matchType) => ({
      text: element.textContent,
      matchType,
      negate: Option.contains(element.attribute("negate-condition"), "yes"),
      ...Record.getSomes({ collation: element.attribute("collation") }),
    }),
  );

const paramFilterOf =
  (ns: Xml.Ns.Namespace) =>
  (element: Xml.XmlElement): Option.Option<DavXml.ParamFilter<DavXml.CardTextMatch>> =>
    Option.map(
      Option.all({
        name: nameOf(element),
        textMatch: readOne(element, ns("text-match"), textMatchOf),
      }),
      ({ name, textMatch }) => ({
        name,
        ...isNotDefined(element, ns),
        ...Record.getSomes({ textMatch }),
      }),
    );

const propFilterOf = (element: Xml.XmlElement): Option.Option<DavXml.PropFilter> =>
  Option.map(
    Option.all({
      name: nameOf(element),
      textMatch: readOne(element, caldav("text-match"), textMatchOf),
      timeRange: readRange(element),
      paramFilters: readAll(element, caldav("param-filter"), paramFilterOf(caldav)),
    }),
    ({ name, textMatch, timeRange, paramFilters }) => ({
      name,
      paramFilters,
      ...isNotDefined(element, caldav),
      ...Record.getSomes({ textMatch }),
      ...Record.getSomes({ timeRange }),
    }),
  );

const compFilterOf = (element: Xml.XmlElement): Option.Option<DavXml.CompFilter> =>
  Option.map(
    Option.all({
      name: nameOf(element),
      timeRange: readRange(element),
      propFilters: readAll(element, caldav("prop-filter"), propFilterOf),
      compFilters: readAll(element, caldav("comp-filter"), compFilterOf),
    }),
    ({ name, timeRange, propFilters, compFilters }) => ({
      name,
      propFilters,
      compFilters,
      ...isNotDefined(element, caldav),
      ...Record.getSomes({ timeRange }),
    }),
  );

const testOf = (element: Xml.XmlElement): "anyof" | "allof" =>
  Option.contains(element.attribute("test"), "allof") ? "allof" : "anyof";

const cardFilterOf = (element: Xml.XmlElement): Option.Option<DavXml.CardPropFilter> =>
  Option.map(
    Option.all({
      name: nameOf(element),
      textMatches: readAll(element, carddav("text-match"), textMatchOf),
      paramFilters: readAll(element, carddav("param-filter"), paramFilterOf(carddav)),
    }),
    (conditions) => ({
      ...conditions,
      test: testOf(element),
      ...isNotDefined(element, carddav),
    }),
  );

const calendarQuery = (root: Xml.XmlElement): Report => ({
  kind: "calendarQuery",
  wanted: wantedOf(root),
  filter: Option.flatMap(
    Option.flatMap(root.child(caldav("filter")), (filter) => filter.child(caldav("comp-filter"))),
    compFilterOf,
  ),
  timezone: Option.map(root.child(caldav("timezone")), ({ textContent }) => textContent),
});

const cardQuery = (root: Xml.XmlElement): Report => {
  const filter = root.child(carddav("filter"));
  return {
    kind: "cardQuery",
    wanted: wantedOf(root),
    filters: Option.flatMap(filter, (element) =>
      readAll(element, carddav("prop-filter"), cardFilterOf),
    ),
    test: Option.match(filter, { onNone: () => "anyof", onSome: testOf }),
    limit: limitIn(root, carddav),
  };
};

const freeBusy = (root: Xml.XmlElement): Report => ({
  kind: "freeBusy",
  timeRange: Option.match(root.child(caldav("time-range")), {
    onNone: () => ({}),
    onSome: timeRangeOf,
  }),
});

/** The part of each calendar object to give: its occurrences in a time, or fewer changed ones. */
export interface Part {
  readonly kind: "expand" | "limit-recurrence-set";
  readonly timeRange: DavXml.TimeRange;
}

export const partIn = (wanted: Wanted): Option.Option<Part> =>
  Option.flatMap(
    wanted.kind === "prop" ? named(wanted.prop, caldav("calendar-data")) : Option.none(),
    (data) =>
      Array.head(
        Array.getSomes(
          Array.map(["expand", "limit-recurrence-set"] as const, (kind) =>
            Option.map(data.child(caldav(kind)), (element): Part => ({
              kind,
              timeRange: timeRangeOf(element),
            })),
          ),
        ),
      ),
  );

const reports = {
  "{urn:ietf:params:xml:ns:caldav}calendar-multiget": /*#__PURE__*/ multiget("calendar"),
  "{urn:ietf:params:xml:ns:carddav}addressbook-multiget": /*#__PURE__*/ multiget("addressBook"),
  "{urn:ietf:params:xml:ns:caldav}calendar-query": calendarQuery,
  "{urn:ietf:params:xml:ns:caldav}free-busy-query": freeBusy,
  "{urn:ietf:params:xml:ns:carddav}addressbook-query": cardQuery,
  "{DAV:}sync-collection": sync,
};

export const parseReport = (
  xml: string,
): Effect.Effect<Option.Option<Report>, DavXml.DavXmlError> =>
  Effect.map(parse(xml), (root) =>
    Option.map(
      Record.get<string, (root: Xml.XmlElement) => Report>(reports, root.name.clark),
      (read) => read(root),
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
    `HTTP/1.1 ${status} ${Option.getOrElse(Record.get<string, string>(reasons, `${status}`), () => "Unknown")}`,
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
    ...Array.map(propstats, (propstat) =>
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
      ...Array.map(responses, responseElement),
      ...(syncToken === undefined ? [] : [value(dav("sync-token"), syncToken)]),
    ]),
  );

export const errorBody = (conditions: ReadonlyArray<QName | Xml.XmlElement>) =>
  write(errorElement(conditions));

const named = (elements: Elements, name: QName) => Array.findFirst(elements, isNamed(name));

const emptied = (elements: Elements): Elements =>
  Array.map(elements, ({ name }) => value(name, []));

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
    const others = Array.filter(has, (element) => !isCommon(element));
    return [
      {
        props: [
          ...Array.filter(has, isCommon),
          ...Array.getSomes(Array.map(wanted.include, ({ name }) => named(others, name))),
        ],
        status: 200,
      },
    ];
  }
  const [missing, props] = Array.partition(wanted.prop, ({ name }) =>
    Option.match(named(has, name), {
      onNone: () => Result.succeed(value(name, [])),
      onSome: (element) => Result.fail(element),
    }),
  );
  return [
    ...(Array.isReadonlyArrayNonEmpty(props) || Array.isReadonlyArrayEmpty(missing)
      ? [{ props, status: 200 }]
      : []),
    ...(Array.isReadonlyArrayNonEmpty(missing) ? [{ props: missing, status: 404 }] : []),
  ];
};
