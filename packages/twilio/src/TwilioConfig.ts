/**
 * The Twilio account, credential, default sender and host, as a service with
 * two constructors: a literal (`layer`) and one read from `effect/Config`
 * (`layerConfig`).
 *
 * @module TwilioConfig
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
import { boundString } from "@thomasfosterau/effect-connect/Transport";

/**
 * Twilio's API host. A literal, so no input can steer where the credential is
 * sent; `baseUrl` exists for a stub server in a test, never for request input
 * or the environment, and must pass `Http.isSafeBaseUrl`.
 *
 * @since 0.1.0
 */
export const DEFAULT_BASE_URL = "https://api.twilio.com";

/**
 * What {@link TwilioConfig.layer} takes.
 *
 * @since 0.1.0
 */
export interface TwilioConfigInput {
  /** The account SID (`AC…`): the Basic-auth username and part of the request path. */
  readonly accountSid: string;
  /** The auth token. Wrap with `Redacted.make(...)` or read it via `Config.Redacted(...)`. */
  readonly authToken: Redacted.Redacted;
  /** The sender used when a message names none: an E.164 number, a short code or an alphanumeric sender ID. */
  readonly from?: string;
  /** A Messaging Service SID (`MG…`), used when neither the message nor `from` names a sender. */
  readonly messagingServiceSid?: string;
  /**
   * The URL Twilio posts each message's status changes to (`StatusCallback`,
   * since 0.11.0): an https endpoint serving `Webhook.handler`. Unset, Twilio
   * reports no delivery outcome.
   */
  readonly statusCallback?: string;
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
 * The Twilio configuration as a service.
 *
 * @since 0.1.0
 */
export class TwilioConfig extends Context.Service<
  TwilioConfig,
  {
    readonly accountSid: string;
    readonly authToken: Redacted.Redacted;
    readonly from: Option.Option<string>;
    readonly messagingServiceSid: Option.Option<string>;
    readonly statusCallback: Option.Option<string>;
    readonly baseUrl: string;
    readonly timeout: Option.Option<Duration.Input>;
  }
>()("@thomasfosterau/effect-connect-twilio/TwilioConfig") {
  /**
   * A configuration from literal values.
   *
   * @since 0.1.0
   */
  static readonly layer = (config: TwilioConfigInput): Layer.Layer<TwilioConfig> =>
    Layer.effect(
      TwilioConfig,
      Effect.map(checkedBaseUrl(config.baseUrl ?? DEFAULT_BASE_URL), (baseUrl) => ({
        accountSid: config.accountSid,
        authToken: config.authToken,
        from: boundString(config.from),
        messagingServiceSid: boundString(config.messagingServiceSid),
        statusCallback: boundString(config.statusCallback),
        baseUrl,
        timeout: Option.fromUndefinedOr(config.timeout),
      })),
    );

  /**
   * A configuration read through `effect/Config`: `TWILIO_ACCOUNT_SID` and
   * `TWILIO_AUTH_TOKEN` (required, the token redacted), `TWILIO_FROM`,
   * `TWILIO_MESSAGING_SERVICE_SID` and `TWILIO_STATUS_CALLBACK` (optional), sent to
   * {@link DEFAULT_BASE_URL}. Fails with a `ConfigError` when a required value
   * is unset or empty; an empty optional value counts as unset. Since 0.10.0
   * the host is never read from the environment (`TWILIO_BASE_URL` is
   * ignored), so no variable can send the credentials elsewhere.
   *
   * @since 0.1.0
   */
  static readonly layerConfig = Layer.effect(
    TwilioConfig,
    Effect.gen(function* () {
      const accountSid = yield* Config.String("TWILIO_ACCOUNT_SID");
      const authToken = yield* Config.Redacted("TWILIO_AUTH_TOKEN");
      const from = yield* Config.option(Config.String("TWILIO_FROM"));
      const messagingServiceSid = yield* Config.option(
        Config.String("TWILIO_MESSAGING_SERVICE_SID"),
      );
      const statusCallback = yield* Config.option(Config.String("TWILIO_STATUS_CALLBACK"));

      return {
        accountSid,
        authToken,
        from: Option.flatMap(from, boundString),
        messagingServiceSid: Option.flatMap(messagingServiceSid, boundString),
        statusCallback: Option.flatMap(statusCallback, boundString),
        baseUrl: DEFAULT_BASE_URL,
        timeout: Option.none(),
      };
    }),
  );
}
