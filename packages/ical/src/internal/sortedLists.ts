/**
 * Lists that are in order, may be endless and are read one item at a time.
 * A list may end with a failure. Internal.
 *
 * @module
 */

import * as Array from "effect/Array";
import * as Iterable from "effect/Iterable";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";

export type SortedList<A> = Iterable<Result.Result<A, string>>;

/** What is left of a list: its next item, and the way to the ones after it. Read each once. */
interface Rest<A> {
  readonly head: Result.Result<A, string>;
  readonly tail: () => Option.Option<Rest<A>>;
}

const restOf = <A>(iterator: Iterator<Result.Result<A, string>>): Option.Option<Rest<A>> => {
  const next = iterator.next();
  return next.done === true
    ? Option.none()
    : Option.some({ head: next.value, tail: () => restOf(iterator) });
};

/** Where an item belongs. A failure is next: it is where its list ends. */
const placeOf = <A>(item: Result.Result<A, string>, by: (item: A) => number): number =>
  Result.match(item, { onSuccess: by, onFailure: () => globalThis.Number.NEGATIVE_INFINITY });

/**
 * Merge lists into one, in order. Of equal items, the one of the earlier list
 * is first. The result can be read once.
 */
export const merge = <A>(
  lists: ReadonlyArray<SortedList<A>>,
  by: (item: A) => number,
): SortedList<A> =>
  Iterable.unfold(
    Array.getSomes(Array.map(lists, (list) => restOf(list[Symbol.iterator]()))),
    (rests) =>
      Option.map(
        Array.reduce(
          rests,
          Option.none<{ rest: Rest<A>; index: number; place: number }>(),
          (least, rest, index) => {
            const place = placeOf(rest.head, by);
            return Option.exists(least, (other) => other.place <= place)
              ? least
              : Option.some({ rest, index, place });
          },
        ),
        ({ rest, index }) =>
          [
            rest.head,
            Option.match(rest.tail(), {
              onNone: () => Array.remove(rests, index),
              onSome: (next) => Array.map(rests, (other, at) => (at === index ? next : other)),
            }),
          ] as const,
      ),
  );

/** How {@link arrange} makes the items of a new list out of those of another. */
export interface Arrangement<A, B> {
  /** The place of an item in the list it comes from. */
  readonly from: (item: A) => number;
  /** Items before this place are passed over without a look at them. */
  readonly start: number;
  /** The new item, if there is one. */
  readonly make: (item: A) => Option.Option<B>;
  /** The place of a new item, on the same scale as `from`. */
  readonly to: (item: B) => number;
  /** How much earlier than the item it is made of a new item can be. */
  readonly slack: number;
}

/** So many items may be passed over before the list is given up. */
const patience = 100_000;

/**
 * Make a new list of the items of another, in the order of their new places.
 * Only the first of the items at one place counts. The result can be read once.
 */
export const arrange = <A, B>(
  list: SortedList<A>,
  { from, start, make, to, slack }: Arrangement<A, B>,
): SortedList<B> => {
  const inOrder = Order.mapInput(Number.Order, to);
  interface State {
    readonly rest: Option.Option<Rest<A>>;
    readonly waiting: ReadonlyArray<B>;
    readonly last: number;
    readonly passed: number;
  }
  const initial: Option.Option<State> = Option.some({
    rest: restOf(list[Symbol.iterator]()),
    waiting: [],
    last: globalThis.Number.NEGATIVE_INFINITY,
    passed: 0,
  });
  const none: ReadonlyArray<Result.Result<B, string>> = [];
  const steps = Iterable.unfold(
    initial,
    Option.flatMap((state) => {
      const { rest, waiting, last, passed } = state;
      const item = Option.flatMap(rest, ({ head }) => Result.getSuccess(head));
      // An item can go once nothing that is still to come can be before it.
      const horizon = Option.match(item, {
        onNone: () => globalThis.Number.POSITIVE_INFINITY,
        onSome: (next) => from(next) - slack,
      });
      const [ready, later] = Array.span(waiting, (each) => to(each) <= horizon);
      if (Array.isReadonlyArrayNonEmpty(ready)) {
        return Option.some([
          Array.map(ready, (each) => Result.succeed(each)),
          Option.some({ ...state, waiting: later }),
        ] as const);
      }
      return Option.map(rest, ({ head, tail }) => {
        if (Result.isFailure(head)) {
          return [[Result.fail(head.failure)], Option.none()] as const;
        }
        const place = from(head.success);
        if (place < start || place === last) {
          return passed >= patience
            ? ([
                [Result.fail("The rule has too many dates before the ones asked for")],
                Option.none(),
              ] as const)
            : ([none, Option.some({ ...state, rest: tail(), passed: passed + 1 })] as const);
        }
        const made = Option.match(make(head.success), {
          onNone: () => waiting,
          onSome: (each) => Array.sort(Array.append(waiting, each), inOrder),
        });
        return [
          none,
          Option.some({ rest: tail(), waiting: made, last: place, passed: 0 }),
        ] as const;
      });
    }),
  );
  return Iterable.flatten(steps);
};
