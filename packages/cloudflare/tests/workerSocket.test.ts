// The socket's behaviour that tests/workerd's sends don't reach, over in-memory streams: interruption, timeouts, refusals and closing.

import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as Socket from "effect/socket/Socket";
import * as WorkerSocket from "../src/internal/workerSocket.ts";

/** A step of the fake server, which never fails. */
const ended = (step: () => Promise<void>) =>
  Effect.orDie(Effect.tryPromise({ try: step, catch: () => "the fake server failed" }));

/** A server end: what the client wrote, whether it closed, and `say` to answer it. */
const fakeServer = (opened: Promise<unknown> = Promise.resolve()) => {
  const input = new TransformStream<Uint8Array, Uint8Array>();
  const answers = input.writable.getWriter();
  const state = { written: "", closed: 0, upgrades: 0, options: "" };
  const socket: WorkerSocket.WorkerSocket = {
    readable: input.readable,
    writable: new WritableStream({
      write: (chunk) => {
        state.written += new TextDecoder().decode(chunk);
      },
    }),
    opened,
    closed: new Promise(() => undefined),
    close: () => {
      state.closed += 1;
      return answers.close();
    },
    startTls: () => {
      state.upgrades += 1;
      return fakeServer().socket;
    },
  };
  const connect: WorkerSocket.Connect = (address, options) => {
    state.options = `${address.hostname}:${address.port} ${options.secureTransport}`;
    return socket;
  };
  return {
    socket,
    state,
    connect,
    say: (text: string) => ended(() => answers.write(new TextEncoder().encode(text))),
    hangUp: ended(() => answers.close()),
  };
};

/** What `connect` does for a port Workers blocks: it throws at once. */
const refusesPort = (): never => {
  throw new TypeError("port 25 is not allowed");
};

const open = (server: { readonly connect: WorkerSocket.Connect }, tls = false) =>
  WorkerSocket.make(
    Effect.succeed(server.connect),
    { host: "mail.test", port: 587, tls },
    "5 seconds",
  );

const reasonOf = <A, R>(effect: Effect.Effect<A, Socket.SocketError, R>) =>
  Effect.map(Effect.flip(effect), (error) => error.reason._tag);

const textOf = (chunks: ReadonlyArray<Uint8Array | string>) =>
  chunks
    .map((chunk) => (chunk instanceof Uint8Array ? new TextDecoder().decode(chunk) : chunk))
    .join("");

describe("workerSocket", () => {
  it.effect("keeps the bytes an interrupted pull was waiting for", () =>
    Effect.gen(function* () {
      const server = fakeServer();
      const reader = yield* (yield* open(server)).reader;
      const waiting = yield* Effect.forkChild(reader.pull, { startImmediately: true });
      yield* Fiber.interrupt(waiting);
      yield* Effect.forkChild(server.say("* 1 EXISTS"));
      expect(textOf(yield* reader.pull)).toBe("* 1 EXISTS");
    }).pipe(Effect.scoped),
  );

  it.effect("fails a waiting pull when the reader's scope closes, and closes the socket", () =>
    Effect.gen(function* () {
      const server = fakeServer();
      const socket = yield* open(server);
      const pull =
        yield* Deferred.make<Fiber.Fiber<ReadonlyArray<Uint8Array | string>, Socket.SocketError>>();
      yield* Effect.gen(function* () {
        const reader = yield* socket.reader;
        yield* Deferred.succeed(
          pull,
          yield* Effect.forkDetach(reader.pull, { startImmediately: true }),
        );
      }).pipe(Effect.scoped);
      expect(yield* reasonOf(Fiber.join(yield* Deferred.await(pull)))).toBe("SocketCloseError");
      expect(server.state.closed).toBe(1);
    }),
  );

  it.effect("closes a socket that doesn't open in time", () =>
    Effect.gen(function* () {
      const server = fakeServer(new Promise(() => undefined));
      const socket = yield* open(server);
      const dialling = yield* Effect.forkChild(Effect.flip(Effect.scoped(socket.reader)), {
        startImmediately: true,
      });
      yield* TestClock.adjust("5 seconds");
      expect((yield* Fiber.join(dialling)).reason).toMatchObject({
        _tag: "SocketOpenError",
        kind: "Timeout",
      });
      expect(server.state.closed).toBe(1);
    }),
  );

  it.effect("writes text and batches in order, and stops when the server hangs up", () =>
    Effect.gen(function* () {
      const server = fakeServer();
      const socket = yield* open(server);
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      yield* writer.write("A");
      yield* writer.writeAll(["B", new TextEncoder().encode("C")]);
      expect(server.state.written).toBe("ABC");
      yield* server.hangUp;
      expect(yield* reasonOf(reader.pull)).toBe("SocketCloseError");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses an upgrade Workers can't verify as asked, leaving the socket as it was", () =>
    Effect.gen(function* () {
      const server = fakeServer();
      const reader = yield* (yield* open(server)).reader;
      const refusals = yield* Effect.forEach(
        [
          { servername: "other.test" },
          { servername: "mail.test", rejectUnauthorized: false },
          { ca: "pem" },
          { cert: "pem", key: Redacted.make("pem") },
        ],
        (options) => reasonOf(reader.upgrade(options)),
        { concurrency: 1 },
      );
      expect(refusals).toEqual(Array.from({ length: 4 }, () => "SocketUpgradeError"));
      expect(server.state.upgrades).toBe(0);
      yield* reader.upgrade({ servername: "mail.test" });
      expect(server.state.upgrades).toBe(1);
      expect(yield* reasonOf(reader.upgrade())).toBe("SocketUpgradeError");
    }).pipe(Effect.scoped),
  );

  it.effect("asks for TLS from the first byte with tls, and refuses to upgrade that", () =>
    Effect.gen(function* () {
      const server = fakeServer();
      const reader = yield* (yield* open(server, true)).reader;
      expect(server.state.options).toBe("mail.test:587 on");
      expect(yield* reasonOf(reader.upgrade())).toBe("SocketUpgradeError");
      expect(server.state.upgrades).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("sends nothing in plain once an upgrade has failed", () =>
    Effect.gen(function* () {
      const server = fakeServer();
      const failing: WorkerSocket.WorkerSocket = {
        ...server.socket,
        startTls: () => fakeServer(Promise.reject(new TypeError("bad certificate"))).socket,
      };
      const socket = yield* open({ connect: () => failing });
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      expect(yield* reasonOf(reader.upgrade())).toBe("SocketUpgradeError");
      expect(yield* reasonOf(writer.write("AUTH PLAIN secret"))).toBe("SocketCloseError");
      expect(server.state.written).toBe("");
    }).pipe(Effect.scoped),
  );

  it.effect("says whether a read or a write failed when the connection breaks", () =>
    Effect.gen(function* () {
      const server = fakeServer();
      const broken: WorkerSocket.WorkerSocket = {
        ...server.socket,
        readable: new ReadableStream({ pull: () => Promise.reject(new TypeError("reset")) }),
        writable: new WritableStream({ write: () => Promise.reject(new TypeError("reset")) }),
      };
      const socket = yield* open({ connect: () => broken });
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      expect(yield* reasonOf(reader.pull)).toBe("SocketReadError");
      expect(yield* reasonOf(writer.write("EHLO"))).toBe("SocketWriteError");
    }).pipe(Effect.scoped),
  );

  it.effect("fails to open when the runtime refuses the connection", () =>
    Effect.gen(function* () {
      const refused = fakeServer(Promise.reject(new TypeError("refused")));
      expect(yield* reasonOf(Effect.scoped((yield* open(refused)).reader))).toBe("SocketOpenError");
      expect(yield* reasonOf(Effect.scoped((yield* open({ connect: refusesPort })).reader))).toBe(
        "SocketOpenError",
      );
    }),
  );

  it.effect("closes on a close event", () =>
    Effect.gen(function* () {
      const server = fakeServer();
      const socket = yield* open(server);
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      yield* writer.write(new Socket.CloseEvent());
      expect(yield* reasonOf(reader.pull)).toBe("SocketCloseError");
    }).pipe(Effect.scoped),
  );
});
