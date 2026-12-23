/**
 * `@thomasfosterau/effect-connect-node`: Node.js transports for
 * `@thomasfosterau/effect-connect`.
 *
 * @module index
 * @since 0.14.0
 */

/**
 * The core's `TcpConnector` over `node:net` and `node:tls`, for SMTP and IMAP.
 *
 * @since 0.14.0
 */
export * as NodeTcpConnector from "./NodeTcpConnector.ts";
