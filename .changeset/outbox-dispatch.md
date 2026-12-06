---
"@thomasfosterau/effect-connect": minor
---

Add `./Message` and `./Dispatch`, subpaths that send from the effect-domain outbox: a `Message` aggregate recording each email, SMS or WhatsApp send and its delivery status, and `Dispatch.make(route)`, the consumer that sends what an application's events ask for once per message. `@thomasfosterau/effect-domain` is a new optional peer, needed only by these two subpaths. `EmailMessage` gains an optional `idempotencyKey`, which `Dispatch` sets to the message id.
