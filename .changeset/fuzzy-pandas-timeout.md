---
"@thomasfosterau/effect-connect": minor
"@thomasfosterau/effect-connect-resend": minor
"@thomasfosterau/effect-connect-twilio": minor
"@thomasfosterau/effect-connect-webpush": minor
---

Add an optional `timeout` (`Duration.Input`) to the Resend, Twilio and Web Push literal provider configs. The timeout covers the HTTP request and response body processing, fails as the provider's `*SendError` with `status: none`, and never retries; callers choose `Effect.retry` around the send or `HttpClient.retryTransient` on the provided client for transient request failures.
