/**
 * Pins the library's observable behaviour to `fixtures/corpus.golden.json`
 * for every input in `fixtures/corpus.ts`.
 */

import * as R from "effect/Record";
import { describe, expect, it } from "vite-plus/test";
import { characterise } from "./fixtures/corpus.ts";
import golden from "./fixtures/corpus.golden.json" with { type: "json" };
import { runOutcome } from "./helpers/effect.ts";

const names = (section: R.ReadonlyRecord<string, unknown>) => R.keys(section).toSorted();

describe("characterisation corpus", () => {
  const actual = characterise(runOutcome);

  it.each(["parse", "decode", "encode", "builder", "modules"] as const)(
    "has a golden entry for every %s case, and no other",
    (section) => {
      expect(names(actual[section])).toEqual(names(golden[section]));
    },
  );

  it.each(R.toEntries(golden.parse))("parse: %s", (name, expected) => {
    expect(actual.parse[name]).toEqual(expected);
  });

  it.each(R.toEntries(golden.decode))("Calendar.decode: %s", (name, expected) => {
    expect(actual.decode[name]).toEqual(expected);
  });

  it.each(R.toEntries(golden.encode))("encode: %s", (name, expected) => {
    expect(actual.encode[name]).toEqual(expected);
  });

  it.each(R.toEntries(golden.builder))("builder: %s", (name, expected) => {
    expect(actual.builder[name]).toEqual(expected);
  });

  it.each(R.toEntries(golden.modules))("modules: %s", (name, expected) => {
    expect(actual.modules[name]).toEqual(expected);
  });
});
