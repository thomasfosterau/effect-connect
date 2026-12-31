/**
 * The core `PushMessage` delivered to its subscription's push service
 * (RFC 8030 `POST` to the endpoint), with the payload encrypted
 * (`Encryption`, RFC 8291) and the sender identified by VAPID (`Vapid`,
 * RFC 8292), over Effect's `HttpClient` with no SDK. Also the provider's
 * layers, the no-op transport and the Worker env resolver.
 *
 * @module WebPush
 * @since 0.11.0
 */

import * as Config from "effect/Config";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Aead from "effect/crypto/Aead";
import * as Kdf from "effect/crypto/Kdf";
import * as KeyAgreement from "effect/crypto/KeyAgreement";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  EncodeFailure,
  PushSendError,
  Refused,
  TransportFailure,
} from "@thomasfosterau/effect-connect/Errors";
import {
  describeHttpErrorWithoutUrl,
  discardBody,
  isSuccessStatus,
  rejectedReason,
  requestFailureReason,
  refuseRedirects,
  rejectionMessage,
  withTimeout,
} from "@thomasfosterau/effect-connect/Http";
import type { PushMessage, PushSendResult } from "@thomasfosterau/effect-connect/Push";
import { PushService } from "@thomasfosterau/effect-connect/PushService";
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
import * as Encryption from "./Encryption.ts";
import * as Vapid from "./Vapid.ts";

/**
 * How long a push service keeps an undelivered message when the message
 * names no `ttl`: four weeks, in seconds, the bound most push services
 * apply anyway.
 *
 * @since 0.11.0
 */
export const DEFAULT_TTL_SECONDS = 4 * 7 * 24 * 60 * 60;

/**
 * What {@link layer} takes.
 *
 * @since 0.11.0
 */
export interface WebPushConfigInput {
  /** The application server's VAPID keys and contact. */
  readonly vapid: Vapid.VapidKeys;
  /** The `TTL` a message without its own `ttl` is sent with. Defaults to {@link DEFAULT_TTL_SECONDS}. */
  readonly defaultTtl?: number;
  /**
   * The maximum time for the request and its response body read. By default
   * there is no timeout. The provider never retries: use `Effect.retry` around
   * the send, or `HttpClient.retryTransient` on the provided client for
   * transient request failures.
   */
  readonly timeout?: Duration.Input;
}

/**
 * The cryptography the provider needs, from the platform's WebCrypto
 * (Workers, browsers, Node, Deno, Bun).
 *
 * @since 0.11.0
 */
export const layerWebCrypto: Layer.Layer<
  KeyAgreement.KeyAgreement | Kdf.Kdf | Aead.Aead | Signature.Signature | SecureRandom.SecureRandom
> = Layer.mergeAll(
  KeyAgreement.layerWebCrypto,
  Aead.layerWebCrypto,
  Signature.layerWebCrypto,
  Kdf.layerWebCrypto,
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

const PROVIDER = "webpush";
const LABEL = "The push service";

/** What every request span carries: the provider, never the endpoint or payload. */
const SPAN = { attributes: { "effect_connect.provider": PROVIDER } };

const refused = (message: string): PushSendError =>
  new PushSendError({ provider: PROVIDER, message, reason: new Refused() });

const record = (outcome: SendOutcome): Effect.Effect<void> =>
  recordSend({ channel: "push", provider: PROVIDER, outcome });

/** A subscription's base64url keys as bytes, or `none` if either is not base64url. */
const receiverKeys = (message: PushMessage): Option.Option<Encryption.ReceiverKeys> =>
  Option.all({
    p256dh: Result.getSuccess(Base64Url.decode(message.subscription.keys.p256dh)),
    auth: Result.getSuccess(Base64Url.decode(message.subscription.keys.auth)),
  });

/** The parts of the endpoint that are a capability: the URL, then its path. */
const endpointSecrets = (endpoint: string): ReadonlyArray<string> => {
  const url = new URL(endpoint);
  return [endpoint, `${url.pathname}${url.search}`, url.pathname];
};

/** The push service's own id for an accepted message: its `Location`, when it sends one. */
const locationOf = (response: HttpClientResponse.HttpClientResponse): Option.Option<string> =>
  Option.fromNullishOr(response.headers["location"]);

/** The encrypted request body, or `none` for a bare wake-up. */
const encryptedBody = (
  message: PushMessage,
  keys: Encryption.ReceiverKeys,
): Effect.Effect<
  Option.Option<Uint8Array>,
  PushSendError,
  KeyAgreement.KeyAgreement | Kdf.Kdf | Aead.Aead | SecureRandom.SecureRandom
> =>
  Option.match(Option.fromNullishOr(message.payload), {
    onNone: () => Effect.succeed(Option.none<Uint8Array>()),
    onSome: (payload) =>
      Encryption.encrypt(new TextEncoder().encode(payload), keys).pipe(
        Effect.asSome,
        Effect.catchTags({
          EncryptionInputError: (error) => Effect.fail(refused(error.message)),
          CryptoError: (cause) =>
            Effect.fail(
              new PushSendError({
                provider: PROVIDER,
                message: "The payload could not be encrypted for the subscription",
                reason: new EncodeFailure(),
                cause,
              }),
            ),
        }),
      ),
  });

/**
 * The `PushService` over the push services the subscriptions name, with
 * the cryptography and `HttpClient` in context. VAPID keys that cannot be
 * used are a configuration error, so the layer dies naming what is wrong
 * (never the private key).
 *
 * `sendBatch` sends each message (a push service takes one per request), at
 * most 10 at once, and fails on the first failure.
 *
 * @since 0.11.0
 */
export const layerPushService = (
  config: WebPushConfigInput,
): Layer.Layer<
  PushService,
  never,
  | HttpClient.HttpClient
  | KeyAgreement.KeyAgreement
  | Kdf.Kdf
  | Aead.Aead
  | Signature.Signature
  | SecureRandom.SecureRandom
> =>
  Layer.effect(
    PushService,
    Effect.gen(function* () {
      const signer = yield* Vapid.importKeys(config.vapid).pipe(
        Effect.catch((error) => Effect.die(error.message)),
      );
      const http = yield* HttpClient.HttpClient;
      const services = yield* Effect.context<
        | KeyAgreement.KeyAgreement
        | Kdf.Kdf
        | Aead.Aead
        | Signature.Signature
        | SecureRandom.SecureRandom
      >();
      const defaultTtl = config.defaultTtl ?? DEFAULT_TTL_SECONDS;

      const send = Effect.fn("WebPush.send", SPAN)(function* (message: PushMessage) {
        const endpoint = message.subscription.endpoint;
        const secrets = endpointSecrets(endpoint);
        const keys = yield* Effect.fromOption(receiverKeys(message)).pipe(
          Effect.tapError(() => record("rejected")),
          Effect.mapError(() => refused("The subscription's keys are not base64url")),
        );
        const encrypted = yield* encryptedBody(message, keys).pipe(
          Effect.tapError(() => record("rejected")),
        );
        const auth = yield* Vapid.authorization(signer, endpoint).pipe(
          Effect.tapError(() => record("rejected")),
          Effect.mapError(
            (cause) =>
              new PushSendError({
                provider: PROVIDER,
                message: "The VAPID token could not be signed",
                reason: new EncodeFailure(),
                cause,
              }),
          ),
        );
        const headers = {
          authorization: auth,
          ttl: String(message.ttl ?? defaultTtl),
          ...Record.getSomes({
            urgency: Option.fromNullishOr(message.urgency),
            topic: Option.fromNullishOr(message.topic),
            "content-encoding": Option.as(encrypted, "aes128gcm"),
          }),
        };
        const request = HttpClientRequest.post(endpoint).pipe(
          HttpClientRequest.setHeaders(headers),
          Option.match(encrypted, {
            onNone: () => HttpClientRequest.bodyUint8Array(new Uint8Array(0)),
            onSome: (bytes) => HttpClientRequest.bodyUint8Array(bytes, "application/octet-stream"),
          }),
        );
        const exchange = Effect.fn("WebPush.send.exchange")(function* () {
          const response = yield* http.execute(request).pipe(
            refuseRedirects,
            Effect.tapError(() => record("unreachable")),
            Effect.mapError(
              (error) =>
                new PushSendError({
                  provider: PROVIDER,
                  message: `${LABEL} was unreachable: ${describeHttpErrorWithoutUrl(error, secrets)}`,
                  reason: requestFailureReason(error),
                }),
            ),
          );
          yield* Effect.annotateCurrentSpan("http.response.status_code", response.status);
          if (!isSuccessStatus(response.status)) {
            const messageText = yield* rejectionMessage(
              response,
              `${LABEL} rejected the push`,
              secrets,
            );
            const reason = yield* rejectedReason(response);
            yield* record("rejected");
            return yield* new PushSendError({
              provider: PROVIDER,
              message: messageText,
              reason,
              gone: response.status === 404 || response.status === 410,
            });
          }
          yield* discardBody(response);
          yield* record("accepted");

          const result: PushSendResult = { id: locationOf(response) };
          return result;
        });
        return yield* exchange().pipe(
          withTimeout(Option.fromUndefinedOr(config.timeout)),
          Effect.catchTag("TimeoutError", (cause) =>
            Effect.andThen(
              record("unreachable"),
              Effect.fail(
                new PushSendError({
                  provider: PROVIDER,
                  message: `${LABEL} was unreachable: ${cause.message}`,
                  reason: new TransportFailure(),
                  cause,
                }),
              ),
            ),
          ),
        );
      }, Effect.provide(services));

      const sendBatch = (messages: ReadonlyArray<PushMessage>) =>
        Effect.forEach(messages, send, { concurrency: 10 });

      return { send, sendBatch };
    }),
  );

/**
 * The Web Push provider from literal configuration, on the platform's
 * WebCrypto ({@link layerWebCrypto}) and the `HttpClient` in context
 * (provide `FetchHttpClient.layer`).
 *
 * @since 0.11.0
 */
export const layer = (
  config: WebPushConfigInput,
): Layer.Layer<PushService, never, HttpClient.HttpClient> =>
  layerPushService(config).pipe(Layer.provide(layerWebCrypto));

/**
 * The Web Push provider configured through `effect/Config`
 * (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, redacted, and `VAPID_SUBJECT`),
 * on WebCrypto and the `HttpClient` in context. Fails at construction with
 * a `ConfigError` when one is unset.
 *
 * @since 0.11.0
 */
export const layerConfig: Layer.Layer<PushService, Config.ConfigError, HttpClient.HttpClient> =
  Layer.unwrap(
    Effect.gen(function* () {
      const publicKey = yield* Config.String("VAPID_PUBLIC_KEY");
      const privateKey = yield* Config.Redacted("VAPID_PRIVATE_KEY");
      const subject = yield* Config.String("VAPID_SUBJECT");

      return layer({ vapid: { publicKey, privateKey, subject } });
    }),
  );

/**
 * The sender used when no VAPID keys are configured: every send
 * **succeeds** without sending, and logs one line naming neither the
 * endpoint nor the payload.
 *
 * @since 0.11.0
 */
export const noop: Layer.Layer<PushService> = Layer.succeed(
  PushService,
  droppingSender<PushMessage>(
    () => "[effect-connect-webpush] no VAPID keys configured; dropping a push message",
    { channel: "push", provider: PROVIDER },
  ),
);

/**
 * The env {@link resolveTransport} reads: the Worker's VAPID bindings, if any.
 *
 * @since 0.11.0
 */
export interface WebPushEnv {
  readonly VAPID_PUBLIC_KEY?: EnvBinding;
  readonly VAPID_PRIVATE_KEY?: EnvSecretBinding;
  readonly VAPID_SUBJECT?: EnvBinding;
}

/**
 * The configuration from a Worker env: `none` unless all three VAPID
 * bindings are bound and non-blank.
 *
 * @since 0.11.0
 */
export const configFromEnv = (env: WebPushEnv): Option.Option<WebPushConfigInput> =>
  Option.map(
    Option.all({
      publicKey: boundString(env.VAPID_PUBLIC_KEY),
      privateKey: boundSecret(env.VAPID_PRIVATE_KEY),
      subject: boundString(env.VAPID_SUBJECT),
    }),
    ({ publicKey, privateKey, subject }): WebPushConfigInput => ({
      vapid: { publicKey, privateKey, subject },
    }),
  );

/**
 * Pick the transport for a Worker's environment: the live sender (on the
 * platform `fetch` and WebCrypto) when the VAPID keys are bound, the
 * logging {@link noop} when they are not.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import { Push, PushService } from "@thomasfosterau/effect-connect";
 * import { WebPush } from "@thomasfosterau/effect-connect-webpush";
 *
 * // No keys bound: the no-op transport, which succeeds without a network call.
 * const result = Effect.runSync(
 *   PushService.sendPush(new Push.PushMessage({
 *     subscription: {
 *       endpoint: "https://push.example.net/send/abc",
 *       keys: { p256dh: "BCVxsr7N", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
 *     },
 *     payload: "Hello",
 *   })).pipe(Effect.provide(WebPush.resolveTransport({}))),
 * );
 *
 * assert.strictEqual(result.dropped, true);
 * ```
 *
 * @since 0.11.0
 */
export const resolveTransport = (env: WebPushEnv): Layer.Layer<PushService> =>
  selectTransport(configFromEnv(env), layer, noop);
