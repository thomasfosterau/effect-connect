/**
 * Splits streamed text into blocks of whole content lines, for the streaming
 * parsers. Internal: not re-exported from the package index.
 *
 * @module
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ContentLine from "../ContentLine.ts";

/** Text that holds whole content lines, folds included. */
export interface Block {
  readonly text: string;
  /** How many `\n` came before `text` in the input. */
  readonly newlines: number;
}

/** The position in the input of an offset in a block. */
export const positionIn = ({ text, newlines }: Block, offset: number): ContentLine.Position => {
  const { line, column } = ContentLine.positionOf(text, offset);
  return { line: newlines + line, column };
};

/** The text whose last line may still go on. */
interface Pending extends Block {
  /** Whether `text` ends with a line ending, so that the next chunk starts a line. */
  readonly atLineStart: boolean;
}

const noText: Pending = { text: "", atLineStart: false, newlines: 0 };

/** Whether text after a line ending starts a new content line, not a fold or an empty line. */
const startsLine = (text: string): boolean => text !== "" && !" \t\r".includes(text.charAt(0));

/**
 * The lines that `chunk` completes. A line is complete once the next one
 * starts, since until then a fold may continue it. Only the new chunk is
 * searched, so a very long line costs no more in small chunks than in one.
 */
const complete = (pending: Pending, chunk: string): readonly [Pending, Option.Option<Block>] => {
  const segments = `${pending.atLineStart ? "\n" : ""}${chunk}`.split("\n");
  const atLineStart = chunk === "" ? pending.atLineStart : chunk.endsWith("\n");
  return Option.match(
    Array.findLastIndex(segments, (segment, index) => index > 0 && startsLine(segment)),
    {
      onNone: () => [{ ...pending, text: pending.text + chunk, atLineStart }, Option.none()],
      onSome: (index) => {
        const rest = Array.join(Array.drop(segments, index), "\n");
        const text = pending.text + chunk.slice(0, chunk.length - rest.length);
        const newlines = pending.newlines + text.split("\n").length - 1;
        return [
          { text: rest, atLineStart, newlines },
          Option.some({ text, newlines: pending.newlines }),
        ];
      },
    },
  );
};

/**
 * The text as blocks of whole content lines, then `None` at its end. If the
 * text fails, that `None` does not come.
 */
export const blocks = <E, R>(
  text: Stream.Stream<string, E, R>,
): Stream.Stream<Option.Option<Block>, E, R> =>
  text.pipe(
    Stream.map(Option.some),
    Stream.concat(Stream.succeed(Option.none<string>())),
    Stream.mapAccum(
      () => noText,
      (pending, input): readonly [Pending, ReadonlyArray<Option.Option<Block>>] =>
        Option.match(input, {
          onNone: () => [noText, [Option.some(pending), Option.none()]],
          onSome: (chunk) => {
            const [rest, block] = complete(pending, chunk);
            return [rest, Option.isSome(block) ? [block] : []];
          },
        }),
    ),
  );
