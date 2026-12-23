# `@thomasfosterau/effect-connect-microsoft-graph`

The Microsoft Graph email provider for [`@thomasfosterau/effect-connect`](https://github.com/thomasfosterau/effect-connect/tree/trunk/packages/core#readme): send from Exchange Online and Microsoft 365 mailboxes over Effect's `HttpClient` (`effect/http`) with no SDK, using an application's client credentials or an access token you supply. It sends only; it doesn't read mail.

> [!WARNING]
> Experimental and pre-1.0, largely written with Claude Code; the API may change without notice. Not production-ready.

## Install

```bash
pnpm add @thomasfosterau/effect-connect-microsoft-graph @thomasfosterau/effect-connect effect
```

`effect` (`^4.0.0`) is a required peer dependency. Node.js 22 or newer.

## Example

```ts
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { FetchHttpClient } from "effect/http";
import { Email, EmailService } from "@thomasfosterau/effect-connect";
import { MicrosoftGraph } from "@thomasfosterau/effect-connect-microsoft-graph";

const EmailLive = MicrosoftGraph.layerClientCredentials({
  tenantId: process.env.MICROSOFT_GRAPH_TENANT_ID!,
  clientId: process.env.MICROSOFT_GRAPH_CLIENT_ID!,
  clientSecret: Redacted.make(process.env.MICROSOFT_GRAPH_CLIENT_SECRET!),
  user: "noreply@example.com",
}).pipe(Layer.provide(FetchHttpClient.layer));

const program = EmailService.send(
  new Email.EmailMessage({
    from: { email: Email.EmailAddress.make("noreply@example.com"), name: "Example" },
    to: [{ email: Email.EmailAddress.make("reader@example.com") }],
    subject: "Welcome",
    text: "Welcome aboard.",
  }),
).pipe(Effect.provide(EmailLive));
```

## Entry points

The entry point `.` exports two namespaces, `MicrosoftGraph` and `ClientCredentials`, each also a subpath of its own.

| Export | Purpose |
| --- | --- |
| `MicrosoftGraph.layer(input)` | The `EmailService` with an access token you supply as an effect. |
| `MicrosoftGraph.layerClientCredentials(input)`, `MicrosoftGraph.layerConfig` | The `EmailService` with an application's own token, from literal config or from `MICROSOFT_GRAPH_*`. |
| `MicrosoftGraph.resolveTransport(env)`, `MicrosoftGraph.configFromEnv(env)`, `MicrosoftGraph.MicrosoftGraphEnv` | Pick the live sender or the no-op from a Worker env. |
| `MicrosoftGraph.noop` | The `EmailService` that succeeds without sending. |
| `MicrosoftGraph.toGraphPayload`, `MicrosoftGraph.refusalOf`, `MicrosoftGraph.GraphSendPayload` | The core-message to `sendMail` mapping, and what Graph can't send. |
| `ClientCredentials.make(input)` | A cached access token by the OAuth 2.0 client credentials grant. |

## Documentation

- [Microsoft Graph reference](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/microsoft-graph.md): tokens and permissions, message mapping, limits, errors, testing.
- [Core reference](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/core.md)
- [Repository README](https://github.com/thomasfosterau/effect-connect/blob/trunk/README.md)

## License

[MIT](https://github.com/thomasfosterau/effect-connect/blob/trunk/LICENSE.md)
