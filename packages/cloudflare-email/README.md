# `@thomasfosterau/effect-connect-cloudflare-email`

The [Cloudflare Email Service](https://developers.cloudflare.com/email-service/) provider for [`@thomasfosterau/effect-connect`](https://github.com/thomasfosterau/effect-connect/tree/trunk/packages/core#readme): the `EmailService` over a Worker's `send_email` binding, a no-op layer for stages without the binding, and the service's sending events from a Cloudflare Queue as delivery events. Created using Claude Code; the API is in flux, so expect breaking changes.

## Install

```bash
pnpm add @thomasfosterau/effect-connect-cloudflare-email @thomasfosterau/effect-connect effect
```

`effect` (`^4.0.0`) is a required peer dependency. It runs inside a Cloudflare Worker, where the binding is.

## Example

```ts
import * as Effect from "effect/Effect";
import { Email, EmailService } from "@thomasfosterau/effect-connect";
import { CloudflareEmail } from "@thomasfosterau/effect-connect-cloudflare-email";

export default {
  fetch: (request: Request, env: CloudflareEmail.CloudflareEmailEnv) =>
    EmailService.send(
      new Email.EmailMessage({
        from: { email: Email.EmailAddress.make("noreply@example.com"), name: "Example" },
        to: [{ email: Email.EmailAddress.make("reader@example.com") }],
        subject: "Welcome",
        text: "Welcome aboard.",
      }),
    ).pipe(
      Effect.as(new Response(null, { status: 204 })),
      Effect.provide(CloudflareEmail.resolveTransport(env)),
      Effect.runPromise,
    ),
};
```

## Entry points

The entry point `.` exports two namespaces, `CloudflareEmail` and `Events`, each also a subpath of its own (`./CloudflareEmail`, `./Events`).

| Export | Purpose |
| --- | --- |
| `CloudflareEmail.layer(binding)`, `CloudflareEmail.resolveTransport(env)`, `CloudflareEmail.noop` | The `EmailService` over a `send_email` binding, chosen from a Worker's `env`, or dropping every send. |
| `CloudflareEmail.toCloudflarePayload`, `CloudflareEmail.limitViolation`, `CloudflareEmail.limits` | The message mapping and the limit checks made before the binding is called. |
| `CloudflareEmail.errorCodes`, `CloudflareEmail.errorKind`, `CloudflareEmail.toSendError` | The binding's error codes as `EmailSendError`s. |
| `Events.decodeEvent`, `Events.decodeEvents`, `Events.toDeliveryEvent`, `Events.SendingEvent` | Sending events from a Queue as the core's `DeliveryEvent`s. |

## Links

- [Guide](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/cloudflare-email.md)
- [Changelog](https://github.com/thomasfosterau/effect-connect/blob/trunk/packages/cloudflare-email/CHANGELOG.md)
- [License](https://github.com/thomasfosterau/effect-connect/blob/trunk/LICENSE.md) (MIT)
