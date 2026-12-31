/**
 * `VCard.parseStream` emits the cards that `VCard.parse` returns for the whole
 * text, wherever the chunks split it.
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";
import * as VCard from "../src/VCard.ts";
import { cards } from "./fixtures/cards.ts";
import { chunks } from "./helpers/chunks.ts";
import { fuzzRuns, runResult } from "./helpers/effect.ts";
import { mutate } from "./helpers/mutate.ts";

const run = <E>(text: Stream.Stream<string, E>) => {
  const read: Array<VCard.VCard> = [];
  const result = runResult(
    text.pipe(
      VCard.parseStream,
      Stream.runForEach((card) => Effect.sync(() => read.push(card))),
    ),
  );
  return { read, error: Result.getFailure(result) };
};

const runChunks = (text: string, size: number) => run(Stream.fromIterable(chunks(text, size)));

const agrees = (text: string, size: number): boolean => {
  const { read, error } = runChunks(text, size);
  return Result.match(VCard.parseResult(text), {
    onFailure: (expected) => Equal.equals(error, Option.some(expected)),
    onSuccess: (expected) => Option.isNone(error) && Equal.equals(read, expected),
  });
};

const all = Array.join(cards, "between cards\r\n");

describe("VCard.parseStream", () => {
  it("agrees with parse for every version, however the text is split", () => {
    expect(runChunks(all, 7).read).toHaveLength(3);
    expect(Array.filter([1, 2, 3, 7, 64, 100_000], (size) => !agrees(all, size))).toEqual([]);
  });

  it("agrees with parse on mutated input", { timeout: 5000 + 2 * fuzzRuns }, () => {
    expect(
      Array.filter(
        Array.range(1, fuzzRuns),
        (seed) => !agrees(mutate([all, ...cards], seed), 1 + (seed % 97)),
      ),
    ).toEqual([]);
  });

  it("emits a card before it reads the next chunk", () => {
    const { read, error } = run(
      Stream.concat(
        Stream.fromIterable([...cards.slice(0, 2), "BEGIN:VCARD\r\n"]),
        Stream.fail("offline"),
      ),
    );
    expect(read).toHaveLength(2);
    expect(error).toEqual(Option.some("offline"));
  });

  it("fails after the cards it read, at the line in the whole text", () => {
    const { read, error } = runChunks(
      `${cards[1]}BEGIN:VCARD\r\nVERSION:4.0\r\nbroken\r\nEND:VCARD\r\n`,
      9,
    );
    expect(read).toHaveLength(1);
    expect(Option.map(error, ({ line, column }) => [line, column])).toEqual(Option.some([17, 1]));
  });
});
