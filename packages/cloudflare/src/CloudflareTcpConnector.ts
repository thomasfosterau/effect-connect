/**
 * The core's `TcpConnector` on Cloudflare Workers, over the runtime's
 * `cloudflare:sockets`.
 *
 * @since 0.15.0
 */
/// <reference path="./internal/cloudflareSockets.d.ts" />
import { TcpConnector } from "@thomasfosterau/effect-connect/TcpConnector";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";
import * as WorkerSocket from "./internal/workerSocket.ts";

/**
 * @since 0.15.0
 */
export interface Options {
  /** How long to wait for the connection (and its TLS handshake). Default 30 seconds. */
  readonly openTimeout?: Duration.Input;
}

// Imported when a socket is dialled, so a module that only builds the layer still loads outside Workers.
const connect = Effect.tryPromise({
  try: () => import("cloudflare:sockets"),
  catch: (cause) =>
    new Socket.SocketError({ reason: new Socket.SocketOpenError({ kind: "Unknown", cause }) }),
}).pipe(Effect.map((sockets) => sockets.connect));

/**
 * A `TcpConnector` that dials with `connect` from `cloudflare:sockets`. The
 * runtime verifies the server's certificate against public certificate
 * authorities and the host connected to, for implicit TLS and for a plain
 * connection upgraded with the reader's `upgrade` (STARTTLS); no option
 * changes that, so an upgrade that asks for another server name or its own
 * certificates fails. Workers can't connect to port 25: submit mail on 465 or
 * 587. Connect inside a handler, since a socket belongs to one request.
 *
 * @example
 * ```ts
 * import * as Layer from "effect/Layer";
 * import * as Smtp from "@thomasfosterau/effect-connect/Smtp";
 * import { CloudflareTcpConnector } from "@thomasfosterau/effect-connect-cloudflare";
 *
 * // An EmailService that submits through Fastmail over STARTTLS.
 * export const EmailLive = Smtp.layerEmailService({ host: "smtp.fastmail.com" }).pipe(
 *   Layer.provide(CloudflareTcpConnector.layer()),
 * );
 * ```
 *
 * @since 0.15.0
 */
export const layer = (options: Options = {}): Layer.Layer<TcpConnector> =>
  Layer.succeed(TcpConnector, {
    connect: (address) => WorkerSocket.make(connect, address, options.openTimeout ?? "30 seconds"),
  });
