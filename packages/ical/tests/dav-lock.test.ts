/**
 * `DavLock`: what is sent to get, use, refresh and give back a lock, and that
 * it is always given back. Integration tests with a stub `HttpClient`.
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import * as DavLock from "../src/DavLock.ts";
import * as WebDav from "../src/WebDav.ts";
import { fail, origin, succeed } from "./helpers/dav.ts";

const url = `${origin}/files/a.txt`;
const contentType = "text/plain";

const granted = (timeout: string, token = "urn:uuid:1") =>
  new Response(
    `<D:prop xmlns:D="DAV:"><D:lockdiscovery>
      <D:activelock><D:lockscope><D:shared/></D:lockscope><D:timeout>Second-9</D:timeout>
        <D:locktoken><D:href>urn:uuid:other</D:href></D:locktoken></D:activelock>
      <D:activelock><D:lockscope><D:exclusive/></D:lockscope><D:timeout>${timeout}</D:timeout>
        <D:locktoken><D:href>${token}</D:href></D:locktoken></D:activelock>
    </D:lockdiscovery></D:prop>`,
    { headers: { "lock-token": `<${token}>` } },
  );

const done = () => new Response(null, { status: 204 });

const use = <A, E>(program: (dav: WebDav.Service) => Effect.Effect<A, E>) =>
  Effect.flatMap(WebDav.WebDav, program);

describe("withLock", () => {
  it("names the lock in changes, and gives it back", async () => {
    const { sent } = await succeed(
      [granted("Second-600"), new Response("old"), done(), done(), done()],
      use((dav) =>
        Effect.gen(function* () {
          yield* dav.get(url);
          yield* dav.put(url, "new", { contentType, ifMatch: '"1"' });
          yield* dav.put("https://other.example.com/a", "new", { contentType });
        }),
      ).pipe(DavLock.withLock("/files/a.txt", { owner: "me", isDeep: false, timeout: "1 minute" })),
    );
    expect(Array.map(sent, ({ method, headers }) => [method, headers["if"]])).toEqual([
      ["LOCK", undefined],
      ["GET", undefined],
      ["PUT", `<${url}> (<urn:uuid:1>)`],
      ["PUT", undefined],
      ["UNLOCK", undefined],
    ]);
    expect(sent[0]).toMatchObject({ url, headers: { depth: "0", timeout: "Second-60" } });
    expect(sent[0]?.body).toContain("exclusive");
    expect(sent[0]?.body).toContain("me</");
    expect(sent[2]?.headers).toMatchObject({ "if-match": '"1"' });
    expect(sent[4]).toMatchObject({ url, headers: { "lock-token": "<urn:uuid:1>" } });
  });

  it("holds several locks at once, and none afterwards", async () => {
    const put = use((dav) => dav.put(url, "x", { contentType }));
    const { sent } = await succeed(
      [granted("Infinite"), granted("Infinite", "urn:uuid:2"), done(), done(), done(), done()],
      put.pipe(
        DavLock.withLock("/b/", { isExclusive: false }),
        DavLock.withLock(url),
        Effect.andThen(put),
      ),
    );
    expect(sent[1]?.body).toContain("shared");
    expect(sent[1]?.headers).toMatchObject({ depth: "infinity", timeout: "Second-300" });
    expect(
      Array.map(
        Array.filter(sent, ({ method }) => method === "PUT"),
        ({ headers }) => headers["if"],
      ),
    ).toEqual([`<${url}> (<urn:uuid:1>) <${origin}/b/> (<urn:uuid:2>)`, undefined]);
  });

  it("refreshes the lock in time, also after a refresh failed", async () => {
    const { sent } = await succeed(
      [granted("Second-1"), new Response(null, { status: 500 }), granted("Second-1"), done()],
      Effect.sleep("800 millis").pipe(DavLock.withLock(url)),
    );
    expect(Array.map(sent, ({ method }) => method)).toEqual(["LOCK", "LOCK", "LOCK", "UNLOCK"]);
    expect(sent[1]).toMatchObject({ body: "", headers: { if: "(<urn:uuid:1>)" } });
  });

  it("gives the lock back when the program fails, and ignores that this failed", async () => {
    const { error, sent } = await fail(
      [granted("Second-600"), new Response(null, { status: 500 })],
      Effect.fail("oops").pipe(DavLock.withLock(url)),
    );
    expect(error).toBe("oops");
    expect(sent[1]?.method).toBe("UNLOCK");
  });

  it.each([
    ["DavLocked", 423, {}],
    ["DavMalformedResponse", 207, {}],
    ["DavMalformedResponse", 200, { "lock-token": "<>" }],
    ["DavMalformedResponse", 200, { "lock-token": "urn:uuid:1" }],
  ])("does not run the program: %s for %i %j", async (tag, status, headers) => {
    const { error, sent } = await fail(
      new Response("", { status, headers: { ...headers } }),
      Effect.die("ran").pipe(DavLock.withLock(url)),
    );
    expect(error).toMatchObject({ _tag: tag });
    expect(sent).toHaveLength(1);
  });
});
