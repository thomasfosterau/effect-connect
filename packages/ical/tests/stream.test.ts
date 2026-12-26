/**
 * `parseStream` gives the parts of what `parse` gives for the whole text,
 * wherever the chunks split it.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Eq from "effect/Equal";
import * as Option from "effect/Option";
import * as R from "effect/Record";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { assert, describe, expect, it } from "vite-plus/test";
import { ParseError, parseResult } from "../src/parser.ts";
import { CalendarPart, parseStream } from "../src/stream.ts";
import type { VCalendar } from "../src/types.ts";
import { parseInputs } from "./fixtures/corpus.ts";
import { fuzzRuns, runResult, runTest } from "./helpers/effect.ts";
import { mutate } from "./helpers/mutate.ts";

/** The text in chunks of `size` characters. */
const chunks = (text: string, size: number): ReadonlyArray<string> =>
  Arr.map(
    Arr.makeBy(Math.ceil(text.length / size), (index) => index * size),
    (start) => text.slice(start, start + size),
  );

/** Every part emitted, and how the stream ended. */
const run = <E>(text: Stream.Stream<string, E>) => {
  const parts: Array<CalendarPart> = [];
  const result = runResult(
    text.pipe(
      parseStream,
      Stream.runForEach((part) => Effect.sync(() => parts.push(part))),
    ),
  );
  return { parts, result };
};

const runChunks = (text: string, size: number) => run(Stream.fromIterable(chunks(text, size)));

const tagged = <Tag extends CalendarPart["_tag"]>(parts: ReadonlyArray<CalendarPart>, tag: Tag) =>
  Arr.filter(parts, CalendarPart.$is(tag));

/** The parts of a whole calendar. */
const partsOf = (calendar: VCalendar) => {
  const { timezones, events, todos, journals, freebusys, components, ...own } = calendar;
  return {
    calendar: Option.some(own),
    components: [timezones, events, todos, journals, freebusys].flatMap(
      (list): ReadonlyArray<object> => list ?? [],
    ),
    unknown: components ?? [],
  };
};

/** The same, from the emitted parts: the last `Calendar`, then the components by type. */
const collected = (parts: ReadonlyArray<CalendarPart>) => {
  const components = Arr.map(tagged(parts, "Component"), ({ component }) => component);
  return {
    calendar: Option.map(Arr.last(tagged(parts, "Calendar")), ({ calendar }) => calendar),
    components: Arr.flatMap(
      ["VTIMEZONE", "VEVENT", "VTODO", "VJOURNAL", "VFREEBUSY"],
      (type): ReadonlyArray<object> =>
        Arr.filter(components, ({ component }) => component === type),
    ),
    unknown: Arr.map(tagged(parts, "Unknown"), ({ component }) => component),
  };
};

/** Whether the header lacked a property that a later line gave. */
const isLateHeader = (error: ParseError): boolean => /VERSION|PRODID/.test(error.message);

/** Whether the stream of `text` in chunks of `size` agrees with `parse`. */
const agrees = (text: string, size: number): boolean => {
  const { parts, result } = runChunks(text, size);
  return Result.match(parseResult(text), {
    onFailure: (error) =>
      Result.isFailure(result) &&
      (Eq.equals(result.failure, error) || isLateHeader(result.failure)),
    onSuccess: (calendar) =>
      Result.isSuccess(result)
        ? Eq.equals(collected(parts), partsOf(calendar))
        : isLateHeader(result.failure),
  });
};

const lines = (...body: ReadonlyArray<string>) => `${body.join("\r\n")}\r\n`;

const open = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN"];
const event = (uid: string) => ["BEGIN:VEVENT", `UID:${uid}`, "DTSTART:20240101", "END:VEVENT"];

describe("parseStream", () => {
  it.each(R.toEntries(parseInputs))("agrees with parse, however it is split: %s", (_, text) => {
    expect(Arr.filter([1, 2, 3, 7, 64, 100_000], (size) => !agrees(text, size))).toEqual([]);
  });

  it("agrees with parse on mutated input", { timeout: 5000 + 2 * fuzzRuns }, () => {
    const samples = R.values(parseInputs);
    assert(Arr.isReadonlyArrayNonEmpty(samples));
    expect(
      Arr.filter(Arr.range(1, fuzzRuns), (seed) => !agrees(mutate(samples, seed), 1 + (seed % 97))),
    ).toEqual([]);
  });

  it("emits a component before it reads the next one, and stops at the calendar's end", () => {
    const read: Array<string> = [];
    const text = Stream.make(
      lines(...open, ...event("a")) + "B",
      "EGIN:VEVENT\r\nUID:b\r\nEND:VEVENT\r\nE",
      "ND:VCALENDAR\r\nX",
      "never read",
    ).pipe(
      Stream.rechunk(1),
      Stream.tap((chunk) => Effect.sync(() => read.push(chunk))),
    );
    const seen: Array<readonly [tag: string, chunksRead: number]> = [];
    runResult(
      text.pipe(
        parseStream,
        Stream.runForEach(({ _tag }) => Effect.sync(() => seen.push([_tag, read.length]))),
      ),
    );
    expect(seen).toEqual([
      ["Calendar", 1],
      ["Component", 1],
      ["Component", 2],
    ]);
    expect(read).toHaveLength(3);
  });

  it("emits the calendar's properties again when some follow a component", () => {
    const { parts } = runChunks(
      lines(...open, ...event("a"), "NAME:Late", ...event("b"), "END:VCALENDAR"),
      10,
    );
    expect(parts.map(({ _tag }) => _tag)).toEqual([
      "Calendar",
      "Component",
      "Component",
      "Calendar",
    ]);
    expect(tagged(parts, "Calendar").map(({ calendar }) => calendar.name)).toEqual([
      undefined,
      "Late",
    ]);
  });

  it("needs VERSION and PRODID before the first component", () => {
    const { parts, result } = runChunks(
      lines("BEGIN:VCALENDAR", ...event("a"), "VERSION:2.0", "PRODID:x", "END:VCALENDAR"),
      10,
    );
    expect(parts).toEqual([]);
    expect(result).toEqual(
      Result.fail(new ParseError({ message: "VERSION property is required" })),
    );
  });

  it("fails after the parts it read, where parse fails", () => {
    const text = lines("junk", ...open, ...event("a"), "BEGIN:VEVENT", "a\r\n b", "END:VEVENT");
    const { parts, result } = runChunks(text, 5);
    expect(parts.map(({ _tag }) => _tag)).toEqual(["Calendar", "Component"]);
    expect(result).toEqual(
      Result.fail(
        new ParseError({
          message: "Error parsing content line at index 9: Invalid content line: ab",
          line: 10,
          column: 1,
        }),
      ),
    );
  });

  it("passes on an error of its input", () => {
    const { parts, result } = run(
      Stream.concat(Stream.make(lines(...open, ...event("a")) + "X"), Stream.fail("offline")),
    );
    expect(parts).toHaveLength(2);
    expect(result).toEqual(Result.fail("offline"));
  });

  it("fails when the input has no calendar", () => {
    expect(runChunks("BEGIN:VEVENT\nEND:VEVENT\n", 4).result).toEqual(
      Result.fail(new ParseError({ message: "No VCALENDAR component found" })),
    );
  });

  it("reads bytes split inside a character", async () => {
    const bytes = new TextEncoder().encode(lines(...open, "NAME:Réunion 東京", "END:VCALENDAR"));
    const parts = await runTest(
      Stream.fromIterable(bytes).pipe(
        Stream.map((byte) => Uint8Array.of(byte)),
        Stream.decodeText,
        parseStream,
        Stream.runCollect,
      ),
    );
    expect(tagged(parts, "Calendar")[0]?.calendar.name).toBe("Réunion 東京");
  });
});
