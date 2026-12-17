---
"@thomasfosterau/effect-connect": minor
"@thomasfosterau/effect-connect-resend": minor
"@thomasfosterau/effect-connect-twilio": minor
---

Harden sending.

- `EmailMessage` refuses line breaks and control characters in `subject`, custom header values and attachment `filename` / `contentType`, and custom header names that aren't RFC 5322 field names or that a provider sets itself (`from`, `to`, `subject`, `content-type`, …). Strip line breaks from user-supplied subjects before sending.
- `idempotencyKey` is at most 256 characters. Resend hashes a longer key (`Email.fitIdempotencyKey`), and `sendBatch` now sends `Email.batchIdempotencyKey` over its messages' keys; a batch that mixes keyed and unkeyed messages fails before any request.
- `RESEND_BASE_URL` and `TWILIO_BASE_URL` are no longer read: `layerConfig` always talks to the vendor's own host. A `baseUrl` passed to `layer` must be https, or http on a loopback host (`Http.isSafeBaseUrl`), or the layer dies.
- Send results carry `dropped: true` when a no-op transport dropped the message. `Dispatch` records that as a failure, not a send, and fails `ChannelUnavailable`, so the message goes out once a credential is bound.
- `Dispatch` treats a permanent rejection (a 4xx other than 408, 409, 425 and 429; `Dispatch.isPermanentStatus`) as final: the message is recorded `rejected`, never retried, and the entry moves on. `SendFailed` gains `status`, `Message.Status` gains `"rejected"` and `Dispatched.outcome` gains `"rejected"`.
