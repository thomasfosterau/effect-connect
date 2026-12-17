---
"@thomasfosterau/effect-connect": minor
"@thomasfosterau/effect-connect-webpush": minor
---

Web Push. The core gains a `PushService` channel (`Push`, `PushService`, `Errors.PushSendError` with `gone`, `Errors.PushValidationError`, `Errors.isGone`) and `Http.discardBody`, for a provider that needs nothing from a 2xx body. The new `@thomasfosterau/effect-connect-webpush` package sends to browser push subscriptions with RFC 8291 payload encryption and RFC 8292 VAPID on `effect/crypto`, with `layer`, `layerConfig`, `noop`, `resolveTransport(env)` and `Vapid.generateKeys`. Its `effect` peer floor is `^4.1.1`, for `effect/jose`'s `Jwt`.
