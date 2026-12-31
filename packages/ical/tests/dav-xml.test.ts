/**
 * `DavXml`: how multistatus and error bodies are read whatever their prefixes,
 * how common properties decode, and the request bodies it writes (RFC 4918,
 * RFC 4791, RFC 6352, RFC 6578). Unit tests.
 */

import * as DateTime from "effect/DateTime";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { assert, describe, expect, it } from "vite-plus/test";
import * as DavXml from "../src/DavXml.ts";
import { runOutcome, runResult, runTest } from "./helpers/effect.ts";

const { appleIcal, caldav, carddav, dav } = DavXml;

const multistatus = (xml: string) => {
  const result = runResult(DavXml.parseMultistatus(xml));
  assert(Result.isSuccess(result));
  return result.success;
};

/** A response with one 200 propstat that holds these property elements. */
const responseWith = (props: string) => {
  const [response] = multistatus(
    `<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:R="urn:ietf:params:xml:ns:carddav"
      xmlns:S="http://calendarserver.org/ns/" xmlns:A="http://apple.com/ns/ical/">
      <response><href>/a/</href><propstat><prop>${props}</prop><status>HTTP/1.1 200 OK</status></propstat></response>
    </multistatus>`,
  ).responses;
  assert(response !== undefined);
  return response;
};

const read = <A>(property: DavXml.Property<A>, props: string) =>
  DavXml.readProperty(responseWith(props), property);

const oneResponse = (body: string) =>
  `<multistatus xmlns="DAV:"><response>${body}</response></multistatus>`;

describe("parseMultistatus", () => {
  it("reads propstats, statuses and the sync token, whatever the prefixes", () => {
    const result = multistatus(`<?xml version="1.0" encoding="utf-8"?>
      <x:multistatus xmlns:x="DAV:" xmlns:D="urn:other">
        <x:response>
          <x:href>
            /dav/caf%C3%A9.ics
          </x:href>
          <x:propstat>
            <x:prop><x:getetag>"1"</x:getetag><D:getetag>"other"</D:getetag></x:prop>
            <x:status>HTTP/1.1 200 OK</x:status>
          </x:propstat>
          <x:propstat>
            <x:prop><x:displayname/></x:prop>
            <x:status>HTTP/1.1 404 Not Found</x:status>
          </x:propstat>
        </x:response>
        <x:response>
          <x:href>https://example.com/dav/gone.ics</x:href>
          <x:status>HTTP/2 404</x:status>
        </x:response>
        <x:sync-token>http://example.com/sync/2</x:sync-token>
      </x:multistatus>`);
    expect(result.syncToken).toBe("http://example.com/sync/2");
    expect(
      Array.map(result.responses, ({ href, status, propstats }) => ({
        href,
        status,
        propstats: Array.map(propstats, (propstat) => [
          propstat.status,
          Array.map(propstat.props, ({ name }) => name.clark),
        ]),
      })),
    ).toEqual([
      {
        href: "/dav/caf%C3%A9.ics",
        status: undefined,
        propstats: [
          [200, ["{DAV:}getetag", "{urn:other}getetag"]],
          [404, ["{DAV:}displayname"]],
        ],
      },
      { href: "https://example.com/dav/gone.ics", status: 404, propstats: [] },
    ]);
  });

  it("gives each href that shares a status a response of its own", () => {
    const { responses } = multistatus(
      `<D:multistatus xmlns:D="DAV:"><D:response><D:href>/a</D:href><D:href>/b</D:href>
       <D:status>HTTP/1.1 423 Locked</D:status>
       <D:error><D:lock-token-submitted/></D:error>
       <D:responsedescription>Locked by someone</D:responsedescription>
       </D:response></D:multistatus>`,
    );
    expect(Array.map(responses, ({ href, status }) => [href, status])).toEqual([
      ["/a", 423],
      ["/b", 423],
    ]);
    expect(responses[1]?.responseDescription).toBe("Locked by someone");
    expect(DavXml.hasCondition(responses[1]?.error ?? [], dav("lock-token-submitted"))).toBe(true);
  });

  it("reads a multistatus without responses", () => {
    expect(multistatus('<multistatus xmlns="DAV:"/>')).toEqual({ responses: [] });
  });

  it.each([
    ["text that is not XML", "<html><br></html>", /br/],
    ["another document", "<html/>", /Expected a \{DAV:\}multistatus document, got html/],
    ["a multistatus in no namespace", "<multistatus/>", /Expected a \{DAV:\}multistatus/],
    ["a response without an href", oneResponse("<status>HTTP/1.1 200 OK</status>"), /no href/],
    [
      "a propstat without a status",
      oneResponse("<href>/</href><propstat><prop/></propstat>"),
      /no status/,
    ],
    [
      "a malformed status",
      oneResponse("<href>/</href><status>200 OK</status>"),
      /Not an HTTP status line: "200 OK"/,
    ],
  ])("refuses %s", (_, xml, message) => {
    const result = runResult(DavXml.parseMultistatus(xml));
    assert(Result.isFailure(result));
    expect(result.failure._tag).toBe("DavXmlError");
    expect(result.failure.message).toMatch(message);
  });
});

describe("parseError", () => {
  it("lists the conditions, which match by namespace", async () => {
    const error = await runTest(
      DavXml.parseError(
        `<D:error xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
           <C:no-uid-conflict><D:href>/a.ics</D:href></C:no-uid-conflict>
         </D:error>`,
      ),
    );
    expect(DavXml.hasCondition(error, caldav("no-uid-conflict"))).toBe(true);
    expect(DavXml.hasCondition(error, dav("no-uid-conflict"))).toBe(false);
  });
});

describe("readProperty", () => {
  it("reads text properties, trimmed, and keeps the text of data", () => {
    const props = `<displayname> Work </displayname><getetag>W/"1"</getetag>
      <C:calendar-data>BEGIN:VCALENDAR&#13;
 X
</C:calendar-data>`;
    expect(read(DavXml.displayName, props)).toEqual(Result.succeed(Option.some("Work")));
    expect(read(DavXml.getEtag, props)).toEqual(Result.succeed(Option.some('W/"1"')));
    expect(read(DavXml.calendarData, props)).toEqual(
      Result.succeed(Option.some("BEGIN:VCALENDAR\r\n X\n")),
    );
  });

  it("tells resource types apart by namespace", () => {
    const calendar = Result.getOrElse(
      read(DavXml.resourceType, "<resourcetype><collection/><C:calendar/></resourcetype>"),
      () => Option.none(),
    );
    assert(Option.isSome(calendar));
    expect(calendar.value).toMatchObject({
      isCollection: true,
      isCalendar: true,
      isAddressBook: false,
      isPrincipal: false,
    });
    expect(Array.map(calendar.value.types, ({ local }) => local)).toEqual([
      "collection",
      "calendar",
    ]);
    expect(read(DavXml.resourceType, "<resourcetype><calendar/></resourcetype>")).toMatchObject({
      success: { value: { isCalendar: false } },
    });
  });

  it("reads hrefs, component names, privileges, dates and quotas", () => {
    const props = `
      <current-user-principal><href>/me/</href></current-user-principal>
      <C:calendar-home-set><href>/cal/</href><href>/shared/</href></C:calendar-home-set>
      <C:supported-calendar-component-set><C:comp name="VEVENT"/><C:comp name="vtodo"/></C:supported-calendar-component-set>
      <current-user-privilege-set><privilege><read/></privilege><privilege><C:read-free-busy/></privilege></current-user-privilege-set>
      <getlastmodified>Mon, 12 Jan 1998 09:25:56 GMT</getlastmodified>
      <quota-available-bytes>-3</quota-available-bytes>`;
    expect(read(DavXml.currentUserPrincipal, props)).toEqual(
      Result.succeed(Option.some(Option.some("/me/"))),
    );
    expect(read(DavXml.calendarHomeSet, props)).toEqual(
      Result.succeed(Option.some(["/cal/", "/shared/"])),
    );
    expect(read(DavXml.supportedComponents, props)).toEqual(
      Result.succeed(Option.some(["VEVENT", "VTODO"])),
    );
    expect(
      Result.map(
        read(DavXml.currentUserPrivileges, props),
        Option.map(Array.map(({ clark }) => clark)),
      ),
    ).toEqual(
      Result.succeed(Option.some(["{DAV:}read", "{urn:ietf:params:xml:ns:caldav}read-free-busy"])),
    );
    expect(Result.map(read(DavXml.getLastModified, props), Option.map(DateTime.formatIso))).toEqual(
      Result.succeed(Option.some("1998-01-12T09:25:56.000Z")),
    );
    expect(read(DavXml.quotaAvailableBytes, props)).toEqual(Result.succeed(Option.some(-3)));
  });

  it("has no principal when the request was not authenticated", () => {
    expect(
      read(
        DavXml.currentUserPrincipal,
        "<current-user-principal><unauthenticated/></current-user-principal>",
      ),
    ).toEqual(Result.succeed(Option.some(Option.none())));
  });

  it("is None for a property the server did not return, or not with success", () => {
    const [response] = multistatus(
      `<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop><getetag/></prop>
       <status>HTTP/1.1 403 Forbidden</status></propstat></response></multistatus>`,
    ).responses;
    assert(response !== undefined);
    expect(DavXml.readProperty(response, DavXml.getEtag)).toEqual(Result.succeed(Option.none()));
    expect(DavXml.readProperty(response, DavXml.getCtag)).toEqual(Result.succeed(Option.none()));
  });

  it("fails on a value of the wrong type", () => {
    expect(
      Result.flip(read(DavXml.getLastModified, "<getlastmodified>soon</getlastmodified>")),
    ).toMatchObject({ success: { message: 'getlastmodified is not a date: "soon"' } });
    expect(Result.flip(read(DavXml.quotaUsedBytes, "<quota-used-bytes/>"))).toMatchObject({
      success: { message: 'quota-used-bytes is not an integer: ""' },
    });
  });
});

const written = (body: ReturnType<typeof DavXml.propfind>) => runOutcome(body);

describe("request bodies", () => {
  it("PROPFIND", () => {
    expect([
      written(DavXml.propfind({ prop: [DavXml.displayName, caldav("calendar-data")] })),
      written(DavXml.propfind("allprop")),
      written(DavXml.propfind("propname")),
    ]).toMatchInlineSnapshot(`
      [
        {
          "ok": "<?xml version="1.0" encoding="UTF-8"?><D:propfind xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:"><D:prop><D:displayname/><C:calendar-data/></D:prop></D:propfind>",
        },
        {
          "ok": "<?xml version="1.0" encoding="UTF-8"?><D:propfind xmlns:D="DAV:"><D:allprop/></D:propfind>",
        },
        {
          "ok": "<?xml version="1.0" encoding="UTF-8"?><D:propfind xmlns:D="DAV:"><D:propname/></D:propfind>",
        },
      ]
    `);
  });

  it("PROPPATCH, MKCOL and MKCALENDAR", () => {
    expect([
      written(
        DavXml.propertyUpdate(
          [DavXml.propertyValue(appleIcal("calendar-color"), "#ff0000ff")],
          [dav("displayname")],
        ),
      ),
      written(
        DavXml.mkcol([
          DavXml.propertyValue(dav("resourcetype"), [dav("collection"), carddav("addressbook")]),
        ]),
      ),
      written(DavXml.mkcalendar([DavXml.propertyValue(dav("displayname"), "R&D <1>")])),
    ]).toMatchInlineSnapshot(`
      [
        {
          "ok": "<?xml version="1.0" encoding="UTF-8"?><D:propertyupdate xmlns:A="http://apple.com/ns/ical/" xmlns:D="DAV:"><D:set><D:prop><A:calendar-color>#ff0000ff</A:calendar-color></D:prop></D:set><D:remove><D:prop><D:displayname/></D:prop></D:remove></D:propertyupdate>",
        },
        {
          "ok": "<?xml version="1.0" encoding="UTF-8"?><D:mkcol xmlns:CR="urn:ietf:params:xml:ns:carddav" xmlns:D="DAV:"><D:set><D:prop><D:resourcetype><D:collection/><CR:addressbook/></D:resourcetype></D:prop></D:set></D:mkcol>",
        },
        {
          "ok": "<?xml version="1.0" encoding="UTF-8"?><C:mkcalendar xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:"><D:set><D:prop><D:displayname>R&amp;D &lt;1&gt;</D:displayname></D:prop></D:set></C:mkcalendar>",
        },
      ]
    `);
  });

  it("calendar-query", () => {
    expect(
      written(
        DavXml.calendarQuery({
          prop: [DavXml.getEtag],
          filter: {
            name: "VCALENDAR",
            compFilters: [
              {
                name: "VEVENT",
                timeRange: { start: "20240101T000000Z" },
                propFilters: [
                  { name: "STATUS", isNotDefined: true },
                  {
                    name: "ATTENDEE",
                    textMatch: { text: "mailto:a@example.com", collation: "i;octet" },
                    paramFilters: [
                      { name: "PARTSTAT", textMatch: { text: "DECLINED", negate: true } },
                    ],
                  },
                ],
              },
            ],
          },
          timezone: "BEGIN:VCALENDAR",
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "ok": "<?xml version="1.0" encoding="UTF-8"?><C:calendar-query xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:"><D:prop><D:getetag/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range start="20240101T000000Z"/><C:prop-filter name="STATUS"><C:is-not-defined/></C:prop-filter><C:prop-filter name="ATTENDEE"><C:text-match collation="i;octet">mailto:a@example.com</C:text-match><C:param-filter name="PARTSTAT"><C:text-match negate-condition="yes">DECLINED</C:text-match></C:param-filter></C:prop-filter></C:comp-filter></C:comp-filter></C:filter><C:timezone>BEGIN:VCALENDAR</C:timezone></C:calendar-query>",
      }
    `);
  });

  it("addressbook-query", () => {
    expect(
      written(
        DavXml.addressBookQuery({
          prop: [DavXml.addressData],
          test: "allof",
          filters: [
            {
              name: "FN",
              test: "anyof",
              textMatches: [{ text: "Jane", matchType: "starts-with" }],
            },
            { name: "EMAIL", isNotDefined: true },
          ],
          limit: 10,
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "ok": "<?xml version="1.0" encoding="UTF-8"?><CR:addressbook-query xmlns:CR="urn:ietf:params:xml:ns:carddav" xmlns:D="DAV:"><D:prop><CR:address-data/></D:prop><CR:filter test="allof"><CR:prop-filter name="FN" test="anyof"><CR:text-match match-type="starts-with">Jane</CR:text-match></CR:prop-filter><CR:prop-filter name="EMAIL"><CR:is-not-defined/></CR:prop-filter></CR:filter><CR:limit><CR:nresults>10</CR:nresults></CR:limit></CR:addressbook-query>",
      }
    `);
  });

  it("multiget, sync-collection and free-busy-query", () => {
    expect([
      written(
        DavXml.calendarMultiget({ prop: [DavXml.calendarData], hrefs: ["/a%20b.ics", "/c"] }),
      ),
      written(DavXml.addressBookMultiget({ prop: [], hrefs: ["/a.vcf"] })),
      written(DavXml.syncCollection({ prop: [DavXml.getEtag] })),
      written(DavXml.syncCollection({ prop: [], syncToken: "t1", level: "infinite", limit: 100 })),
      written(DavXml.freeBusyQuery({ start: "20240101T000000Z", end: "20240102T000000Z" })),
    ]).toMatchInlineSnapshot(`
      [
        {
          "ok": "<?xml version="1.0" encoding="UTF-8"?><C:calendar-multiget xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:"><D:prop><C:calendar-data/></D:prop><D:href>/a%20b.ics</D:href><D:href>/c</D:href></C:calendar-multiget>",
        },
        {
          "ok": "<?xml version="1.0" encoding="UTF-8"?><CR:addressbook-multiget xmlns:CR="urn:ietf:params:xml:ns:carddav" xmlns:D="DAV:"><D:prop/><D:href>/a.vcf</D:href></CR:addressbook-multiget>",
        },
        {
          "ok": "<?xml version="1.0" encoding="UTF-8"?><D:sync-collection xmlns:D="DAV:"><D:sync-token/><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></D:sync-collection>",
        },
        {
          "ok": "<?xml version="1.0" encoding="UTF-8"?><D:sync-collection xmlns:D="DAV:"><D:sync-token>t1</D:sync-token><D:sync-level>infinite</D:sync-level><D:limit><D:nresults>100</D:nresults></D:limit><D:prop/></D:sync-collection>",
        },
        {
          "ok": "<?xml version="1.0" encoding="UTF-8"?><C:free-busy-query xmlns:C="urn:ietf:params:xml:ns:caldav"><C:time-range start="20240101T000000Z" end="20240102T000000Z"/></C:free-busy-query>",
        },
      ]
    `);
  });

  it("refuse a character that XML does not allow", () => {
    expect(
      written(DavXml.mkcalendar([DavXml.propertyValue(dav("displayname"), "\u0001")])),
    ).toMatchObject({ err: { tag: "DavXmlError" } });
  });
});

describe("locks and permissions", () => {
  it("reads who may do what", () => {
    const rules = read(
      DavXml.acl,
      `<D:acl xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
        <D:ace><D:principal><D:href>/p/me/</D:href></D:principal>
          <D:grant><D:privilege><D:read/></D:privilege><D:privilege><C:read-free-busy/></D:privilege></D:grant>
          <D:protected/></D:ace>
        <D:ace><D:invert><D:principal><D:property><D:owner/></D:property></D:principal></D:invert>
          <D:deny><D:privilege><D:write/></D:privilege></D:deny>
          <D:inherited><D:href>/cal/</D:href></D:inherited></D:ace>
        <D:ace><D:principal><D:authenticated/></D:principal><D:grant/></D:ace>
      </D:acl>`,
    );
    const shown = Result.map(
      rules,
      Option.map(
        Array.map((rule) => [
          rule.principal.kind === "property" ? rule.principal.property.clark : rule.principal,
          rule.isInverted ? "inverted" : "",
          rule.isGrant ? "grant" : "deny",
          Array.map(rule.privileges, ({ clark }) => clark),
          rule.isProtected ? "protected" : (rule.inheritedFrom ?? ""),
        ]),
      ),
    );
    expect(shown).toEqual(
      Result.succeed(
        Option.some([
          [
            { kind: "href", href: "/p/me/" },
            "",
            "grant",
            ["{DAV:}read", "{urn:ietf:params:xml:ns:caldav}read-free-busy"],
            "protected",
          ],
          ["{DAV:}owner", "inverted", "deny", ["{DAV:}write"], "/cal/"],
          [{ kind: "authenticated" }, "", "grant", [], ""],
        ]),
      ),
    );
  });

  it.each([
    "<D:principal><D:mystery/></D:principal><D:deny/>",
    "<D:principal><D:all/></D:principal>",
  ])("does not leave out a rule it cannot read: %s", (rule) => {
    const rules = read(DavXml.acl, `<D:acl xmlns:D="DAV:"><D:ace>${rule}</D:ace></D:acl>`);
    expect(Result.isFailure(rules)).toBe(true);
  });

  it("reads the locks on a resource", () => {
    const locks = read(
      DavXml.lockDiscovery,
      `<D:lockdiscovery xmlns:D="DAV:">
        <D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope>
          <D:depth>0</D:depth><D:owner><D:href>mailto:me@example.com</D:href></D:owner>
          <D:timeout>Second-604800</D:timeout><D:locktoken><D:href>urn:uuid:1</D:href></D:locktoken>
          <D:lockroot><D:href>/a</D:href></D:lockroot></D:activelock>
        <D:activelock><D:lockscope><D:shared/></D:lockscope><D:depth>infinity</D:depth>
          <D:owner/><D:timeout>Infinite</D:timeout></D:activelock>
      </D:lockdiscovery>`,
    );
    expect(locks).toEqual(
      Result.succeed(
        Option.some([
          {
            isExclusive: true,
            isDeep: false,
            token: "urn:uuid:1",
            owner: "mailto:me@example.com",
            timeout: 604800,
            root: "/a",
          },
          { isExclusive: false, isDeep: true },
        ]),
      ),
    );
  });
});
