/** The `reason` of a `ParseError`, which code branches on. Unit tests. */

import * as Array from "effect/Array";
import * as Result from "effect/Result";
import * as String from "effect/String";
import { describe, expect, it } from "vite-plus/test";
import * as Calendar from "../src/Calendar.ts";
import * as JCal from "../src/JCal.ts";
import { parseResult, type ParseError } from "../src/Parser.ts";
import { runResult } from "./helpers/effect.ts";

const calendar = (...lines: ReadonlyArray<string>) =>
  Array.join(["BEGIN:VCALENDAR", ...lines, "END:VCALENDAR"], "\r\n");

const reasonOf = <A>(result: Result.Result<A, ParseError>) =>
  Result.match(result, { onSuccess: () => "none", onFailure: ({ reason }) => reason });

describe("the reason of a ParseError", () => {
  it.each([
    ["NoCalendar", "BEGIN:VEVENT\nEND:VEVENT"],
    ["UnclosedCalendar", "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:x"],
    ["InvalidLine", calendar("VERSION:2.0", "PRODID:x", "junk")],
    [
      "TooDeep",
      calendar(
        "VERSION:2.0",
        "PRODID:x",
        String.repeat(101)("BEGIN:X-A\r\n") + String.repeat(101)("END:X-A\r\n") + "X:1",
      ),
    ],
    ["MissingVersion", calendar("PRODID:x")],
    ["UnsupportedVersion", calendar("VERSION:1.0", "PRODID:x")],
    ["MissingProdid", calendar("VERSION:2.0")],
  ])("is %s", (reason, text) => {
    expect(reasonOf(parseResult(text))).toBe(reason);
  });

  it("is UnsupportedCalscale from Calendar.decode", () => {
    const text = calendar("VERSION:2.0", "PRODID:x", "CALSCALE:HEBREW");
    expect(reasonOf(runResult(Calendar.decode(text)))).toBe("UnsupportedCalscale");
  });

  it("is InvalidJson for JSON that is not jCal, and otherwise that of the calendar", () => {
    expect(reasonOf(JCal.parseResult({}))).toBe("InvalidJson");
    expect(reasonOf(JCal.parseResult(["vcalendar", [], []]))).toBe("MissingVersion");
  });
});
