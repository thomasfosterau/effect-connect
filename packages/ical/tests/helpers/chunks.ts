import * as Array from "effect/Array";

/** The text in chunks of `size` characters. */
export const chunks = (text: string, size: number): ReadonlyArray<string> =>
  Array.map(
    Array.makeBy(Math.ceil(text.length / size), (index) => index * size),
    (start) => text.slice(start, start + size),
  );
