// The WebDAV client against a small in-memory server at the `fetch` seam: listings, guarded writes, locks, sync paging and the failures each maps to.

import { describe, expect, layer, type Vitest } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as MutableHashMap from "effect/MutableHashMap";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as WebDavClient from "../src/WebDavClient.ts";

const BASE = "https://dav.example/files";

interface FileNode {
  readonly body: string;
  readonly etag: string;
}
type DavNode = FileNode | "collection";

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
}

const parentOf = (path: string) => path.replace(/[^/]+\/?$/, "");
const hrefOf = (path: string) =>
  `/files${Array.join(Array.map(String.split(path, "/"), encodeURIComponent), "/")}`;
const multistatus = (inner: string) =>
  new Response(`<D:multistatus xmlns:D="DAV:">${inner}</D:multistatus>`, { status: 207 });
const davError = (status: number, condition: string) =>
  new Response(`<D:error xmlns:D="DAV:"><D:${condition}/></D:error>`, { status });
const empty = (status: number, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers });
const propstat = (path: string, node: DavNode) =>
  `<D:response><D:href>${hrefOf(path)}</D:href><D:propstat><D:prop>${
    node === "collection"
      ? "<D:resourcetype><D:collection/></D:resourcetype>"
      : `<D:resourcetype/><D:getetag>${node.etag}</D:getetag><D:getcontentlength>${node.body.length}</D:getcontentlength>`
  }</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
const removedResponse = (path: string) =>
  `<D:response><D:href>${hrefOf(path)}</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>`;
const match = (pattern: RegExp, text: string): Option.Option<string> =>
  Option.flatMap(Option.fromNullishOr(pattern.exec(text)), (groups) => Array.get(groups, 1));

const header = (request: Request, name: string) => Option.fromNullishOr(request.headers.get(name));

const authorised = (request: Request) =>
  Option.contains(header(request, "authorization"), `Basic ${btoa("ada:secret")}`);

/** A WebDAV server in memory: files under collection paths that end in `/`, a change log for sync, and one lock. */
const server = () => {
  const nodes = MutableHashMap.empty<string, DavNode>();
  MutableHashMap.set(nodes, "/", "collection");
  const overrides = MutableHashMap.empty<string, () => Response>();
  const state = {
    nodes,
    overrides,
    seen: Array.empty<Seen>(),
    log: Array.empty<{ readonly path: string; readonly removed: boolean }>(),
    lock: Option.none<string>(),
  };
  const nodeAt = (path: string) => MutableHashMap.get(nodes, path);
  const hasParent = (path: string) => Option.contains(nodeAt(parentOf(path)), "collection");
  const change = (path: string, removed: boolean) => {
    state.log = Array.append(state.log, { path, removed });
  };

  const propfind = (request: Request, path: string) =>
    Option.match(nodeAt(path), {
      onNone: () => empty(404),
      onSome: (node) =>
        multistatus(
          Array.join(
            Array.map(
              Array.prepend(
                Option.contains(header(request, "depth"), "1") && node === "collection"
                  ? Array.filter(
                      Array.fromIterable(nodes),
                      ([member]) => member !== path && parentOf(member) === path,
                    )
                  : [],
                [path, node] as const,
              ),
              ([member, memberNode]) => propstat(member, memberNode),
            ),
            "",
          ),
        ),
    });

  const put = async (request: Request, path: string) => {
    const node = nodeAt(path);
    const locked =
      Option.isSome(state.lock) &&
      !Option.contains(header(request, "if"), `(<${Option.getOrElse(state.lock, () => "")}>)`);
    const stale = Option.exists(
      header(request, "if-match"),
      (etag) =>
        !Option.exists(node, (davNode) => davNode !== "collection" && davNode.etag === etag),
    );
    if (locked) return empty(423);
    if (!hasParent(path)) return empty(409);
    if ((Option.contains(header(request, "if-none-match"), "*") && Option.isSome(node)) || stale)
      return empty(412);
    const etag = `"${state.log.length + 1}"`;
    MutableHashMap.set(nodes, path, { body: await request.text(), etag });
    change(path, false);
    return empty(Option.isSome(node) ? 204 : 201, { etag });
  };

  const transfer = (request: Request, path: string, move: boolean) => {
    const node = nodeAt(path);
    const destination = Option.getOrElse(
      Option.map(header(request, "destination"), (url) =>
        decodeURIComponent(new URL(url).pathname.slice("/files".length)),
      ),
      () => "",
    );
    if (Option.isNone(node)) return empty(404);
    if (
      MutableHashMap.has(nodes, destination) &&
      Option.contains(header(request, "overwrite"), "F")
    )
      return empty(412);
    MutableHashMap.set(nodes, destination, node.value);
    change(destination, false);
    if (move) {
      MutableHashMap.remove(nodes, path);
      change(path, true);
    }
    return empty(201);
  };

  const report = async (request: Request, path: string) => {
    const body = await request.text();
    const token = Option.getOrElse(match(/<D:sync-token>([^<]*)</, body), () => "");
    const limit = Option.flatMap(match(/<D:nresults>(\d+)</, body), Number.parse);
    const from = token === "" ? Option.some(0) : Number.parse(token.replace("urn:v:", ""));
    if (!Option.exists(from, (count) => count <= state.log.length))
      return davError(403, "valid-sync-token");
    const start = Option.getOrElse(from, () => 0);
    const since = state.log.slice(start);
    const page = Option.match(limit, {
      onNone: () => since,
      onSome: (count) => since.slice(0, count),
    });
    const latest = Array.dedupeWith(Array.reverse(page), (left, right) => left.path === right.path);
    return multistatus(
      Array.join(
        Array.map(Array.reverse(latest), (entry) =>
          Option.match(entry.removed ? Option.none() : nodeAt(entry.path), {
            onNone: () => removedResponse(entry.path),
            onSome: (node) => propstat(entry.path, node),
          }),
        ),
        "",
      ) +
        (page.length < since.length
          ? `<D:response><D:href>${hrefOf(path)}</D:href><D:status>HTTP/1.1 507 Insufficient Storage</D:status></D:response>`
          : "") +
        `<D:sync-token>urn:v:${start + page.length}</D:sync-token>`,
    );
  };

  const handle = (request: Request): Promise<Response> | Response => {
    const path = decodeURIComponent(new URL(request.url).pathname.slice("/files".length)) || "/";
    state.seen = Array.append(state.seen, {
      method: request.method,
      path,
      headers: request.headers,
    });
    return Option.match(MutableHashMap.get(overrides, `${request.method} ${path}`), {
      onSome: (override) => override(),
      onNone: () =>
        authorised(request)
          ? Match.value(request.method).pipe(
              Match.when("PROPFIND", () => propfind(request, path)),
              Match.when("GET", () =>
                Option.match(
                  Option.filter(nodeAt(path), (node): node is FileNode => node !== "collection"),
                  {
                    onNone: () => empty(404),
                    onSome: (node) =>
                      new Response(node.body, {
                        headers: { etag: node.etag, "content-type": "text/plain" },
                      }),
                  },
                ),
              ),
              Match.when("PUT", () => put(request, path)),
              Match.when("DELETE", () => {
                if (!MutableHashMap.has(nodes, path)) return empty(404);
                MutableHashMap.remove(nodes, path);
                change(path, true);
                return empty(204);
              }),
              Match.when("MKCOL", () => {
                if (MutableHashMap.has(nodes, path)) return empty(405);
                if (!hasParent(path)) return empty(409);
                MutableHashMap.set(nodes, path, "collection");
                return empty(201);
              }),
              Match.when("MOVE", () => transfer(request, path, true)),
              Match.when("COPY", () => transfer(request, path, false)),
              Match.when("LOCK", () => {
                state.lock = Option.some("opaquelocktoken:1");
                return new Response(
                  `<D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock><D:locktoken><D:href>opaquelocktoken:1</D:href></D:locktoken></D:activelock></D:lockdiscovery></D:prop>`,
                );
              }),
              Match.when("UNLOCK", () => {
                if (!Option.contains(header(request, "lock-token"), "<opaquelocktoken:1>"))
                  return empty(409);
                state.lock = Option.none();
                return empty(204);
              }),
              Match.when("REPORT", () => report(request, path)),
              Match.orElse(() => empty(405)),
            )
          : new Response("no", { status: 401 }),
    });
  };

  const fetch: typeof globalThis.fetch = async (input, init) => handle(new Request(input, init));
  const clientLayer = (authorization = WebDavClient.basic("ada", Redacted.make("secret"))) =>
    WebDavClient.WebDavClient.layer({ baseUrl: `${BASE}/`, authorization }).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
    );

  return { state, clientLayer, fetch };
};

type Server = ReturnType<typeof server>;

const client = WebDavClient.WebDavClient;

const reasonOf = <A>(
  effect: Effect.Effect<A, WebDavClient.WebDavError, WebDavClient.WebDavClient>,
) => Effect.map(Effect.flip(effect), (error) => error.reason);

/** Tests against a fresh server, set up by `configure`, with a client signed in by `authorization`. */
const withServer = (
  configure: (dav: Server) => void = () => undefined,
  authorization?: Effect.Effect<Redacted.Redacted>,
) => {
  const dav = server();
  configure(dav);
  return (tests: (it: Vitest.MethodsNonLive<WebDavClient.WebDavClient>, dav: Server) => void) =>
    layer(dav.clientLayer(authorization))((it) => tests(it, dav));
};

const override = (dav: Server, key: string, response: () => Response) =>
  MutableHashMap.set(dav.state.overrides, key, response);

const strayHref = (href: string) => () =>
  new Response(
    `<D:multistatus xmlns:D="DAV:"><D:response><D:href>${href}</D:href><D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`,
    { status: 207 },
  );

describe("WebDavClient", () => {
  withServer()((it, dav) =>
    it.effect("writes, lists, reads and deletes files", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        yield* webdav.mkcol("notes/");
        const etag = yield* webdav.put("notes/a b.txt", "hello");
        expect(etag).toEqual(Option.some('"1"'));
        const listing = yield* webdav.list("notes/");
        expect(listing).toMatchObject([
          {
            path: "notes/a b.txt",
            collection: false,
            etag: Option.some('"1"'),
            contentLength: Option.some(5),
          },
        ]);
        expect(yield* webdav.stat("notes/")).toMatchObject({ path: "notes/", collection: true });
        const file = yield* webdav.get("notes/a b.txt");
        expect(new TextDecoder().decode(file.body)).toBe("hello");
        expect(file.contentType).toEqual(Option.some("text/plain"));
        yield* webdav.delete("notes/a b.txt");
        expect(yield* webdav.list("notes/")).toEqual([]);
        expect(Array.map(dav.state.seen, (seen) => seen.method)).toContain("MKCOL");
      }),
    ),
  );

  withServer()((it) =>
    it.effect("guards writes with If-Match and If-None-Match", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        yield* webdav.put("a.txt", new TextEncoder().encode("one"));
        expect(yield* reasonOf(webdav.put("a.txt", "two", { createOnly: true }))).toBe(
          "PreconditionFailed",
        );
        expect(yield* reasonOf(webdav.put("a.txt", "two", { ifMatch: "stale" }))).toBe(
          "PreconditionFailed",
        );
        expect(yield* webdav.put("a.txt", "two", { ifMatch: "1" })).toEqual(Option.some('"2"'));
      }),
    ),
  );

  withServer()((it, dav) =>
    it.effect("maps statuses to reasons", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        expect(yield* reasonOf(webdav.get("missing.txt"))).toBe("NotFound");
        expect(yield* reasonOf(webdav.put("no/parent.txt", "x"))).toBe("Conflict");
        expect(yield* reasonOf(webdav.mkcol("/"))).toBe("Rejected");
        expect(yield* reasonOf(webdav.get("../etc/passwd"))).toBe("InvalidPath");
        expect(Array.map(dav.state.seen, (seen) => seen.path)).not.toContain("/etc/passwd");
      }),
    ),
  );

  withServer(
    undefined,
    WebDavClient.basic("ada", Redacted.make("wrong")),
  )((it) =>
    it.effect("fails Unauthorized on bad credentials, naming no secret", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip((yield* client).list("/"));
        expect(error.reason).toBe("Unauthorized");
        expect(error.status).toEqual(Option.some(401));
        expect(error.message).not.toContain("wrong");
      }),
    ),
  );

  withServer()((it, dav) =>
    it.effect("moves and copies, refusing to overwrite by default", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        yield* webdav.put("a.txt", "a");
        yield* webdav.put("b.txt", "b");
        expect(yield* reasonOf(webdav.move("a.txt", "b.txt"))).toBe("PreconditionFailed");
        yield* webdav.move("a.txt", "b.txt", { overwrite: true });
        yield* webdav.copy("b.txt", "c.txt");
        const paths = Array.map(yield* webdav.list("/"), (entry) => entry.path);
        expect(Array.sort(paths, Order.String)).toEqual(["b.txt", "c.txt"]);
        expect(
          Array.findFirst(dav.state.seen, (seen) => seen.method === "COPY").pipe(
            Option.flatMap((seen) => Option.fromNullishOr(seen.headers.get("destination"))),
          ),
        ).toEqual(Option.some(`${BASE}/c.txt`));
      }),
    ),
  );

  withServer()((it) =>
    it.effect("locks, writes with the token and unlocks", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        yield* webdav.put("a.txt", "a");
        const token = yield* webdav.lock("a.txt", { scope: "exclusive", owner: "Ada" });
        expect(token).toBe("opaquelocktoken:1");
        expect(yield* reasonOf(webdav.put("a.txt", "b"))).toBe("Locked");
        yield* webdav.put("a.txt", "b", { lockToken: token });
        yield* webdav.unlock("a.txt", token);
        yield* webdav.put("a.txt", "c");
      }),
    ),
  );

  withServer()((it) =>
    it.effect("syncs changes and removals from a token", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        yield* webdav.put("a.txt", "a");
        yield* webdav.put("b.txt", "b");
        const first = yield* webdav.sync("/", Option.none());
        expect(Array.map(first.changed, (entry) => entry.path)).toEqual(["a.txt", "b.txt"]);
        expect(first.truncated).toBe(false);
        yield* webdav.delete("a.txt");
        yield* webdav.put("c.txt", "c");
        const next = yield* webdav.sync("/", Option.some(first.token));
        expect(next.removed).toEqual(["a.txt"]);
        expect(Array.map(next.changed, (entry) => entry.path)).toEqual(["c.txt"]);
      }),
    ),
  );

  withServer()((it) =>
    it.effect("follows truncated pages to the end", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        yield* Effect.forEach(
          ["a", "b", "c", "d", "e"],
          (name) => webdav.put(`${name}.txt`, name),
          {
            concurrency: 1,
          },
        );
        const pages = yield* Stream.runCollect(webdav.changes("/", Option.none(), { limit: 2 }));
        expect(Array.map(pages, (page) => page.truncated)).toEqual([true, true, false]);
        expect(
          Array.flatMap(pages, (page) => Array.map(page.changed, (entry) => entry.path)),
        ).toEqual(["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"]);
      }),
    ),
  );

  withServer()((it) =>
    it.effect("reports a token the server no longer knows", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        expect(yield* reasonOf(webdav.sync("/", Option.some("urn:v:99")))).toBe("InvalidSyncToken");
      }),
    ),
  );

  withServer((dav) => {
    override(dav, "PROPFIND /evil/", strayHref("https://evil.example/x"));
    override(dav, "PROPFIND /outside/", strayHref("/elsewhere/x"));
    override(
      dav,
      "GET /moved.txt",
      () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }),
    );
    override(dav, "PROPFIND /html/", () => new Response("<html>", { status: 207 }));
  })((it) =>
    it.effect("refuses hrefs off the base URL and redirects", () =>
      Effect.gen(function* () {
        const webdav = yield* client;
        expect(yield* reasonOf(webdav.list("evil/"))).toBe("Protocol");
        expect(yield* reasonOf(webdav.list("outside/"))).toBe("Protocol");
        expect(yield* reasonOf(webdav.list("html/"))).toBe("Protocol");
        expect(yield* reasonOf(webdav.get("moved.txt"))).toBe("Unreachable");
      }),
    ),
  );

  withServer(
    (dav) => override(dav, "GET /who", () => new Response("me")),
    WebDavClient.bearer(Effect.succeed(Redacted.make("t0k"))),
  )((it, dav) =>
    it.effect("sends a bearer token from its effect", () =>
      Effect.gen(function* () {
        yield* (yield* client).get("who");
        expect(Array.map(dav.state.seen, (seen) => seen.headers.get("authorization"))).toEqual([
          "Bearer t0k",
        ]);
      }),
    ),
  );
});
