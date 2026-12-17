/**
 * The Worker binding `@thomasfosterau/effect-connect-cloudflare-email` reads
 * (`CloudflareEmailEnv`): the `send_email` binding, under `EMAIL`.
 *
 * @module CloudflareEmail
 * @since 0.11.0
 */

import type * as Cloudflare from "@alchemy.run/cloudflare";

/**
 * What {@link cloudflareEmailBindings} takes: the `send_email` binding
 * descriptor, from `Cloudflare.Email.SendEmail(id, { allowedSenderAddresses })`
 * (which restricts the senders and recipients the Worker may use).
 *
 * @since 0.11.0
 */
export interface CloudflareEmailBindingsInput {
  readonly binding: Cloudflare.Email.SendEmail;
}

/**
 * The Cloudflare Email Service binding for a Worker's `env`: `EMAIL`, which
 * the Worker receives as its `send_email` binding.
 *
 * @since 0.11.0
 */
export interface CloudflareEmailBindings {
  readonly EMAIL: Cloudflare.Email.SendEmail;
}

/**
 * The Cloudflare Email Service binding, to spread into a Worker's `env`.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import { CloudflareEmail } from "@thomasfosterau/effect-connect-alchemy-cloudflare";
 *
 * const binding = Effect.runSync(
 *   Cloudflare.Email.SendEmail("Email", { allowedSenderAddresses: ["noreply@example.com"] }),
 * );
 * const env = CloudflareEmail.cloudflareEmailBindings({ binding });
 * assert.strictEqual(env.EMAIL, binding);
 * ```
 *
 * @since 0.11.0
 */
export const cloudflareEmailBindings = (
  input: CloudflareEmailBindingsInput,
): CloudflareEmailBindings => ({ EMAIL: input.binding });
