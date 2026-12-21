# `@thomasfosterau/effect-connect-cloudflare-email`

Detail for the [package README](../packages/cloudflare-email/README.md): the [core](./core.md)'s `EmailService` over [Cloudflare Email Service](https://developers.cloudflare.com/email-service/), through a Worker's `send_email` binding. There is no HTTP request and no API key: the binding is the credential, so the provider runs only inside a Worker.

## Binding

With [Alchemy](https://alchemy.run), declare the binding and spread it into the Worker's `env` with the [Alchemy Cloudflare bindings](./alchemy-cloudflare.md):

```ts
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEmail } from "@thomasfosterau/effect-connect-alchemy-cloudflare";

const binding = yield* Cloudflare.Email.SendEmail("Email", {
  allowedSenderAddresses: ["noreply@example.com"],
});
// in the Worker's props
env: { ...CloudflareEmail.cloudflareEmailBindings({ binding }) },
```

With Wrangler, name it `EMAIL`:

```jsonc
// wrangler.jsonc
{ "send_email": [{ "name": "EMAIL", "allowed_sender_addresses": ["noreply@example.com"] }] }
```

`CloudflareEmail.resolveTransport(env)` sends through `env.EMAIL`, and falls back to `CloudflareEmail.noop`, which succeeds without sending and logs the subject only, when it is unbound. `CloudflareEmail.layer(binding)` takes a binding under any name.

## Message mapping

| Core `EmailMessage` | Binding |
| --- | --- |
| `from`, `to`, `cc`, `bcc`, `replyTo` | a bare address, or `{ email, name }` when the recipient has a name |
| `subject`, `text`, `html`, `headers` | the same |
| `attachments` | `{ content, filename, type, disposition: "attachment" }`, the bytes base64-encoded |
| `template` | refused before sending: the service has no stored templates |
| `tags`, `idempotencyKey` | left out: the binding has neither, so a retried send can deliver twice |

## Limits

`send` fails before calling the binding when a message is over a documented limit (`CloudflareEmail.limits`): 50 recipients across `to`, `cc` and `bcc`; 32 attachments; 25 MiB (counted as the subject, bodies and decoded attachments); and for custom headers, 20 that aren't `X-` headers, names of 100 bytes, values of 2,048 bytes and 16 KB in all. Which headers Cloudflare allows is its own list; a header it refuses fails with its code.

## Errors

The binding rejects with an `Error` whose `code` names why. Each documented code has a kind (`CloudflareEmail.errorCodes`), and becomes an `EmailSendError` with the code and kind in `message` and the rejection as `cause`. The binding's own message is left out, since it can name the recipient.

| Kind | Codes | `EmailSendError` |
| --- | --- | --- |
| `Rejected` (reason `Rejected`) | validation (`E_VALIDATION_ERROR`, `E_FIELD_MISSING`), limits (`E_TOO_MANY_*`, `E_CONTENT_TOO_LARGE`), headers (`E_HEADER*`), sender and recipient (`E_SENDER_*`, `E_RECIPIENT_*`, including `E_RECIPIENT_SUPPRESSED`), `E_ACCOUNT_SUSPENDED` | resending it unchanged fails again |
| `RateLimited` | `E_RATE_LIMIT_EXCEEDED`, `E_DAILY_LIMIT_EXCEEDED` | a `Rejected` reason with `rateLimited: true`, so `Errors.isRateLimited` and `retryAfterSchedule` see it |
| `Transport` | `E_EMAIL_SENDING_NOT_READY`, `E_DELIVERY_FAILED`, `E_INTERNAL_SERVER_ERROR`, and any code not in the table | a `TransportFailure` reason: the service failed |

A `TypeError` without a code is the binding refusing the message's shape.

## Batches

The binding has no batch call, so `sendBatch` sends one message at a time and stops at the first failure, a rate limit included; the messages after it are not sent.

## Delivery events

Cloudflare reports what happened to a message as [sending events](https://developers.cloudflare.com/email-service/platform/event-subscriptions/) on a Cloudflare Queue, not on a signed webhook. `Events.decodeEvents(batch)` turns a queue batch into the core's `DeliveryEvent`s, which `Dispatch.recordDelivery` applies ([core](core.md#delivery-webhooks)):

| Sending event (`cf.email.sending.message.*`) | `DeliveryEvent` |
| --- | --- |
| `delivered` | `Delivered` |
| `bounced` | `Bounced`, `permanent` (Cloudflare sends it once its retries are exhausted too) |
| `complained` | `Complained` |
| `failed` | `Failed` |
| `rejected` (suppression, validation or spam) | `Failed`, reason `rejected: <reason>` |
| `deferred`, and any other type | none |

```ts
import * as Effect from "effect/Effect";
import type { Delivery } from "@thomasfosterau/effect-connect";
import { Events } from "@thomasfosterau/effect-connect-cloudflare-email";

// Your recorder, such as one that runs `Dispatch.recordDelivery` for each event.
declare const record: (events: ReadonlyArray<Delivery.DeliveryEvent>) => Effect.Effect<void>;

export default {
  queue: (batch: MessageBatch<unknown>) =>
    Events.decodeEvents(batch).pipe(Effect.flatMap(record), Effect.runPromise),
};
```

`decodeEvents` fails on the first body that isn't a sending event, so the whole batch is retried. To retry only the malformed message, call `Events.decodeEvent(message.body)` per message and `message.retry()` the ones that fail.

## Testing a consumer

Provide `EmailService.EmailService.layerRecording()` from the core and read the messages through `EmailService.Recording`'s `sent` effect. To exercise this package, pass `CloudflareEmail.layer` a stand-in binding: any `{ send(payload) }` that resolves to `{ messageId }` or rejects with `{ code }`.

See also the [core](./core.md) and the [Alchemy Cloudflare bindings](./alchemy-cloudflare.md).
