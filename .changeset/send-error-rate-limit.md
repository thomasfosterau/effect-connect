---
"@thomasfosterau/effect-connect": minor
"@thomasfosterau/effect-connect-resend": minor
"@thomasfosterau/effect-connect-twilio": minor
---

Send errors say when a provider refused for rate. `EmailSendError`, `SmsSendError` and `WhatsAppSendError` gain `rateLimited` and `retryAfter` (the wait the vendor's `Retry-After` asked for, seconds or HTTP date). Resend and Twilio fill them on a refusal. New in core: `Errors.isRateLimited`, `Errors.retryAfterSchedule` (a retry schedule that waits what the vendor asked, falling back otherwise), `Errors.SendError`, and `Http.parseRetryAfter` / `Http.rateLimitOf` for providers.
