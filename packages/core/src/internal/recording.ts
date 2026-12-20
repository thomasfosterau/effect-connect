/**
 * The recording double every channel's `layerRecording` shares. Internal:
 * not re-exported from the package index, and excluded from docgen.
 */

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

interface Recording<M> {
  readonly sent: Effect.Effect<ReadonlyArray<M>>;
}

interface RecordingSender<M> {
  readonly send: (message: M) => Effect.Effect<{ readonly id: Option.Option<string> }>;
  readonly sendBatch: (
    messages: ReadonlyArray<M>,
  ) => Effect.Effect<ReadonlyArray<{ readonly id: Option.Option<string> }>>;
}

/** A `send` / `sendBatch` pair backed by a caller-owned array. */
export const recordingSender = <M>(sent: Array<M>) => {
  const record = (message: M) => {
    sent.push(message);
    return { id: Option.some(`recorded-${sent.length}`) };
  };
  return {
    send: (message: M) => Effect.sync(() => record(message)),
    sendBatch: (messages: ReadonlyArray<M>) => Effect.sync(() => messages.map(record)),
  };
};

const refRecordingSender = <M>(sent: Ref.Ref<Array<M>>): RecordingSender<M> => {
  const record = (message: M) =>
    Ref.updateAndGet(sent, (messages) => [...messages, message]).pipe(
      Effect.map((messages) => ({ id: Option.some(`recorded-${messages.length}`) })),
    );
  return {
    send: record,
    sendBatch: (messages: ReadonlyArray<M>) => Effect.forEach(messages, record, { concurrency: 1 }),
  };
};

/** Build a fresh Ref-backed sender and recording accessor for one layer build. */
export const recordingLayer = <M, S, R>(
  recording: Context.Key<R, Recording<M>>,
  serviceLayer: (sender: RecordingSender<M>) => Layer.Layer<S>,
): Layer.Layer<S | R> =>
  Layer.unwrap(
    Effect.map(Ref.make<Array<M>>([]), (ref) =>
      Layer.merge(
        serviceLayer(refRecordingSender(ref)),
        Layer.succeed(recording, { sent: Ref.get(ref) }),
      ),
    ),
  );
