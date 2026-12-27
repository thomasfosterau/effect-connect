/**
 * `DavSync`: that a copy ends up like the server whatever the server supports,
 * and what is asked for, reported and kept when tokens expire, lists are cut
 * short and members fail. Integration tests with a stub `HttpClient` that
 * plays a small server.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { assert, describe, expect, it } from "vite-plus/test";
import * as DavSync from "../src/DavSync.ts";
import * as WebDav from "../src/WebDav.ts";
import { runTest } from "./helpers/effect.ts";

const origin = "https://dav.example.com";
const collection = "/cal/";
const urlOf = (name: string) => `${origin}${collection}${name}`;

interface Options {
  /** What the server has to tell that something changed. */
  readonly supports?: "sync-collection" | "ctag" | "nothing";
  /** How many changes a `sync-collection` response holds. */
  readonly pageSize?: number;
  /** Whether the server has the `sync-token` property but refuses the report. */
  readonly refusesReport?: boolean;
  /** Whether the report leaves out its new token. */
  readonly omitsToken?: boolean;
}

const found = (href: string, props: string) =>
  `<response><href>${href}</href><propstat><prop>${props}</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
const status = (href: string, code: string) =>
  `<response><href>${href}</href><status>HTTP/1.1 ${code}</status></response>`;
const reply = (body: string) =>
  new Response(
    `<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:R="urn:ietf:params:xml:ns:carddav" xmlns:S="http://calendarserver.org/ns/">${body}</multistatus>`,
    { status: 207 },
  );

/** A server with one collection, which remembers each change in order. */
const makeServer = ({
  supports = "sync-collection",
  pageSize = 1000,
  refusesReport = false,
  omitsToken = false,
}: Options = {}) => {
  let etags: Record<string, string> = {};
  const log: Array<string> = [];
  const requests: Array<string> = [];
  let broken: Record<string, string> = {};
  let oldestToken = 0;
  let isStuck = false;

  const etagOf = (name: string) => `<getetag>${etags[name]}</getetag>`;
  const isCollection = "<resourcetype><collection/></resourcetype>";
  const member = (name: string) => found(collection + name, `${etagOf(name)}<resourcetype/>`);
  const report = (body: string) => {
    const token = /<[^>]*sync-token>t(\d+)</.exec(body)?.[1];
    if (refusesReport) {
      return new Response("", { status: 501 });
    }
    if (token !== undefined && Number(token) < oldestToken) {
      return new Response(`<error xmlns="DAV:"><valid-sync-token/></error>`, { status: 403 });
    }
    const start = Number(token ?? 0);
    const end = isStuck ? start : Math.min(start + pageSize, log.length);
    const names = Arr.dedupe(log.slice(start, end));
    return reply(
      [
        ...Arr.map(names, (name) =>
          etags[name] === undefined
            ? // A list of everything does not say what is gone.
              token === undefined
              ? ""
              : status(collection + name, "404 Not Found")
            : member(name),
        ),
        ...(end < log.length ? [status(collection, "507 Insufficient Storage")] : []),
        omitsToken ? "" : `<sync-token>t${end}</sync-token>`,
      ].join(""),
    );
  };

  const multiget = (body: string) => {
    const names = Arr.map([...body.matchAll(/href>\/cal\/([^<]*)</g)], ([, name = ""]) => name);
    return reply(
      Arr.map(names, (name) =>
        broken[name] !== undefined
          ? broken[name]
          : etags[name] !== undefined
            ? found(
                // Spelled in another way than in the list.
                collection + name.replace("%C3%A9", "%c3%a9"),
                `${etagOf(name)}<C:calendar-data>data of ${name} ${etags[name]}</C:calendar-data><R:address-data>card</R:address-data>`,
              )
            : status(collection + name, "404 Not Found"),
      ).join(""),
    );
  };

  const properties = () =>
    reply(
      found(
        collection,
        supports === "sync-collection"
          ? `<sync-token>t${log.length}</sync-token>`
          : supports === "ctag"
            ? `<S:getctag>c${log.length}</S:getctag>`
            : "",
      ),
    );

  const respond = (method: string, depth: string, body: string): Response => {
    if (method === "REPORT" && body.includes("multiget")) {
      requests.push("multiget");
      return multiget(body);
    }
    if (method === "REPORT") {
      requests.push("sync-collection");
      return report(body);
    }
    requests.push(depth === "0" ? "properties" : "list");
    return depth === "0"
      ? properties()
      : reply(
          [
            found(collection, isCollection),
            found(`${collection}sub/`, isCollection),
            ...Arr.map(R.keys(etags), member),
          ].join(""),
        );
  };

  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      expect(request.url).toBe(`${origin}${collection}`);
      const body = P.isTagged(request.body, "Raw") ? String(request.body.body) : "";
      const response = respond(request.method, request.headers["depth"] ?? "", body);
      return HttpClientResponse.fromWeb(request, response);
    }),
  );

  const sync = (
    state: DavSync.SyncState,
    options: DavSync.Options = { data: "calendar" },
    batches = Number.POSITIVE_INFINITY,
  ) =>
    DavSync.sync(collection, state, options).pipe(
      Stream.take(batches),
      Stream.runCollect,
      Effect.provideServiceEffect(WebDav.WebDav, WebDav.make({ baseUrl: origin })),
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.result,
    );

  return {
    put: (name: string, etag: string) => {
      etags = R.set(etags, name, etag);
      log.push(name);
    },
    remove: (name: string) => {
      etags = R.remove(etags, name);
      log.push(name);
    },
    /** Makes a multiget answer with this for a member. */
    breakMember: (name: string, answer: string) => {
      broken = R.set(broken, name, answer);
    },
    repair: () => {
      broken = {};
    },
    expireTokens: () => {
      oldestToken = log.length;
    },
    stick: () => {
      isStuck = true;
    },
    /** What was asked for since the last call. */
    requests: () => requests.splice(0),
    etags: () => R.mapKeys(etags, urlOf),
    failingSync: async (state: DavSync.SyncState) => {
      const result = await runTest(sync(state));
      assert(Result.isFailure(result));
      return result.failure;
    },
    sync: async (state: DavSync.SyncState, options?: DavSync.Options, batches?: number) => {
      const result = await runTest(sync(state, options, batches));
      assert(Result.isSuccess(result));
      return result.success;
    },
  };
};

const lastState = (batches: ReadonlyArray<DavSync.Batch>): DavSync.SyncState => {
  const last = Arr.last(batches);
  assert(Option.isSome(last));
  return last.value.state;
};

const changedIn = (batches: ReadonlyArray<DavSync.Batch>) =>
  Arr.flatMap(batches, ({ changed }) => Arr.map(changed, ({ url }) => url.slice(urlOf("").length)));

const deletedIn = (batches: ReadonlyArray<DavSync.Batch>) =>
  Arr.flatMap(batches, ({ deleted }) => Arr.map(deleted, (url) => url.slice(urlOf("").length)));

describe.each([
  ["sync-collection", "sync-collection"],
  ["ctag", "list"],
  ["nothing", "list"],
] as const)("with a server that supports %s", (supports, listing) => {
  it("fetches everything, then only what changed", async () => {
    const server = makeServer({ supports });
    server.put("a.ics", "1");
    server.put("caf%C3%A9.ics", "1");
    server.put("c.ics", "1");
    const first = await server.sync(DavSync.empty);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      changed: [
        { url: urlOf("a.ics"), etag: "1", data: "data of a.ics 1" },
        { url: urlOf("caf%C3%A9.ics"), etag: "1", data: "data of caf%C3%A9.ics 1" },
        { url: urlOf("c.ics"), etag: "1" },
      ],
      deleted: [],
      failed: [],
      hasExpiredToken: false,
    });
    expect(lastState(first).etags).toEqual(server.etags());
    expect(server.requests()).toEqual(["properties", listing, "multiget"]);

    server.put("a.ics", "2");
    server.put("d.ics", "1");
    server.remove("c.ics");
    const second = await server.sync(lastState(first));
    expect(changedIn(second)).toEqual(["a.ics", "d.ics"]);
    expect(deletedIn(second)).toEqual(["c.ics"]);
    expect(lastState(second).etags).toEqual(server.etags());
  });

  it("gives nothing when nothing changed", async () => {
    const server = makeServer({ supports });
    server.put("a.ics", "1");
    const state = lastState(await server.sync(DavSync.empty));
    server.requests();
    expect(await server.sync(state)).toEqual([]);
    expect(server.requests()).toEqual(
      supports === "nothing" ? ["properties", "list"] : ["properties"],
    );
  });
});

describe("batches", () => {
  it("moves the token only with the last batch, and carries on from any of them", async () => {
    const server = makeServer();
    const names = ["1.ics", "2.ics", "3.ics", "4.ics", "5.ics"];
    Arr.forEach(names, (name) => server.put(name, "1"));
    const batches = await server.sync(DavSync.empty, { data: "calendar", batchSize: 2 });
    expect(Arr.map(batches, ({ changed, state }) => [changed.length, state.syncToken])).toEqual([
      [2, undefined],
      [2, undefined],
      [1, "t5"],
    ]);
    const [first] = batches;
    assert(first !== undefined);
    server.remove("1.ics");
    const rest = await server.sync(first.state);
    expect(changedIn(rest)).toEqual(["3.ics", "4.ics", "5.ics"]);
    expect(deletedIn(rest)).toEqual(["1.ics"]);
    expect(lastState(rest).etags).toEqual(server.etags());
  });

  it("fetches a batch only when it is asked for", async () => {
    const server = makeServer();
    Arr.forEach(["a.ics", "b.ics", "c.ics"], (name) => server.put(name, "1"));
    await server.sync(DavSync.empty, { data: "calendar", batchSize: 1 }, 1);
    expect(server.requests()).toEqual(["properties", "sync-collection", "multiget"]);
  });

  it("can leave the content out, or fetch vCards", async () => {
    const server = makeServer();
    server.put("a.vcf", "1");
    const [bare] = await server.sync(DavSync.empty, {});
    expect(bare?.changed).toEqual([{ url: urlOf("a.vcf"), etag: "1" }]);
    expect(server.requests()).not.toContain("multiget");
    const [cards] = await server.sync(DavSync.empty, { data: "addressBook" });
    expect(cards?.changed[0]?.data).toBe("card");
  });
});

describe("lists that are cut short", () => {
  it("asks for the rest, and keeps the token of each page of changes", async () => {
    const server = makeServer({ pageSize: 2 });
    server.put("a.ics", "1");
    const state = lastState(await server.sync(DavSync.empty));
    Arr.forEach(["b.ics", "c.ics", "d.ics"], (name) => server.put(name, "1"));
    const batches = await server.sync(state);
    expect(Arr.map(batches, (batch) => batch.state.syncToken)).toEqual(["t3", "t4"]);
    expect(lastState(batches).etags).toEqual(server.etags());
  });

  it("keeps no token until a list of everything is complete", async () => {
    const server = makeServer({ pageSize: 2 });
    Arr.forEach(["a.ics", "b.ics", "c.ics"], (name) => server.put(name, "1"));
    const batches = await server.sync(DavSync.empty);
    expect(Arr.map(batches, (batch) => batch.state.syncToken)).toEqual([undefined, "t3"]);
  });

  it("fails rather than ask for the same page for ever", async () => {
    const server = makeServer();
    server.put("a.ics", "1");
    const state = lastState(await server.sync(DavSync.empty));
    server.put("b.ics", "1");
    server.stick();
    expect(await server.failingSync(state)).toMatchObject({ _tag: "DavSyncError" });
  });
});

it("fails when the report has no new token", async () => {
  const server = makeServer({ omitsToken: true });
  expect(await server.failingSync(DavSync.empty)).toMatchObject({ _tag: "DavSyncError" });
});

describe("falling back", () => {
  it("reads the whole list when the token has expired, and reports the difference", async () => {
    const server = makeServer();
    Arr.forEach(["a.ics", "b.ics", "c.ics"], (name) => server.put(name, "1"));
    const state = lastState(await server.sync(DavSync.empty));
    server.put("b.ics", "2");
    server.remove("a.ics");
    server.expireTokens();
    const batches = await server.sync(state);
    expect(changedIn(batches)).toEqual(["b.ics"]);
    expect(deletedIn(batches)).toEqual(["a.ics"]);
    expect(Arr.map(batches, ({ hasExpiredToken }) => hasExpiredToken)).toEqual([true]);
    expect(lastState(batches)).toEqual({ syncToken: "t5", etags: server.etags() });
  });

  it("compares ETags when the server refuses the report", async () => {
    const server = makeServer({ refusesReport: true });
    server.put("a.ics", "1");
    const batches = await server.sync(DavSync.empty);
    expect(changedIn(batches)).toEqual(["a.ics"]);
    expect(lastState(batches)).toEqual({ etags: server.etags() });
    expect(server.requests()).toEqual(["properties", "sync-collection", "list", "multiget"]);
  });
});

describe("members that fail", () => {
  it.each([
    [
      "with a status",
      `<response><href>/cal/b.ics</href><status>HTTP/1.1 403 Forbidden</status></response>`,
      { url: urlOf("b.ics"), status: 403 },
    ],
    ["by being left out", "", { url: urlOf("b.ics") }],
  ])("tries them again the next time: %s", async (_, answer, failed) => {
    const server = makeServer();
    server.put("a.ics", "1");
    server.put("b.ics", "1");
    server.breakMember("b.ics", answer);
    const first = await server.sync(DavSync.empty);
    expect(first[0]).toMatchObject({ changed: [{ url: urlOf("a.ics") }], failed: [failed] });
    expect(lastState(first)).toEqual({ etags: { [urlOf("a.ics")]: "1" } });
    server.repair();
    const second = await server.sync(lastState(first));
    expect(changedIn(second)).toEqual(["b.ics"]);
    expect(lastState(second)).toEqual({ syncToken: "t2", etags: server.etags() });
  });

  it("reports a member as deleted when it went after it was listed", async () => {
    const server = makeServer();
    server.put("a.ics", "1");
    const state = lastState(await server.sync(DavSync.empty));
    server.put("a.ics", "2");
    server.breakMember(
      "a.ics",
      `<response><href>/cal/a.ics</href><status>HTTP/1.1 404 Not Found</status></response>`,
    );
    expect(deletedIn(await server.sync(state))).toEqual(["a.ics"]);
  });
});
