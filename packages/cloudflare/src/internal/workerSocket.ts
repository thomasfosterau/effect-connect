// A Workers TCP socket as an Effect `Socket`, over whatever `connect` it is given.

import * as Array from "effect/Array";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Socket from "effect/socket/Socket";
import type { ConnectOptions } from "@thomasfosterau/effect-connect/TcpConnector";

/** What `connect` of `cloudflare:sockets` returns. */
export interface WorkerSocket {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  readonly opened: Promise<unknown>;
  readonly closed: Promise<unknown>;
  readonly close: () => Promise<void>;
  readonly startTls: () => WorkerSocket;
}

/** `connect` of `cloudflare:sockets`. */
export type Connect = (
  address: { readonly hostname: string; readonly port: number },
  options: { readonly secureTransport: "on" | "starttls"; readonly allowHalfOpen: boolean },
) => WorkerSocket;

/** How long the last writes get to leave once the writer is released. */
const FLUSH_TIMEOUT = "1 second";

const encoder = new TextEncoder();

const closeError = (code: number) =>
  new Socket.SocketError({ reason: new Socket.SocketCloseError({ code }) });

const openFailure = (cause: unknown) =>
  new Socket.SocketError({ reason: new Socket.SocketOpenError({ kind: "Unknown", cause }) });

const upgradeError = (cause: unknown) =>
  new Socket.SocketError({ reason: new Socket.SocketUpgradeError({ cause }) });

/** An open socket and the locks held on its streams. */
interface Connection {
  readonly socket: WorkerSocket;
  readonly input: ReadableStreamDefaultReader<Uint8Array>;
  readonly output: WritableStreamDefaultWriter<Uint8Array>;
  /** The read in flight, kept when a pull is interrupted so the next one gets its bytes. */
  readonly reading: Ref.Ref<Option.Option<Promise<ReadableStreamReadResult<Uint8Array>>>>;
}

/** Closes a socket, whatever state it is in. */
const closeSocket = (socket: WorkerSocket) =>
  Effect.ignore(Effect.tryPromise({ try: () => socket.close(), catch: () => closeError(1006) }));

/** Waits for `dial`'s socket to open (TLS handshake included), closing it when that fails or takes too long. */
const open = (
  dial: Effect.Effect<WorkerSocket, Socket.SocketError>,
  openTimeout: Duration.Input,
  onError: (cause: unknown) => Socket.SocketError,
): Effect.Effect<Connection, Socket.SocketError> =>
  Effect.flatMap(dial, (socket) =>
    Effect.suspend(() => {
      // A failed connection rejects `closed` as well as what is waiting on it.
      socket.closed.catch(() => undefined);
      return Effect.tryPromise({ try: () => socket.opened, catch: onError });
    }).pipe(
      Effect.timeoutOrElse({
        duration: openTimeout,
        orElse: () =>
          Effect.fail(
            new Socket.SocketError({
              reason: new Socket.SocketOpenError({
                kind: "Timeout",
                cause: "Connection timed out",
              }),
            }),
          ),
      }),
      Effect.onError(() => closeSocket(socket)),
      Effect.andThen(Ref.make(Option.none<Promise<ReadableStreamReadResult<Uint8Array>>>())),
      Effect.map((reading) => ({
        socket,
        input: socket.readable.getReader(),
        output: socket.writable.getWriter(),
        reading,
      })),
    ),
  );

const pullFrom = ({
  input,
  reading,
}: Connection): Effect.Effect<Array.NonEmptyReadonlyArray<Uint8Array>, Socket.SocketError> =>
  Effect.flatMap(Ref.get(reading), (pending) => {
    const read = Option.getOrElse(pending, () => input.read());
    return Ref.set(reading, Option.some(read)).pipe(
      Effect.andThen(
        Effect.tryPromise({
          try: () => read,
          catch: (cause) =>
            new Socket.SocketError({ reason: new Socket.SocketReadError({ cause }) }),
        }),
      ),
      Effect.tap(Ref.set(reading, Option.none())),
      Effect.flatMap((result) =>
        result.done ? Effect.fail(closeError(1000)) : Effect.succeed(Array.of(result.value)),
      ),
    );
  });

const writeTo = ({ output }: Connection, chunk: Uint8Array | string) =>
  Effect.tryPromise({
    try: () => output.write(Predicate.isString(chunk) ? encoder.encode(chunk) : chunk),
    catch: (cause) => new Socket.SocketError({ reason: new Socket.SocketWriteError({ cause }) }),
  });

/** Why Workers can't make this upgrade as asked: it verifies the certificate against the host it dialled and public CAs, and nothing changes that. */
const unsupportedUpgrade = (
  host: string,
  { servername, ...rest }: Socket.TlsUpgradeOptions,
): Option.Option<string> => {
  if (servername !== undefined && servername !== host)
    return Option.some("Workers verifies the certificate against the host it connected to only");
  const others = [
    rest.key,
    rest.cert,
    rest.ca,
    rest.passphrase,
    rest.alpnProtocols,
    rest.requestCert,
    rest.rejectUnauthorized,
  ];
  return Array.some(others, Predicate.isNotUndefined)
    ? Option.some("Workers takes no TLS option but the server name")
    : Option.none();
};

/** A socket that dials with `connect` when its reader is acquired. */
export const make = (
  connect: Effect.Effect<Connect, Socket.SocketError>,
  { host, port, tls }: ConnectOptions,
  openTimeout: Duration.Input,
): Effect.Effect<Socket.Socket> =>
  Effect.gen(function* () {
    const connected = yield* Latch.make(false);
    const current = yield* Ref.make(Option.none<Connection>());

    const dial = Effect.flatMap(connect, (dialWith) =>
      Effect.try({
        try: () =>
          dialWith(
            { hostname: host, port },
            // `starttls` is plain TCP until it is upgraded.
            { secureTransport: tls ? "on" : "starttls", allowHalfOpen: false },
          ),
        catch: openFailure,
      }),
    );

    /** Runs `transform` on the open connection, which an upgrade replaces. */
    const withConnection = <A>(
      transform: (connection: Connection) => Effect.Effect<A, Socket.SocketError>,
    ): Effect.Effect<A, Socket.SocketError> =>
      Effect.flatMap(
        Ref.get(current),
        Option.match({ onNone: () => Effect.fail(closeError(1006)), onSome: transform }),
      );

    const upgradable = yield* Ref.make(!tls);

    const startTls = ({ socket, input, output }: Connection) =>
      // From here the plain socket is unusable: only the TLS one may follow.
      Effect.andThen(
        Ref.set(current, Option.none()),
        open(
          Effect.try({
            try: () => {
              input.releaseLock();
              output.releaseLock();
              return socket.startTls();
            },
            catch: upgradeError,
          }),
          openTimeout,
          upgradeError,
        ),
      ).pipe(
        Effect.onError(() => closeSocket(socket)),
        Effect.flatMap((secured) => Ref.set(current, Option.some(secured))),
      );

    const upgrade: Socket.Reader["upgrade"] = (options = {}) =>
      Option.match(unsupportedUpgrade(host, options), {
        onSome: (reason) => Effect.fail(upgradeError(reason)),
        onNone: () =>
          Effect.flatMap(Ref.getAndSet(upgradable, false), (available) =>
            available
              ? withConnection(startTls)
              : Effect.fail(upgradeError("The socket is already TLS")),
          ),
      });

    const reader: Socket.Socket["reader"] = Effect.acquireRelease(
      Effect.gen(function* () {
        const connection = yield* open(dial, openTimeout, openFailure);
        yield* Ref.set(upgradable, !tls);
        yield* Ref.set(current, Option.some(connection));
        yield* Latch.open(connected);
      }),
      () =>
        Effect.gen(function* () {
          yield* Latch.close(connected);
          const last = yield* Ref.getAndSet(current, Option.none());
          if (Option.isSome(last)) yield* closeSocket(last.value.socket);
        }),
    ).pipe(Effect.as({ pull: withConnection(pullFrom), upgrade }));

    const write: Socket.Writer["write"] = (chunk) =>
      Latch.whenOpen(
        connected,
        withConnection((connection) =>
          Socket.isCloseEvent(chunk) ? closeSocket(connection.socket) : writeTo(connection, chunk),
        ),
      );

    const writer: Socket.Socket["writer"] = Effect.acquireRelease(
      Effect.succeed({
        write,
        writeAll: (chunks) => Effect.forEach(chunks, write, { concurrency: 1, discard: true }),
      } satisfies Socket.Writer),
      () =>
        Effect.flatMap(
          Ref.get(current),
          Option.match({
            onNone: () => Effect.void,
            onSome: ({ output }) =>
              Effect.tryPromise({ try: () => output.close(), catch: () => closeError(1006) }).pipe(
                Effect.ignore,
                Effect.timeoutOption(FLUSH_TIMEOUT),
              ),
          }),
        ),
    );

    return Socket.make({ reader, writer });
  });
