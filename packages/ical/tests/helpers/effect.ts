/**
 * The test harness boundary: the only place the suites run an Effect.
 *
 * @module
 */

import * as Arbitrary from "effect/Arbitrary";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import type { Run } from "../fixtures/corpus.ts";

/** Runs an Effect to a Promise of its success value. */
export const runTest = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

/** Runs an Effect synchronously to a Result of its success value or typed error. */
export const runResult = <A, E>(effect: Effect.Effect<A, E>): Result.Result<A, E> =>
  Effect.runSync(Effect.result(effect));

/** Runs an Effect synchronously into `{ ok }` or `{ err: { tag, message } }`. */
export const runOutcome: Run = (effect) =>
  Result.match(runResult(effect), {
    onSuccess: (ok) => ({ ok }),
    onFailure: (error) => ({ err: { tag: error._tag, message: error.message } }),
  });

/** How many values each property is checked with. */
const propertyRuns = 500;

/** How many inputs each fuzz property gets: `FUZZ_RUNS`, or enough for a second's run. */
export const fuzzRuns = Effect.runSync(Config.Int("FUZZ_RUNS").pipe(Config.withDefault(1500)));

/** The tag of the typed error an Effect fails with; `None` when it succeeds. */
export const failureTag = <A, E extends { readonly _tag: string }>(
  effect: Effect.Effect<A, E>,
): Option.Option<string> => Option.map(Result.getFailure(runResult(effect)), ({ _tag }) => _tag);

/**
 * The counterexample to a property, if a check over arbitrary values finds
 * one. The seed is fixed, so a failure
 * replays.
 */
export const counterexample = <A>(
  values: Arbitrary.Arbitrary<A>,
  property: (value: A) => boolean,
): Option.Option<string> =>
  Option.fromUndefinedOr(
    Arbitrary.formatCheckFailure(
      Effect.runSync(Arbitrary.checkEffect(values, property, { runs: propertyRuns, seed: 1 })),
    ),
  );
