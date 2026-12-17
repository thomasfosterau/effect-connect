/**
 * `@thomasfosterau/effect-connect-cloudflare-email`: the Cloudflare Email
 * Service provider for `@thomasfosterau/effect-connect`, over a Worker's
 * `send_email` binding, with a no-op layer for unbound stages and the
 * sending events from a Cloudflare Queue as delivery events.
 *
 * @module index
 * @since 0.11.0
 */

/**
 * The provider: the payload mapping, the limit checks, the error-code table,
 * the `EmailService` layer, the no-op transport and the Worker env resolver.
 *
 * @since 0.11.0
 */
export * as CloudflareEmail from "./CloudflareEmail.ts";
/**
 * Cloudflare Email Service's sending events from a Queue, as the core's delivery events.
 *
 * @since 0.11.0
 */
export * as Events from "./Events.ts";
