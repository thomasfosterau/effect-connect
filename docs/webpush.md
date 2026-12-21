# `@thomasfosterau/effect-connect-webpush`

Detail for the [package README](../packages/webpush/README.md): the Web Push provider for the [core](./core.md), the `PushService` that posts to each browser subscription's push service with the payload encrypted (RFC 8291, `aes128gcm`) and signed for with VAPID (RFC 8292). It uses `effect/crypto` (WebCrypto ECDH, HKDF, AES-GCM, ECDSA) and Effect's `HttpClient`, so it runs on Cloudflare Workers, Deno and Node. Firebase Cloud Messaging and APNs device tokens are out of scope: browsers' push services (FCM's web endpoint, Mozilla's autopush, Apple's web push) all speak this protocol.

## Keys

A VAPID key pair identifies your server to every push service. Make one once and keep it:

```ts
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { Vapid, WebPush } from "@thomasfosterau/effect-connect-webpush";

const keys = Vapid.generateKeys().pipe(Effect.provide(WebPush.layerWebCrypto));
// { publicKey: "BP4z…", privateKey: Redacted("yfWP…") }, both base64url
```

The public key is the `applicationServerKey` the page passes to `pushManager.subscribe`; the private key is a secret. The `subject` is a `mailto:` or `https:` contact a push service can reach you on. Changing the key pair invalidates every existing subscription.

## Subscriptions

The browser posts `PushSubscription.toJSON()`: `{ endpoint, expirationTime, keys: { p256dh, auth } }`. Decode it with `Push.decodePushMessage` (or the `Push.PushSubscription` schema) where it arrives: the endpoint must be `https` with no credentials or fragment, and both keys base64url. The endpoint is a URL the browser chose, so a server that sends to stored subscriptions makes requests to whatever host was posted; where that matters, allow only the push services you expect.

The endpoint is also a capability: anyone who has it can send to that browser. It never appears in an error message or a log line this package writes.

## Sending

```ts
PushService.sendPush(
  new Push.PushMessage({
    subscription,
    payload: JSON.stringify({ title: "New note", url: "/notes/42" }),
    ttl: 60 * 60, // seconds the push service may hold it while the browser is offline
    urgency: "high", // very-low, low, normal or high
    topic: "inbox", // replaces an undelivered message with the same topic
  }),
);
```

- **Payload**: a string of at most 3,993 bytes once UTF-8 encoded; a longer one fails with a `PushSendError` before any request. Leave it out for a bare wake-up.
- **TTL**: `ttl`, else the layer's `defaultTtl`, else four weeks.
- **Result**: `id` is the push service's `Location` for the message, when it sends one.

## Expiry and failures

A `PushSendError` with `gone: true` (`Errors.isGone`) means the push service answered 404 or 410: the subscription expired or the user revoked it. Delete it. A 429 is a `Rejected` reason with `rateLimited` and `retryAfter`; `Errors.retryAfterSchedule` waits what the push service asked.

Set `timeout` (a `Duration.Input`, such as `"5 seconds"`) on `WebPush.layer`'s literal config to bound the request and response body cancellation. A timeout fails as `PushSendError` with `status: none` and without naming the endpoint; there is no timeout by default. Nothing is retried for you: use `Effect.retry` around the send to retry a timeout or another send failure, or wrap the provided client with `HttpClient.retryTransient` to retry transient request failures.

## On a Worker: `WebPush.resolveTransport(env)`

The live sender on the platform `fetch` and WebCrypto when `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` are all bound and non-blank; the logging no-op, which answers `dropped: true`, otherwise. `WebPush.layerConfig` reads the same names through `effect/Config` and fails at construction when one is missing.

## What the transport pins

- Redirects are refused after one request; a 2xx body is cancelled unread, since under workerd an unread body holds the request open. `tests/workerd` runs a send in the real runtime.
- VAPID keys are checked when the layer is built: a key pair that cannot sign is a defect, not a send error.
- Each VAPID token is for the endpoint's origin and lasts 12 hours. A fresh salt and ephemeral key pair encrypt every message.
- `sendBatch` sends each message, at most 10 at once, and fails on the first failure.
