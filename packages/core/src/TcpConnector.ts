/**
 * The port SMTP and IMAP open TCP connections through. The core names it and
 * never implements it: `effect-connect-node` provides it over `node:net` and
 * `node:tls`, and a Worker over `cloudflare:sockets`. A test provides a
 * scripted {@link Socket.Socket} with {@link layerTest}.
 *
 * @since 0.14.0
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HashSet from "effect/HashSet";
import * as Layer from "effect/Layer";
import type * as Socket from "effect/socket/Socket";

/**
 * Where to connect. With `tls`, the connection is TLS from its first byte
 * (implicit TLS, as on port 465 or 993), verified against `host`; without it,
 * the connection is plain TCP, which a protocol may upgrade later with the
 * socket reader's `upgrade` (STARTTLS).
 *
 * @since 0.14.0
 */
export interface ConnectOptions {
  readonly host: string;
  readonly port: number;
  readonly tls: boolean;
}

/**
 * Opens TCP connections. `connect` builds the socket; acquiring its `reader`
 * dials, and the reader's scope owns the connection. A connector whose
 * runtime can't upgrade a plain connection fails `upgrade` with a
 * `SocketUpgradeError`.
 *
 * @since 0.14.0
 */
export class TcpConnector extends Context.Service<
  TcpConnector,
  {
    readonly connect: (options: ConnectOptions) => Effect.Effect<Socket.Socket>;
  }
>()("@thomasfosterau/effect-connect/TcpConnector") {}

/**
 * A connector that answers every `connect` with `socket(options)`, for tests
 * that script a server.
 *
 * @since 0.14.0
 */
export const layerTest = (
  connect: (options: ConnectOptions) => Effect.Effect<Socket.Socket>,
): Layer.Layer<TcpConnector> => Layer.succeed(TcpConnector, { connect });

const LOOPBACK_HOSTS = HashSet.make("localhost", "127.0.0.1", "::1", "[::1]");

/**
 * Whether `host` is a loopback host, where a protocol may send a credential
 * without TLS (a stub server in a test).
 *
 * @since 0.14.0
 */
export const isLoopback = (host: string): boolean => HashSet.has(LOOPBACK_HOSTS, host);
