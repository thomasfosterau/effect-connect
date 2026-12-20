---
"@thomasfosterau/effect-connect": minor
---

Add Ref-backed `layerRecording()` test layers for every channel. Each layer build has independent state and provides an `EmailRecording`, `SmsRecording`, `WhatsAppRecording` or `PushRecording` service; read messages in send order with the corresponding module's `sent` Effect. Concurrent sends receive atomic `recorded-<n>` ids.

The caller-owned array overload is deprecated and remains for one release. Migrate `layerRecording(sent)` to `layerRecording()` and replace direct array reads with `yield* EmailService.sent` (or `SmsService.sent`, `WhatsAppService.sent`, `PushService.sent`) inside the layer's context.
