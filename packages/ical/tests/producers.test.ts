/** What this package makes of the files of common programs, from reading to occurrences. */

import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";
import * as Conformance from "../src/Conformance.ts";
import * as ContentLine from "../src/ContentLine.ts";
import { encode } from "../src/Encoder.ts";
import { parse } from "../src/Parser.ts";
import * as Recurrence from "../src/Recurrence.ts";
import * as TimeZone from "../src/TimeZone.ts";
import * as VCard from "../src/VCard.ts";
import { calendars, contacts } from "./fixtures/producers.ts";
import { runTest } from "./helpers/effect.ts";

/** The lines in any order, without the differences in writing that mean nothing. */
const meaning = (text: string) =>
  Arr.sort(
    Arr.map(ContentLine.unfold(text), (line) =>
      line.text.replaceAll('"', "").replaceAll(String.raw`\;`, ";"),
    ),
    Order.String,
  );

describe("calendars", () => {
  it.each(R.toEntries(calendars))("writes back what %s has", async (_, text) => {
    const calendar = await runTest(parse(text));
    const written = await runTest(encode(calendar));
    // The model has no empty text: a line without a value is the same as none.
    const kept = Arr.filter(meaning(text), (line) => !/^(DESCRIPTION|LOCATION):$/.test(line));
    expect(meaning(written)).toEqual(kept);
  });

  it.each([
    [
      "google.ics",
      [
        "2024-03-04T14:30Z Weekly numbers 📈",
        "2024-03-12T18:00Z Weekly numbers (moved)",
        "2024-03-25T13:30Z Weekly numbers 📈",
        "2024-03-29T00:00Z Easter away",
      ],
    ],
    [
      "apple.ics",
      ["2024-03-30T09:00Z Frühstück", "2024-03-31T08:00Z Frühstück", "2024-04-01T08:00Z Frühstück"],
    ],
    ["outlook.ics", ["2024-03-28T09:30Z Budget", "2024-04-04T08:30Z Budget"]],
    [
      "exchange.ics",
      [
        "2024-03-06T22:00Z Planning",
        "2024-03-08T09:00Z Call",
        "2024-04-01T00:00Z Holiday",
        "2024-04-03T22:00Z Planning",
        "2024-05-01T23:00Z Planning",
      ],
    ],
    [
      "fastmail.ics",
      [
        "2024-04-04T07:00Z Dinner",
        "2024-04-05T07:00Z Dinner",
        "2024-04-06T07:00Z Dinner",
        "2024-04-07T08:00Z Dinner",
        "2024-04-10T08:00Z Dinner",
        "2024-04-11T08:00Z Dinner",
      ],
    ],
    ["nextcloud.ics", ["2024-10-26T21:00Z Garde de nuit", "2024-10-27T22:00Z Garde de nuit"]],
    ["thunderbird.ics", ["2024-03-29T17:00Z Reunião", "2024-05-31T17:00Z Reunião"]],
  ])("finds when everything with a start in %s is", async (name, expected) => {
    const found = await runTest(
      Effect.flatMap(parse(calendars[name] ?? ""), (calendar) =>
        Recurrence.occurrences(calendar, {
          from: DateTime.makeUnsafe("2024-01-01T00:00:00Z"),
          to: DateTime.makeUnsafe("2025-01-01T00:00:00Z"),
          local: TimeZone.fromZone(DateTime.zoneMakeOffset(0)),
        }).pipe(Stream.runCollect),
      ),
    );
    expect(
      Arr.map(found, ({ startsAt, component }) => {
        const start = DateTime.formatIso(startsAt).replace(":00.000Z", "Z");
        return `${start} ${component.summary}`;
      }),
    ).toEqual(expected);
  });

  it("finds fault only with an alarm that Nextcloud leaves incomplete", async () => {
    const issues = await runTest(
      Effect.forEach(
        R.values(calendars),
        (text) => Effect.map(parse(text), (calendar) => Conformance.validate(calendar)),
        { concurrency: 1 },
      ),
    );
    expect(Arr.map(Arr.flatten(issues), ({ message }) => message)).toEqual([
      "An EMAIL alarm requires DESCRIPTION",
      "An EMAIL alarm requires SUMMARY",
      "An EMAIL alarm requires ATTENDEE",
    ]);
  });
});

describe("contacts", () => {
  it.each(R.toEntries(contacts))("reads %s back from both versions", async (_, text) => {
    const cards = await runTest(VCard.parse(text));
    const versions = ["4.0", "3.0"] as const;
    const written = Arr.map(versions, (version) => VCard.encodeResult(cards, { version }));
    const again = Arr.map(versions, (version, index) =>
      written[index]?.pipe(
        Result.flatMap(VCard.parseResult),
        Result.flatMap((read) => VCard.encodeResult(read, { version })),
      ),
    );
    expect(again).toEqual(written);
    expect(Arr.map(written, Result.isSuccess)).toEqual([true, true]);
    expect(Arr.flatMap(cards, Conformance.validateCard)).toEqual([]);
  });

  it.each([
    [
      "apple-contacts.vcf",
      [
        "BDAY:--0502",
        "TEL;TYPE=CELL,VOICE;PREF=1:+49 151 0000000",
        "item4.X-ABDATE;PREF=1:2010-08-21",
        "item4.X-ABLABEL:_$!<Anniversary>!$_",
      ],
    ],
    ["google-contacts.vcf", ["BDAY:19850412", "EMAIL;TYPE=INTERNET,HOME:jane@example.com"]],
    [
      "android.vcf",
      [
        "FN:Ayşe Öztürk",
        String.raw`ADR;TYPE=HOME:;;İstiklal Cad. 1\nDaire 5;İstanbul;;34430;Türkiye`,
        String.raw`NOTE:a = b\; c`,
      ],
    ],
    [
      "outlook.vcf",
      [
        "ADR;TYPE=WORK;PREF=1;LABEL=Hauptstr. 1^n10115 Berlin:;;Hauptstr. 1;Berlin;;10115;Germany",
        "REV:20240305T080000Z",
      ],
    ],
    ["nextcloud-contacts.vcf", ["BDAY;VALUE=DATE:19900228", "RELATED;TYPE=spouse;VALUE=TEXT:Luc"]],
  ])("understands the lines of %s", async (name, expected) => {
    const written = await runTest(
      Effect.flatMap(VCard.parse(contacts[name] ?? ""), (cards) => VCard.encode(cards)),
    );
    const lines = Arr.map(ContentLine.unfold(written), (line) => line.text);
    expect(lines).toEqual(expect.arrayContaining(expected));
  });
});
