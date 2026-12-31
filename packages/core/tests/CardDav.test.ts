// CardDAV against canned answers at the `fetch` seam: discovery, address book listing, the two reports, MKCOL and contact reads and writes.

import { describe, expect, it as test, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as CardDav from "../src/CardDav.ts";
import * as VCard from "../src/VCard.ts";
import {
  type Answer,
  created,
  escapeXml,
  harness as harnessAt,
  http,
  multistatusIn,
  ok,
  reasonOf,
} from "./support/davHarness.ts";

const multistatus = multistatusIn(CardDav.namespace);
const harness = (answers: Readonly<Record<string, Answer>>) =>
  harnessAt("https://carddav.example", answers);

const contact = (uid: string, fullName: string) => VCard.print(VCard.card({ uid, fullName }));

const objectResponse = (href: string, data: string) =>
  ok(
    href,
    `<D:getetag>"${href.length}"</D:getetag><C:address-data>${escapeXml(data)}</C:address-data>`,
  );

describe("CardDav", () => {
  layer(http)((it) => {
    it.effect("discovers the principal and its address book homes", () =>
      Effect.gen(function* () {
        const { run } = harness({
          "PROPFIND /": () =>
            multistatus(
              ok(
                "/",
                "<D:current-user-principal><D:href>/principals/ada/</D:href></D:current-user-principal>",
              ),
            ),
          "PROPFIND /principals/ada/": () =>
            multistatus(
              ok(
                "/principals/ada/",
                "<C:addressbook-home-set><D:href>/books/ada/</D:href></C:addressbook-home-set>",
              ),
            ),
        });
        expect(yield* run((client) => CardDav.discover(client))).toEqual({
          principal: "principals/ada/",
          homes: ["books/ada/"],
        });
        const homeless = harness({
          "PROPFIND /": () =>
            multistatus(
              ok("/", "<D:current-user-principal><D:href>/p/</D:href></D:current-user-principal>"),
            ),
          "PROPFIND /p/": () => multistatus(ok("/p/", "")),
        });
        expect(yield* reasonOf(homeless.run((client) => CardDav.discover(client)))).toBe(
          "Protocol",
        );
      }),
    );

    it.effect("lists a home's address books and what they say about themselves", () =>
      Effect.gen(function* () {
        const { seen, run } = harness({
          "PROPFIND /books/ada/": () =>
            multistatus(
              [
                ok("/books/ada/", "<D:resourcetype><D:collection/></D:resourcetype>"),
                ok(
                  "/books/ada/default/",
                  [
                    "<D:resourcetype><D:collection/><C:addressbook/></D:resourcetype>",
                    "<D:displayname>Friends</D:displayname>",
                    "<C:addressbook-description>People</C:addressbook-description>",
                    "<C:max-resource-size>102400</C:max-resource-size>",
                    "<D:sync-token>https://carddav.example/sync/3</D:sync-token>",
                  ].join(""),
                ),
                ok(
                  "/books/ada/odd/",
                  "<D:resourcetype><D:collection/><C:addressbook/></D:resourcetype><C:max-resource-size>lots</C:max-resource-size>",
                ),
              ].join(""),
            ),
        });
        expect(yield* run((client) => CardDav.addressBooks(client, "books/ada/"))).toEqual([
          {
            path: "books/ada/default/",
            displayName: Option.some("Friends"),
            description: Option.some("People"),
            maxResourceSize: Option.some(102400),
            syncToken: Option.some("https://carddav.example/sync/3"),
            ctag: Option.none(),
          },
          {
            path: "books/ada/odd/",
            displayName: Option.none(),
            description: Option.none(),
            maxResourceSize: Option.none(),
            syncToken: Option.none(),
            ctag: Option.none(),
          },
        ]);
        expect(seen[0]?.headers.get("depth")).toBe("1");
      }),
    );

    it.effect("queries contacts by property, and keeps one unreadable contact to itself", () =>
      Effect.gen(function* () {
        const { seen, run } = harness({
          "REPORT /books/ada/default/": () =>
            multistatus(
              [
                objectResponse("/books/ada/default/a.vcf", contact("a", "Ada Lovelace")),
                objectResponse("/books/ada/default/b.vcf", "not a card"),
              ].join(""),
            ),
        });
        const objects = yield* run((client) =>
          CardDav.query(client, "books/ada/default/", {
            filters: [{ property: "fn", text: "ada" }, { property: "email" }],
            limit: 10,
          }),
        );
        expect(
          objects.map((addressObject) => [
            addressObject.path,
            Result.isSuccess(addressObject.card),
          ]),
        ).toEqual([
          ["books/ada/default/a.vcf", true],
          ["books/ada/default/b.vcf", false],
        ]);
        expect(
          Option.flatMap(Option.fromNullishOr(objects[0]), (addressObject) =>
            Option.flatMap(Result.getSuccess(addressObject.card), (card) => VCard.text(card, "FN")),
          ),
        ).toEqual(Option.some("Ada Lovelace"));
        const body = seen[0]?.body ?? "";
        expect(body).toContain(
          '<C:filter test="anyof"><C:prop-filter name="FN"><C:text-match collation="i;unicode-casemap" match-type="contains">ada</C:text-match></C:prop-filter><C:prop-filter name="EMAIL"/></C:filter>',
        );
        expect(body).toContain("<C:limit><C:nresults>10</C:nresults></C:limit>");
      }),
    );

    it.effect("gets several contacts in one multiget, and fails on a stray href", () =>
      Effect.gen(function* () {
        const { seen, run } = harness({
          "REPORT /books/ada/default/": () =>
            multistatus(objectResponse("/books/ada/default/a.vcf", contact("a", "Ada"))),
        });
        const objects = yield* run((client) =>
          CardDav.multiget(client, "books/ada/default/", ["books/ada/default/a.vcf"]),
        );
        expect(objects.map((addressObject) => addressObject.path)).toEqual([
          "books/ada/default/a.vcf",
        ]);
        expect(seen[0]?.body).toContain("<D:href>/books/ada/default/a.vcf</D:href>");
        const stray = harness({
          "REPORT /b/": () =>
            multistatus(objectResponse("https://elsewhere.example/a.vcf", contact("a", "x"))),
        });
        expect(yield* reasonOf(stray.run((client) => CardDav.query(client, "b/")))).toBe(
          "Protocol",
        );
        const html = harness({ "REPORT /b/": () => new Response("<html>", { status: 207 }) });
        expect(yield* reasonOf(html.run((client) => CardDav.query(client, "b/")))).toBe("Protocol");
      }),
    );

    it.effect("makes an address book with an extended MKCOL", () =>
      Effect.gen(function* () {
        const { seen, run } = harness({ "MKCOL /books/ada/work/": created });
        yield* run((client) =>
          CardDav.makeAddressBook(client, "books/ada/work/", {
            displayName: "Work & co",
            description: "Colleagues",
          }),
        );
        expect(seen[0]?.headers.get("content-type")).toContain("xml");
        expect(seen[0]?.body).toContain(
          "<D:resourcetype><D:collection/><C:addressbook/></D:resourcetype><D:displayname>Work &amp; co</D:displayname><C:addressbook-description>Colleagues</C:addressbook-description>",
        );
      }),
    );

    it.effect("gets and puts contacts as text/vcard", () =>
      Effect.gen(function* () {
        const data = contact("g", "Grace Hopper");
        const { seen, run } = harness({
          "GET /b/g.vcf": () =>
            new Response(data, {
              status: 200,
              headers: { etag: '"4"', "content-type": "text/vcard" },
            }),
          "PUT /b/g.vcf": () => new Response(null, { status: 204, headers: { etag: '"5"' } }),
        });
        const object = yield* run((client) => CardDav.getObject(client, "b/g.vcf"));
        expect(object.etag).toEqual(Option.some('"4"'));
        const card = yield* Effect.fromResult(object.card);
        const etag = yield* run((client) =>
          CardDav.putObject(client, "b/g.vcf", card, { ifMatch: '"4"' }),
        );
        expect(etag).toEqual(Option.some('"5"'));
        const put = seen[1];
        expect(put?.headers.get("content-type")).toBe("text/vcard; charset=utf-8");
        expect(put?.headers.get("if-match")).toBe('"4"');
        expect(put?.body).toBe(data);
      }),
    );
  });
});

describe("CardDav.queryBody", () => {
  test("matches every card without filters", () => {
    const body = CardDav.queryBody({ test: "allof" });
    expect(body).toContain('<C:filter test="allof"/>');
    expect(body).not.toContain("nresults");
  });
});
