/**
 * Mutation fuzzing: whatever the text, the parsers return a `Result` promptly
 * and read back what the encoders write. `FUZZ_RUNS` sets the
 * number of inputs per property; a failure lists its seeds.
 */

import * as Array from "effect/Array";
import * as Equal from "effect/Equal";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import { assert, describe, expect, it } from "vite-plus/test";
import { encodeResult } from "../src/Encoder.ts";
import { parseResult } from "../src/Parser.ts";
import * as VCard from "../src/VCard.ts";
import { cards } from "./fixtures/cards.ts";
import { parseInputs } from "./fixtures/corpus.ts";
import { fuzzRuns } from "./helpers/effect.ts";
import { mutate } from "./helpers/mutate.ts";

/** Far above what 20,000 characters take (about 10 ms), far below exponential time. */
const SLOW_MS = 2000;

const calendars = Record.values(parseInputs);
assert(Array.isReadonlyArrayNonEmpty(calendars));

/** The seeds whose mutation of `samples` is slow or does not read back the same. */
const failingSeeds = (
  samples: Array.NonEmptyReadonlyArray<string>,
  encodeParsed: (text: string) => Result.Result<string, unknown>,
): ReadonlyArray<number> =>
  Array.filter(Array.range(1, fuzzRuns), (seed) => {
    const start = performance.now();
    const encoded = encodeParsed(mutate(samples, seed));
    const same = Result.isFailure(encoded) || Equal.equals(encodeParsed(encoded.success), encoded);
    return !same || performance.now() - start > SLOW_MS;
  });

const encodeParsedCalendar = (text: string) => Result.flatMap(parseResult(text), encodeResult);

const encodeParsedCards = (text: string) =>
  Result.flatMap(VCard.parseResult(text), VCard.encodeResult);

const writeVersion3 = (text: string) =>
  Result.flatMap(VCard.parseResult(text), (parsed) =>
    VCard.encodeResult(parsed, { version: "3.0" }),
  );

/**
 * Twice, because the first card written can still gain an `N` or have its
 * `LABEL`s and types put in order when it is read.
 */
const encodeParsedCards3 = (text: string) =>
  Result.map(writeVersion3(text), (once) => {
    const twice = writeVersion3(once);
    assert(Result.isSuccess(twice));
    return twice.success;
  });

describe("mutated input", { timeout: 5000 + fuzzRuns }, () => {
  it("parses or fails, and an encoded calendar reads back the same", () => {
    expect(failingSeeds(calendars, encodeParsedCalendar)).toStrictEqual([]);
  });

  it("parses or fails, and an encoded vCard reads back the same", () => {
    expect(failingSeeds(cards, encodeParsedCards)).toStrictEqual([]);
  });

  it("parses or fails, and a vCard encoded as 3.0 reads back the same", () => {
    expect(failingSeeds(cards, encodeParsedCards3)).toStrictEqual([]);
  });
});

const calendar = (body: string) =>
  `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\n${body}END:VCALENDAR\n`;

const nested = (depth: number) =>
  parseResult(calendar("BEGIN:X\n".repeat(depth) + "END:X\n".repeat(depth)));

describe("component nesting", () => {
  it("skips many unclosed components in linear time", () => {
    const start = performance.now();
    const result = parseResult(calendar("BEGIN:VTIMEZONE\nTZID:A\nBEGIN:X\n".repeat(2000)));
    expect(performance.now() - start).toBeLessThan(SLOW_MS);
    assert(Result.isSuccess(result));
    expect(result.success.extra).toHaveLength(2000);
  });

  it("fails on components nested too deeply", () => {
    expect(Result.isSuccess(nested(99))).toBe(true);
    const result = nested(5000);
    assert(Result.isFailure(result));
    expect(result.failure).toMatchObject({
      message: "Components are nested more than 100 levels deep",
      line: 103,
    });
  });
});

it("leaves out a required property the parsed component lacked", () => {
  const text =
    "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:a\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
  expect(encodeParsedCalendar(text)).toStrictEqual(Result.succeed(text));
});
