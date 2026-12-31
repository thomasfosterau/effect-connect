/**
 * The recording double every channel's `layerRecording` shares. Internal:
 * not re-exported from the package index, and excluded from docgen.
 */

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

const result = (count: number) => ({ id: Option.some(`recorded-${count}`) });

/**
 * A `send` / `sendBatch` pair that succeeds and appends every message to
 * `sent`, answering `recorded-<n>` ids numbered from 1 in send order.
 */
export const recordingSender = <M>(sent: Array<M>) => {
  const record = (message: M) => {
    sent.push(message);
    return result(sent.length);
  };
  return {
    send: (message: M) => Effect.sync(() => record(message)),
    sendBatch: (messages: ReadonlyArray<M>) => Effect.sync(() => messages.map(record)),
  };
};

const refRecordingSender = <M>(sent: Ref.Ref<ReadonlyArray<M>>) => {
  const append = <A>(messages: ReadonlyArray<M>, results: (start: number) => A) =>
    Ref.modify(sent, (current) => [results(current.length), [...current, ...messages]]);
  return {
    send: (message: M) => append([message], (start) => result(start + 1)),
    sendBatch: (messages: ReadonlyArray<M>) =>
      append(messages, (start) => messages.map((_, index) => result(start + index + 1))),
  };
};

export const recordingContext = <M, I, R>(
  service: Context.Key<I, unknown>,
  recording: Context.Key<R, { readonly sent: Effect.Effect<ReadonlyArray<M>> }>,
) =>
  Effect.map(Ref.make<ReadonlyArray<M>>([]), (sent) =>
    Context.make(service, refRecordingSender(sent)).pipe(
      Context.add(recording, { sent: Ref.get(sent) }),
    ),
  );
