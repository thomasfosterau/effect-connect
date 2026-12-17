---
"@thomasfosterau/effect-connect": minor
"@thomasfosterau/effect-connect-resend": minor
"@thomasfosterau/effect-connect-twilio": minor
---

Verified delivery webhooks. The core's new `Delivery` module is the provider-neutral delivery report (`DeliveryEvent`: `Delivered`, `Bounced`, `Complained`, `Failed`) and `WebhookVerificationError`, and `Dispatch.recordDelivery` records an event on the outbox's `Message`. `Resend.Webhook` verifies Resend's Svix signatures (with a timestamp tolerance and secret rotation) and `Twilio.Webhook` verifies `X-Twilio-Signature` (form and JSON bodies, and shared signing keys), each decoding the payload into `DeliveryEvent`s only after the signature checks out, with an `effect/http` handler that answers 204, 400 or 401. Twilio's config takes a `statusCallback` (`TWILIO_STATUS_CALLBACK`) that each send passes on. The webhook modules use `effect/crypto`, so the Resend and Twilio packages now need `effect` 4.1 or later.
