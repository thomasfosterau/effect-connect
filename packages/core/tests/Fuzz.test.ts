import { describe, expect, it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as EmailText from "../src/EmailText.ts";
import * as ICalendar from "../src/ICalendar.ts";
import { makeDecoder } from "../src/internal/imapResponse.ts";
import { envelopeOf, pairsOf, structureOf } from "../src/internal/imapMessage.ts";
import { decodeMailbox, decodeWords } from "../src/internal/imapText.ts";
import * as VCard from "../src/VCard.ts";
import * as WebDav from "../src/WebDav.ts";
import { failingSeeds } from "./support/fuzz.ts";

type Samples = Array.NonEmptyReadonlyArray<string>;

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

const IMAP: Samples = [
  '* 1 FETCH (UID 7 FLAGS (\\Seen) ENVELOPE ("x" "=?utf-8?q?a=C3?= =?utf-8?b?qQ==?=" (("A" NIL "a" "b")) NIL NIL ((NIL NIL "g" NIL)) NIL NIL NIL {3}\r\n<a>) BODYSTRUCTURE ((("text" "plain" ("charset" "utf-8") NIL NIL "7bit" 1 1) "mixed") ("a" "b" NIL NIL NIL "base64" 4 NIL ("attachment" ("filename*0*" "utf-8\'\'%C3" "filename*1*" "%A9")))) BODY[HEADER.FIELDS ("A")] {2}\r\nhi)\r\n',
  '* LIST (\\Sent) "/" "Entw&APw-rfe"\r\n* OK [UIDVALIDITY 3] ok\r\n+ go\r\nA1 NO [TRYCREATE] no\r\n',
];

/** Everything the decoder reads from `bytes`, given to it in chunks of `size`. */
const decodeAll = (bytes: Uint8Array, size: number) => {
  const decoder = makeDecoder(10_000);
  return Array.flatMap(Array.chunksOf(Array.fromIterable(bytes), size), (chunk) => {
    decoder.feed(Uint8Array.from(chunk));
    return Array.unfold(false, (over) => {
      const next = decoder.next();
      return over || (Result.isSuccess(next) && Option.isNone(next.success))
        ? Option.none()
        : Option.some([next, Result.isFailure(next)] as const);
    });
  });
};

/** Checks that a response reads the same in small chunks, and that its values decode. */
const imapReadsWhole = (text: string) =>
  Effect.sync(() => {
    const bytes = new TextEncoder().encode(text);
    const whole = decodeAll(bytes, bytes.length);
    const firstFailure = Array.takeWhile(whole, Result.isSuccess).length + 1;
    Array.forEach(whole, (next) => {
      const response = Option.flatten(Result.getSuccess(next));
      if (Option.isNone(response) || !("values" in response.value)) return;
      Array.forEach(HashMap.toValues(pairsOf(Array.head(response.value.values))), (value) => {
        envelopeOf(Option.some(value));
        structureOf(Option.some(value));
      });
    });
    decodeMailbox(text);
    decodeWords(text);
    expect(Array.take(decodeAll(bytes, 7), firstFailure)).toEqual(Array.take(whole, firstFailure));
    return true;
  });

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

  it.effect("IMAP responses read the same however they are split", () =>
    Effect.gen(function* () {
      expect(yield* failingSeeds(IMAP, imapReadsWhole)).toEqual([]);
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
