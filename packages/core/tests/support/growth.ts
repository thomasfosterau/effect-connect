/** Checks how a parser's time grows with its input, which holds on a slow machine where a time budget would not. */
import * as Array from "effect/Array";

const SMALL = 4000;
const FACTOR = 8;
const ROUNDS = 8;

/** Between linear growth, 8 times as long on 8 times the input, and quadratic, 64 times. */
export const MAX_GROWTH = 24;

/** Milliseconds `run` takes, and at least a time the clock measures well. */
const time = (run: () => void): number => {
  const start = performance.now();
  run();
  return Math.max(0.2, performance.now() - start);
};

/**
 * How many times as long `parse` takes on 8 times the input, from the fastest
 * run of each. `input` makes text of about `size` characters. Other work on
 * the machine only slows a run, so it measures again while the answer is above
 * {@link MAX_GROWTH}.
 */
export const growth = (parse: (_: string) => void, input: (size: number) => string): number => {
  const small = input(SMALL);
  const large = input(SMALL * FACTOR);
  time(() => parse(small));
  return Array.reduce(
    Array.range(1, ROUNDS),
    { small: Number.POSITIVE_INFINITY, large: Number.POSITIVE_INFINITY, ratio: MAX_GROWTH },
    (best) => {
      if (best.ratio < MAX_GROWTH) return best;
      const next = {
        small: Math.min(
          best.small,
          time(() => parse(small)),
        ),
        large: Math.min(
          best.large,
          time(() => parse(large)),
        ),
      };
      return { ...next, ratio: next.large / next.small };
    },
  ).ratio;
};

/** `unit` repeated to a number of characters, between `before` and `after`. */
export const repeated =
  (unit: string, before = "", after = "") =>
  (size: number): string =>
    before + unit.repeat(Math.ceil(size / unit.length)) + after;
