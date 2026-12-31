/**
 * The Resend credential and host, as a service with two constructors: a
 * literal (`layer`) and one read from `effect/Config` (`layerConfig`).
 *
 * @module ResendConfig
 * @since 0.1.0
 */

import * as Config from "effect/Config";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import { checkedBaseUrl } from "@thomasfosterau/effect-connect/Http";

/**
 * Resend's API host. A literal, so no input can steer where the key is sent;
 * `baseUrl` exists for a stub server in a test, never for request input or
 * the environment, and must pass `Http.isSafeBaseUrl`.
 *
 * @since 0.1.0
 */
export const DEFAULT_BASE_URL = "https://api.resend.com";

/**
 * What {@link ResendConfig.layer} takes.
 *
 * @since 0.1.0
 */
export interface ResendConfigInput {
  /** The API key. Wrap with `Redacted.make(...)` or read it via `Config.redacted(...)`. */
  readonly apiKey: Redacted.Redacted;
  /**
   * The API host, without a trailing slash. Defaults to {@link DEFAULT_BASE_URL}.
   * Since 0.10.0 it must be `https:` (or `http:` on a loopback host): the
   * layer dies on anything else.
   */
  readonly baseUrl?: string;
  /**
   * The maximum time for the request and its response body read. By default
   * there is no timeout. The provider never retries: use `Effect.retry` around
   * the send, or `HttpClient.retryTransient` on the provided client for
   * transient request failures.
   */
  readonly timeout?: Duration.Input;
}

/**
 * The Resend configuration as a service.
 *
 * @since 0.1.0
 */
export class ResendConfig extends Context.Service<
  ResendConfig,
  {
    readonly apiKey: Redacted.Redacted;
    readonly baseUrl: string;
    readonly timeout: Option.Option<Duration.Input>;
  }
>()("@thomasfosterau/effect-connect-resend/ResendConfig") {
  /**
   * A configuration from literal values.
   *
   * @since 0.1.0
   */
  static readonly layer = (config: ResendConfigInput): Layer.Layer<ResendConfig> =>
    Layer.effect(
      ResendConfig,
      Effect.map(checkedBaseUrl(config.baseUrl ?? DEFAULT_BASE_URL), (baseUrl) => ({
        apiKey: config.apiKey,
        baseUrl,
        timeout: Option.fromUndefinedOr(config.timeout),
      })),
    );

  /**
   * A configuration read through `effect/Config`: `RESEND_API_KEY`
   * (required, redacted), sent to {@link DEFAULT_BASE_URL}. Fails with a
   * `ConfigError` when `RESEND_API_KEY` is unset or empty. Since 0.10.0 the
   * host is never read from the environment (`RESEND_BASE_URL` is ignored),
   * so no variable can send the key elsewhere.
   *
   * @since 0.1.0
   */
  static readonly layerConfig = Layer.effect(
    ResendConfig,
    Effect.gen(function* () {
      const apiKey = yield* Config.Redacted("RESEND_API_KEY");

      return { apiKey, baseUrl: DEFAULT_BASE_URL, timeout: Option.none() };
    }),
  );
}
