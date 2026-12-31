/**
 * Properties of the content-line layer and the encoders that hold for any
 * string: escaping and folding are undone by reading, and no value, whatever
 * it contains, adds a line of its own.
 */

import * as Arbitrary from "effect/Arbitrary";
import * as Array from "effect/Array";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { describe, expect, it } from "vite-plus/test";
import * as ContentLine from "../src/ContentLine.ts";
import { encodeResult } from "../src/Encoder.ts";
import { parseResult } from "../src/Parser.ts";
import type { VCalendar } from "../src/Model.ts";
import * as Value from "../src/Value.ts";
import * as VCard from "../src/VCard.ts";
import { counterexample } from "./helpers/effect.ts";

/** What content lines give a meaning, and what folding may split. */
const pieces = [
  "\r\n",
  "\r",
  "\n",
  "\\",
  "\\n",
  ";",
  ",",
  ":",
  "^",
  "^n",
  '"',
  "'",
  " ",
  "\t",
  "a",
  "END:VEVENT",
  "é",
  "東京",
  "\u{1F389}",
  "\uD800",
  "x".repeat(40),
] as const;

const text = Arbitrary.map(
  Arbitrary.array(Arbitrary.schema(Schema.Union([Schema.Literals(pieces), Schema.String])), {
    maxLength: 30,
  }),
  (parts) => Array.join(parts, ""),
);

const nonEmptyText = Arbitrary.map(text, (value) => `a${value}`);

const singleLine = Arbitrary.map(text, (value) => value.replace(/[\r\n]/g, ""));

const names = Arbitrary.schema(Schema.Literals(["URL", "X-NOTE", "x-lower", "A1"]));

const contentLines = Arbitrary.map(
  Arbitrary.all([
    names,
    Arbitrary.array(Arbitrary.all([names, Arbitrary.array(text, { minLength: 1, maxLength: 3 })]), {
      maxLength: 3,
    }),
    text,
  ]),
  ([name, parameters, value]): ContentLine.ContentLine => ({
    name,
    parameters: Array.map(parameters, ([parameter, values]) => ({ name: parameter, values })),
    value,
  }),
);

/** Every line break as the newline that reading an escaped one gives. */
const newlines = (value: string) => value.replace(/\r\n?/g, "\n");

const octets = (line: string) => new TextEncoder().encode(line).length;

describe("content lines", () => {
  it("reads escaped text back, and writes no line break", () => {
    expect(
      counterexample(text, (value) => {
        const escaped = ContentLine.escapeText(value);
        return ContentLine.unescapeText(escaped) === newlines(value) && !/[\r\n]/.test(escaped);
      }),
    ).toEqual(Option.none());
  });

  it("folds at 75 octets without splitting a code point, and unfolds to the same line", () => {
    expect(
      counterexample(singleLine, (value) => {
        const line = `X:${value}`;
        const folded = ContentLine.fold(line);
        return (
          Equal.equals(
            Array.map(ContentLine.unfold(folded), (unfolded) => unfolded.text),
            [line],
          ) &&
          Array.every(
            folded.split("\r\n"),
            (physical) => octets(physical) <= 75 && !/^ ?[\uDC00-\uDFFF]/.test(physical),
          )
        );
      }),
    ).toEqual(Option.none());
  });

  it("formats to exactly the line it was given, or refuses it", () => {
    expect(
      counterexample(contentLines, (line) =>
        Result.match(ContentLine.format(line), {
          onFailure: () => /[\r\n]/.test(line.value),
          onSuccess: (formatted) =>
            Equal.equals(
              ContentLine.parseAll(formatted),
              Result.succeed([
                {
                  name: String.toUpperCase(line.name),
                  parameters: Array.map(line.parameters, ({ name, values }) => ({
                    name: String.toUpperCase(name),
                    values: Array.map(values, newlines),
                  })),
                  value: line.value,
                },
              ]),
            ),
        }),
      ),
    ).toEqual(Option.none());
  });
});

/** A calendar with `value` in every TEXT field. */
const calendar = (value: string): VCalendar => ({
  component: "VCALENDAR",
  version: "2.0",
  prodid: { value: "-//Test//EN" },
  name: { value: value },
  description: { value: value },
  timezones: [
    {
      component: "VTIMEZONE",
      tzid: { value: "UTC" },
      standard: [
        {
          dtstart: { value: "19700101T000000" },
          tzoffsetfrom: { value: "+0000" },
          tzoffsetto: { value: "+0000" },
          tzname: { value: value },
        },
      ],
    },
  ],
  events: [
    {
      component: "VEVENT",
      dtstart: { value: "20240101" },
      summary: { value: value },
      description: { value: value },
      location: { value: value },
      categories: [{ value: [value, value] }],
    },
  ],
});

describe("encoders", () => {
  it("keep any text in a calendar's TEXT fields", () => {
    expect(
      counterexample(nonEmptyText, (value) => {
        const read = Result.flatMap(encodeResult(calendar(value)), parseResult);
        // Compared as text, since the parser tags an observance with its component name.
        return (
          Equal.equals(
            Result.flatMap(read, encodeResult),
            encodeResult(calendar(newlines(value))),
          ) &&
          Equal.equals(
            Result.map(read, ({ events }) => events),
            Result.succeed(calendar(newlines(value)).events),
          )
        );
      }),
    ).toEqual(Option.none());
  });

  it("keep any text in a card's TEXT fields", () => {
    expect(
      counterexample(text, (value) =>
        Equal.equals(
          Result.flatMap(VCard.encodeResult(VCard.make(value)), VCard.parseResult),
          Result.succeed([VCard.make(newlines(value))]),
        ),
      ),
    ).toEqual(Option.none());
  });
});

/** Finds a value that does not read back as it was written. */
const unstable = <A>(
  schema: Schema.Codec<A, string>,
  values: Arbitrary.Arbitrary<A> = Arbitrary.schema(Schema.toType(schema)),
) =>
  counterexample(values, (value) =>
    Equal.equals(
      Result.flatMap(Schema.encodeResult(schema)(value), Schema.decodeResult(schema)),
      Result.succeed(value),
    ),
  );

describe("typed values", () => {
  // Weeks alone, or no weeks.
  const durations = Arbitrary.map(
    Arbitrary.schema(Schema.Struct({ ...Value.IsoDuration.fields, isInWeeks: Schema.Boolean })),
    ({ isInWeeks, weeks, ...rest }): Value.IsoDuration =>
      isInWeeks
        ? { ...rest, weeks, days: 0, hours: 0, minutes: 0, seconds: 0 }
        : { ...rest, weeks: 0 },
  );

  it("read back as they were written", () => {
    expect([
      unstable(Value.CalendarDateFromString),
      unstable(Value.DateTimeFromString),
      unstable(Value.IsoDurationFromString, durations),
      unstable(Value.PeriodFromString),
      unstable(Value.UtcOffsetFromString),
      unstable(Value.BooleanFromString),
      unstable(Value.IntegerFromString),
      unstable(Value.RecurrenceRuleFromString),
    ]).toEqual(Array.replicate(Option.none(), 8));
  });

  it("read back from a component with the parameters formatDate gives", () => {
    expect(
      counterexample(Arbitrary.schema(Value.DateValue), (value) =>
        Equal.equals(
          Result.flatMap(Value.formatDate(value), ({ value: line, parameters }) =>
            Value.readDates(
              { component: "VEVENT", extra: [{ name: "X-DATE", parameters, value: line }] },
              "X-DATE",
            ),
          ),
          Result.succeed([value]),
        ),
      ),
    ).toEqual(Option.none());
  });
});
