/**
 * From what a user types (`fastmail.com`, `me@fastmail.com` or a URL) to their
 * calendars or address books: DNS and `/.well-known/` (RFC 6764), then the
 * user's principal (RFC 5397) and its home sets.
 *
 * This module needs `@thomasfosterau/effect-xml`, an optional peer dependency.
 * Import it from `@thomasfosterau/effect-ical/DavDiscovery`; the package root
 * does not export it.
 *
 * @module
 * @since 0.16.0
 */

import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Url from "effect/http/Url";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as DavXml from "./DavXml.ts";
import * as WebDav from "./WebDav.ts";

// ---------------------------------------------------------------------------
// DNS
// ---------------------------------------------------------------------------

/**
 * An `SRV` record: where a service of a domain runs.
 *
 * @since 0.16.0
 */
export interface ServiceRecord {
  /** The host. `""` or `"."` says that the domain does not offer the service. */
  readonly name: string;
  readonly port: number;
  /** Lower is tried first. */
  readonly priority: number;
  /** Among records of one priority, higher is tried first. */
  readonly weight: number;
}

/**
 * How {@link discover} looks up DNS records. A lookup that fails gives none.
 *
 * @since 0.16.0
 */
export interface Resolver {
  readonly services: (name: string) => Effect.Effect<ReadonlyArray<ServiceRecord>>;
  readonly texts: (name: string) => Effect.Effect<ReadonlyArray<string>>;
}

/**
 * The DNS lookups. By default there are none, as in a browser, and
 * {@link discover} goes straight to `/.well-known/`.
 *
 * @since 0.16.0
 */
export const DnsResolver: Context.Reference<Resolver> = /*#__PURE__*/ Context.Reference(
  "@thomasfosterau/effect-ical/DavDiscovery/DnsResolver",
  {
    defaultValue: (): Resolver => ({
      services: () => Effect.succeed([]),
      texts: () => Effect.succeed([]),
    }),
  },
);

/** The records of a lookup. Node also rejects when there are none. */
const lookup = <A>(query: () => Promise<ReadonlyArray<A>>): Effect.Effect<ReadonlyArray<A>> =>
  Effect.orElseSucceed(
    Effect.tryPromise({ try: query, catch: () => "NoRecords" as const }),
    () => [],
  );

/**
 * Make a resolver of Node's `node:dns/promises`, which Bun and Deno also have.
 *
 * @example
 * ```ts
 * import * as DavDiscovery from "@thomasfosterau/effect-ical/DavDiscovery"
 * import * as Effect from "effect/Effect"
 * import * as Dns from "node:dns/promises"
 *
 * const account = DavDiscovery.discover("me@fastmail.com", { service: "caldav" }).pipe(
 *   Effect.provideService(DavDiscovery.DnsResolver, DavDiscovery.nodeResolver(Dns)),
 * )
 * ```
 *
 * @since 0.16.0
 */
export const nodeResolver = (dns: {
  readonly resolveSrv: (name: string) => Promise<ReadonlyArray<ServiceRecord>>;
  readonly resolveTxt: (name: string) => Promise<ReadonlyArray<ReadonlyArray<string>>>;
}): Resolver => ({
  services: (name) => lookup(() => dns.resolveSrv(name)),
  texts: (name) =>
    Effect.map(
      lookup(() => dns.resolveTxt(name)),
      Array.map((chunks) => Array.join(chunks, "")),
    ),
});

// ---------------------------------------------------------------------------
// Results and errors
// ---------------------------------------------------------------------------

const Service = Schema.Literals(["caldav", "carddav"]);

/**
 * What a user has on a server. It is a schema, so that you can store the
 * account and skip discovery the next time.
 *
 * @since 0.16.0
 */
export const Account = Schema.Struct({
  service: Service,
  /** Where the server's WebDAV tree starts. */
  contextUrl: Schema.String,
  /** The URL of the user's principal. */
  principal: Schema.String,
  /** The URLs of the collections that hold the calendars or address books. */
  homes: Schema.Array(Schema.String),
  /** The user's addresses in `ATTENDEE` and `ORGANIZER`, if the server has them. */
  addresses: Schema.Array(Schema.String),
  /** The URL of the scheduling inbox (RFC 6638), if the server has one. */
  scheduleInbox: Schema.optionalKey(Schema.String),
  /** The URL of the scheduling outbox (RFC 6638), if the server has one. */
  scheduleOutbox: Schema.optionalKey(Schema.String),
});

/**
 * What a user has on a server.
 *
 * @since 0.16.0
 */
export type Account = typeof Account.Type;

/**
 * No account was found. `attempts` says what happened at each URL, in order: a
 * `status` of 401 means that the user name or password is wrong.
 *
 * @since 0.16.0
 */
export class DiscoveryError extends Schema.TaggedError<
  DiscoveryError,
  { readonly brand: unique symbol }
>()("DiscoveryError", {
  message: Schema.String,
  attempts: Schema.Array(
    Schema.Struct({
      url: Schema.String,
      reason: Schema.String,
      status: Schema.optionalKey(Schema.Int),
    }),
  ),
}) {}

/**
 * DNS says that the service runs only on hosts outside the domain. DNS can be
 * forged, and the next request may carry the user's password, so nothing was
 * sent. Ask the user, then try again with the host in `trustedHosts`.
 *
 * @since 0.16.0
 */
export class DiscoveryUntrustedHost extends Schema.TaggedError<
  DiscoveryUntrustedHost,
  { readonly brand: unique symbol }
>()("DiscoveryUntrustedHost", {
  message: Schema.String,
  domain: Schema.String,
  hosts: Schema.Array(Schema.String),
}) {}

// ---------------------------------------------------------------------------
// Where to look
// ---------------------------------------------------------------------------

const wellKnown = (service: Account["service"]): string => `/.well-known/${service}`;

const noAccount = (message: string): DiscoveryError =>
  new DiscoveryError({ message, attempts: [] });

/** What the user typed: a domain, or a URL with a port or a path of its own. */
interface Start {
  readonly href: string;
  readonly origin: string;
  readonly hostname: string;
  readonly isRoot: boolean;
  readonly isDomain: boolean;
  readonly isSecure: boolean;
}

const parseServer = (server: string): Result.Result<Start, DiscoveryError> => {
  const text = String.trim(server);
  const address = text.includes("://") ? text : `https://${text.slice(text.lastIndexOf("@") + 1)}`;
  return Url.fromString(address).pipe(
    Result.mapError(() => undefined),
    Result.filterOrFail(
      ({ protocol }) => protocol === "https:" || protocol === "http:",
      () => undefined,
    ),
    Result.map(({ hostname, origin, pathname, port, protocol, search }) => {
      const isRoot = pathname === "/" && search === "";
      const isSecure = protocol === "https:";
      return {
        // Without a user name and password, which `fetch` refuses in a URL.
        href: `${origin}${pathname}${search}`,
        origin,
        hostname,
        isRoot,
        isDomain: isRoot && isSecure && port === "",
        isSecure,
      };
    }),
    Result.mapError(() => noAccount(`"${server}" is not a domain, an email address or a URL`)),
  );
};

const byPreference: Order.Order<ServiceRecord> = /*#__PURE__*/ Order.combine(
  /*#__PURE__*/ Order.mapInput(Order.Number, ({ priority }: ServiceRecord) => priority),
  /*#__PURE__*/ Order.mapInput(
    /*#__PURE__*/ Order.flip(Order.Number),
    ({ weight }: ServiceRecord) => weight,
  ),
);

const hostOf = ({ name }: ServiceRecord): string => String.toLowerCase(name.replace(/\.$/, ""));

const isWithin =
  (domain: string) =>
  (host: string): boolean =>
    host === domain || host.endsWith(`.${domain}`);

/** The path a `TXT` record gives (RFC 6764 §4). */
const pathOf = (texts: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.take(
    Array.map(
      Array.filter(texts, (text) => String.toLowerCase(text).startsWith("path=/")),
      String.slice("path=".length),
    ),
    1,
  );

/** The URLs to try for a domain that has `SRV` records. */
const fromRecords = (
  records: ReadonlyArray<ServiceRecord>,
  domain: string,
  { service, trustedHosts = [] }: Options,
): Effect.Effect<ReadonlyArray<string>, DiscoveryError | DiscoveryUntrustedHost> =>
  Effect.gen(function* () {
    const offered = Array.filter(Array.sort(records, byPreference), (record) =>
      String.isNonEmpty(hostOf(record)),
    );
    if (Array.isArrayEmpty(offered)) {
      return yield* noAccount(`${domain} says that it does not offer ${service}`);
    }
    const trusted = Array.filter(
      offered,
      (record) =>
        isWithin(domain)(hostOf(record)) ||
        Array.contains(Array.map(trustedHosts, String.toLowerCase), hostOf(record)),
    );
    if (Array.isArrayEmpty(trusted)) {
      const hosts = Array.dedupe(Array.map(offered, hostOf));
      return yield* new DiscoveryUntrustedHost({
        message: `${domain} points to another domain for ${service}: ${Array.join(hosts, ", ")}`,
        domain,
        hosts,
      });
    }
    const resolver = yield* DnsResolver;
    const path = pathOf(yield* resolver.texts(`_${service}s._tcp.${domain}`));

    return Array.flatMap(trusted, (record) =>
      Array.map(
        [...path, wellKnown(service), "/"],
        (at) => `https://${hostOf(record)}:${record.port}${at}`,
      ),
    );
  });

/** The URLs to try, best first. */
const candidates = (
  { href, hostname, isDomain, isRoot, origin }: Start,
  options: Options,
): Effect.Effect<ReadonlyArray<string>, DiscoveryError | DiscoveryUntrustedHost> =>
  Effect.gen(function* () {
    const { service } = options;
    const resolver = yield* DnsResolver;
    // Only the record for TLS: `_caldav` without the `s` is for plain HTTP.
    const records = isDomain ? yield* resolver.services(`_${service}s._tcp.${hostname}`) : [];

    return Array.isReadonlyArrayNonEmpty(records)
      ? yield* fromRecords(records, hostname, options)
      : [...(isRoot ? [] : [href]), `${origin}${wellKnown(service)}`, `${origin}/`];
  });

// ---------------------------------------------------------------------------
// The account at a URL
// ---------------------------------------------------------------------------

/** Why there is no account at a URL that did answer. */
class NoAccountHere extends Schema.TaggedError<NoAccountHere, { readonly brand: unique symbol }>()(
  "NoAccountHere",
  { message: Schema.String },
) {}

const homeSets = {
  caldav: DavXml.calendarHomeSet,
  carddav: DavXml.addressBookHomeSet,
};

/**
 * Fails for a plain HTTP URL when the user started from HTTPS: some servers
 * behind a proxy link or redirect to themselves over HTTP.
 */
const checkSecure = (url: string, isSecure: boolean): Effect.Effect<void, NoAccountHere> =>
  isSecure && !url.startsWith("https:")
    ? new NoAccountHere({ message: `The server leads to ${url}, which is not secure` })
    : Effect.void;

/** Reads the properties of one resource. */
const readResource = (url: string, service: Account["service"], isSecure: boolean) =>
  Effect.gen(function* () {
    yield* checkSecure(url, isSecure);
    const dav = yield* WebDav.WebDav;
    const { responses } = yield* dav.propfind(url, {
      prop: [
        DavXml.currentUserPrincipal,
        homeSets[service],
        DavXml.calendarUserAddresses,
        DavXml.scheduleInbox,
        DavXml.scheduleOutbox,
      ],
    });
    const resource = yield* Option.match(Array.head(responses), {
      onNone: () => new NoAccountHere({ message: "The server says nothing about this URL" }),
      onSome: (first) => Effect.succeed(first),
    });
    // The request may have been redirected.
    yield* checkSecure(resource.url, isSecure);

    return resource;
  });

const read = <A>(resource: WebDav.Resource, property: DavXml.Property<A>) =>
  Effect.fromResult(DavXml.readProperty(resource, property));

const readHref = (resource: WebDav.Resource, property: DavXml.Property<Option.Option<string>>) =>
  Effect.map(read(resource, property), (href) =>
    Option.map(Option.flatten(href), (value) => WebDav.resolveUrl(value, resource.url)),
  );

const accountAt = (url: string, service: Account["service"], isSecure: boolean) =>
  Effect.gen(function* () {
    const context = yield* readResource(url, service, isSecure);
    const principal = yield* Option.match(yield* readHref(context, DavXml.currentUserPrincipal), {
      // The user may have typed the URL of the principal itself.
      onNone: () => Effect.succeed(context),
      onSome: (href) => readResource(href, service, isSecure),
    });
    const homes = Array.map(
      Option.getOrElse(yield* read(principal, homeSets[service]), () => []),
      (href) => WebDav.resolveUrl(href, principal.url),
    );
    if (Array.isReadonlyArrayEmpty(homes)) {
      return yield* new NoAccountHere({
        message: `The server gives no ${service} home for the user`,
      });
    }
    yield* Effect.forEach(homes, (home) => checkSecure(home, isSecure), {
      concurrency: 1,
      discard: true,
    });
    const account: Account = {
      service,
      contextUrl: context.url,
      principal: principal.url,
      homes,
      addresses: Option.getOrElse(yield* read(principal, DavXml.calendarUserAddresses), () => []),
      ...Record.getSomes({
        scheduleInbox: yield* readHref(principal, DavXml.scheduleInbox),
        scheduleOutbox: yield* readHref(principal, DavXml.scheduleOutbox),
      }),
    };

    return account;
  });

const statusOf = (error: Effect.Error<ReturnType<typeof accountAt>>): Option.Option<number> =>
  Predicate.hasProperty(error, "status") && Predicate.isNumber(error.status)
    ? Option.some(error.status)
    : Option.none();

/**
 * What to look for, and where it may be.
 *
 * @since 0.16.0
 */
export interface Options {
  /** Calendars or address books. */
  readonly service: Account["service"];
  /** Hosts outside the domain that DNS may point to. */
  readonly trustedHosts?: ReadonlyArray<string>;
}

/**
 * Find a user's account from a domain, an email address or a URL. The
 * `HttpClient` under the {@link WebDav.WebDav} service must sign the user in.
 *
 * It looks up DNS for a domain (see {@link DnsResolver}), and then tries each
 * place the server may be until one has an account. It uses HTTPS unless
 * `server` is an `http://` URL, and rejects a server that leads from HTTPS to
 * plain HTTP.
 *
 * @since 0.16.0
 */
export const discover: (
  server: string,
  options: Options,
) => Effect.Effect<Account, DiscoveryError | DiscoveryUntrustedHost, WebDav.WebDav> = Effect.fn(
  "DavDiscovery.discover",
)(function* (server: string, options: Options) {
  const start = yield* Effect.fromResult(parseServer(server));
  const urls = yield* candidates(start, options);
  const attempt = (
    remaining: ReadonlyArray<string>,
    attempts: DiscoveryError["attempts"],
  ): Effect.Effect<Account, DiscoveryError, WebDav.WebDav> =>
    Array.matchLeft(remaining, {
      onEmpty: () =>
        Effect.fail(
          new DiscoveryError({
            message: `No ${options.service} account found for ${server}`,
            attempts,
          }),
        ),
      onNonEmpty: (url, rest) =>
        accountAt(url, options.service, start.isSecure).pipe(
          Effect.catch((error) =>
            attempt(rest, [
              ...attempts,
              { url, reason: error.message, ...Record.getSomes({ status: statusOf(error) }) },
            ]),
          ),
        ),
    });
  return yield* attempt(Array.dedupe(urls), []);
});
