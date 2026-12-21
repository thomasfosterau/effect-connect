# `@thomasfosterau/effect-connect-webpush`

The Web Push provider for [`@thomasfosterau/effect-connect`](https://github.com/thomasfosterau/effect-connect/tree/trunk/packages/core#readme): the `PushService` over any browser push service, with payload encryption (RFC 8291) and VAPID (RFC 8292) on `effect/crypto` and Effect's `HttpClient`, and no SDK, so it runs on Cloudflare Workers, Deno and Node alike. A no-op layer for un-provisioned stages and an env-driven resolver pick between the two. Created using Claude Code; the API is in flux, so expect breaking changes.

## Install

```bash
pnpm add @thomasfosterau/effect-connect-webpush @thomasfosterau/effect-connect effect
```

`effect` (`^4.1.1`) is a required peer dependency. Node.js 22 or newer.

## Example

```ts
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { FetchHttpClient } from "effect/http";
import { Errors, Push, PushService } from "@thomasfosterau/effect-connect";
import { WebPush } from "@thomasfosterau/effect-connect-webpush";

const PushLive = WebPush.layer({
  vapid: {
    publicKey: process.env.VAPID_PUBLIC_KEY!,
    privateKey: Redacted.make(process.env.VAPID_PRIVATE_KEY!),
    subject: "mailto:push@example.com",
  },
}).pipe(Layer.provide(FetchHttpClient.layer));

// `subscription` is what the browser's PushSubscription.toJSON() posted.
const notify = (subscription: Push.PushSubscription) =>
  PushService.sendPush(
    new Push.PushMessage({
      subscription,
      payload: JSON.stringify({ title: "New note" }),
      urgency: "normal",
    }),
  ).pipe(Effect.catchIf(Errors.isGone, () => Effect.log("subscription expired: delete it")));
```

## Entry points

The entry point `.` exports three namespaces, each also a subpath of its own (`./WebPush`, `./Vapid`, `./Encryption`).

| Export | Purpose |
| --- | --- |
| `WebPush.layer(config)`, `WebPush.layerConfig` | The `PushService` over the `HttpClient` in context, from literal config or from `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT`. |
| `WebPush.resolveTransport(env)`, `WebPush.configFromEnv(env)`, `WebPush.WebPushEnv` | Pick the live sender or the no-op from a Worker env. |
| `WebPush.noop` | The `PushService` that succeeds without sending. |
| `WebPush.layerPushService`, `WebPush.layerWebCrypto` | The service over crypto services you provide, and the WebCrypto ones. |
| `Vapid.generateKeys`, `Vapid.importKeys`, `Vapid.authorization` | Make a VAPID key pair (the public key goes to the browser's `applicationServerKey`), check one, and sign the `Authorization` header. |
| `Encryption.encrypt`, `Encryption.encryptWith` | RFC 8291 payload encryption, with fresh keys or fixed ones (for test vectors). |

## Documentation

- [Web Push reference](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/webpush.md): keys, subscriptions, expiry and what the transport pins.
- [Core reference](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/core.md)
- [Repository README](https://github.com/thomasfosterau/effect-connect/blob/trunk/README.md)

## License

MIT
