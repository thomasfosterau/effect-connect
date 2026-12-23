# `@thomasfosterau/effect-connect-microsoft-graph`

Detail for the [package README](../packages/microsoft-graph/README.md): the [core](./core.md)'s `EmailService` over Microsoft Graph's [`sendMail`](https://learn.microsoft.com/en-us/graph/api/user-sendmail), for Exchange Online and Microsoft 365. It sends only; it doesn't read mail.

## Access tokens

Every send needs a token with the `Mail.Send` permission. There are two ways to give one.

**An application's own token**, with no signed-in user: `MicrosoftGraph.layerClientCredentials` takes the app registration's `tenantId`, `clientId` and `clientSecret`, and the `user` (id or user principal name) whose mailbox it sends from. It asks Microsoft Entra ID for a token by the [client credentials grant](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow) and reuses it until five minutes before it expires. The registration needs the `Mail.Send` _application_ permission with admin consent. That permission covers every mailbox in the tenant, so restrict it in Exchange to the ones it should send from.

**A token you supply**, such as a signed-in user's: `MicrosoftGraph.layer` takes `accessToken`, an effect it runs before every send. Refresh and cache the token inside it. Without a `user` the mail goes from the token's own mailbox (`/me/sendMail`).

```ts
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { Errors } from "@thomasfosterau/effect-connect";
import { MicrosoftGraph } from "@thomasfosterau/effect-connect-microsoft-graph";

// Your token store: the current access token, refreshed when it is stale.
declare const currentToken: Effect.Effect<Redacted.Redacted, Errors.EmailSendError>;

const EmailLive = MicrosoftGraph.layer({ accessToken: currentToken });
```

For a certificate or a federated credential rather than a secret, get the token yourself and use `layer`. `ClientCredentials.make` is the token effect `layerClientCredentials` uses, on its own.

The message's `from` must be the mailbox itself or an address it has permission to send as.

## Environment

`MicrosoftGraph.layerConfig` (through `effect/Config`) and `MicrosoftGraph.resolveTransport(env)` (a Worker's bindings) read `MICROSOFT_GRAPH_TENANT_ID`, `MICROSOFT_GRAPH_CLIENT_ID`, `MICROSOFT_GRAPH_CLIENT_SECRET` and `MICROSOFT_GRAPH_USER`. All four are required: `layerConfig` fails at construction without one, and `resolveTransport` falls back to `MicrosoftGraph.noop`, which succeeds without sending and logs the subject only. That is safe only while the mail is advisory.

The token lives as long as the layer. A Worker that calls `resolveTransport(env)` on every request asks for a token on every request that sends.

## National clouds

Pass both hosts; the token's scope follows `baseUrl`. See Microsoft's [list of endpoints](https://learn.microsoft.com/en-us/graph/deployments).

```ts
MicrosoftGraph.layerClientCredentials({
  tenantId,
  clientId,
  clientSecret,
  user,
  baseUrl: "https://graph.microsoft.us",
  loginUrl: "https://login.microsoftonline.us",
});
```

Neither host is ever read from the environment, and the layer dies unless each is `https:` (or `http:` on a loopback host).

## Message mapping

| Core `EmailMessage` | Graph `message` |
| --- | --- |
| `from`, `to`, `cc`, `bcc`, `replyTo` | `from`, `toRecipients`, `ccRecipients`, `bccRecipients`, `replyTo`, as `{ emailAddress: { address, name } }` |
| `subject` | `subject` |
| `html`, `text` | `body`: the HTML when there is one, else the text. Graph takes one body, so with both the `text` is left out |
| `headers` | `internetMessageHeaders`: at most five, each starting with `x-` |
| `attachments` | `attachments`, as `fileAttachment`s; one with a `contentId` is inline |
| `template` | refused: Graph has no stored templates |
| `tags`, `idempotencyKey` | left out: Graph has neither, so a retried send can deliver twice |

`saveToSentItems: false` stops Exchange keeping a copy in Sent Items, which it does by default.

**`List-Unsubscribe` can't be sent.** Graph refuses any custom header that doesn't start with `x-`, so a message with one (as the core's `Unsubscribe` adds) fails before any request rather than going out without it. Send bulk mail that needs it through another provider.

Graph refuses a request over about 4 MB, attachments and their base64 included, with a 413.

## Results and errors

Graph answers `202 Accepted` with no body, so a result's `id` is always `none`, and the message is only queued: a later bounce arrives in the mailbox as mail.

| `EmailSendError` reason | When |
| --- | --- |
| `Refused` | Graph can't send the message (above); no request was made |
| `Rejected` | Graph refused the send, or Entra the token request (the `message` says which), with its status and `Retry-After` |
| `UnexpectedResponse` | a redirect, which is never followed, or a token answer that isn't one |
| `TransportFailure` | no answer, or the `timeout` passed |

An error holds at most 200 characters of the response and never the token or the client secret. It has no `cause`, since the failed request holds them. Nothing is retried: use `Effect.retry` around the send, with `Errors.retryAfterSchedule` for a 429.

## Batches

Graph has no batch send, and Exchange limits how many requests one mailbox takes at once, so `sendBatch` sends one message at a time and stops at the first failure; the messages after it are not sent.

## Testing a consumer

Provide `EmailService.EmailService.layerRecording()` from the core and read the messages through `EmailService.Recording`'s `sent` effect. To exercise this package, provide `FetchHttpClient.layer` with a stub `Fetch` that answers 202.
