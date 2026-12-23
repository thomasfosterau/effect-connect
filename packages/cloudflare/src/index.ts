/**
 * `@thomasfosterau/effect-connect-cloudflare`: Cloudflare Workers transports
 * for `@thomasfosterau/effect-connect`.
 *
 * @module index
 * @since 0.15.0
 */

/**
 * The core's `TcpConnector` over `cloudflare:sockets`, for SMTP and IMAP.
 *
 * @since 0.15.0
 */
export * as CloudflareTcpConnector from "./CloudflareTcpConnector.ts";
