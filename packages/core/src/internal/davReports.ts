// What CalDAV and CardDAV share on top of the WebDAV client: namespaced XML bodies,
// home discovery, collection listing and reading object resources out of a multistatus.
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as String from "effect/String";
import * as Name from "@thomasfosterau/effect-xml/Name";
import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as WebDav from "../WebDav.ts";
import { WebDavError, type Client } from "../WebDavClient.ts";

/** `getctag`, which CalDAV and CardDAV servers both answer. */
export const ctag = WebDav.propertyName("getctag", "http://calendarserver.org/ns/");

/** XML builders for one protocol: its namespace prefixes are declared on the root. */
export const xmlFor = (namespace: string, prefixes: ReadonlyArray<readonly [string, string]>) => {
  const element = (
    name: WebDav.PropertyName,
    children: ReadonlyArray<Xml.XmlNode> = [],
    attributes: ReadonlyArray<Xml.XmlAttribute> = [],
  ): Xml.XmlElement =>
    Xml.element(
      new Name.QName({
        prefix: Option.map(
          Array.findFirst(prefixes, ([uri]) => uri === name.namespace),
          ([, prefix]) => prefix,
        ),
        local: name.name,
        namespace: Option.some(name.namespace),
      }),
      attributes,
      children,
    );
  const own = (
    local: string,
    children: ReadonlyArray<Xml.XmlNode> = [],
    attributes: ReadonlyArray<Xml.XmlAttribute> = [],
  ) => element(WebDav.propertyName(local, namespace), children, attributes);
  const dav = (local: string, children: ReadonlyArray<Xml.XmlNode> = []) =>
    element(WebDav.propertyName(local), children);
  const document = (root: Xml.XmlElement): string =>
    `<?xml version="1.0" encoding="utf-8"?>${Xml.serialize(
      Xml.element(
        root.name,
        [
          ...Array.map(prefixes, ([uri, prefix]) => Xml.attr(`xmlns:${prefix}`, uri)),
          ...root.attributes,
        ],
        root.children,
      ),
    )}`;
  const prop = (names: ReadonlyArray<WebDav.PropertyName>) =>
    dav(
      "prop",
      Array.map(names, (name) => element(name)),
    );
  /** An extended `MKCOL` (RFC 5689) body making a collection of `resourceType`. */
  const mkcol = (resourceType: string, props: ReadonlyArray<Xml.XmlElement>) =>
    document(
      dav("mkcol", [
        dav("set", [
          dav("prop", [dav("resourcetype", [dav("collection"), own(resourceType)]), ...props]),
        ]),
      ]),
    );
  return { element, own, dav, document, prop, mkcol };
};

export const protocol = (label: string, message: string) =>
  new WebDavError({ reason: "Protocol", message: `${label}: ${message}`, status: Option.none() });

const isMember = (response: WebDav.DavResponse) => Option.isNone(response.status);

export const text = (
  response: WebDav.DavResponse,
  name: WebDav.PropertyName,
): Option.Option<string> =>
  Option.filter(
    Option.map(WebDav.property(response, name), (el) => String.trim(el.textContent)),
    String.isNonEmpty,
  );

const hrefsIn = (client: Client, response: WebDav.DavResponse, name: WebDav.PropertyName) =>
  Array.getSomes(
    Array.map(
      Option.match(WebDav.property(response, name), {
        onNone: Array.empty<Xml.XmlElement>,
        onSome: (el) => el.childElements(Option.some(WebDav.namespace), "href"),
      }),
      (href) => client.resolve(String.trim(href.textContent)),
    ),
  );

const pathOf = (client: Client, label: string, response: WebDav.DavResponse) =>
  Effect.fromOption(client.resolve(response.href), () =>
    protocol(label, "an href is outside the base URL"),
  );

const propfindOne = (client: Client, path: string, names: ReadonlyArray<WebDav.PropertyName>) =>
  Effect.flatMap(client.propfind(path, names, "0"), (status) =>
    Effect.fromOption(Array.findFirst(status.responses, isMember), () =>
      protocol(`WebDAV PROPFIND ${path}`, "the answer is empty"),
    ),
  );

/** The user's principal, then the homes its `homeSet` property names. */
export const discoverHomes = (
  client: Client,
  path: string,
  homeSet: WebDav.PropertyName,
  label: string,
) =>
  Effect.gen(function* () {
    const start = yield* propfindOne(client, path, [WebDav.properties.currentUserPrincipal]);
    const principal = yield* Effect.fromOption(
      Array.head(hrefsIn(client, start, WebDav.properties.currentUserPrincipal)),
      () => protocol(label, "no current-user-principal on the base URL"),
    );
    const found = yield* propfindOne(client, principal, [homeSet]);

    const homes = hrefsIn(client, found, homeSet);
    return Array.isReadonlyArrayNonEmpty(homes)
      ? { principal, homes }
      : yield* protocol(label, `the principal has no ${homeSet.name}`);
  });

/** The members of `home` whose resource type holds `{namespace}local`, read by `read`. */
export const collections = <A>(
  client: Client,
  home: string,
  names: ReadonlyArray<WebDav.PropertyName>,
  kind: WebDav.PropertyName,
  read: (response: WebDav.DavResponse, path: string) => A,
): Effect.Effect<ReadonlyArray<A>, WebDavError> =>
  Effect.flatMap(client.propfind(home, [WebDav.properties.resourceType, ...names], "1"), (status) =>
    Effect.forEach(
      Array.filter(
        status.responses,
        (response) =>
          isMember(response) &&
          Option.isSome(
            Option.flatMap(WebDav.property(response, WebDav.properties.resourceType), (el) =>
              el.child(Option.some(kind.namespace), kind.name),
            ),
          ),
      ),
      (response) =>
        Effect.map(pathOf(client, `WebDAV PROPFIND ${home}`, response), (path) =>
          read(response, path),
        ),
      { concurrency: 1 },
    ),
  );

/** An object resource read from a report: its path, entity tag, text and that text parsed. */
export interface DavObject<A, E> {
  readonly path: string;
  readonly etag: Option.Option<string>;
  readonly data: string;
  readonly parsed: Result.Result<A, E>;
}

/** The members of a report's multistatus that carry `data`, each parsed on its own. */
export const objectsOf = <A, E>(
  client: Client,
  label: string,
  body: string,
  data: WebDav.PropertyName,
  parse: (text: string) => Effect.Effect<A, E>,
): Effect.Effect<ReadonlyArray<DavObject<A, E>>, WebDavError> =>
  Effect.flatMap(
    Effect.mapError(WebDav.parseMultistatus(body), (error) => protocol(label, error.message)),
    (status) =>
      Effect.forEach(
        Array.filter(
          status.responses,
          (response) => isMember(response) && Option.isSome(text(response, data)),
        ),
        (response) =>
          Effect.gen(function* () {
            const path = yield* pathOf(client, label, response);

            const value = Option.getOrElse(
              Option.map(WebDav.property(response, data), (el) => el.textContent),
              () => "",
            );
            return {
              path,
              etag: text(response, WebDav.properties.etag),
              data: value,
              parsed: yield* Effect.result(parse(value)),
            };
          }),
        { concurrency: 1 },
      ),
  );

/** The href paths a multiget names, as the server sees them. */
export const hrefsFor = (client: Client, paths: ReadonlyArray<string>) =>
  Effect.forEach(paths, (path) => Effect.map(client.url(path), (url) => new URL(url).pathname), {
    concurrency: 1,
  });

const decoder = new TextDecoder();

/** One object resource by path, its text parsed. */
export const getObject = <A, E>(
  client: Client,
  path: string,
  parse: (text: string) => Effect.Effect<A, E>,
): Effect.Effect<DavObject<A, E>, WebDavError> =>
  Effect.flatMap(client.get(path), (file) => {
    const data = decoder.decode(file.body);
    return Effect.map(Effect.result(parse(data)), (parsed) => ({
      path,
      etag: file.etag,
      data,
      parsed,
    }));
  });
