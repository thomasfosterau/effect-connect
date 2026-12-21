---
"@thomasfosterau/effect-connect": minor
"@thomasfosterau/effect-connect-resend": minor
"@thomasfosterau/effect-connect-twilio": minor
"@thomasfosterau/effect-connect-webpush": minor
"@thomasfosterau/effect-connect-cloudflare-email": minor
---

Send errors say why they failed. `EmailSendError`, `SmsSendError`, `WhatsAppSendError` and `PushSendError` keep their tags and gain a tagged `reason`: `TransportFailure` (no answer, or a timeout), `Rejected` (the vendor refused: `status`, `rateLimited`, `retryAfter`), `UnexpectedResponse` (an answer the provider could not use, or a refused redirect), `EncodeFailure` (the request could not be built) or `Refused` (refused before any request). Handle one with `Effect.catchReason("EmailSendError", "Rejected", …)`.

Breaking: the errors' own `status`, `rateLimited` and `retryAfter` fields are gone, and the encoded error changes with them.

- `error.status` → `Errors.statusOf(error)`.
- `error.rateLimited` / `error.retryAfter` → the `Rejected` reason's fields; `Errors.isRateLimited`, `Errors.retryAfterSchedule` and `Errors.isGone` read them as before.
- `new EmailSendError({ provider, message, status })` → `new EmailSendError({ provider, message, reason: new Errors.Rejected({ status }) })`, or `new Errors.TransportFailure()` where `status` was `none` for want of an answer.
- An encoded error queued by an earlier version no longer decodes: drain queues that carry send errors before upgrading.

`Http.requestFailureReason` and `Http.rejectedReason` build the reasons for a provider.
