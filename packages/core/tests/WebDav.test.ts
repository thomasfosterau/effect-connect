// WebDAV on the wire: request bodies a server can read back, and total parsing of what servers answer.

import { describe, expect, it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as WebDav from "../src/WebDav.ts";

const listing = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:x="urn:example">
  <d:response>
    <d:href>/files/</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/></d:resourcetype>
        <d:displayname>Files</d:displayname>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/files/a%20b.txt</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype/>
        <d:getetag>"v1"</d:getetag>
        <d:getcontenttype>text/plain</d:getcontenttype>
        <d:getcontentlength>12</d:getcontentlength>
        <d:getlastmodified>Mon, 12 Jan 1998 09:25:56 GMT</d:getlastmodified>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
    <d:propstat>
      <d:prop><x:colour/></d:prop>
      <d:status>HTTP/1.1 404 Not Found</d:status>
    </d:propstat>
  </d:response>
  <d:sync-token>http://example.com/sync/3</d:sync-token>
</d:multistatus>`;

const reparse = (body: string) => Effect.map(Xml.parse(body), (doc) => doc.root);
const names = (element: Xml.XmlElement) => Array.map(element.elements, (child) => child.name.clark);
const texts = (element: Xml.XmlElement) =>
  Array.map(element.elements, (child) => child.textContent);

const reject = <A>(effect: Effect.Effect<A, WebDav.DavProtocolError>) =>
  Effect.match(effect, { onFailure: (error) => error._tag, onSuccess: () => "succeeded" });

describe("parseMultistatus", () => {
  it.effect("reads responses, statuses and the sync token", () =>
    Effect.gen(function* () {
      const status = yield* WebDav.parseMultistatus(listing);
      expect(status.syncToken).toEqual(Option.some("http://example.com/sync/3"));
      const resources = Array.map(status.responses, WebDav.resourceOf);
      expect(resources).toMatchObject([
        { href: "/files/", collection: true, displayName: Option.some("Files") },
        {
          href: "/files/a%20b.txt",
          collection: false,
          etag: Option.some('"v1"'),
          contentType: Option.some("text/plain"),
          contentLength: Option.some(12),
          displayName: Option.none(),
        },
      ]);
      expect(
        Array.map(resources, (resource) =>
          Option.map(resource.lastModified, DateTime.toEpochMillis),
        ),
      ).toEqual([
        Option.none(),
        Option.some(DateTime.toEpochMillis(DateTime.makeUnsafe("1998-01-12T09:25:56Z"))),
      ]);
    }),
  );

  it.effect("ignores properties from a failed propstat", () =>
    Effect.gen(function* () {
      const status = yield* WebDav.parseMultistatus(listing);
      expect(
        Array.map(status.responses, (response) =>
          Array.map(response.propstats, (propstat) => propstat.status),
        ),
      ).toEqual([[200], [200, 404]]);
      expect(
        Array.map(status.responses, (response) =>
          WebDav.property(response, WebDav.propertyName("colour", "urn:example")),
        ),
      ).toEqual([Option.none(), Option.none()]);
    }),
  );

  it.effect("reads a removed member's own status and its conditions", () =>
    Effect.gen(function* () {
      const status = yield* WebDav.parseMultistatus(`<multistatus xmlns="DAV:">
        <response><href>/gone</href><status>HTTP/1.1 404 Not Found</status></response>
        <response><href>/locked</href><status>HTTP/1.1 423 Locked</status>
          <error><lock-token-submitted><href>/locked</href></lock-token-submitted></error>
          <responsedescription>locked</responsedescription></response>
      </multistatus>`);
      expect(
        Array.map(status.responses, (response) => ({
          status: response.status,
          locked: WebDav.hasCondition(response.conditions, "lock-token-submitted"),
          description: response.description,
        })),
      ).toEqual([
        { status: Option.some(404), locked: false, description: Option.none() },
        { status: Option.some(423), locked: true, description: Option.some("locked") },
      ]);
      expect(status.syncToken).toEqual(Option.none());
    }),
  );

  it.effect("treats malformed property values as absent", () =>
    Effect.gen(function* () {
      const status = yield* WebDav.parseMultistatus(`<D:multistatus xmlns:D="DAV:"><D:response>
        <D:href>/x</D:href><D:propstat><D:prop>
          <D:getcontentlength>-3</D:getcontentlength><D:getlastmodified>soon</D:getlastmodified><D:getetag> </D:getetag>
        </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`);
      expect(Array.map(status.responses, WebDav.resourceOf)).toMatchObject([
        { contentLength: Option.none(), lastModified: Option.none(), etag: Option.none() },
      ]);
    }),
  );

  it.effect("fails with DavProtocolError on anything but a well-formed multistatus", () =>
    Effect.forEach(
      [
        "<html><body>Sign in",
        `<D:prop xmlns:D="DAV:"/>`,
        `<multistatus/>`,
        `<D:multistatus xmlns:D="DAV:"><D:response/></D:multistatus>`,
        `<D:multistatus xmlns:D="DAV:"><D:response><D:href>/a</D:href><D:propstat><D:prop/></D:propstat></D:response></D:multistatus>`,
      ],
      (body) =>
        Effect.map(Effect.flip(WebDav.parseMultistatus(body)), (error) =>
          expect(error).toBeInstanceOf(WebDav.DavProtocolError),
        ),
      { concurrency: 1 },
    ),
  );

  it.effect("never quotes the body in its message", () =>
    Effect.map(Effect.flip(WebDav.parseMultistatus("<secret>hunter2")), (error) =>
      expect(error.message).not.toContain("hunter2"),
    ),
  );
});

describe("request bodies", () => {
  it.effect("PROPFIND names properties in their own namespaces", () =>
    Effect.gen(function* () {
      const root = yield* reparse(
        WebDav.propfindBody([
          WebDav.properties.etag,
          WebDav.propertyName("calendar-color", "http://apple.com/ns/ical/"),
        ]),
      );
      expect(root.name.clark).toBe("{DAV:}propfind");
      expect(Array.flatMap(root.elements, names)).toEqual([
        "{DAV:}getetag",
        "{http://apple.com/ns/ical/}calendar-color",
      ]);
    }),
  );

  it.effect("PROPFIND allprop and propname", () =>
    Effect.gen(function* () {
      expect(names(yield* reparse(WebDav.propfindBody("allprop")))).toEqual(["{DAV:}allprop"]);
      expect(names(yield* reparse(WebDav.propfindBody("propname")))).toEqual(["{DAV:}propname"]);
    }),
  );

  it.effect("sync-collection escapes the token and carries a limit", () =>
    Effect.gen(function* () {
      const root = yield* reparse(
        WebDav.syncCollectionBody({
          token: Option.some("http://x/?a=1&b=<2>"),
          properties: [WebDav.properties.etag],
          limit: 50.7,
        }),
      );
      expect(names(root)).toEqual([
        "{DAV:}sync-token",
        "{DAV:}sync-level",
        "{DAV:}limit",
        "{DAV:}prop",
      ]);
      expect(texts(root)).toEqual(["http://x/?a=1&b=<2>", "1", "50", ""]);
    }),
  );

  it.effect("an initial sync sends an empty token", () =>
    Effect.gen(function* () {
      const root = yield* reparse(
        WebDav.syncCollectionBody({ token: Option.none(), properties: [], depth: "infinity" }),
      );
      expect(texts(root)).toEqual(["", "infinite", ""]);
    }),
  );

  it.effect("lockinfo carries scope and an escaped owner", () =>
    Effect.gen(function* () {
      const root = yield* reparse(WebDav.lockInfoBody({ scope: "shared", owner: "Ada & co" }));
      expect(names(root)).toEqual(["{DAV:}lockscope", "{DAV:}locktype", "{DAV:}owner"]);
      expect(Array.flatMap(root.elements, names)).toEqual(["{DAV:}shared", "{DAV:}write"]);
      expect(texts(root)).toEqual(["", "", "Ada & co"]);
    }),
  );
});

describe("locks", () => {
  it.effect("reads tokens from lockdiscovery", () =>
    Effect.map(
      WebDav.parseLockDiscovery(`<D:prop xmlns:D="DAV:"><D:lockdiscovery>
        <D:activelock><D:locktoken><D:href> opaquelocktoken:abc </D:href></D:locktoken></D:activelock>
      </D:lockdiscovery></D:prop>`),
      (tokens) => expect(tokens).toEqual(["opaquelocktoken:abc"]),
    ),
  );

  it("reads the Lock-Token header", () => {
    expect(WebDav.parseLockTokenHeader(" <opaquelocktoken:abc> ")).toEqual(
      Option.some("opaquelocktoken:abc"),
    );
    expect(WebDav.parseLockTokenHeader("opaquelocktoken:abc")).toEqual(Option.none());
    expect(WebDav.parseLockTokenHeader("<>")).toEqual(Option.none());
    expect(WebDav.ifLockToken("opaquelocktoken:abc")).toEqual({ If: "(<opaquelocktoken:abc>)" });
  });

  it("writes Timeout in whole seconds, at least one", () => {
    expect(WebDav.timeoutHeader(Duration.minutes(2))).toEqual({ Timeout: "Second-120" });
    expect(WebDav.timeoutHeader(Duration.millis(10))).toEqual({ Timeout: "Second-1" });
    expect(WebDav.timeoutHeader("infinite")).toEqual({ Timeout: "Infinite" });
  });
});

describe("errors", () => {
  it.effect("reads the conditions of a DAV:error body", () =>
    Effect.map(
      WebDav.parseErrorConditions(`<D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>`),
      (conditions) => {
        expect(WebDav.hasCondition(conditions, "valid-sync-token")).toBe(true);
        expect(WebDav.hasCondition(conditions, "no-conflicting-lock")).toBe(false);
      },
    ),
  );

  it.effect("reads an HTML error page as no condition", () =>
    Effect.map(WebDav.parseErrorConditions("<html>nope"), (conditions) =>
      expect(conditions).toEqual([]),
    ),
  );
});

describe("headers", () => {
  it("quotes bare entity tags and keeps quoted and weak ones", () => {
    expect(WebDav.ifMatch("abc")).toEqual({ "If-Match": '"abc"' });
    expect(WebDav.ifMatch(' "abc" ')).toEqual({ "If-Match": '"abc"' });
    expect(WebDav.quoteEtag('W/"abc"')).toBe('W/"abc"');
  });

  it("writes Destination, Overwrite and Depth", () => {
    expect(WebDav.destinationHeaders("https://dav.example/b", false)).toEqual({
      Destination: "https://dav.example/b",
      Overwrite: "F",
    });
    expect(WebDav.destinationHeaders("https://dav.example/b", true).Overwrite).toBe("T");
    expect(WebDav.depthHeader("infinity")).toEqual({ Depth: "infinity" });
  });

  it("parses status lines", () => {
    expect(WebDav.parseStatusLine("HTTP/1.1 207 Multi-Status")).toEqual(Option.some(207));
    expect(WebDav.parseStatusLine("HTTP/1.1  404")).toEqual(Option.some(404));
    expect(WebDav.parseStatusLine("HTTP/1.1 OK")).toEqual(Option.none());
    expect(WebDav.parseStatusLine("")).toEqual(Option.none());
  });
});

describe("resolveHref", () => {
  const base = "https://dav.example/files/";

  it("resolves paths and same-origin URLs", () => {
    expect(WebDav.resolveHref(base, "/files/a%20b.txt")).toEqual(
      Option.some("https://dav.example/files/a%20b.txt"),
    );
    expect(WebDav.resolveHref(base, "sub/")).toEqual(Option.some("https://dav.example/files/sub/"));
    expect(WebDav.resolveHref(base, "https://dav.example/other")).toEqual(
      Option.some("https://dav.example/other"),
    );
  });

  it("refuses another origin and a bad base", () => {
    expect(WebDav.resolveHref(base, "https://evil.example/x")).toEqual(Option.none());
    expect(WebDav.resolveHref(base, "//evil.example/x")).toEqual(Option.none());
    expect(WebDav.resolveHref("not a url", "/x")).toEqual(Option.none());
  });
});

describe("what a server reads and writes", () => {
  const color = WebDav.propertyName("color", "urn:example");

  it.effect("reads back the bodies a client builds", () =>
    Effect.gen(function* () {
      expect(yield* WebDav.parsePropfind(WebDav.propfindBody("propname"))).toBe("propname");
      expect(yield* WebDav.parsePropfind(WebDav.propfindBody("allprop"))).toBe("allprop");
      expect(yield* WebDav.parsePropfind("")).toBe("allprop");
      expect(
        yield* WebDav.parsePropfind(WebDav.propfindBody([WebDav.properties.etag, color])),
      ).toEqual([WebDav.properties.etag, color]);
      expect(
        yield* WebDav.parseLockInfo(WebDav.lockInfoBody({ scope: "shared", owner: "ada" })),
      ).toEqual(Option.some({ scope: "shared", owner: "ada" }));
      expect(yield* WebDav.parseLockInfo(" ")).toEqual(Option.none());
      expect(
        yield* WebDav.parseSyncCollection(
          WebDav.syncCollectionBody({
            token: Option.some("t1"),
            properties: [WebDav.properties.etag],
            depth: "infinity",
            limit: 5,
          }),
        ),
      ).toEqual({
        token: Option.some("t1"),
        properties: [WebDav.properties.etag],
        depth: "infinity",
        limit: 5,
      });
      const update = yield* WebDav.parsePropertyUpdate(
        WebDav.propertyUpdateBody({
          set: [Xml.element("color", [Xml.attr("xmlns", "urn:example")], [Xml.text("red")])],
          remove: [WebDav.properties.displayName],
        }),
      );
      expect(Array.map(update.set, (xmlElement) => xmlElement.textContent)).toEqual(["red"]);
      expect(update.remove).toEqual([WebDav.properties.displayName]);
    }),
  );

  it.effect("refuses bodies that ask for nothing it knows", () =>
    Effect.gen(function* () {
      expect(yield* reject(WebDav.parsePropfind('<D:propfind xmlns:D="DAV:"/>'))).toBe(
        "DavProtocolError",
      );
      expect(
        yield* reject(
          WebDav.parseLockInfo(
            '<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope></D:lockinfo>',
          ),
        ),
      ).toBe("DavProtocolError");
      expect(yield* reject(WebDav.parseSyncCollection('<D:sync-collection xmlns:D="DAV:"/>'))).toBe(
        "DavProtocolError",
      );
    }),
  );

  it.effect("writes a multistatus the parser reads back", () =>
    Effect.gen(function* () {
      const multistatus: WebDav.Multistatus = {
        responses: [
          {
            href: "/dav/a.txt",
            status: Option.none(),
            propstats: [
              { status: 200, properties: [WebDav.davElement("getetag", [Xml.text('"1"')])] },
            ],
            conditions: [],
            description: Option.none(),
          },
          {
            href: "/dav/gone.txt",
            status: Option.some(404),
            propstats: [],
            conditions: [WebDav.propertyName("valid-sync-token")],
            description: Option.some("gone"),
          },
        ],
        syncToken: Option.some("t2"),
      };
      const parsed = yield* WebDav.parseMultistatus(WebDav.multistatusBody(multistatus));
      expect(parsed.syncToken).toEqual(Option.some("t2"));
      expect(
        Array.map(parsed.responses, (response) => [
          response.href,
          response.status,
          response.description,
        ]),
      ).toEqual([
        ["/dav/a.txt", Option.none(), Option.none()],
        ["/dav/gone.txt", Option.some(404), Option.some("gone")],
      ]);
      expect(parsed.responses[1]?.conditions).toEqual([WebDav.propertyName("valid-sync-token")]);
      expect(WebDav.statusLine(424)).toBe("HTTP/1.1 424 Failed Dependency");
      expect(WebDav.statusLine(599)).toBe("HTTP/1.1 599 Status");
    }),
  );

  it("reads the lock tokens an If header submits, and a Timeout", () => {
    expect(
      WebDav.submittedLockTokens(
        '</dav/a> (<urn:uuid:1> ["etag"]) (Not <urn:uuid:2>) (<urn:uuid:3>) (<urn:uuid:1>)',
      ),
    ).toEqual(["urn:uuid:1", "urn:uuid:3"]);
    expect(WebDav.submittedLockTokens("garbage")).toEqual([]);
    expect(WebDav.parseTimeoutHeader("Infinite, Second-60")).toEqual(Option.some("infinite"));
    expect(WebDav.parseTimeoutHeader("Bogus, Second-60")).toEqual(
      Option.some(Duration.seconds(60)),
    );
    expect(WebDav.parseTimeoutHeader("Second-")).toEqual(Option.none());
  });
});
