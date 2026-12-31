import { assert, describe, expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as VCard from "../src/VCard.ts";

const CRLF = "\r\n";
const lines = (...rows: ReadonlyArray<string>) => `${rows.join(CRLF)}${CRLF}`;

const sample = lines(
  "BEGIN:VCARD",
  "VERSION:4.0",
  "UID:urn:uuid:1",
  "FN:Ada Lovelace",
  "N:Lovelace;Ada;Augusta,King;Countess\\, of;",
  "item1.EMAIL;TYPE=work,pref:ada@example.com",
  "item1.X-ABLABEL:Analytical",
  "ADR;TYPE=home:;;12 St James\\; Square;London;;SW1;UK",
  "NOTE:Wrote the first\\nprogram",
  "END:VCARD",
);

const errorOf = (text: string) =>
  Effect.map(Effect.flip(VCard.parse(text)), (error) => ({
    message: error.message,
    line: error.line,
  }));

const normalise = (card: VCard.Card): VCard.Card => ({
  properties: card.properties.map((part) => ({
    group: part.group,
    name: part.name,
    parameters: part.parameters,
    value: part.value.replace(/\r\n|\r|\n/g, "\\n"),
  })),
});

describe("VCard", () => {
  it.effect("reads groups, TEXT and structured values", () =>
    Effect.gen(function* () {
      const card = yield* VCard.parseCard(sample);
      expect(VCard.text(card, "fn")).toEqual(Option.some("Ada Lovelace"));
      expect(VCard.text(card, "NOTE")).toEqual(Option.some("Wrote the first\nprogram"));
      expect(VCard.structured(card, "N")).toEqual(
        Option.some([["Lovelace"], ["Ada"], ["Augusta", "King"], ["Countess, of"], [""]]),
      );
      expect(Option.map(VCard.structured(card, "ADR"), (adr) => adr[2])).toEqual(
        Option.some(["12 St James; Square"]),
      );
      const email = VCard.properties(card, "EMAIL");
      expect(email.map((part) => Option.getOrNull(part.group))).toEqual(["item1"]);
      expect(email.flatMap((part) => VCard.parameter(part, "type"))).toEqual(["work", "pref"]);
      expect(VCard.text(card, "PHOTO")).toEqual(Option.none());
    }),
  );

  it.effect("reads several cards from one file, and writes them back", () =>
    Effect.gen(function* () {
      const two = `${sample}${lines("BEGIN:VCARD", "VERSION:3.0", "FN:Charles", "END:VCARD")}`;
      const cards = yield* VCard.parse(two);
      expect(cards.map((card) => VCard.text(card, "FN"))).toEqual([
        Option.some("Ada Lovelace"),
        Option.some("Charles"),
      ]);
      expect(yield* VCard.parse(VCard.printAll(cards))).toEqual(cards);
      expect((yield* Effect.flip(VCard.parseCard(two))).message).toBe("Expected one VCARD");
    }),
  );

  it.effect("fails on text that is not vCard, naming the line", () =>
    Effect.gen(function* () {
      expect(yield* errorOf("")).toEqual({ message: "Expected a VCARD", line: 1 });
      expect(yield* errorOf(lines("BEGIN:VCALENDAR", "END:VCALENDAR"))).toEqual({
        message: "Expected VCARD components",
        line: 1,
      });
      expect(
        yield* errorOf(lines("BEGIN:VCARD", "VERSION:4.0", "BEGIN:X", "END:X", "END:VCARD")),
      ).toEqual({ message: "A vCard holds no components", line: 1 });
      expect(yield* errorOf(lines("BEGIN:VCARD", "FN:x", "END:VCARD"))).toEqual({
        message: "A vCard has no VERSION",
        line: 1,
      });
      expect(yield* errorOf(lines("BEGIN:VCARD", "VERSION:4.0", "FN;TYPE=x", "END:VCARD"))).toEqual(
        {
          message: "A parameter value is malformed",
          line: 3,
        },
      );
      const failed = yield* Effect.flip(Schema.decodeEffect(VCard.CardFromString)("nonsense"));
      expect(failed.message).toContain("A content line has no value");
    }),
  );

  it.effect("builds a vCard 4.0 card", () =>
    Effect.gen(function* () {
      const card = VCard.card({
        uid: "urn:uuid:2",
        fullName: "Grace Hopper",
        name: { family: "Hopper", given: "Grace", prefixes: ["Rear Admiral"] },
        emails: [{ value: "grace@example.com", types: ["work"] }, { value: "g@example.org" }],
        phones: [{ value: "+1 555 0100", types: ["cell"] }],
        organization: "Navy; Harvard",
        note: "Found a moth",
      });
      expect(card.properties.map((part) => `${part.name}:${part.value}`)).toEqual([
        "VERSION:4.0",
        "UID:urn:uuid:2",
        "FN:Grace Hopper",
        "N:Hopper;Grace;;Rear Admiral;",
        "EMAIL:grace@example.com",
        "EMAIL:g@example.org",
        "TEL:+1 555 0100",
        "ORG:Navy\\; Harvard",
        "NOTE:Found a moth",
      ]);
      const back = yield* Schema.decodeEffect(VCard.CardFromString)(
        yield* Schema.encodeEffect(VCard.CardFromString)(card),
      );
      expect(back).toEqual(card);
      expect(
        VCard.properties(back, "TEL").flatMap((part) => VCard.parameter(part, "TYPE")),
      ).toEqual(["cell"]);
    }),
  );
});

const NAMES = Arbitrary.schema(Schema.Literals(["FN", "NOTE", "X-FOO", "EMAIL"]));
const anyText = Arbitrary.schema(Schema.String);

const property = Arbitrary.map(
  Arbitrary.all([
    NAMES,
    Arbitrary.schema(Schema.Literals(["", "item1", "a-b"])),
    Arbitrary.array(
      Arbitrary.map(
        Arbitrary.all([NAMES, Arbitrary.array(anyText, { minLength: 1, maxLength: 3 })]),
        ([name, values]) => ({ name, values: values.map((value) => value.replace(/\r/g, "")) }),
      ),
      { maxLength: 2 },
    ),
    anyText,
  ]),
  ([name, group, parameters, value]) =>
    VCard.textProperty(name, value, parameters, group === "" ? Option.none() : Option.some(group)),
);

describe("VCard properties", () => {
  it.effect.prop(
    "print, then parse, gives back the card",
    [Arbitrary.array(property, { maxLength: 4 })],
    ([props]) =>
      Effect.gen(function* () {
        const card = { properties: [VCard.textProperty("VERSION", "4.0"), ...props] };
        const back = yield* VCard.parseCard(VCard.print(card));
        assert.deepStrictEqual(back, normalise(card));
      }),
  );

  it.effect.prop("parse never dies on arbitrary text", [anyText], ([text]) =>
    Effect.map(Effect.exit(VCard.parse(text)), (exit) => {
      assert.isTrue(Exit.isSuccess(exit) || !Cause.hasDies(exit.cause));
    }),
  );

  it.prop(
    "structured values survive escaping",
    [Arbitrary.array(anyText)],
    ([parts]) =>
      Option.getOrElse(
        Option.map(
          VCard.structured(
            {
              properties: [
                VCard.structuredProperty(
                  "ADR",
                  parts.map((part) => [part]),
                ),
              ],
            },
            "ADR",
          ),
          (components) => components.map((component) => component.join(",")).join(";"),
        ),
        () => "missing",
      ) === parts.join(";"),
  );
});
