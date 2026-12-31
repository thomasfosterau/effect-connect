/**
 * Reading vCard 3.0 (RFC 2426) and 2.1 cards into the vCard 4.0 model, and
 * writing 3.0. What a card is read as is checked by the 4.0 lines it is written
 * back as.
 */

import * as Array from "effect/Array";
import * as Result from "effect/Result";
import * as String from "effect/String";
import { assert, describe, expect, it } from "vite-plus/test";
import * as ContentLine from "../src/ContentLine.ts";
import * as VCard from "../src/VCard.ts";
import { runTest } from "./helpers/effect.ts";

const read = (text: string): ReadonlyArray<VCard.VCard> => {
  const result = VCard.parseResult(text);
  assert(Result.isSuccess(result), Result.isFailure(result) ? result.failure.message : "");
  return result.success;
};

const card = (version: string, lines: ReadonlyArray<string>): string =>
  Array.join(["BEGIN:VCARD", `VERSION:${version}`, ...lines, "END:VCARD", ""], "\r\n");

/** The lines a card is written back as, unfolded, without those every card has. */
const written = (text: string): ReadonlyArray<string> => {
  const encoded = VCard.encodeResult(read(text));
  assert(Result.isSuccess(encoded));
  // What is written is a vCard 4.0 card that says the same.
  expect(Result.map(VCard.parseResult(encoded.success), VCard.encodeResult)).toEqual(
    Result.succeed(encoded),
  );
  return Array.filter(
    Array.map(ContentLine.unfold(encoded.success), (line) => line.text),
    (line) => !Array.contains(["BEGIN:VCARD", "VERSION:4.0", "FN:J", "END:VCARD"], line),
  );
};

const v3 = (...lines: ReadonlyArray<string>) => written(card("3.0", ["FN:J", ...lines]));

const v2 = (...lines: ReadonlyArray<string>) => written(card("2.1", ["FN:J", ...lines]));

describe("vCard 3.0", () => {
  it("reads a contact as iCloud exports it", () => {
    expect(
      v3(
        "N:Doe;Jane;;;",
        "ORG:Example\\, Inc.;Sales",
        "BDAY;VALUE=date:1980-05-17",
        "EMAIL;type=INTERNET;type=HOME;type=pref:jane@example.com",
        "item1.TEL;type=CELL;type=VOICE:+61 400 000 000",
        "item1.X-ABLabel:Boat",
        "PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ",
        " SkZJRg==",
        "REV:2024-01-15T10:00:00.5Z",
        "UID:1234",
      ),
    ).toEqual([
      "N:Doe;Jane;;;",
      "PHOTO:data:image/jpeg;base64,/9j/4AAQSkZJRg==",
      "BDAY:19800517",
      "item1.TEL;TYPE=CELL,VOICE:+61 400 000 000",
      "EMAIL;TYPE=INTERNET,HOME;PREF=1:jane@example.com",
      "ORG:Example\\, Inc.;Sales",
      "REV:20240115T100000Z",
      "UID;VALUE=text:1234",
      "item1.X-ABLABEL:Boat",
    ]);
  });

  it("records the version it read, which the encoder ignores", () => {
    const [first, second] = read(card("3.0", ["FN:A"]) + card("4.0", ["FN:B"]));
    expect(first).toEqual({ version: "4.0", sourceVersion: "3.0", fn: [{ value: "A" }] });
    expect(second).toEqual({ version: "4.0", fn: [{ value: "B" }] });
  });

  it.each<[string, ReadonlyArray<string>, ReadonlyArray<string>]>([
    ["types without a name", ["TEL;HOME;FAX;PREF:1"], ["TEL;TYPE=HOME,FAX;PREF=1:1"]],
    ["a preference it already has", ["TEL;TYPE=pref;PREF=3:1"], ["TEL;PREF=3:1"]],
    ["a type list in one quoted value", ['TEL;TYPE="home,pref":1'], ["TEL;TYPE=home;PREF=1:1"]],
    [
      "a linked photo's format",
      ["PHOTO;VALUE=uri;TYPE=PNG:https://example.com/a"],
      ["PHOTO;VALUE=uri;MEDIATYPE=image/png:https://example.com/a"],
    ],
    [
      "inline data of an unknown format, and a key's",
      ["SOUND;ENCODING=B:AAAA", "KEY;ENCODING=b;TYPE=PGP:AAAA"],
      [
        "SOUND:data:application/octet-stream;base64,AAAA",
        "KEY:data:application/pgp-keys;base64,AAAA",
      ],
    ],
    [
      "GEO and TZ",
      ["GEO:37.386013;-122.082932", "TZ:-05:00", "TZ;VALUE=text:EST"],
      ["TZ;VALUE=utc-offset:-0500", "TZ;VALUE=text:EST", "GEO:geo:37.386013,-122.082932"],
    ],
    ["a UID that is a URI", ["UID:urn:uuid:1"], ["UID:urn:uuid:1"]],
    ["SORT-STRING", ["N:de Vere;A;;;", "SORT-STRING:Vere"], ["N;SORT-AS=Vere:de Vere;A;;;"]],
    [
      "each LABEL of an ADR with the same types",
      [
        "ADR;TYPE=home:;;1 St;;;;",
        "ADR;TYPE=work,pref:;;2 St;;;;",
        "LABEL;TYPE=pref,work:2 St\\nTown",
        "LABEL;TYPE=dom:other",
      ],
      [
        "ADR;TYPE=home:;;1 St;;;;",
        "ADR;TYPE=work;PREF=1;LABEL=2 St^nTown:;;2 St;;;;",
        "LABEL;TYPE=dom:other",
      ],
    ],
    [
      "an AGENT that is a link",
      ["AGENT;VALUE=uri:CID:a@example.com"],
      ["RELATED;TYPE=agent;VALUE=uri:CID:a@example.com"],
    ],
    [
      "properties that vCard 4.0 dropped, which stay as they are",
      ["CLASS:PUBLIC", "MAILER:x", "NAME:y", "SORT-STRING:z", "AGENT:BEGIN:VCARD\\nEND:VCARD"],
      ["CLASS:PUBLIC", "MAILER:x", "NAME:y", "AGENT:BEGIN:VCARD\\nEND:VCARD", "SORT-STRING:z"],
    ],
    ["a date that is not one", ["BDAY:circa 1800"], ["BDAY:circa 1800"]],
  ])("rewrites %s", (_, lines, expected) => {
    expect(v3(...lines)).toEqual(expected);
  });
});

describe("vCard 2.1", () => {
  it("decodes quoted-printable text across its soft line breaks", () => {
    expect(
      v2(
        "NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:Caf=C3=A9, one=0D=0A=",
        " two =3D 2=",
        "",
        "N;CHARSET=UTF-8;QUOTED-PRINTABLE:M=C3=BCller;J",
        "TITLE;ENCODING=QUOTED-PRINTABLE;CHARSET=ISO-8859-1:Caf=E9",
      ),
    ).toEqual(["N:Müller;J;;;", "TITLE:Café", "NOTE:Café\\, one\\n two = 2"]);
  });

  it("removes the folds of a quoted-printable value too", () => {
    expect(v2("NOTE;QUOTED-PRINTABLE:a=20", " b")).toEqual(["NOTE:a b"]);
  });

  it.each([
    "NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=SHIFT_JIS:=83=65",
    "NOTE;ENCODING=QUOTED-PRINTABLE:=E9",
    "NOTE;ENCODING=QUOTED-PRINTABLE:=ZZ",
  ])("leaves a value it cannot decode as it was: %s", (line) => {
    expect(v2(line)).toEqual([line]);
  });

  it("reads commas and backslashes as text, and only `\\;` as an escape", () => {
    expect(v2("N:Doe, Jr;Jane\\;Ann", "NOTE:C:\\new, old")).toEqual([
      "N:Doe\\, Jr;Jane\\;Ann;;;",
      "NOTE:C:\\\\new\\, old",
    ]);
  });

  it("reads an inline photo, with the empty line that ends it", () => {
    expect(v2("PHOTO;JPEG;ENCODING=BASE64:", "  /9j/", "  4AAQ", "", "TEL;CELL:1")).toEqual([
      "PHOTO:data:image/jpeg;base64,/9j/4AAQ",
      "TEL;TYPE=CELL:1",
    ]);
  });

  it("keeps a nested AGENT card as text", () => {
    const [only, ...rest] = read(
      card("2.1", ["FN:Boss", "AGENT:", "BEGIN:VCARD", "FN:Susan", "END:VCARD", "TEL:1"]),
    );
    expect(rest).toEqual([]);
    expect(only?.fn).toEqual([{ value: "Boss" }]);
    expect(only?.tel).toEqual([{ value: "1" }]);
    expect(only?.extra).toEqual([
      { name: "AGENT", parameters: [], value: "BEGIN:VCARD\\nFN:Susan\\nEND:VCARD" },
    ]);
  });

  it("makes a missing FN from N, or else from ORG", () => {
    const names = Array.flatMap(
      read(
        card("2.1", ["N:Doe;Jane;Q;Dr;PhD"]) +
          card("2.1", ["N:;;;;", "ORG:Example, Inc.;Sales"]) +
          card("2.1", ["N:Smith"]),
      ),
      ({ fn }) => Array.map(fn, ({ value }) => value),
    );
    expect(names).toEqual(["Dr Jane Q Doe PhD", "Example, Inc. Sales", "Smith"]);
    expect(Result.isFailure(VCard.parseResult(card("2.1", ["TEL:1"])))).toBe(true);
  });
});

const failure = (text: string) => {
  const result = VCard.parseResult(text);
  assert(Result.isFailure(result));
  const { message, line, column } = result.failure;
  return [message, line, column];
};

/** The lines a vCard 4.0 card is written as in 3.0, without those every card has. */
const lines3 = (...lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  const encoded = VCard.encodeResult(read(card("4.0", ["FN:J", "N:J;;;;", ...lines])), {
    version: "3.0",
  });
  assert(Result.isSuccess(encoded));
  return Array.filter(
    Array.map(ContentLine.unfold(encoded.success), (line) => line.text),
    (line) => !Array.contains(["BEGIN:VCARD", "VERSION:3.0", "FN:J", "N:J;;;;", "END:VCARD"], line),
  );
};

describe("writing vCard 3.0", () => {
  it("reads back the card it wrote", () => {
    const cards = read(
      card("3.0", [
        "FN:Jane",
        "N:Doe;Jane;;;",
        "SORT-STRING:Do\\, e",
        "PHOTO;ENCODING=b;TYPE=JPEG:/9j/",
        "LOGO;VALUE=uri;TYPE=PNG:https://example.com/logo",
        "KEY;ENCODING=b;TYPE=PGP:AAAA",
        "BDAY:1980-05-17",
        "ADR;TYPE=home,pref:;;1 St\\, Unit 2;Town;;;",
        "LABEL;TYPE=home,pref:1 St\\nTown",
        "TEL;TYPE=cell:+61 400 000 000",
        "GEO:37.386013;-122.082932",
        "TZ:-05:00",
        "AGENT;VALUE=uri:CID:a@example.com",
        "NOTE:a\\;b",
        "CLASS:PUBLIC",
        "UID:1234",
      ]),
    );
    expect(Result.map(VCard.encodeResult(cards, { version: "3.0" }), read)).toEqual(
      Result.succeed(cards),
    );
  });

  it.each<[string, ReadonlyArray<string>, ReadonlyArray<string>]>([
    [
      "only the most preferred of each property as preferred",
      ["TEL;PREF=2:1", "TEL;TYPE=home;PREF=1:2", "EMAIL;PREF=5:a@example.com"],
      ["TEL:1", "TEL;TYPE=home,pref:2", "EMAIL;TYPE=pref:a@example.com"],
    ],
    ["a type list in quotes as separate types", ['TEL;TYPE="home,fax":1'], ["TEL;TYPE=home,fax:1"]],
    ["parameters without a name", ["TEL;HOME:1"], ["TEL;TYPE=HOME:1"]],
    ["data that is already encoded", ["PHOTO;ENCODING=b:AAAA"], ["PHOTO;ENCODING=b:AAAA"]],
    ["one VERSION", ["VERSION:4.0"], []],
    ["a telephone URI as a number", ["TEL;VALUE=uri:tel:+1-555"], ["TEL:+1-555"]],
    [
      "a telephone URI with an extension as it is",
      ["TEL;VALUE=uri:tel:+1-555;ext=5"],
      ["TEL;VALUE=uri:tel:+1-555;ext=5"],
    ],
    [
      "a media type that is not the property's own in full",
      ["PHOTO:data:application/pdf;base64,AAAA", "SOUND:data:application/octet-stream;base64,AA"],
      ["PHOTO;TYPE=application/pdf;ENCODING=b:AAAA", "SOUND;ENCODING=b:AA"],
    ],
    ["a photo link", ["PHOTO:https://example.com/a"], ["PHOTO;VALUE=uri:https://example.com/a"]],
    [
      "values that 3.0 has no format for as they are",
      ["BDAY:--0412", "GEO:geo:1,2,3", "TZ:Australia/Hobart"],
      ["BDAY;X-APPLE-OMIT-YEAR=1604:1604-04-12", "TZ;VALUE=text:Australia/Hobart", "GEO:geo:1,2,3"],
    ],
    ["properties that 3.0 does not define", ["KIND:group", "GENDER:F"], ["GENDER:F", "KIND:group"]],
  ])("writes %s", (_, lines, expected) => {
    expect(lines3(...lines)).toEqual(expected);
  });

  it("folds a value it could not decode so that it reads back the same", () => {
    const cards = read(
      card("3.0", [
        "FN:J",
        "N:J;;;;",
        `NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=SHIFT_JIS:${"=83=65".repeat(40)}`,
        `TITLE;ENCODING=QUOTED-PRINTABLE;CHARSET=SHIFT_JIS:x${"=83=65".repeat(40)}`,
        `ROLE;ENCODING=QUOTED-PRINTABLE;CHARSET=SHIFT_JIS:xx${"=83=65".repeat(40)}`,
      ]),
    );
    expect(Result.map(VCard.encodeResult(cards, { version: "3.0" }), read)).toEqual(
      Result.succeed(cards),
    );
  });

  it("adds the N that vCard 3.0 requires", () => {
    expect(VCard.encodeResult(VCard.make("Jane"), { version: "3.0" })).toEqual(
      Result.succeed(card("3.0", ["FN:Jane", "N:;;;;"])),
    );
  });

  it("writes vCard 4.0 when it is mapped over a list, which passes it an index", () => {
    expect(Array.map([VCard.make("Jane")], VCard.encodeResult)).toEqual([
      Result.succeed(card("4.0", ["FN:Jane"])),
    ]);
  });

  it("writes it with the Effect API too", async () => {
    expect(await runTest(VCard.encode(VCard.make("Jane"), { version: "3.0" }))).toBe(
      card("3.0", ["FN:Jane", "N:;;;;"]),
    );
  });
});

describe("failures", () => {
  it("locates a malformed line after a quoted-printable one", () => {
    const text = card("2.1", ["FN;ENCODING=QUOTED-PRINTABLE:a=", "b", "bad"]);
    const [message, ...position] = failure(card("4.0", ["FN:A"]) + text);
    expect(message).toSatisfy(String.startsWith("Invalid content line"));
    expect(position).toEqual([9, 1]);
  });

  it("allows a nested card in vCard 2.1 only, and requires it to close", () => {
    const nested = ["FN:A", "AGENT:", "BEGIN:VCARD", "END:VCARD"];
    expect(failure(card("3.0", nested))).toEqual(["Nested VCARD is not supported", 5, 1]);
    expect(failure(card("2.1", ["AGENT:", "BEGIN:VCARD"]))).toEqual(["VCARD not closed", 1, 1]);
  });

  it("rejects a card whose nested BEGIN is part of a quoted-printable value", () => {
    const lines = ["FN:A", "NOTE;QUOTED-PRINTABLE:a=", "BEGIN:VCARD", "END:VCARD"];
    expect(failure(card("2.1", lines))).toEqual(["VCARD not closed", 1, 1]);
  });
});
