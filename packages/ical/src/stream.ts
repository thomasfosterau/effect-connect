/**
 * Parse iCalendar (RFC 5545) text from a stream, one component at a time.
 *
 * It reads what `parse` reads, with the same leniency, but holds only the
 * component it is in.
 *
 * @module
 */

import * as Arr from "effect/Array";
import * as Chunk from "effect/Chunk";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as ContentLine from "./ContentLine.js";
import {
  assemble,
  componentLists,
  componentName,
  type Contents,
  isCalendarBegin,
  type Locate,
  type NameValue,
  type ParsedComponent,
  parseContentLine,
  ParseError,
  reader,
  Step,
  toCalendar,
  unclosed,
} from "./parser.js";
import type * as Types from "./types.js";

/**
 * One part of a calendar, as {@link parseStream} emits it.
 *
 * - `Calendar`: the calendar's own properties, without its components.
 * - `Component`: a component of a type the model has a list for.
 * - `Unknown`: any other component, verbatim.
 *
 * @category streaming
 */
export type CalendarPart = Data.TaggedEnum<{
  Calendar: { readonly calendar: Types.VCalendar };
  Component: {
    readonly component:
      | Types.VTimezone
      | Types.VEvent
      | Types.VTodo
      | Types.VJournal
      | Types.VFreeBusy;
  };
  Unknown: { readonly component: Types.UnknownComponent };
}>;

/**
 * Constructors and matchers for {@link CalendarPart}, such as
 * `CalendarPart.$is("Component")` and `CalendarPart.$match`.
 *
 * @category streaming
 */
export const CalendarPart = /*#__PURE__*/ Data.taggedEnum<CalendarPart>();

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

/** One content line, its index in the input and where it starts. */
interface InputLine {
  readonly content: Contents[number];
  readonly index: number;
  readonly position: () => ContentLine.Position;
}

/** The text not yet split into lines. */
interface Pending {
  readonly text: string;
  /** Whether `text` ends with a line ending, so that the next chunk starts a line. */
  readonly atLineStart: boolean;
  /** How many content lines, and how many `\n`, came before `text`. */
  readonly lines: number;
  readonly newlines: number;
}

const noText: Pending = { text: "", atLineStart: false, lines: 0, newlines: 0 };

/** Whether text after a line ending starts a new content line, not a fold or an empty line. */
const startsLine = (text: string): boolean => text !== "" && !" \t\r".includes(text.charAt(0));

/** The lines of `text`, which `pending` came before. */
const linesOf = (text: string, pending: Pending): ReadonlyArray<InputLine> =>
  Arr.map(ContentLine.unfold(text), (line, index) => ({
    content: parseContentLine(line.text),
    index: pending.lines + index,
    position: () => {
      const { line: number, column } = ContentLine.positionOf(text, line.offset);
      return { line: pending.newlines + number, column };
    },
  }));

/**
 * The content lines that `chunk` completes. A line is complete once the next
 * one starts, since until then a fold may continue it. Only the new chunk is
 * searched, so a very long line costs no more in small chunks than in one.
 */
const splitLines = (
  pending: Pending,
  chunk: string,
): readonly [Pending, ReadonlyArray<InputLine>] => {
  const segments = `${pending.atLineStart ? "\n" : ""}${chunk}`.split("\n");
  const atLineStart = chunk === "" ? pending.atLineStart : chunk.endsWith("\n");
  return Option.match(
    Arr.findLastIndex(segments, (segment, index) => index > 0 && startsLine(segment)),
    {
      onNone: () => [{ ...pending, text: pending.text + chunk, atLineStart }, []],
      onSome: (index) => {
        const rest = Arr.join(Arr.drop(segments, index), "\n");
        const text = pending.text + chunk.slice(0, chunk.length - rest.length);
        const lines = linesOf(text, pending);
        return [
          {
            text: rest,
            atLineStart,
            lines: pending.lines + lines.length,
            newlines: pending.newlines + text.split("\n").length - 1,
          },
          lines,
        ];
      },
    },
  );
};

/** {@link splitLines}, and at the end of the input the lines left, then `None`. */
const splitInput = (
  pending: Pending,
  input: Option.Option<string>,
): readonly [Pending, ReadonlyArray<Option.Option<InputLine>>] =>
  Option.match(input, {
    onNone: () => [
      noText,
      Arr.append(Arr.map(linesOf(pending.text, pending), Option.some), Option.none()),
    ],
    onSome: (chunk) => {
      const [rest, lines] = splitLines(pending, chunk);
      return [rest, Arr.map(lines, Option.some)];
    },
  });

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

/** The components open at a line, innermost first. */
interface Open {
  readonly componentType: string;
  readonly parent: Option.Option<Open>;
}

/** What the lines of a calendar have said so far. */
interface Inside {
  readonly begin: InputLine;
  readonly properties: Chunk.Chunk<NameValue>;
  /** Whether a `Calendar` part still has to say what `properties` holds. */
  readonly unsaid: boolean;
  /** Whether a `Calendar` part was emitted. */
  readonly started: boolean;
  /** The open components, and the lines since the outermost one's `BEGIN`. */
  readonly open: Option.Option<Open>;
  readonly lines: Chunk.Chunk<InputLine>;
}

type State = Data.TaggedEnum<{
  /** Before the calendar's `BEGIN` or, once it has `ended`, after its `END`. */
  Outside: { readonly ended: boolean };
  Inside: { readonly calendar: Inside };
}>;

const State = /*#__PURE__*/ Data.taggedEnum<State>();

type Output = Data.TaggedEnum<{
  Part: { readonly part: CalendarPart };
  /** The calendar has closed, or failed to parse. */
  Ended: { readonly result: Result.Result<void, ParseError> };
}>;

const Output = /*#__PURE__*/ Data.taggedEnum<Output>();

/** The calendar after some of its lines, and the parts they completed. */
type Stepped = Result.Result<readonly [Inside, Chunk.Chunk<Output>], ParseError>;

type Next = readonly [State, ReadonlyArray<Output>];

/** The calendar ends here, after these parts. */
const ended = (
  result: Result.Result<void, ParseError>,
  parts: ReadonlyArray<Output> = [],
): Next => [State.Outside({ ended: true }), [...parts, Output.Ended({ result })]];

const failed = (error: ParseError): Next => ended(Result.fail(error));

/** The part that a component directly in the calendar makes. */
const componentParts = (parsed: ParsedComponent): ReadonlyArray<Output> => {
  const lists = componentLists([parsed]);
  const known = [
    ...(lists.timezones ?? []),
    ...(lists.events ?? []),
    ...(lists.todos ?? []),
    ...(lists.journals ?? []),
    ...(lists.freebusys ?? []),
  ];
  return Arr.map(
    Arr.match(known, {
      onEmpty: () => [CalendarPart.Unknown({ component: parsed.raw })],
      onNonEmpty: Arr.map((component) => CalendarPart.Component({ component })),
    }),
    (part) => Output.Part({ part }),
  );
};

/** The `Calendar` part for the properties read so far. */
const calendarPart = ({ properties }: Inside): Result.Result<ReadonlyArray<Output>, ParseError> =>
  Result.map(
    toCalendar(assemble("VCALENDAR", Chunk.toReadonlyArray(properties), [])),
    (calendar) => [Output.Part({ part: CalendarPart.Calendar({ calendar }) })],
  );

/** Add a property or a whole component to the calendar. */
const step = (calendar: Inside, next: Step): Stepped =>
  Step.$match(next, {
    Property: ({ line }): Stepped =>
      Result.succeed([
        { ...calendar, properties: Chunk.append(calendar.properties, line), unsaid: true },
        Chunk.empty(),
      ]),
    Child: ({ parsed }): Stepped =>
      Result.map(calendar.started ? Result.succeed([]) : calendarPart(calendar), (parts) => [
        { ...calendar, started: true, unsaid: calendar.started && calendar.unsaid },
        Chunk.fromIterable([...parts, ...componentParts(parsed)]),
      ]),
  });

/** The calendar has closed, after the parts in `before`. */
const close = (calendar: Inside, before: Chunk.Chunk<Output> = Chunk.empty()): Next =>
  Result.match(calendar.unsaid || !calendar.started ? calendarPart(calendar) : Result.succeed([]), {
    onFailure: failed,
    onSuccess: (parts) => ended(Result.void, [...before, ...parts]),
  });

const locateIn =
  (lines: ReadonlyArray<InputLine>): Locate =>
  (index) =>
    Option.match(Arr.get(lines, index), {
      onNone: () => ({}),
      onSome: ({ position }) => position(),
    });

const readerOf = (lines: ReadonlyArray<InputLine>) =>
  reader(
    Arr.map(lines, ({ content }) => content),
    locateIn(lines),
  );

/** {@link step} for each of `steps`, in order. */
const stepAll = (calendar: Inside, steps: ReadonlyArray<Step>): Stepped => {
  const none: Stepped = Result.succeed([calendar, Chunk.empty()]);
  return Arr.reduce(steps, none, (before, next) =>
    Result.flatMap(before, ([inside, outputs]) =>
      Result.map(step(inside, next), ([after, parts]) => [after, Chunk.appendAll(outputs, parts)]),
    ),
  );
};

/**
 * Settle the lines held back when no later line can close a component: at the
 * end of the input, or at a line that cannot be read. The lines of a component
 * that never closed are the calendar's own, and may hold its `END`.
 */
const settle = (calendar: Inside): Next => {
  const lines = Chunk.toReadonlyArray(calendar.lines);
  const read = readerOf(lines);
  const first = Option.match(Arr.head(lines), { onNone: () => 0, onSome: ({ index }) => index });
  return Option.match(read.calendarEnd(0), {
    onNone: () =>
      failed(unclosed(read.brokenLine(0), calendar.begin.position(), locateIn(lines), first)),
    onSome: (end) =>
      Result.match(
        Result.flatMap(read.steps(0, end, 1), (steps) => stepAll(calendar, steps)),
        {
          onFailure: failed,
          onSuccess: ([inside, parts]) => close(inside, parts),
        },
      ),
  });
};

/** Read a line outside every component. */
const ownLine = (calendar: Inside, input: InputLine, line: NameValue): Next => {
  if (line.name === "BEGIN") {
    const open = Option.some({ componentType: componentName(line), parent: Option.none() });
    return [State.Inside({ calendar: { ...calendar, open, lines: Chunk.of(input) } }), []];
  }
  return line.name === "END" && componentName(line) === "VCALENDAR"
    ? close(calendar)
    : advance(calendar, Step.Property({ line }));
};

/** The state and the parts after {@link step}. */
const advance = (calendar: Inside, next: Step): Next =>
  Result.match(step(calendar, next), {
    onFailure: failed,
    onSuccess: ([after, parts]) => [
      State.Inside({ calendar: after }),
      Chunk.toReadonlyArray(parts),
    ],
  });

/** The components open after `line`, in the innermost component `open`. */
const openAfter = (open: Open, line: NameValue): Option.Option<Open> =>
  line.name === "BEGIN"
    ? Option.some({ componentType: componentName(line), parent: Option.some(open) })
    : line.name === "END" && componentName(line) === open.componentType
      ? open.parent
      : Option.some(open);

/** Read a line in the component `open`, and that component if this line closes the outermost. */
const componentLine = (
  before: Inside,
  input: InputLine,
  line: NameValue,
  innermost: Open,
): Next => {
  const open = openAfter(innermost, line);
  const calendar = { ...before, open, lines: Chunk.append(before.lines, input) };
  if (Option.isSome(open)) {
    return [State.Inside({ calendar }), []];
  }
  const lines = Chunk.toReadonlyArray(calendar.lines);
  return Result.match(readerOf(lines).build(innermost.componentType, 0, lines.length - 1, 2), {
    onFailure: failed,
    onSuccess: (parsed) => advance({ ...calendar, lines: Chunk.empty() }, Step.Child({ parsed })),
  });
};

const readLine = (state: State, input: InputLine): Next =>
  State.$match(state, {
    Outside: ({ ended: done }): Next => [
      !done && isCalendarBegin(input.content)
        ? State.Inside({
            calendar: {
              begin: input,
              properties: Chunk.empty(),
              unsaid: false,
              started: false,
              open: Option.none(),
              lines: Chunk.empty(),
            },
          })
        : state,
      [],
    ],
    Inside: ({ calendar }) =>
      Result.match(input.content, {
        onFailure: () => settle({ ...calendar, lines: Chunk.append(calendar.lines, input) }),
        onSuccess: (line) =>
          Option.match(calendar.open, {
            onNone: () => ownLine(calendar, input, line),
            onSome: (open) => componentLine(calendar, input, line, open),
          }),
      }),
  });

/** The input ends here. */
const endInput = (state: State): Next =>
  State.$match(state, {
    Outside: () => failed(new ParseError({ message: "No VCALENDAR component found" })),
    Inside: ({ calendar }) => settle(calendar),
  });

/** Read a line, or the end of the input. */
const readInput = (state: State, input: Option.Option<InputLine>): Next =>
  Option.match(input, {
    onNone: () => endInput(state),
    onSome: (line) => readLine(state, line),
  });

/**
 * Parse a calendar from a stream of text, emitting each component as soon as
 * its `END` line arrives.
 *
 * The first part is always `Calendar`, with the properties that come before
 * the first component. If any come after it, a last `Calendar` part has them
 * all. The stream ends at `END:VCALENDAR` and reads no further.
 *
 * The parts hold what `parse` would return for the whole text, with one
 * difference: `VERSION` and `PRODID` must come before the first component, as
 * RFC 5545 says. An error comes after the parts that were read before it.
 *
 * Only the component being read is held in memory. A component that is never
 * closed is therefore held to the end of the input.
 *
 * Chunks may split the text anywhere. Decode bytes with `Stream.decodeText`
 * first.
 *
 * @example
 * ```ts
 * import { CalendarPart, parseStream } from "@thomasfosterau/effect-ical"
 * import * as Console from "effect/Console"
 * import * as Stream from "effect/Stream"
 *
 * const program = Stream.make(
 *   "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\nBEGIN:VEV",
 *   "ENT\r\nDTSTART:20240115T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
 * ).pipe(
 *   parseStream,
 *   Stream.filter(CalendarPart.$is("Component")),
 *   Stream.runForEach(({ component }) => Console.log(component.component)) // "VEVENT"
 * )
 * ```
 *
 * @category streaming
 */
export const parseStream = <E, R>(
  text: Stream.Stream<string, E, R>,
): Stream.Stream<CalendarPart, ParseError | E, R> =>
  text.pipe(
    Stream.map(Option.some),
    // The end of the input, which a failed input does not reach.
    Stream.concat(Stream.succeed(Option.none<string>())),
    Stream.mapAccum(() => noText, splitInput),
    Stream.mapAccum((): State => State.Outside({ ended: false }), readInput),
    Stream.takeUntil((output) => !Output.$is("Part")(output)),
    Stream.flatMap(
      Output.$match({
        Part: ({ part }): Stream.Stream<CalendarPart, ParseError> => Stream.succeed(part),
        Ended: ({ result }) => Stream.drain(Stream.fromEffect(Effect.fromResult(result))),
      }),
    ),
  );
