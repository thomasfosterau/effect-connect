# `@thomasfosterau/effect-connect-twilio`

Detail for the [package README](../packages/twilio/README.md): the Twilio provider for the [core](./core.md), the `SmsService` over `POST /2010-04-01/Accounts/:sid/Messages.json` with Effect's `HttpClient` and no SDK. It runs on Cloudflare Workers and in browsers as well as on Node.

## Usage

```ts
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { FetchHttpClient } from "effect/http";
import { Sms, SmsService } from "@thomasfosterau/effect-connect";
import { Twilio } from "@thomasfosterau/effect-connect-twilio";

const SmsLive = Twilio.layer({
  accountSid: process.env.TWILIO_ACCOUNT_SID!,
  authToken: Redacted.make(process.env.TWILIO_AUTH_TOKEN!),
  from: "+61400000000",
}).pipe(Layer.provide(FetchHttpClient.layer));

const program = Effect.gen(function* () {
  const sms = yield* SmsService.SmsService;
  const result = yield* sms.send(
    new Sms.SmsMessage({ to: Sms.PhoneNumber.make("+61412345678"), body: "Your code is 123456" }),
  );
  // result.id is Twilio's message SID (`SM…`), as an Option (always `some` here)
});
```

`Twilio.layerConfig` reads `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (redacted) and the optional `TWILIO_FROM` and `TWILIO_MESSAGING_SERVICE_SID` through `effect/Config` instead. It fails at layer construction with a `ConfigError` when the SID or token is unset or empty; an empty optional value counts as unset. On a Worker whose stages may lack the credentials, use `Twilio.resolveTransport(env)` below.

The package root exports two namespaces, `Twilio` (the layers, `noop`, `resolveTransport`, `configFromEnv`, `TwilioEnv` and the payload mapping) and `TwilioConfig`; each is also a subpath (`@thomasfosterau/effect-connect-twilio/Twilio`). Earlier versions exported their members flat from the root: `import * as Twilio from "@thomasfosterau/effect-connect-twilio"` becomes `import { Twilio } from "@thomasfosterau/effect-connect-twilio"`.

## Senders

A send goes out from the message's own `from`, else the configured `from`, else the configured Messaging Service (`MessagingServiceSid`). With none of the three, it fails with an `SmsSendError` (reason `Refused`) before any request is made.

## On a Worker: `Twilio.resolveTransport(env)`

`Twilio.resolveTransport(env)` is the one call a Worker makes: the live sender on the platform `fetch` when `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` are both bound and non-blank (the token as a string or a `Redacted`), the logging no-op otherwise.

```ts
import * as Effect from "effect/Effect";
import type { SmsService } from "@thomasfosterau/effect-connect";
import { Twilio } from "@thomasfosterau/effect-connect-twilio";

declare const handle: (request: Request) => Effect.Effect<Response, never, SmsService.SmsService>;

export default {
  fetch: (request: Request, env: Twilio.TwilioEnv) =>
    handle(request).pipe(Effect.provide(Twilio.resolveTransport(env)), Effect.runPromise),
};
```

`Twilio.noop` succeeds without sending and logs one fixed line: never the recipient, never the body (often a one-time code). That trade is only safe while the message is advisory; an SMS that gates an account should fail loudly at boot instead.

## What the transport pins

- **A fixed literal host.** `https://api.twilio.com` is a compile-time constant, and no environment variable overrides it. `baseUrl` exists for a stub server in a test; the layer dies unless it passes `Http.isSafeBaseUrl` (`https:`, or `http:` on a loopback host). The account SID is path-encoded.
- **Basic auth** with the account SID and the `Redacted` token, built without any Node global.
- **Redirects are refused**: `redirect: "manual"` on the underlying fetch, and a 3xx fails as `SmsSendError` (`Twilio was unreachable: redirect refused (302)`, reason `UnexpectedResponse` with status 302) after one request, so the credentials are never replayed elsewhere.
- **Truncated, redacted error bodies.** A non-2xx becomes an `SmsSendError` with `provider: "twilio"`, a `Rejected` reason with the status, and at most 200 characters of the response (Twilio's `{ code, message }`), with the token and the Basic credential replaced by `[redacted]`; a transport failure's reason is `TransportFailure`.
- **Optional timeout.** Set `timeout` (a `Duration.Input`, such as `"5 seconds"`) on `Twilio.layer`'s literal config to bound the request and the success or error response body read. A timeout fails as `SmsSendError` with reason `TransportFailure`; there is no timeout by default.
- **No retry.** The caller decides the policy. Use `Effect.retry` around the send to retry a timeout or another send failure, or wrap the provided client with `HttpClient.retryTransient` to retry transient request failures.

## Batches

Twilio has no batch endpoint, so `sendBatch(messages)` sends each message, at most 10 at once, and answers one result per message in order. The whole batch fails on the first failure; call `send` per message for per-message outcomes.

## Retries

Twilio's Messages API takes no idempotency key, so a message's retry after a lost response can send it twice: an `EmailMessage`-style `idempotencyKey` has no SMS or WhatsApp counterpart.

## Delivery status callbacks

Set `statusCallback` (`TWILIO_STATUS_CALLBACK`) to your public callback URL and every send asks Twilio to report its status there.

`Webhook.handler({ authToken, origin }, record)` verifies `X-Twilio-Signature` (base64 HMAC-SHA1 with the auth token over the URL and the sorted form parameters), decodes `MessageStatus` into `DeliveryEvent`s and passes them to `record`: `delivered` and `read` become `Delivered`, `failed` and `undelivered` become `Failed` (with Twilio's error code); the rest report nothing. It answers 204, 401 for a missing or bad signature and 400 for a request it can't read.

- **The URL is the one Twilio called.** `origin` is your public origin (`https://example.com`), since a Worker or a proxy may see another host; the path and query are taken exactly as received, because re-encoding them breaks the signature.
- **JSON bodies** are checked through the `bodySHA256` query parameter (the SHA-256 of the body), which the signature covers.
- **Shared keys.** When the request carries `X-Twilio-Webhooks-Signature-Settings`, it is signed with that key (HMAC-SHA1 or HMAC-SHA256); pass it as `sharedKey`. Without one, such a request is refused.
- Twilio's signature has no timestamp, so it can't refuse a replay; recording a status twice changes nothing.

`Webhook.verify(request, options)` is the same over a plain `{ url, headers, body }`. Both need `Mac` and `Digest` (`effect/crypto`, from effect 4.1). Record with `Dispatch.recordDelivery` ([core](core.md#delivery-webhooks)).

## Testing a consumer

Provide `SmsService.SmsService.layerRecording()` from the core and read the messages through `SmsService.Recording`'s `sent` effect. To exercise this package's own transport, provide `FetchHttpClient.layer` with a stub `Fetch`, as the [Resend reference](./resend.md#testing-a-consumer) shows.
