---
"@thomasfosterau/effect-connect-microsoft-graph": minor
---

Add `@thomasfosterau/effect-connect-microsoft-graph`: an `EmailService` that sends from Exchange Online and Microsoft 365 mailboxes through Microsoft Graph's `sendMail`. `MicrosoftGraph.layer` takes an access token as an effect, `MicrosoftGraph.layerClientCredentials` gets and caches an application's own, and `resolveTransport(env)`, `layerConfig` and `noop` work as in the other providers. Sending only: it doesn't read mail.
