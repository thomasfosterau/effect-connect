/**
 * Twilio's status callbacks: verify a request's `X-Twilio-Signature`
 * (HMAC-SHA1 keyed by the auth token over the exact URL Twilio called and
 * its sorted POST parameters, or a shared key's HMAC-SHA256 or SHA1), then
 * decode the message's status into the core's `Delivery.DeliveryEvent`s.
 *
 * @module Webhook
 * @since 0.11.0
 */

import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as Base64 from "effect/encoding/Base64";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import {
  DeliveryEvent,
  WebhookVerificationError,
  fromServerRequest,
  header,
  type VerificationFailure,
  type WebhookRequest,
} from "@thomasfosterau/effect-connect/Delivery";

const PROVIDER = "twilio";

/**
 * What {@link verify} needs: the account's auth token, which signs every
 * callback unless the account uses a shared signing key, and that key when it
 * does (requests then name it in `X-Twilio-Webhooks-Signature-Settings`).
 *
 * @since 0.11.0
 */
export interface VerifyOptions {
  readonly authToken: Redacted.Redacted;
  readonly sharedKey?: Redacted.Redacted;
}

const refuse = (reason: VerificationFailure) =>
  new WebhookVerificationError({ provider: PROVIDER, reason });

const encoder = new TextEncoder();

const byString = Order.String;

/**
 * The text Twilio signs for a form POST: the URL, then each parameter's name
 * and value in name order (a repeated name's values in value order), with no
 * separators. A JSON body's URL carries `bodySHA256` instead, and no
 * parameters are appended.
 *
 * @example
 * ```ts
 * import { Webhook } from "@thomasfosterau/effect-connect-twilio"
 * import { strictEqual } from "node:assert"
 *
 * strictEqual(
 *   Webhook.signedText("https://example.com/sms", new URLSearchParams("To=%2B61&Body=hi")),
 *   "https://example.com/smsBodyhiTo+61",
 * )
 * ```
 *
 * @since 0.11.0
 */
export const signedText = (url: string, params: URLSearchParams): string => {
  const names = Arr.sort(Arr.dedupe(Arr.fromIterable(params.keys())), byString);
  return Arr.reduce(names, url, (text, name) =>
    Arr.reduce(
      Arr.sort(params.getAll(name), byString),
      text,
      (acc, value) => `${acc}${name}${value}`,
    ),
  );
};

/** The signing settings a request names: the key's algorithm, or `none` for the auth token. */
const signatureSettings = (request: WebhookRequest) =>
  Option.map(header(request, "x-twilio-webhooks-signature-settings"), (value) =>
    Arr.some(Str.split(value, ","), (part) => Str.trim(part) === "algorithm=HMAC_SHA256")
      ? Mac.hmacSha256
      : Mac.hmacSha1,
  );

const isJson = (request: WebhookRequest) =>
  Option.exists(header(request, "content-type"), (type) =>
    Str.startsWith("application/json")(Str.trim(Str.toLowerCase(type))),
  );

/**
 * Check a request's `X-Twilio-Signature`, then return its parameters (a
 * form body) or its raw body (JSON). `url` must be exactly the URL Twilio
 * called: a re-encoded or re-ordered query does not verify. Fails
 * `MissingHeader`, `BadSignature`, or `Malformed` for a JSON body whose
 * `bodySHA256` does not match. Compares in constant time.
 *
 * @since 0.11.0
 */
export const verifySignature = Effect.fn("Twilio.Webhook.verifySignature")(function* (
  request: WebhookRequest,
  options: VerifyOptions,
) {
  const signature = yield* Effect.fromOption(header(request, "x-twilio-signature")).pipe(
    Effect.mapError(() => refuse("MissingHeader")),
  );
  const tag = yield* Result.match(Base64.decode(signature), {
    onFailure: () => Effect.fail(refuse("BadSignature")),
    onSuccess: Effect.succeed,
  });
  const settings = signatureSettings(request);
  const secret = Option.isSome(settings)
    ? Option.fromUndefinedOr(options.sharedKey)
    : Option.some(options.authToken);
  if (Option.isNone(secret)) {
    return yield* refuse("BadSignature");
  }
  const key = yield* Mac.key(
    Option.getOrElse(settings, () => Mac.hmacSha1),
    encoder.encode(Redacted.value(secret.value)),
  ).pipe(Effect.orDie);
  const json = isJson(request);
  const params = json ? new URLSearchParams() : new URLSearchParams(request.body);
  if (json) {
    const claimed = yield* Effect.try({
      try: () => new URL(request.url).searchParams.get("bodySHA256"),
      catch: () => refuse("Malformed"),
    });
    const digest = yield* Digest.Digest;
    const actual = yield* digest.digestHex(Digest.sha256, encoder.encode(request.body));
    if (claimed === null || Str.toLowerCase(claimed) !== actual) {
      return yield* refuse("BadSignature");
    }
  }
  const mac = yield* Mac.Mac;
  const valid = yield* mac
    .verify(key, tag, encoder.encode(signedText(request.url, params)))
    .pipe(Effect.orDie);
  if (!valid) {
    return yield* refuse("BadSignature");
  }
  return params;
});

/**
 * The delivery events of one status callback's parameters: `Delivered` for
 * `delivered` (and `read`, which follows it), `Failed` for `failed` and
 * `undelivered` with Twilio's `ErrorCode`, and none for the interim states
 * (`queued`, `sending`, `sent`, …). Twilio's callbacks carry no time, so `at`
 * is when the callback arrived.
 *
 * @since 0.11.0
 */
export const toDeliveryEvents = (
  params: URLSearchParams,
  at: DateTime.Utc,
): ReadonlyArray<DeliveryEvent> => {
  const providerMessageId = params.get("MessageSid") ?? params.get("SmsSid");
  const status = params.get("MessageStatus") ?? params.get("SmsStatus");
  if (providerMessageId === null || status === null) {
    return [];
  }
  if (status === "delivered" || status === "read") {
    return [DeliveryEvent.cases.Delivered.make({ providerMessageId, at })];
  }
  if (status === "failed" || status === "undelivered") {
    const code = params.get("ErrorCode");
    return [
      DeliveryEvent.cases.Failed.make({
        providerMessageId,
        at,
        reason: code === null ? status : `${status} (Twilio error ${code})`,
      }),
    ];
  }
  return [];
};

/**
 * Verify a Twilio status callback ({@link verifySignature}) and decode it into
 * delivery events. A JSON body verifies but yields none: Twilio's message
 * status callbacks are form posts.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect"
 * import * as Layer from "effect/Layer"
 * import * as Redacted from "effect/Redacted"
 * import * as Digest from "effect/crypto/Digest"
 * import * as Mac from "effect/crypto/Mac"
 * import * as SecureRandom from "effect/crypto/SecureRandom"
 * import { Webhook } from "@thomasfosterau/effect-connect-twilio"
 * import { strictEqual } from "node:assert"
 *
 * const crypto = Layer.mergeAll(
 *   Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
 *   Digest.layerWebCrypto,
 * )
 * const error = await Effect.runPromise(
 *   Webhook.verify(
 *     { url: "https://example.com/sms", headers: { "x-twilio-signature": "AAAA" }, body: "MessageSid=SM1" },
 *     { authToken: Redacted.make("token") },
 *   ).pipe(Effect.flip, Effect.provide(crypto)),
 * )
 * strictEqual(error.reason, "BadSignature")
 * ```
 *
 * @since 0.11.0
 */
export const verify = Effect.fn("Twilio.Webhook.verify")(function* (
  request: WebhookRequest,
  options: VerifyOptions,
) {
  const params = yield* verifySignature(request, options);
  return toDeliveryEvents(params, yield* DateTime.now);
});

/**
 * A ready status-callback endpoint for the server request in context:
 * verifies it against `origin` (the scheme and host Twilio calls, such as
 * `https://example.com`) joined to the request target as received, hands its
 * events to `record`, and answers `204`. A request that does not verify gets
 * `401` (`400` when malformed) and never reaches `record`; a failure of
 * `record` fails the handler, so Twilio sees a 5xx. Mount it on `POST` at the
 * path of the configured `statusCallback`.
 *
 * @since 0.11.0
 */
export const handler = <E, R>(
  options: VerifyOptions & { readonly origin: string },
  record: (events: ReadonlyArray<DeliveryEvent>) => Effect.Effect<unknown, E, R>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  E,
  R | Mac.Mac | Digest.Digest | HttpServerRequest.HttpServerRequest
> =>
  fromServerRequest({ provider: PROVIDER, origin: options.origin }).pipe(
    Effect.flatMap((request) => verify(request, options)),
    Effect.matchEffect({
      onFailure: (error) =>
        Effect.succeed(
          HttpServerResponse.empty({ status: error.reason === "Malformed" ? 400 : 401 }),
        ),
      onSuccess: (events) => Effect.as(record(events), HttpServerResponse.empty({ status: 204 })),
    }),
  );
