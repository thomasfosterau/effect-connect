/**
 * `@thomasfosterau/effect-connect-alchemy-cloudflare` — deploy-time bindings
 * for `@thomasfosterau/effect-connect` on Cloudflare Workers deployed with
 * [Alchemy](https://alchemy.run)'s Cloudflare provider
 * (`@alchemy.run/cloudflare`). One builder per provider (Resend and Twilio)
 * produces the record of `env` bindings that provider's
 * `resolveTransport(env)` (or `layerConfig`) reads, under the same keys, with
 * secrets as `Redacted` values (Alchemy deploys those as secret bindings) and
 * unset optional values left out. Each also has a `…BindingsConfig` form
 * that reads the values on the deploy machine through `effect/Config`.
 *
 * Its types are the Cloudflare provider's: every record is a
 * `WorkerBindings` (each value a `Cloudflare.WorkerBindingResource`), and
 * `Deployed<B>` is `Cloudflare.InferEnv<B>`, the `env` a Worker bound with
 * it receives. `@alchemy.run/cloudflare` is a required peer for those types
 * alone: nothing imports it at runtime.
 *
 * It binds credentials only: it provisions nothing on the vendor's side
 * (domains, API keys).
 *
 * @module index
 * @since 0.1.0
 */

/**
 * The Cloudflare provider's view of a bindings record (`WorkerBindings`,
 * `Deployed`).
 *
 * @since 0.1.0
 */
export * as Bindings from "./Bindings.ts";
/**
 * The Resend bindings (`RESEND_API_KEY`).
 *
 * @since 0.1.0
 */
export * as Resend from "./Resend.ts";
/**
 * The Twilio bindings (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, optional
 * `TWILIO_FROM` and `TWILIO_MESSAGING_SERVICE_SID`).
 *
 * @since 0.4.0
 */
export * as Twilio from "./Twilio.ts";
/**
 * The Cloudflare Email Service binding (`EMAIL`, a `send_email` binding).
 *
 * @since 0.11.0
 */
export * as CloudflareEmail from "./CloudflareEmail.ts";
