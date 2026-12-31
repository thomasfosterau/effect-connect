/**
 * `DavDiscovery`: where it looks for a server and in what order, what it reads
 * from the principal, and which hosts it refuses. Integration tests with a
 * stub `HttpClient` that plays the server, and stub DNS records.
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import { assert, describe, expect, it } from "vite-plus/test";
import * as DavDiscovery from "../src/DavDiscovery.ts";
import * as WebDav from "../src/WebDav.ts";
import { runTest } from "./helpers/effect.ts";

/** What the servers answer, by URL: a redirect, or the properties of the resource. */
type Site = Readonly<Record<string, { readonly location: string } | string>>;

const answer = (site: Site, url: string): Response =>
  Option.match(Record.get(site, url), {
    onNone: () => new Response("no", { status: url.includes("locked") ? 401 : 404 }),
    onSome: (entry) =>
      Predicate.isString(entry)
        ? new Response(
            `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:r="urn:ietf:params:xml:ns:carddav">
              ${entry === "" ? "" : `<d:response><d:href>${new URL(url).pathname}</d:href><d:propstat><d:prop>${entry}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`}
            </d:multistatus>`,
            { status: 207 },
          )
        : new Response(null, { status: 301, headers: entry }),
  });

const principalAt = (href: string) =>
  `<d:current-user-principal><d:href>${href}</d:href></d:current-user-principal>`;
const calendarsAt = (...hrefs: ReadonlyArray<string>) =>
  `<c:calendar-home-set>${Array.join(
    Array.map(hrefs, (href) => `<d:href>${href}</d:href>`),
    "",
  )}</c:calendar-home-set>`;

const service = (name: string, priority = 0, weight = 0, port = 443) => ({
  name,
  port,
  priority,
  weight,
});

const run = async (
  server: string,
  site: Site,
  {
    dns = {},
    ...options
  }: Partial<DavDiscovery.Options> & {
    readonly dns?: {
      readonly srv?: ReadonlyArray<DavDiscovery.ServiceRecord>;
      readonly txt?: ReadonlyArray<ReadonlyArray<string>>;
    };
  } = {},
) => {
  const requested: Array<string> = [];
  const queried: Array<string> = [];
  const records = <A>(name: string, found?: ReadonlyArray<A>) => {
    queried.push(name);
    return found === undefined ? Promise.reject({ code: "ENOTFOUND" }) : Promise.resolve(found);
  };
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      requested.push(request.url);
      return HttpClientResponse.fromWeb(request, answer(site, request.url));
    }),
  );
  const result = await runTest(
    Effect.gen(function* () {
      const dav = yield* WebDav.make({ baseUrl: "https://unused.example/" });
      return yield* DavDiscovery.discover(server, { service: "caldav", ...options }).pipe(
        Effect.result,
        Effect.provideService(WebDav.WebDav, dav),
      );
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.provideService(
        DavDiscovery.DnsResolver,
        DavDiscovery.nodeResolver({
          resolveSrv: (name) => records(name, dns.srv),
          resolveTxt: (name) => records(name, dns.txt),
        }),
      ),
    ),
  );
  return { result, requested, queried };
};

const account = (result: Result.Result<DavDiscovery.Account, unknown>) => {
  assert(Result.isSuccess(result));
  return result.success;
};

const failure = <E>(result: Result.Result<unknown, E>) => {
  assert(Result.isFailure(result));
  return result.failure;
};

/** A server with everything at the paths of one user. */
const siteAt = (origin: string) => ({
  [`${origin}/.well-known/caldav`]: { location: "/dav/" },
  [`${origin}/dav/`]: principalAt("/dav/me/"),
  [`${origin}/dav/me/`]: calendarsAt("/dav/me/cal/"),
});

describe("discover", () => {
  it("goes from an email address to the homes, through DNS and a redirect", async () => {
    const { result, requested, queried } = await run(
      "me@example.com",
      {
        ...siteAt("https://dav.example.com"),
        "https://dav.example.com/dav/me/": `${calendarsAt("cal/", "https://shared.example.com/team/")}
          <c:calendar-user-address-set><d:href>mailto:me@example.com</d:href></c:calendar-user-address-set>
          <c:schedule-inbox-URL><d:href>/dav/me/inbox/</d:href></c:schedule-inbox-URL>
          <c:schedule-outbox-URL><d:href>/dav/me/outbox/</d:href></c:schedule-outbox-URL>`,
      },
      { dns: { srv: [service("dav.example.com")] } },
    );
    expect(queried).toEqual(["_caldavs._tcp.example.com", "_caldavs._tcp.example.com"]);
    expect(requested).toEqual([
      "https://dav.example.com/.well-known/caldav",
      "https://dav.example.com/dav/",
      "https://dav.example.com/dav/me/",
    ]);
    expect(account(result)).toEqual({
      service: "caldav",
      contextUrl: "https://dav.example.com/dav/",
      principal: "https://dav.example.com/dav/me/",
      homes: ["https://dav.example.com/dav/me/cal/", "https://shared.example.com/team/"],
      addresses: ["mailto:me@example.com"],
      scheduleInbox: "https://dav.example.com/dav/me/inbox/",
      scheduleOutbox: "https://dav.example.com/dav/me/outbox/",
    });
  });

  it("follows a redirect to another host", async () => {
    const { result } = await run("example.com", {
      "https://example.com/.well-known/caldav": { location: "https://p01.example.net/" },
      "https://p01.example.net/": principalAt("/1/principal/"),
      "https://p01.example.net/1/principal/": calendarsAt("https://p42.example.net/1/calendars/"),
    });
    expect(account(result)).toMatchObject({
      contextUrl: "https://p01.example.net/",
      principal: "https://p01.example.net/1/principal/",
      homes: ["https://p42.example.net/1/calendars/"],
    });
  });

  it("finds address books", async () => {
    const { result, queried } = await run(
      "example.com",
      {
        "https://example.com/.well-known/carddav": principalAt("/me/"),
        "https://example.com/me/":
          "<r:addressbook-home-set><d:href>/me/cards/</d:href></r:addressbook-home-set>",
      },
      { service: "carddav" },
    );
    expect(queried).toEqual(["_carddavs._tcp.example.com"]);
    expect(account(result)).toMatchObject({
      service: "carddav",
      homes: ["https://example.com/me/cards/"],
      addresses: [],
    });
  });

  it("tries a URL as it is first, without a DNS lookup or its credentials", async () => {
    const { result, requested, queried } = await run("https://me:secret@example.com:8443/dav/", {
      "https://example.com:8443/dav/": principalAt("/dav/me/"),
      "https://example.com:8443/dav/me/": calendarsAt("/dav/me/cal/"),
    });
    expect(Result.isSuccess(result)).toBe(true);
    expect(requested[0]).toBe("https://example.com:8443/dav/");
    expect(queried).toEqual([]);
  });

  it("takes the URL of a principal", async () => {
    const { result, requested } = await run("https://example.com/me/", {
      "https://example.com/me/": `<d:current-user-principal><d:unauthenticated/></d:current-user-principal>${calendarsAt("/me/cal/")}`,
    });
    expect(account(result).principal).toBe("https://example.com/me/");
    expect(requested).toHaveLength(1);
  });
});

describe("DNS records", () => {
  it("tries the hosts by priority, then weight, each at the TXT path first", async () => {
    const { result, requested } = await run(
      "example.com",
      {},
      {
        dns: {
          srv: [
            service("c.example.com", 20),
            service("b.example.com.", 10, 1, 8443),
            service("A.example.com", 10, 5),
          ],
          txt: [["v=1"], ["path=", "/dav/"]],
        },
      },
    );
    expect(failure(result)).toMatchObject({ _tag: "DiscoveryError" });
    expect(requested).toEqual([
      "https://a.example.com/dav/",
      "https://a.example.com/.well-known/caldav",
      "https://a.example.com/",
      "https://b.example.com:8443/dav/",
      "https://b.example.com:8443/.well-known/caldav",
      "https://b.example.com:8443/",
      "https://c.example.com/dav/",
      "https://c.example.com/.well-known/caldav",
      "https://c.example.com/",
    ]);
  });

  it("sends nothing to a host outside the domain, unless it is trusted", async () => {
    const site = siteAt("https://dav.example.net");
    const dns = { srv: [service("dav.example.net"), service("notexample.com")] };
    const refused = await run("example.com", site, { dns });
    expect(refused.requested).toEqual([]);
    expect(failure(refused.result)).toMatchObject({
      _tag: "DiscoveryUntrustedHost",
      domain: "example.com",
      hosts: ["dav.example.net", "notexample.com"],
    });
    const trusted = await run("example.com", site, { dns, trustedHosts: ["DAV.example.net"] });
    expect(account(trusted.result).homes).toEqual(["https://dav.example.net/dav/me/cal/"]);
  });

  it("stops when the domain says that it does not offer the service", async () => {
    const { result, requested } = await run("example.com", siteAt("https://example.com"), {
      dns: { srv: [service("")] },
    });
    expect(failure(result)).toMatchObject({ _tag: "DiscoveryError", attempts: [] });
    expect(requested).toEqual([]);
  });

  it("needs no resolver", async () => {
    const { services, texts } = await runTest(DavDiscovery.DnsResolver);
    expect(await runTest(Effect.zip(services("x"), texts("x")))).toEqual([[], []]);
  });
});

describe("failures", () => {
  it("says what happened at each URL", async () => {
    const { result } = await run("https://example.com/locked/", {
      "https://example.com/.well-known/caldav": "",
      "https://example.com/": principalAt("/me/"),
      "https://example.com/me/": calendarsAt(),
    });
    const error = failure(result);
    assert("attempts" in error);
    expect(Array.map(error.attempts, ({ url, status }) => [url, status])).toEqual([
      ["https://example.com/locked/", 401],
      ["https://example.com/.well-known/caldav", undefined],
      ["https://example.com/", undefined],
    ]);
    expect(error.attempts[1]?.reason).toContain("says nothing");
    expect(error.attempts[2]?.reason).toContain("no caldav home");
  });

  it("does not go from HTTPS to a link over plain HTTP", async () => {
    const { result, requested } = await run("example.com", {
      "https://example.com/.well-known/caldav": principalAt("http://example.com/me/"),
      "http://example.com/me/": calendarsAt("/me/cal/"),
    });
    expect(Result.isFailure(result)).toBe(true);
    expect(requested).not.toContain("http://example.com/me/");
  });

  it.each<[string, Site]>([
    [
      "a redirect",
      {
        "https://example.com/.well-known/caldav": { location: "http://example.com/me/" },
        "http://example.com/me/": calendarsAt("https://example.com/me/cal/"),
      },
    ],
    [
      "a home",
      { "https://example.com/.well-known/caldav": calendarsAt("http://example.com/me/cal/") },
    ],
  ])("rejects %s that goes from HTTPS to plain HTTP", async (_, site) => {
    const error = failure((await run("example.com", site)).result);
    assert("attempts" in error);
    expect(error.attempts[0]?.reason).toContain("not secure");
  });

  it("uses plain HTTP when the user asks for it", async () => {
    const { result } = await run("http://localhost:5232", siteAt("http://localhost:5232"));
    expect(account(result).homes).toEqual(["http://localhost:5232/dav/me/cal/"]);
  });

  it.each(["", "ftp://example.com", "not a host"])("refuses %j", async (server) => {
    const { result, requested } = await run(server, {});
    expect(failure(result)).toMatchObject({ _tag: "DiscoveryError", attempts: [] });
    expect(requested).toEqual([]);
  });
});
