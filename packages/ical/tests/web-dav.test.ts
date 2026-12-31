/**
 * `WebDav`: the requests each operation sends, what it reads from responses,
 * and how refusals fail. Integration tests with a stub `HttpClient`, then the
 * same client over `fetch` against a local server, because the methods,
 * headers and redirects of WebDAV depend on the transport passing them on.
 */

import * as NodeHttp from "node:http";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as String from "effect/String";
import { assert, describe, expect, it } from "vite-plus/test";
import * as DavXml from "../src/DavXml.ts";
import * as WebDav from "../src/WebDav.ts";
import { runTest } from "./helpers/effect.ts";

const baseUrl = "https://dav.example.com/cal/";

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly headers: { readonly [name: string]: string };
  readonly body: string;
}

const bodyOf = (request: HttpClientRequest.HttpClientRequest): string =>
  Predicate.isTagged(request.body, "Raw") ? globalThis.String(request.body.body) : "";

/** Runs one operation against a client that answers with these responses in turn. */
const run = async <A, E>(
  responses: ReadonlyArray<Response>,
  operation: (dav: WebDav.Service) => Effect.Effect<A, E>,
) => {
  const sent: Array<Sent> = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const response = responses[sent.length] ?? new Response("", { status: 500 });
      sent.push({
        method: request.method,
        url: request.url,
        headers: { ...request.headers },
        body: bodyOf(request),
      });
      return HttpClientResponse.fromWeb(request, response);
    }),
  );
  const result = await runTest(
    WebDav.make({ baseUrl }).pipe(
      Effect.flatMap(operation),
      Effect.result,
      Effect.provideService(HttpClient.HttpClient, client),
    ),
  );
  const [first] = sent;
  assert(first !== undefined);
  return { result, sent, first };
};

const respond = (status: number, body = "", headers: Record<string, string> = {}) =>
  new Response(body === "" ? null : body, { status, headers });

const multistatus = (responses: string) =>
  respond(207, `<multistatus xmlns="DAV:">${responses}</multistatus>`);

const success = <A, E>(result: Result.Result<A, E>): A => {
  assert(Result.isSuccess(result));
  return result.success;
};

const failure = <A, E>(result: Result.Result<A, E>): E => {
  assert(Result.isFailure(result));
  return result.failure;
};

describe("propfind", () => {
  it("asks for properties and resolves each href against the request", async () => {
    const { result, first } = await run(
      [
        multistatus(`
          <response><href>/cal/work/</href><propstat>
            <prop><getetag>"1"</getetag></prop><status>HTTP/1.1 200 OK</status>
          </propstat></response>
          <response><href>caf%C3%A9.ics</href><propstat>
            <prop><getetag/></prop><status>HTTP/1.1 404 Not Found</status>
          </propstat></response>`),
      ],
      (dav) => dav.propfind("work/", { prop: [DavXml.getEtag] }, { depth: "infinity" }),
    );

    expect(first).toMatchObject({
      method: "PROPFIND",
      url: "https://dav.example.com/cal/work/",
      headers: { depth: "infinity", "content-type": "application/xml; charset=utf-8" },
    });
    expect(first.body).toContain("getetag");
    const { responses } = success(result);
    expect(Array.map(responses, ({ href, url }) => [href, url])).toEqual([
      ["/cal/work/", "https://dav.example.com/cal/work/"],
      ["caf%C3%A9.ics", "https://dav.example.com/cal/work/caf%C3%A9.ics"],
    ]);
    // A property that failed is not a failure of the request.
    expect(
      Array.map(responses, (response) => DavXml.readProperty(response, DavXml.getEtag)),
    ).toEqual([Result.succeed(Option.some('"1"')), Result.succeed(Option.none())]);
  });

  it("reaches only the resource by default", async () => {
    const { first } = await run([multistatus("")], (dav) =>
      dav.propfind("", { prop: [DavXml.getEtag] }),
    );
    expect(first).toMatchObject({ url: baseUrl, headers: { depth: "0" } });
  });

  it("fails when the body is not a multistatus, with the body", async () => {
    const { result } = await run([respond(207, "<html/>")], (dav) =>
      dav.propfind("", { prop: [DavXml.getEtag] }),
    );
    expect(failure(result)).toMatchObject({
      _tag: "DavMalformedResponse",
      method: "PROPFIND",
      url: baseUrl,
      body: "<html/>",
    });
  });

  it("fails when a server that does not know WebDAV answers 200", async () => {
    const { result } = await run([respond(200, "<html/>")], (dav) =>
      dav.propfind("", { prop: [DavXml.getEtag] }),
    );
    expect(failure(result)).toMatchObject({ _tag: "DavUnexpectedStatus", status: 200 });
  });

  it("follows a redirect with the same method, depth and body", async () => {
    const { result, sent } = await run(
      [
        respond(301, "", { location: "/moved/" }),
        multistatus("<response><href>a.ics</href><status>HTTP/1.1 200 OK</status></response>"),
      ],
      (dav) => dav.propfind("", { prop: [DavXml.getEtag] }, { depth: 1 }),
    );
    const [first, second] = sent;
    assert(first !== undefined);
    expect(second).toMatchObject({
      method: "PROPFIND",
      url: "https://dav.example.com/moved/",
      headers: { depth: "1" },
      body: first.body,
    });
    expect(success(result).responses[0]?.url).toBe("https://dav.example.com/moved/a.ics");
  });
});

describe("proppatch, report and mkcol", () => {
  const named = DavXml.propertyValue(DavXml.dav("displayname"), "Work");

  it("sends their XML bodies", async () => {
    const patch = await run([multistatus("")], (dav) =>
      dav.proppatch("work/", [named], [DavXml.calendarColor.name]),
    );
    expect(patch.first.method).toBe("PROPPATCH");
    expect(patch.first.body).toMatch(/Work[^]*remove/);

    const report = await run(
      [respond(207, `<multistatus xmlns="DAV:"><sync-token>t2</sync-token></multistatus>`)],
      (dav) => dav.report("work/", DavXml.syncCollection({ prop: [DavXml.getEtag] })),
    );
    expect(report.first).toMatchObject({ method: "REPORT", headers: { depth: "0" } });
    expect(success(report.result).syncToken).toBe("t2");

    const extended = await run([respond(201)], (dav) => dav.mkcol("work/", [named]));
    expect(extended.first.body).toContain("Work");
  });

  it("sends a plain MKCOL without a body", async () => {
    const { result, first } = await run([respond(201)], (dav) => dav.mkcol("work/"));
    expect(Result.isSuccess(result)).toBe(true);
    expect(first).toMatchObject({ method: "MKCOL", body: "" });
    expect(first.headers["content-type"]).toBeUndefined();
  });
});

describe("get and put", () => {
  it("reads content with its ETag and type", async () => {
    const full = await run(
      [respond(200, "BEGIN:VCALENDAR", { etag: '"1"', "content-type": "text/calendar" })],
      (dav) => dav.get("a.ics"),
    );
    expect(success(full.result)).toEqual({
      text: "BEGIN:VCALENDAR",
      etag: '"1"',
      contentType: "text/calendar",
    });

    const { result } = await run([new Response(new Uint8Array())], (dav) => dav.get("a.ics"));
    expect(success(result)).toEqual({ text: "" });
  });

  it("sends the conditions of a PUT and gives the new ETag, if there is one", async () => {
    const contentType = "text/calendar; charset=utf-8";
    const replace = await run([respond(204, "", { etag: '"2"' })], (dav) =>
      dav.put("a.ics", "é", { contentType, ifMatch: '"1"' }),
    );
    expect(replace.first).toMatchObject({
      method: "PUT",
      body: "é",
      headers: { "if-match": '"1"', "content-type": contentType },
    });
    expect(replace.first.headers["if-none-match"]).toBeUndefined();
    expect(success(replace.result)).toEqual(Option.some('"2"'));

    const create = await run([respond(201)], (dav) =>
      dav.put("a.ics", "", { contentType, ifNoneMatch: "*" }),
    );
    expect(create.first.headers["if-none-match"]).toBe("*");
    expect(create.first.headers["content-type"]).toBe(contentType);
    expect(success(create.result)).toEqual(Option.none());
  });
});

describe("delete, copy and move", () => {
  it("sends the destination in full, and whether to overwrite it", async () => {
    const copy = await run([respond(201)], (dav) => dav.copy("a/", "/b/", { depth: 0 }));
    expect(copy.first).toMatchObject({
      method: "COPY",
      url: "https://dav.example.com/cal/a/",
      headers: { destination: "https://dav.example.com/b/", overwrite: "T", depth: "0" },
    });
    const move = await run([respond(201)], (dav) =>
      dav.move("a.ics", "b.ics", { overwrite: false }),
    );
    expect(move.first).toMatchObject({
      method: "MOVE",
      headers: { overwrite: "F", depth: "infinity" },
    });
  });

  it("fails when some of the members failed, and says which", async () => {
    const { result, first } = await run(
      [
        multistatus(`
          <response><href>/cal/a/1.ics</href><status>HTTP/1.1 423 Locked</status></response>
          <response><href>/cal/a/2.ics</href><status>HTTP/1.1 204 No Content</status></response>`),
      ],
      (dav) => dav.delete("a/", { ifMatch: '"1"' }),
    );
    expect(first).toMatchObject({ method: "DELETE", headers: { "if-match": '"1"' } });
    expect(failure(result)).toMatchObject({
      _tag: "DavPartialFailure",
      failures: [{ url: "https://dav.example.com/cal/a/1.ics", status: 423 }],
    });
  });

  it("succeeds on a multistatus without failures", async () => {
    const { result } = await run([multistatus("")], (dav) => dav.delete("a/"));
    expect(Result.isSuccess(result)).toBe(true);
  });
});

describe("options", () => {
  it("reads the DAV classes and the methods", async () => {
    const { result } = await run(
      [respond(200, "", { dav: "1, 3,calendar-access", allow: "GET, PROPFIND" })],
      (dav) => dav.options(""),
    );
    expect(success(result)).toEqual({
      compliance: ["1", "3", "calendar-access"],
      allow: ["GET", "PROPFIND"],
    });
    const none = await run([respond(200)], (dav) => dav.options(""));
    expect(success(none.result)).toEqual({ compliance: [], allow: [] });
  });
});

describe("refusals", () => {
  it.each([
    [403, "DavForbidden"],
    [404, "DavNotFound"],
    [409, "DavConflict"],
    [412, "DavPreconditionFailed"],
    [507, "DavInsufficientStorage"],
    [401, "DavUnexpectedStatus"],
  ])("fails for %i with %s", async (status, tag) => {
    const { result } = await run([respond(status, "no")], (dav) => dav.get("a.ics"));
    expect(failure(result)).toMatchObject({
      _tag: tag,
      method: "GET",
      url: "https://dav.example.com/cal/a.ics",
      status,
      conditions: [],
      body: "no",
    });
  });

  it("names the conditions of a DAV:error body", async () => {
    const { result } = await run(
      [respond(403, `<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>`)],
      (dav) => dav.report("", DavXml.syncCollection({ syncToken: "old", prop: [DavXml.getEtag] })),
    );
    const error = failure(result);
    assert("conditions" in error);
    expect(WebDav.hasCondition(error, DavXml.dav("valid-sync-token"))).toBe(true);
    expect(WebDav.hasCondition(error, DavXml.caldav("valid-sync-token"))).toBe(false);
    expect(error.message).toContain("{DAV:}valid-sync-token");
  });
});

describe("isSameUrl", () => {
  it.each([
    ["https://a.example/caf%C3%A9", "https://a.example/caf%c3%a9", true],
    ["https://a.example/café", "https://a.example/caf%C3%A9", true],
    ["https://a.example/me%40x.org/", "https://a.example/me@x.org/", true],
    ["https://A.example:443/a", "https://a.example/a", true],
    ["https://a.example/a%2Fb", "https://a.example/a/b", false],
    ["https://a.example/a", "https://a.example/a/", false],
    ["https://a.example/A", "https://a.example/a", false],
    ["https://a.example/a?x=1", "https://a.example/a", false],
    ["https://a.example/100%", "https://a.example/100%", true],
    ["https://a.example/100%", "https://a.example/100%25", false],
    ["not a url", "not a url", true],
  ])("%s and %s: %s", (self, that, same) => {
    expect(WebDav.isSameUrl(self, that)).toBe(same);
  });
});

/** A server that redirects `/old/` and echoes every other request in a property. */
const echo = NodeHttp.createServer((request, response) => {
  if (request.url === "/old/") {
    response.writeHead(308, { location: "/new/" }).end();
    return;
  }
  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk: string) => {
    body += chunk;
  });
  request.on("end", () => {
    const seen = `${request.method} ${request.url} ${globalThis.String(request.headers.depth)} ${body.includes("propfind")}`;
    response
      .writeHead(207, { "content-type": "application/xml" })
      .end(
        `<multistatus xmlns="DAV:"><response><href>x</href><propstat><prop><displayname>${seen}</displayname></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`,
      );
  });
});

const listening = Effect.acquireRelease(
  Effect.callback<string>((resume) => {
    echo.listen(0, "127.0.0.1", () => {
      const address = echo.address();
      resume(
        Predicate.isString(address) || Predicate.isNull(address)
          ? Effect.die("The server has no port")
          : Effect.succeed(`http://127.0.0.1:${address.port}`),
      );
    });
  }),
  () =>
    Effect.sync(() => {
      echo.closeAllConnections();
      echo.close();
    }),
);

describe("over fetch", () => {
  const propfindOldPath = Effect.fn("propfindOldPath")(function* () {
    const origin = yield* listening;
    const services = yield* Layer.build(
      Layer.provide(WebDav.layer({ baseUrl: origin }), FetchHttpClient.layer),
    );
    const { responses } = yield* Context.get(services, WebDav.WebDav).propfind(
      "/old/",
      { prop: [DavXml.displayName] },
      { depth: 1 },
    );

    return Array.map(responses, (response) => ({
      path: String.replace(origin, "")(response.url),
      seen: DavXml.readProperty(response, DavXml.displayName),
    }));
  });

  it("passes the method, depth and body on, also through a redirect", async () => {
    expect(await runTest(Effect.scoped(propfindOldPath()))).toEqual([
      { path: "/new/x", seen: Result.succeed(Option.some("PROPFIND /new/ 1 true")) },
    ]);
  });
});
