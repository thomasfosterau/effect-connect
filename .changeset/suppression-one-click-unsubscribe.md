---
"@thomasfosterau/effect-connect": minor
---

Suppression list and RFC 8058 one-click unsubscribe. `Suppression.SuppressionList` (with `layerMemory`) records who must not be mailed per stream, and `Dispatch.handle` honours it when it is in context: suppressed `cc` and `bcc` recipients are dropped, and an email whose every `to` recipient is suppressed is recorded `rejected` with the new `suppressed` outcome, without reaching the provider. `Message.email(message, { stream })` names the stream. `Dispatch.recordDelivery` suppresses the recipients of permanent bounces and complaints on every stream. `Unsubscribe.headers` builds the `List-Unsubscribe` and `List-Unsubscribe-Post` headers with an AES-256-GCM sealed token, and `Unsubscribe.handler` is the POST-only endpoint that honours them. The core now uses `effect/crypto`, so it needs `effect` 4.1 or later.
