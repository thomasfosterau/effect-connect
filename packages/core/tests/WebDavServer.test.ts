// The WebDAV server over the in-memory store, driven by the WebDAV client and by raw requests.

import { describe, expect, layer, type Vitest } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as DavStore from "../src/DavStore.ts";
import * as WebDav from "../src/WebDav.ts";
import * as WebDavClient from "../src/WebDavClient.ts";
import * as WebDavServer from "../src/WebDavServer.ts";

const BASE = "https://dav.example.test/dav";

class Unreadable extends Schema.TaggedError<Unreadable, { readonly brand: unique symbol }>()(
  "Unreadable",
  {},
) {}

const classOne = Layer.effect(
  DavStore.DavStore,
  Effect.map(DavStore.makeMemory(), (store) => ({
    ...store,
    locks: Option.none(),
    changes: Option.none(),
  })),
);

const server = (
  options: WebDavServer.Options = {},
  store: Layer.Layer<DavStore.DavStore> = DavStore.DavStore.layerMemory,
) => {
  const { handler } = HttpRouter.toWebHandler(
    WebDavServer.layer({ mount: "/dav", ...options }).pipe(Layer.provide(store)),
    { disableLogger: true },
  );
  const fetch: typeof globalThis.fetch = async (input, init) => handler(new Request(input, init));
  const clientLayer = WebDavClient.WebDavClient.layer({
    baseUrl: `${BASE}/`,
    authorization: WebDavClient.basic("ada", Redacted.make("secret")),
  }).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
  );
  const send = (method: string, path: string, init: RequestInit = {}) =>
    Effect.tryPromise({
      try: () => handler(new Request(`${BASE}${path}`, { ...init, method })),
      catch: () => new Unreadable(),
    });
  return { clientLayer, send };
};

type Server = ReturnType<typeof server>;

const withServer =
  (options?: WebDavServer.Options, store?: Layer.Layer<DavStore.DavStore>) =>
  (tests: (it: Vitest.MethodsNonLive<WebDavClient.WebDavClient>, dav: Server) => void) => {
    const dav = server(options, store);
    return layer(dav.clientLayer)((it) => tests(it, dav));
  };

const client = WebDavClient.WebDavClient;

const reasonOf = <A>(
  effect: Effect.Effect<A, WebDavClient.WebDavError, WebDavClient.WebDavClient>,
) => Effect.map(Effect.flip(effect), (error) => error.reason);

const textOf = (response: Response) =>
  Effect.tryPromise({ try: () => response.text(), catch: () => new Unreadable() });

const colour = Xml.element(
  "color",
  [Xml.attr("xmlns", "urn:example")],
  [Xml.text("red "), Xml.element("b", [], [Xml.text("bold")])],
);

describe("WebDavServer", () => {
  withServer()((it) =>
    it.effect("serves files and collections to the client", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        yield* webdav.mkcol("notes/");
        const etag = yield* webdav.put("notes/a b.txt", "hello", { contentType: "text/plain" });
        expect(Option.isSome(etag)).toBe(true);
        expect(yield* webdav.list("notes/")).toMatchObject([
          {
            path: "notes/a b.txt",
            collection: false,
            etag,
            contentType: Option.some("text/plain"),
            contentLength: Option.some(5),
          },
        ]);
        expect(yield* webdav.stat("notes/")).toMatchObject({ path: "notes/", collection: true });
        const file = yield* webdav.get("notes/a b.txt");
        expect(new TextDecoder().decode(file.body)).toBe("hello");
        expect(file.etag).toEqual(etag);

        yield* webdav.copy("notes/", "copy/");
        yield* webdav.move("copy/a b.txt", "notes/b.txt");
        expect(Array.map(yield* webdav.list("notes/"), (entry) => entry.path)).toEqual([
          "notes/a b.txt",
          "notes/b.txt",
        ]);
        expect(yield* webdav.list("copy/")).toEqual([]);
        expect(
          yield* reasonOf(webdav.copy("notes/b.txt", "notes/a b.txt", { overwrite: false })),
        ).toBe("PreconditionFailed");

        yield* webdav.delete("notes/");
        expect(yield* reasonOf(webdav.stat("notes/"))).toBe("NotFound");
        expect(yield* reasonOf(webdav.mkcol("missing/child/"))).toBe("Conflict");
      }),
    ),
  );

  withServer()((it) =>
    it.effect("guards writes with entity tags", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        const etag = yield* Effect.fromOption(yield* webdav.put("a.txt", "one"));
        expect(yield* reasonOf(webdav.put("a.txt", "two", { createOnly: true }))).toBe(
          "PreconditionFailed",
        );
        expect(yield* reasonOf(webdav.put("a.txt", "two", { ifMatch: "stale" }))).toBe(
          "PreconditionFailed",
        );
        yield* webdav.put("a.txt", "two", { ifMatch: etag });
        expect(yield* reasonOf(webdav.delete("a.txt", { ifMatch: etag }))).toBe(
          "PreconditionFailed",
        );
      }),
    ),
  );

  withServer()((it, dav) =>
    it.effect("answers conditional and HEAD requests without a body", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        const etag = yield* Effect.fromOption(yield* webdav.put("a.txt", "hello"));
        const notModified = yield* dav.send("GET", "/a.txt", {
          headers: { "If-None-Match": etag },
        });
        expect(notModified.status).toBe(304);
        const head = yield* dav.send("HEAD", "/a.txt");
        expect(head.status).toBe(200);
        expect(head.headers.get("etag")).toBe(etag);
        expect(yield* textOf(head)).toBe("");
        expect((yield* dav.send("GET", "/")).status).toBe(405);
      }),
    ),
  );

  withServer()((it) =>
    it.effect("holds writes to a locked resource until the token is submitted", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        yield* webdav.mkcol("docs/");
        const token = yield* webdav.lock("docs/", { scope: "exclusive", owner: "ada" });
        expect(yield* reasonOf(webdav.put("docs/a.txt", "x"))).toBe("Locked");
        expect(yield* reasonOf(webdav.delete("docs/"))).toBe("Locked");
        expect(yield* reasonOf(webdav.lock("docs/", { scope: "shared" }))).toBe("Locked");
        yield* webdav.put("docs/a.txt", "x", { lockToken: token });
        yield* webdav.unlock("docs/", token);
        yield* webdav.put("docs/a.txt", "y");
      }),
    ),
  );

  withServer()((it, dav) =>
    it.effect("refreshes a lock and reports it in lockdiscovery", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        const token = yield* webdav.lock("new.txt", { scope: "exclusive" });
        const refreshed = yield* dav.send("LOCK", "/new.txt", {
          headers: { If: `(<${token}>)`, Timeout: "Second-60" },
        });
        expect(refreshed.status).toBe(200);
        expect(yield* WebDav.parseLockDiscovery(yield* textOf(refreshed))).toEqual([token]);
        const stranger = yield* dav.send("LOCK", "/new.txt", {
          headers: { If: "(<urn:uuid:nobody>)" },
        });
        expect(stranger.status).toBe(412);
        const unlock = yield* dav.send("UNLOCK", "/new.txt", {
          headers: { "Lock-Token": "<urn:uuid:nobody>" },
        });
        expect(unlock.status).toBe(409);
        const listing = yield* webdav.propfind("new.txt", [WebDav.properties.lockDiscovery], "0");
        expect(
          Array.map(
            Array.flatMap(listing.responses, (response) => response.propstats),
            (propStat) => propStat.status,
          ),
        ).toEqual([200]);
      }),
    ),
  );

  withServer()((it) =>
    it.effect("syncs a collection's changes page by page", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        yield* webdav.mkcol("cal/");
        yield* webdav.put("cal/a.ics", "a");
        yield* webdav.put("cal/b.ics", "b");
        const first = yield* webdav.sync("cal/", Option.none());
        expect(Array.map(first.changed, (entry) => entry.path)).toEqual(["cal/a.ics", "cal/b.ics"]);
        yield* webdav.delete("cal/a.ics");
        yield* webdav.put("cal/c.ics", "c");
        const next = yield* webdav.sync("cal/", Option.some(first.token));
        expect(Array.map(next.changed, (entry) => entry.path)).toEqual(["cal/c.ics"]);
        expect(next.removed).toEqual(["cal/a.ics"]);
        const paged = yield* webdav.sync("cal/", Option.none(), { limit: 1 });
        expect(paged.truncated).toBe(true);
        expect(yield* reasonOf(webdav.sync("cal/", Option.some("urn:nonsense")))).toBe(
          "InvalidSyncToken",
        );
      }),
    ),
  );

  withServer()((it, dav) =>
    it.effect("stores dead properties and refuses to set live ones", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        yield* webdav.put("a.txt", "x");
        const set = yield* dav.send("PROPPATCH", "/a.txt", {
          body: WebDav.propertyUpdateBody({ set: [colour], remove: [] }),
        });
        expect(set.status).toBe(207);
        const wanted = WebDav.propertyName("color", "urn:example");
        const found = yield* webdav.propfind("a.txt", [wanted], "0");
        const value = yield* Effect.fromOption(
          Option.flatMap(Array.head(found.responses), (response) =>
            WebDav.property(response, wanted),
          ),
        );
        expect(value.textContent).toBe("red bold");

        const names = yield* webdav.propfind("a.txt", "propname", "0");
        expect(
          Array.some(
            Array.flatMap(names.responses[0]?.propstats ?? [], (propStat) => propStat.properties),
            (xmlElement) => xmlElement.name.local === "color",
          ),
        ).toBe(true);

        const live = yield* dav.send("PROPPATCH", "/a.txt", {
          body: WebDav.propertyUpdateBody({
            set: [colour, WebDav.davElement("getetag", [Xml.text('"forged"')])],
            remove: [],
          }),
        });
        const answer = yield* WebDav.parseMultistatus(yield* textOf(live));
        expect(
          Array.map(answer.responses[0]?.propstats ?? [], (propStat) => propStat.status),
        ).toEqual([403, 424]);

        yield* dav.send("PROPPATCH", "/a.txt", {
          body: WebDav.propertyUpdateBody({ set: [], remove: [wanted] }),
        });
        const gone = yield* webdav.propfind("a.txt", [wanted], "0");
        expect(
          Array.map(gone.responses[0]?.propstats ?? [], (propStat) => propStat.status),
        ).toEqual([404]);
      }),
    ),
  );

  withServer()((it, dav) =>
    it.effect("refuses what it does not serve", () =>
      Effect.gen(function* () {
        const infinite = yield* dav.send("PROPFIND", "/", { headers: { Depth: "infinity" } });
        expect(infinite.status).toBe(403);
        expect(yield* WebDav.parseErrorConditions(yield* textOf(infinite))).toEqual([
          WebDav.propertyName("propfind-finite-depth"),
        ]);
        yield* (yield* client).put("a.txt", "x");
        const elsewhere = yield* dav.send("COPY", "/a.txt", {
          headers: { Destination: "https://other.example.test/dav/b.txt" },
        });
        expect(elsewhere.status).toBe(502);
        const outside = yield* dav.send("COPY", "/a.txt", { headers: { Destination: "/b.txt" } });
        expect(outside.status).toBe(502);
        expect((yield* dav.send("GET", "/a%2Fb")).status).toBe(404);
        expect((yield* dav.send("MKCOL", "/c/", { body: "<x/>" })).status).toBe(415);
        expect((yield* dav.send("PATCH", "/a.txt")).status).toBe(405);
      }),
    ),
  );

  withServer({ maxXmlBytes: 512 })((it, dav) =>
    it.effect("answers malformed and conflicting requests with their statuses", () =>
      Effect.gen(function* () {
        const status = (method: string, path: string, init?: RequestInit) =>
          Effect.map(dav.send(method, path, init), (response) => response.status);
        expect(yield* status("MKCOL", "/c")).toBe(201);
        expect(yield* status("MKCOL", "/c")).toBe(405);
        expect(yield* status("PUT", "/a.txt", { body: "x" })).toBe(201);
        expect(yield* status("PUT", "/a.txt/b.txt", { body: "x" })).toBe(409);
        expect(
          yield* status("PUT", "/new.txt", { body: "x", headers: { "If-Match": '"x"' } }),
        ).toBe(412);
        expect(yield* status("PROPFIND", "/", { body: "<x", headers: { Depth: "0" } })).toBe(400);
        expect(
          yield* status("PROPFIND", "/", {
            body: `<x>${"y".repeat(600)}</x>`,
            headers: { Depth: "0" },
          }),
        ).toBe(413);
        expect(yield* status("DELETE", "/a.txt", { headers: { "If-Match": '"stale"' } })).toBe(412);
        const etag = (yield* dav.send("HEAD", "/a.txt")).headers.get("etag") ?? "";
        expect(yield* status("DELETE", "/a.txt", { headers: { "If-Match": etag } })).toBe(204);
        expect(yield* status("PUT", "/a.txt", { body: new Uint8Array([120]) })).toBe(201);
        const plain = yield* dav.send("GET", "/a.txt");
        expect(plain.headers.get("content-type")).toBe("application/octet-stream");
        expect(yield* status("COPY", "/a.txt")).toBe(400);
        expect(yield* status("COPY", "/a.txt", { headers: { Destination: "http://[" } })).toBe(400);
        expect(yield* status("COPY", "/a.txt", { headers: { Destination: `${BASE}/a.txt` } })).toBe(
          403,
        );
        expect(
          yield* status("COPY", "/c", { headers: { Destination: `${BASE}/d`, Depth: "1" } }),
        ).toBe(400);
        expect(yield* status("LOCK", "/a.txt")).toBe(400);
        const lockInfo = WebDav.lockInfoBody({ scope: "shared" });
        expect(yield* status("LOCK", "/a.txt", { body: lockInfo, headers: { Depth: "1" } })).toBe(
          400,
        );
        expect(yield* status("UNLOCK", "/a.txt")).toBe(400);
        expect(yield* status("REPORT", "/", { body: "<x/>" })).toBe(403);
        expect(
          yield* status("PROPPATCH", "/a.txt", {
            body: '<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><plain>v</plain></D:prop></D:set></D:propertyupdate>',
          }),
        ).toBe(207);
        const sync = yield* dav.send("PROPFIND", "/c", {
          headers: { Depth: "0" },
          body: WebDav.propfindBody([WebDav.propertyName("sync-token")]),
        });
        expect(yield* textOf(sync)).toContain("sync-token");
      }),
    ),
  );

  withServer()((it) =>
    it.effect("shares a lock among the holders of its tokens", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        yield* webdav.put("s.txt", "x");
        const first = yield* webdav.lock("s.txt", { scope: "shared" });
        yield* webdav.lock("s.txt", { scope: "shared" });
        expect(yield* reasonOf(webdav.put("s.txt", "y"))).toBe("Locked");
        yield* webdav.put("s.txt", "y", { lockToken: first });
        expect(Array.length(yield* webdav.list(""))).toBe(1);
      }),
    ),
  );

  withServer(
    {},
    classOne,
  )((it, dav) =>
    it.effect("serves class 1 from a store without locks or a change log", () =>
      Effect.gen(function* () {
        const options = yield* dav.send("OPTIONS", "/");
        expect(options.headers.get("dav")).toBe("1, 3");
        expect(options.headers.get("allow")).not.toContain("LOCK");
        expect((yield* dav.send("LOCK", "/a.txt")).status).toBe(405);
        const report = yield* dav.send("REPORT", "/", {
          body: WebDav.syncCollectionBody({ token: Option.none(), properties: [] }),
        });
        expect(report.status).toBe(403);
        expect(yield* WebDav.parseErrorConditions(yield* textOf(report))).toEqual([
          WebDav.propertyName("supported-report"),
        ]);
      }),
    ),
  );

  withServer({
    challenge: 'Basic realm="dav"',
    authorize: ({ access, path }) =>
      access === "read"
        ? Effect.void
        : path === "/public.txt"
          ? Effect.fail(new WebDavServer.DavAccessDenied({ reason: "Forbidden" }))
          : Effect.fail(new WebDavServer.DavAccessDenied({ reason: "Unauthenticated" })),
  })((it, dav) =>
    it.effect("asks the application before touching the store", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        expect(yield* webdav.list("")).toEqual([]);
        const refused = yield* dav.send("PUT", "/a.txt", { body: "x" });
        expect(refused.status).toBe(401);
        expect(refused.headers.get("www-authenticate")).toBe('Basic realm="dav"');
        expect((yield* dav.send("PUT", "/public.txt", { body: "x" })).status).toBe(403);
      }),
    ),
  );
});
