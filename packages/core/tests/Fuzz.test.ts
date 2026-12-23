import { describe, expect, it } from "@effect/vitest";
import type * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as EmailText from "../src/EmailText.ts";
import * as ICalendar from "../src/ICalendar.ts";
import * as VCard from "../src/VCard.ts";
import * as WebDav from "../src/WebDav.ts";
import { failingSeeds } from "./support/fuzz.ts";

type Samples = Arr.NonEmptyReadonlyArray<string>;

const CALENDARS: Samples = [
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nSUMMARY;X="a;b",c:x\\, y\\n\r\n z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
];
const CARDS: Samples = [
  'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:A\r\nTEL;TYPE="a,b":1\r\nitem1.X:y^nz\r\nEND:VCARD\r\n',
];
const DAV: Samples = [
  `<D:multistatus xmlns:D="DAV:"><D:response><D:href>/a%20b</D:href><D:propstat><D:prop><D:getetag>"x"</D:getetag><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response><D:sync-token>t</D:sync-token></D:multistatus>`,
  `<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><a xmlns="z">1</a></D:prop></D:set><D:remove><D:prop><b/></D:prop></D:remove></D:propertyupdate>`,
  `<propfind xmlns="DAV:"><prop><getetag/><x xmlns="y"/></prop></propfind>`,
  `<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:owner>x</D:owner></D:lockinfo>`,
];
const EMAILS: Samples = [
  "<p>a<br>b</p><ul><li>x</ul><ol start=2><li>y</ol><a href='y'>z</a><style>q</style>&amp;&#x41;",
];

/** Checks that what `print` writes parses, and prints the same again. */
const readsBack =
  <A, E>(parse: (text: string) => Effect.Effect<A, E>, print: (value: A) => string) =>
  (text: string) =>
    Effect.gen(function* () {
      const written = print(yield* parse(text));
      return print(yield* Effect.orDie(parse(written))) === written;
    });

const succeeds =
  <A, E>(parse: (text: string) => Effect.Effect<A, E>) =>
  (text: string) =>
    Effect.as(parse(text), true);

describe("mutated input", () => {
  it.effect("calendars and cards read back as they were printed", () =>
    Effect.gen(function* () {
      expect(yield* failingSeeds(CALENDARS, readsBack(ICalendar.parse, ICalendar.print))).toEqual(
        [],
      );
      expect(yield* failingSeeds(CARDS, readsBack(VCard.parse, VCard.printAll))).toEqual([]);
    }),
  );

  it.effect("WebDAV bodies", () =>
    Effect.gen(function* () {
      expect(yield* failingSeeds(DAV, succeeds(WebDav.parseMultistatus))).toEqual([]);
      expect(yield* failingSeeds(DAV, succeeds(WebDav.parsePropertyUpdate))).toEqual([]);
      expect(yield* failingSeeds(DAV, succeeds(WebDav.parsePropfind))).toEqual([]);
      expect(yield* failingSeeds(DAV, succeeds(WebDav.parseLockInfo))).toEqual([]);
    }),
  );

  it.effect("HTML emails become text", () =>
    Effect.gen(function* () {
      expect(
        yield* failingSeeds(EMAILS, (html: string) =>
          Effect.sync(() => {
            EmailText.fromHtml(html);
            return true;
          }),
        ),
      ).toEqual([]);
    }),
  );
});
