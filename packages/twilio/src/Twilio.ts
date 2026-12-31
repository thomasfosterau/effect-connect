/**
 * The core `SmsMessage` mapped onto Twilio's Messages API
 * (`POST /2010-04-01/Accounts/:sid/Messages.json`, form-encoded), sent over
 * Effect's `HttpClient` with no SDK: a fixed host, Basic auth, redirects
 * refused (the core's `refuseRedirects`), a truncated error body that never
 * holds the token, and no retry. Also the provider's layers (from literal
 * configuration or `effect/Config`), the no-op transport and the Worker env
 * resolver that picks between them.
 *
 * @module Twilio
 * @since 0.1.0
 */

import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  Refused,
  type SendFailureReason,
  SmsSendError,
  TransportFailure,
  UnexpectedResponse,
} from "@thomasfosterau/effect-connect/Errors";
import {
  describeHttpError,
  isSuccessStatus,
  refuseRedirects,
  requestFailureReason,
  rejectedReason,
  rejectionMessage,
  withTimeout,
} from "@thomasfosterau/effect-connect/Http";
import { type SmsMessage, type SmsSendResult } from "@thomasfosterau/effect-connect/Sms";
import { SmsService } from "@thomasfosterau/effect-connect/SmsService";
import {
  boundSecret,
  boundString,
  droppingSender,
  recordSend,
  selectTransport,
  type EnvBinding,
  type EnvSecretBinding,
  type SendOutcome,
} from "@thomasfosterau/effect-connect/Transport";
import { TwilioConfig, type TwilioConfigInput } from "./TwilioConfig.ts";

/**
 * The form fields Twilio's create-message endpoint takes: `To`, `Body`, and
 * exactly one of `From` / `MessagingServiceSid`.
 *
 * @since 0.1.0
 */
export type TwilioSendPayload =
  | { readonly To: string; readonly Body: string; readonly From: string }
  | { readonly To: string; readonly Body: string; readonly MessagingServiceSid: string };

/**
 * The sender a send goes out from, in order of preference: the message's
 * `from`, the configured `from`, then the configured Messaging Service.
 */
interface Senders {
  readonly from: Option.Option<string>;
  readonly messagingServiceSid: Option.Option<string>;
}

/**
 * Map a core message onto Twilio's form fields, or `none` when neither the
 * message nor the configuration names a sender.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Option from "effect/Option";
 * import { Sms } from "@thomasfosterau/effect-connect";
 * import { Twilio } from "@thomasfosterau/effect-connect-twilio";
 *
 * const payload = Twilio.toTwilioPayload(
 *   new Sms.SmsMessage({ to: Sms.PhoneNumber.make("+61412345678"), body: "Your code is 123456" }),
 *   { from: Option.some("Example"), messagingServiceSid: Option.none() },
 * );
 *
 * assert.deepStrictEqual(
 *   payload,
 *   Option.some({ To: "+61412345678", Body: "Your code is 123456", From: "Example" }),
 * );
 * ```
 *
 * @since 0.1.0
 */
export const toTwilioPayload = (
  message: SmsMessage,
  senders: Senders,
): Option.Option<TwilioSendPayload> =>
  Option.fromNullishOr(message.from).pipe(
    Option.orElse(() => senders.from),
    Option.map((from): TwilioSendPayload => ({ To: message.to, Body: message.body, From: from })),
    Option.orElse(() =>
      Option.map(senders.messagingServiceSid, (sid): TwilioSendPayload => ({
        To: message.to,
        Body: message.body,
        MessagingServiceSid: sid,
      })),
    ),
  );

const SendResponse = Schema.Struct({ sid: Schema.String });

const PROVIDER = "twilio";

/** What every request span carries: the provider, never a recipient or body. */
const SPAN = { attributes: { "effect_connect.provider": PROVIDER } };

const failure = (message: string, reason: SendFailureReason): SmsSendError =>
  new SmsSendError({ provider: PROVIDER, message, reason });

const failureCausedBy = (
  message: string,
  reason: SendFailureReason,
  cause: unknown,
): SmsSendError => new SmsSendError({ provider: PROVIDER, message, reason, cause });

const record = (outcome: SendOutcome): Effect.Effect<void> =>
  recordSend({ channel: "sms", provider: PROVIDER, outcome });

/**
 * The core `SmsService` over Twilio's Messages API and the `HttpClient` in
 * context. Twilio has no batch endpoint, so `sendBatch` sends each message
 * concurrently (at most 10 at once) and fails on the first failure. With a
 * configured `statusCallback`, each send asks Twilio to post its status
 * changes there (since 0.11.0).
 *
 * @since 0.1.0
 */
export const layerSmsService: Layer.Layer<SmsService, never, TwilioConfig | HttpClient.HttpClient> =
  Layer.effect(
    SmsService,
    Effect.gen(function* () {
      const config = yield* TwilioConfig;
      const http = yield* HttpClient.HttpClient;
      const url = `${config.baseUrl}/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`;
      // An error body that echoes the token or the Basic credential has it
      // removed before the message can reach a log line.
      const secrets = [
        Base64.encode(`${config.accountSid}:${Redacted.value(config.authToken)}`),
        Redacted.value(config.authToken),
      ];

      const rejection = (response: HttpClientResponse.HttpClientResponse) =>
        rejectionMessage(response, "Twilio rejected the send", secrets);

      const send = Effect.fn(
        "Twilio.send",
        SPAN,
      )(function* (message: SmsMessage) {
        const payload = yield* Effect.fromOption(toTwilioPayload(message, config)).pipe(
          Effect.tapError(() => record("rejected")),
          Effect.mapError(() =>
            failure(
              "Twilio needs a sender: set `from` on the message, or `from` or `messagingServiceSid` on the configuration",
              new Refused(),
            ),
          ),
        );
        const request = HttpClientRequest.post(url, { acceptJson: true }).pipe(
          HttpClientRequest.basicAuth(config.accountSid, config.authToken),
          HttpClientRequest.bodyUrlParams(
            Option.match(config.statusCallback, {
              onNone: () => payload,
              onSome: (StatusCallback) => ({ ...payload, StatusCallback }),
            }),
          ),
        );
        const exchange = Effect.fn("Twilio.send.exchange")(function* () {
          const response = yield* http.execute(request).pipe(
            refuseRedirects,
            Effect.tapError(() => record("unreachable")),
            Effect.mapError((error) =>
              failureCausedBy(
                `Twilio was unreachable: ${describeHttpError(error)}`,
                requestFailureReason(error),
                error,
              ),
            ),
          );
          yield* Effect.annotateCurrentSpan("http.response.status_code", response.status);
          if (!isSuccessStatus(response.status)) {
            const messageText = yield* rejection(response);
            const reason = yield* rejectedReason(response);
            yield* record("rejected");
            return yield* failure(messageText, reason);
          }
          const { sid } = yield* HttpClientResponse.schemaBodyJson(SendResponse)(response).pipe(
            Effect.mapError((cause) =>
              failureCausedBy(
                `Twilio answered ${response.status} with an unexpected body`,
                new UnexpectedResponse({ status: response.status }),
                cause,
              ),
            ),
            Effect.tapError(() => record("accepted")),
            Effect.tap(() => record("accepted")),
          );

          const result: SmsSendResult = { id: Option.some(sid) };
          return result;
        });
        return yield* exchange().pipe(
          withTimeout(config.timeout),
          Effect.catchTag("TimeoutError", (cause) =>
            Effect.andThen(
              record("unreachable"),
              Effect.fail(
                failureCausedBy(
                  `Twilio was unreachable: ${cause.message}`,
                  new TransportFailure(),
                  cause,
                ),
              ),
            ),
          ),
        );
      });

      const sendBatch = (messages: ReadonlyArray<SmsMessage>) =>
        Effect.forEach(messages, send, { concurrency: 10 });

      return { send, sendBatch };
    }),
  );

/**
 * The sender used when no credentials are configured: every send
 * **succeeds** without sending, and logs one line naming neither the
 * recipient nor the body (which is often a one-time code).
 *
 * That is only safe while the message is advisory; if a send gates an
 * account, fail loudly at boot instead.
 *
 * @since 0.1.0
 */
export const noop: Layer.Layer<SmsService> = Layer.succeed(
  SmsService,
  droppingSender<SmsMessage>(
    () => "[effect-connect-twilio] no Twilio credentials configured; dropping an SMS",
    { channel: "sms", provider: PROVIDER },
  ),
);

/**
 * The Twilio provider from literal configuration, over the `HttpClient` in
 * context (provide `FetchHttpClient.layer` on Workers, browsers and Node).
 *
 * @since 0.1.0
 */
export const layer = (
  config: TwilioConfigInput,
): Layer.Layer<SmsService, never, HttpClient.HttpClient> =>
  layerSmsService.pipe(Layer.provide(TwilioConfig.layer(config)));

/**
 * The Twilio provider configured through `effect/Config`
 * (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, optional `TWILIO_FROM`,
 * `TWILIO_MESSAGING_SERVICE_SID` and `TWILIO_BASE_URL`), over the
 * `HttpClient` in context. Fails at layer construction with a `ConfigError`
 * when the SID or token is unset or empty. On a Worker,
 * {@link resolveTransport} tolerates missing credentials.
 *
 * @since 0.1.0
 */
export const layerConfig = layerSmsService.pipe(Layer.provide(TwilioConfig.layerConfig));

/**
 * The env {@link resolveTransport} reads: the Worker's Twilio bindings, if any.
 *
 * @since 0.1.0
 */
export interface TwilioEnv {
  readonly TWILIO_ACCOUNT_SID?: EnvBinding;
  readonly TWILIO_AUTH_TOKEN?: EnvSecretBinding;
  readonly TWILIO_FROM?: EnvBinding;
  readonly TWILIO_MESSAGING_SERVICE_SID?: EnvBinding;
  readonly TWILIO_STATUS_CALLBACK?: EnvBinding;
}

/**
 * The configuration from a Worker env: `none` unless both the account SID
 * and the auth token are bound and non-blank. A blank `TWILIO_FROM` or
 * `TWILIO_MESSAGING_SERVICE_SID` counts as unbound.
 *
 * @since 0.1.0
 */
export const configFromEnv = (env: TwilioEnv): Option.Option<TwilioConfigInput> =>
  Option.map(
    Option.all({
      accountSid: boundString(env.TWILIO_ACCOUNT_SID),
      authToken: boundSecret(env.TWILIO_AUTH_TOKEN),
    }),
    ({ accountSid, authToken }): TwilioConfigInput => ({
      accountSid,
      authToken,
      ...Option.match(boundString(env.TWILIO_FROM), {
        onNone: () => ({}),
        onSome: (from) => ({ from }),
      }),
      ...Option.match(boundString(env.TWILIO_MESSAGING_SERVICE_SID), {
        onNone: () => ({}),
        onSome: (messagingServiceSid) => ({ messagingServiceSid }),
      }),
      ...Option.match(boundString(env.TWILIO_STATUS_CALLBACK), {
        onNone: () => ({}),
        onSome: (statusCallback) => ({ statusCallback }),
      }),
    }),
  );

/**
 * Pick the transport for a Worker's environment: the live sender (on the
 * platform `fetch`, via `FetchHttpClient`) when the account SID and auth
 * token are bound, the logging {@link noop} when they are not.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 * import { Sms, SmsService } from "@thomasfosterau/effect-connect";
 * import { Twilio } from "@thomasfosterau/effect-connect-twilio";
 *
 * // No auth token bound: the no-op transport, which succeeds without a network call.
 * const result = Effect.runSync(
 *   SmsService.sendSms(new Sms.SmsMessage({ to: Sms.PhoneNumber.make("+61412345678"), body: "Your code is 123456" })).pipe(
 *     Effect.provide(Twilio.resolveTransport({ TWILIO_ACCOUNT_SID: "AC123" })),
 *   ),
 * );
 *
 * assert.ok(Option.isNone(result.id));
 * ```
 *
 * @since 0.1.0
 */
export const resolveTransport = (env: TwilioEnv): Layer.Layer<SmsService> =>
  selectTransport(configFromEnv(env), layer, noop);
