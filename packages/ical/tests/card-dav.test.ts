/**
 * `CardDav`: what each operation asks for, how cards that cannot be read are
 * told apart, and that a write never replaces a card by accident. Integration
 * tests with a stub `HttpClient`.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as P from "effect/Predicate";
import * as Result from "effect/Result";
import { assert, describe, expect, it } from "vite-plus/test";
import * as CardDav from "../src/CardDav.ts";
import * as VCard from "../src/VCard.ts";
import * as WebDav from "../src/WebDav.ts";
import { runTest } from "./helpers/effect.ts";

const origin = "https://dav.example.com";
const friends = `${origin}/cards/friends/`;

/** Runs an operation against a server that answers with this, and gives what was sent. */
const run = async <A, E>(response: Response, operation: Effect.Effect<A, E, WebDav.WebDav>) => {
  const sent: Array<{
    readonly method: string;
    readonly url: string;
    readonly headers: { readonly [name: string]: string };
    readonly body: string;
  }> = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      sent.push({
        method: request.method,
        url: request.url,
        headers: { ...request.headers },
        body: P.isTagged(request.body, "Raw") ? String(request.body.body) : "",
      });
      return HttpClientResponse.fromWeb(request, response);
    }),
  );
  const result = await runTest(
    operation.pipe(
      Effect.provideServiceEffect(WebDav.WebDav, WebDav.make({ baseUrl: origin })),
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.result,
    ),
  );
  return { result, sent };
};

const succeed = async <A, E>(response: Response, operation: Effect.Effect<A, E, WebDav.WebDav>) => {
  const { result, sent } = await run(response, operation);
  assert(Result.isSuccess(result));
  return { value: result.success, sent };
};

const fail = async <A, E>(response: Response, operation: Effect.Effect<A, E, WebDav.WebDav>) => {
  const { result, sent } = await run(response, operation);
  assert(Result.isFailure(result));
  return { error: result.failure, sent };
};

const multistatus = (body: string) =>
  new Response(
    `<multistatus xmlns="DAV:" xmlns:R="urn:ietf:params:xml:ns:carddav" xmlns:S="http://calendarserver.org/ns/">${body}</multistatus>`,
    { status: 207 },
  );

const found = (href: string, props: string, status = "200 OK") =>
  `<response><href>${href}</href><propstat><prop>${props}</prop><status>HTTP/1.1 ${status}</status></propstat></response>`;

const refused = (href: string, status: string) =>
  `<response><href>${href}</href><status>HTTP/1.1 ${status}</status></response>`;

const vcard = (fn: string) => `BEGIN:VCARD\r\nVERSION:4.0\r\nFN:${fn}\r\nEND:VCARD\r\n`;

const stored = (name: string, data: string) =>
  found(
    `/cards/friends/${name}`,
    `<getetag>"${name}"</getetag><R:address-data>${data}</R:address-data>`,
  );

const jane: VCard.VCard = { ...VCard.make("Jane"), uid: { value: "jane-1" } };

describe("address books", () => {
  it("lists them with the version to write, and leaves out other collections", async () => {
    const { value, sent } = await succeed(
      multistatus(
        [
          found("/cards/", "<resourcetype><collection/></resourcetype>"),
          found(
            "/cards/friends/",
            `<resourcetype><collection/><R:addressbook/></resourcetype>
             <displayname>Friends</displayname>
             <R:addressbook-description>Close ones</R:addressbook-description>
             <R:supported-address-data>
               <R:address-data-type content-type="text/vcard" version="3.0"/>
               <R:address-data-type content-type="text/vcard" version="4.0"/>
             </R:supported-address-data>
             <R:max-resource-size>102400</R:max-resource-size>
             <S:getctag>c1</S:getctag><sync-token>t1</sync-token>`,
          ),
          found(
            "/cards/old/",
            `<resourcetype><collection/><R:addressbook/></resourcetype>
             <R:supported-address-data>
               <R:address-data-type/>
               <R:address-data-type content-type="application/vcard+json" version="4.0"/>
             </R:supported-address-data>
             <R:max-resource-size>lots</R:max-resource-size>`,
          ),
        ].join(""),
      ),
      CardDav.listAddressBooks("/cards/"),
    );
    expect(value).toEqual([
      {
        url: friends,
        version: "4.0",
        displayName: "Friends",
        description: "Close ones",
        maxResourceSize: 102_400,
        ctag: "c1",
        syncToken: "t1",
      },
      { url: `${origin}/cards/old/`, version: "3.0" },
    ]);
    expect(sent[0]).toMatchObject({ method: "PROPFIND", headers: { depth: "1" } });
  });

  it("makes one", async () => {
    const { sent } = await succeed(
      new Response(null, { status: 201 }),
      CardDav.makeAddressBook("/cards/work/", { displayName: "Work", description: "At work" }),
    );
    expect(sent[0]).toMatchObject({ method: "MKCOL", url: `${origin}/cards/work/` });
    expect(sent[0]?.body).toContain("<CR:addressbook/>");
    expect(sent[0]?.body).toContain("<D:displayname>Work</D:displayname>");
    expect(sent[0]?.body).toContain(
      "<CR:addressbook-description>At work</CR:addressbook-description>",
    );
  });

  it("fails when the server refuses a property inside a multistatus", async () => {
    const { error } = await fail(
      multistatus(
        `<response><href>/cards/friends/</href>
           <propstat><prop><displayname/></prop><status>HTTP/1.1 403 Forbidden</status></propstat>
           <propstat><prop><R:addressbook-description/></prop><status>HTTP/1.1 424 Failed Dependency</status></propstat>
         </response>`,
      ),
      CardDav.updateAddressBook(friends, { displayName: "A", description: "B" }),
    );
    expect(error).toMatchObject({
      _tag: "CardDavError",
      message: "The server refused the change: displayname (403), addressbook-description (424)",
    });
  });

  it("changes only what is given, and sends nothing for nothing", async () => {
    const { sent } = await succeed(
      multistatus(found("/cards/friends/", "<displayname/>")),
      CardDav.updateAddressBook(friends, { displayName: "" }),
    );
    expect(sent[0]?.method).toBe("PROPPATCH");
    expect(sent[0]?.body).not.toContain("addressbook-description");
    const nothing = await succeed(new Response(""), CardDav.updateAddressBook(friends, {}));
    expect(nothing.sent).toEqual([]);
  });
});

describe("reading cards", () => {
  it("reads one with its ETag, keeping what Apple adds to a group", async () => {
    const { value } = await succeed(
      new Response(
        "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Team\r\nN:Team;;;;\r\nX-ADDRESSBOOKSERVER-KIND:group\r\nX-ADDRESSBOOKSERVER-MEMBER:urn:uuid:1\r\nEND:VCARD\r\n",
        { headers: { etag: '"1"' } },
      ),
      CardDav.getCard(`${friends}team.vcf`),
    );
    expect(value).toMatchObject({ url: `${friends}team.vcf`, etag: '"1"' });
    const text = await runTest(VCard.encode(value.card, { version: "3.0" }));
    expect(text).toContain("X-ADDRESSBOOKSERVER-KIND:group");
    expect(text).toContain("X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:1");
  });

  it.each([
    ["", "CardDavError"],
    [vcard("A") + vcard("B"), "CardDavError"],
    ["BEGIN:VCARD\r\nFN:A\r\n", "VCardParseError"],
  ])("fails for a resource that does not hold one card: %j", async (text, tag) => {
    const { error } = await fail(new Response(text), CardDav.getCard(`${friends}a.vcf`));
    expect(error).toMatchObject({ _tag: tag });
  });

  it("searches, and tells apart the cards it cannot read and a limit", async () => {
    const { value, sent } = await succeed(
      multistatus(
        [
          stored("a.vcf", vcard("Ann")),
          stored("bad.vcf", "BEGIN:VCARD"),
          found("/cards/friends/empty.vcf", "<getetag>x</getetag>"),
          refused("/cards/friends/", "507 Insufficient Storage"),
        ].join(""),
      ),
      CardDav.queryCards(
        { url: friends, version: "4.0" },
        { filters: [{ name: "FN", textMatches: [{ text: "an" }] }], limit: 3 },
      ),
    );
    expect(value.cards).toMatchObject([
      { url: `${friends}a.vcf`, etag: '"a.vcf"', card: { fn: [{ value: "Ann" }] } },
    ]);
    expect(Arr.map(value.failed, ({ url }) => url)).toEqual([
      `${friends}bad.vcf`,
      `${friends}empty.vcf`,
    ]);
    expect(value.isTruncated).toBe(true);
    expect(sent[0]).toMatchObject({ method: "REPORT", headers: { depth: "1" } });
    expect(sent[0]?.body).toContain('<CR:address-data content-type="text/vcard" version="4.0"/>');
    expect(sent[0]?.body).toContain("<CR:nresults>3</CR:nresults>");
  });

  it("reads several, and reports those that are gone or left out", async () => {
    const { value, sent } = await succeed(
      multistatus(
        [
          stored("caf%c3%a9.vcf", vcard("Ann")),
          refused("/cards/friends/b.vcf", "404 Not Found"),
        ].join(""),
      ),
      CardDav.getCards({ url: friends }, [
        `${friends}caf%C3%A9.vcf`,
        `${friends}b.vcf`,
        `${friends}c.vcf`,
      ]),
    );
    expect(value.cards).toHaveLength(1);
    expect(value.failed).toMatchObject([
      { url: `${friends}b.vcf`, status: 404 },
      { url: `${friends}c.vcf` },
    ]);
    expect(value.isTruncated).toBe(false);
    expect(sent[0]?.body).toContain("<D:href>/cards/friends/caf%C3%A9.vcf</D:href>");
    expect(sent[0]?.body).toContain("<CR:address-data/>");
  });

  it("asks nothing for no cards", async () => {
    const { value, sent } = await succeed(new Response(""), CardDav.getCards({ url: friends }, []));
    expect(value.cards).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("writing cards", () => {
  it.each([
    ["jane-1", "jane-1.vcf"],
    ["urn:uuid:4FBE8971", "4FBE8971.vcf"],
    ["../a/b?c", "..%2Fa%2Fb%3Fc.vcf"],
  ])("creates one at a URL made from its UID: %s", async (uid, name) => {
    const { value, sent } = await succeed(
      new Response(null, { status: 201, headers: { etag: '"1"' } }),
      CardDav.createCard({ url: "/cards/friends" }, { ...jane, uid: { value: uid } }),
    );
    expect(value).toEqual({ url: `/cards/friends/${name}`, etag: '"1"' });
    expect(sent[0]).toMatchObject({
      method: "PUT",
      url: `${friends}${name}`,
      headers: { "if-none-match": "*" },
    });
    expect(sent[0]?.body).toContain("VERSION:3.0");
  });

  it.each([undefined, "", "urn:uuid:", "\uD800"])(
    "does not send a card with no usable UID: %j",
    async (uid) => {
      const { error, sent } = await fail(
        new Response(""),
        CardDav.createCard(
          { url: friends },
          uid === undefined ? VCard.make("Jane") : { ...jane, uid: { value: uid } },
        ),
      );
      expect(error).toMatchObject({ _tag: "CardDavError" });
      expect(sent).toEqual([]);
    },
  );

  it("replaces one only if it has not changed", async () => {
    const update = CardDav.updateCard(
      { url: friends, version: "4.0" },
      { url: `${friends}a.vcf`, etag: '"1"', card: jane },
    );
    const { value, sent } = await succeed(new Response(null, { status: 204 }), update);
    expect(value).toEqual({ url: `${friends}a.vcf` });
    expect(sent[0]).toMatchObject({ method: "PUT", headers: { "if-match": '"1"' } });
    expect(sent[0]?.body).toContain("VERSION:4.0");
    const { error } = await fail(new Response(null, { status: 412 }), update);
    expect(error).toMatchObject({ _tag: "DavPreconditionFailed" });
  });

  it.each([
    ["<D:href> /cards/friends/x.vcf </D:href>", `${friends}x.vcf`],
    ["", undefined],
  ])("says which card has the UID already: %j", async (href, existing) => {
    const { error } = await fail(
      new Response(
        `<D:error xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav"><C:no-uid-conflict>${href}</C:no-uid-conflict></D:error>`,
        { status: 409 },
      ),
      CardDav.createCard({ url: friends }, jane),
    );
    expect(error).toMatchObject({ _tag: "CardUidConflict", url: `${friends}jane-1.vcf` });
    expect("existing" in error ? error.existing : undefined).toBe(existing);
  });
});
