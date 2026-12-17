---
"@thomasfosterau/effect-connect-cloudflare-email": minor
"@thomasfosterau/effect-connect-alchemy-cloudflare": minor
---

A new provider, `@thomasfosterau/effect-connect-cloudflare-email`: the `EmailService` over a Worker's Cloudflare Email Service (`send_email`) binding, with its limits checked before sending, every documented error code mapped onto an `EmailSendError` (`rateLimited` for the rate and daily limits), and the service's sending events from a Cloudflare Queue decoded into the core's `DeliveryEvent`s (`Events.decodeEvents`). `@thomasfosterau/effect-connect-alchemy-cloudflare` adds `CloudflareEmail.cloudflareEmailBindings`, which binds a `Cloudflare.Email.SendEmail` as `EMAIL`.
