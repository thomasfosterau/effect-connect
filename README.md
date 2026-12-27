# effect-connect

Effect-native messaging for email, SMS, WhatsApp and Web Push: one provider-agnostic service per channel, and providers that speak HTTP through `effect/http` with no vendor SDK, so they run on Cloudflare Workers, browsers and Node alike.

> [!WARNING]
> Experimental and pre-1.0, largely written with Claude Code; the API may change without notice. **Not production-ready:** it handles credentials and personal data, and has not been audited.

## Install

```bash
pnpm add @thomasfosterau/effect-connect @thomasfosterau/effect-connect-resend effect
```

## Usage

Code sends through a channel's service; the edge provides one provider's layer per channel (or `EmailService.EmailService.layerRecording()` in a test).

```ts
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { FetchHttpClient } from "effect/http";
import { Email, EmailService } from "@thomasfosterau/effect-connect";
import { Resend } from "@thomasfosterau/effect-connect-resend";

const sendWelcome = (to: string) =>
  Effect.gen(function* () {
    const email = yield* EmailService.EmailService;
    return yield* email.send(
      new Email.EmailMessage({
        from: { email: Email.EmailAddress.make("noreply@example.com"), name: "Example" },
        to: [{ email: Email.EmailAddress.make(to) }],
        subject: "Welcome",
        text: "Welcome aboard.",
      }),
    );
  });

const EmailLive = Resend.layer({ apiKey: Redacted.make("re_…") }).pipe(
  Layer.provide(FetchHttpClient.layer),
);

Effect.runPromise(sendWelcome("reader@example.com").pipe(Effect.provide(EmailLive)));
```

## Chat

Chat isn't a channel here: Effect's own [`effect/chat`](https://github.com/Effect-TS/effect-smol) (effect 4.1.5+) covers it, with the `@effect/chat-slack` and `@effect/chat-discord` adapters. See [core: Chat](docs/core.md#chat).

## Packages

| Package | What it is | Guide |
| --- | --- | --- |
| [`@thomasfosterau/effect-connect`](packages/core) | Message models, the `EmailService` / `SmsService` / `WhatsAppService` / `PushService` contracts, errors, test layers and shared HTTP transport rules. | [core](docs/core.md) |
| [`@thomasfosterau/effect-connect-resend`](packages/resend) | Resend email provider, a no-op layer and a Worker env resolver. | [resend](docs/resend.md) |
| [`@thomasfosterau/effect-connect-twilio`](packages/twilio) | Twilio SMS provider, a no-op layer and a Worker env resolver. | [twilio](docs/twilio.md) |
| [`@thomasfosterau/effect-connect-webpush`](packages/webpush) | Web Push provider (RFC 8291 encryption, VAPID) on WebCrypto, a no-op layer and a Worker env resolver. | [webpush](docs/webpush.md) |
| [`@thomasfosterau/effect-connect-cloudflare-email`](packages/cloudflare-email) | Cloudflare Email Service provider over a Worker's `send_email` binding, a no-op layer, and delivery events from a Cloudflare Queue. | [cloudflare-email](docs/cloudflare-email.md) |
| [`@thomasfosterau/effect-connect-microsoft-graph`](packages/microsoft-graph) | Microsoft Graph email provider for Exchange Online and Microsoft 365 mailboxes (sending only), with client credentials or your own token, a no-op layer and a Worker env resolver. | [microsoft-graph](docs/microsoft-graph.md) |
| [`@thomasfosterau/effect-connect-react-email`](packages/react-email) | React Email components as email templates, with accessible defaults and a derived plain-text part. | [react-email](docs/react-email.md) |
| [`@thomasfosterau/effect-connect-mjml`](packages/mjml) | MJML email templates, escaped by construction, with accessible defaults; runs on Workers. | [mjml](docs/mjml.md) |
| [`@thomasfosterau/effect-connect-l10n`](packages/l10n) | effect-l10n catalogs as email template messages, escaped, with markup mapped to tags. | [l10n](docs/l10n.md) |
| [`@thomasfosterau/effect-ical`](packages/ical) | iCalendar and vCard: parsing, encoding, recurrence and invitations, with CalDAV and CardDAV clients and a server. | [ical](docs/ical.md) |
| [`@thomasfosterau/effect-connect-node`](packages/node) | The core's `TcpConnector` over `node:net` and `node:tls`, for SMTP and IMAP on Node, Bun and Deno. | [node](docs/node.md) |
| [`@thomasfosterau/effect-connect-cloudflare`](packages/cloudflare) | The core's `TcpConnector` over `cloudflare:sockets`, for SMTP and IMAP on Cloudflare Workers. | [cloudflare](docs/cloudflare.md) |
| [`@thomasfosterau/effect-connect-alchemy-cloudflare`](packages/alchemy-cloudflare) | Deploy-time Worker bindings for Alchemy's Cloudflare provider. | [alchemy-cloudflare](docs/alchemy-cloudflare.md) |

## More

[Contributing](docs/CONTRIBUTING.md) · [Security](docs/SECURITY.md) · [Publishing](docs/PUBLISHING.md) · [License](LICENSE.md) (MIT)
