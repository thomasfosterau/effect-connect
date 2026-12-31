/** A socket for tests that script the server at its far end. */
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Predicate from "effect/Predicate";
import * as Socket from "effect/socket/Socket";

interface Server {
  /** Called with what the client writes. */
  readonly hear: (text: string) => void;
  /** Called when the client upgrades to TLS. */
  readonly upgraded: (servername: string) => void;
}

/** A socket to the server `start` makes from `say`, which sends the client text. */
export const scriptedSocket = (
  start: (say: (text: string) => void) => Server,
): Effect.Effect<Socket.Socket> =>
  Effect.gen(function* () {
    const inbox = yield* Queue.unbounded<Uint8Array>();

    const server = start((text) => {
      Queue.offerUnsafe(inbox, new TextEncoder().encode(text));
    });
    const write = (chunk: Uint8Array | string | Socket.CloseEvent) =>
      Effect.sync(() => {
        if (Predicate.isString(chunk)) server.hear(chunk);
        else if (chunk instanceof Uint8Array) server.hear(new TextDecoder().decode(chunk));
      });
    return Socket.make({
      reader: Effect.succeed({
        pull: Effect.map(Queue.take(inbox), (chunk) => Array.of(chunk)),
        upgrade: (options) => Effect.sync(() => server.upgraded(options?.servername ?? "")),
      }),
      writer: Effect.succeed({
        write,
        writeAll: (chunks) => Effect.forEach(chunks, write, { concurrency: 1, discard: true }),
      }),
    });
  });
