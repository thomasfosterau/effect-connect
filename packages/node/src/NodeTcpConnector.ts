/**
 * The core's `TcpConnector` on Node's `node:net` and `node:tls` (which Bun and
 * Deno also provide), through `@effect/platform-node-shared`'s sockets.
 *
 * @since 0.14.0
 */
import * as NodeSocket from "@effect/platform-node-shared/NodeSocket";
import { TcpConnector } from "@thomasfosterau/effect-connect/TcpConnector";
import type * as Duration from "effect/Duration";
import * as Layer from "effect/Layer";
import * as Net from "node:net";

/**
 * @since 0.14.0
 */
export interface Options {
  /** How long to wait for the connection (and its TLS handshake). Default 30 seconds. */
  readonly openTimeout?: Duration.Input;
}

/**
 * A `TcpConnector` that dials with `net.connect`, or `tls.connect` for implicit
 * TLS, verifying the server's certificate against the system's trust store and
 * the host name (or IP address). A plain connection upgrades in place
 * (STARTTLS) with the reader's `upgrade`, which needs a host name.
 *
 * @example
 * ```ts
 * import * as Layer from "effect/Layer";
 * import * as Smtp from "@thomasfosterau/effect-connect/Smtp";
 * import { NodeTcpConnector } from "@thomasfosterau/effect-connect-node";
 *
 * // An EmailService that submits through Fastmail over STARTTLS.
 * export const EmailLive = Smtp.layerEmailService({ host: "smtp.fastmail.com" }).pipe(
 *   Layer.provide(NodeTcpConnector.layer()),
 * );
 * ```
 *
 * @since 0.14.0
 */
export const layer = (options: Options = {}): Layer.Layer<TcpConnector> =>
  Layer.succeed(TcpConnector, {
    connect: ({ host, port, tls }) => {
      const openTimeout = options.openTimeout ?? "30 seconds";
      return tls
        ? NodeSocket.makeTls({
            host,
            port,
            // SNI takes names only; an IP address is still checked against the certificate.
            ...(Net.isIP(host) === 0 && { servername: host }),
            openTimeout,
          })
        : NodeSocket.makeNet({ host, port, openTimeout });
    },
  });
