---
"@thomasfosterau/effect-connect-resend": minor
---

`send` passes an `EmailMessage`'s `idempotencyKey` as Resend's `Idempotency-Key` header, so a retried send within 24 hours goes once. `sendBatch` sends no key.
