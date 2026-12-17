/**
 * `@thomasfosterau/effect-connect-webpush` — the Web Push provider for
 * `@thomasfosterau/effect-connect`: the `PushService` over any push service,
 * with VAPID (RFC 8292) and payload encryption (RFC 8291) on `effect/crypto`
 * and no SDK.
 *
 * @module index
 * @since 0.11.0
 */

/**
 * RFC 8291 payload encryption: `encrypt`, `encryptWith` and the one-record bound.
 *
 * @since 0.11.0
 */
export * as Encryption from "./Encryption.ts";
/**
 * VAPID (RFC 8292): the application server's keys, the token each push carries, and key generation.
 *
 * @since 0.11.0
 */
export * as Vapid from "./Vapid.ts";
/**
 * The Web Push provider: the `PushService` layers, the no-op transport and the Worker env resolver (`layer`, `layerConfig`, `noop`, `resolveTransport`).
 *
 * @since 0.11.0
 */
export * as WebPush from "./WebPush.ts";
