---
"@thomasfosterau/effect-connect": minor
"@thomasfosterau/effect-connect-resend": minor
"@thomasfosterau/effect-connect-twilio": minor
"@thomasfosterau/effect-connect-webpush": minor
"@thomasfosterau/effect-connect-cloudflare-email": minor
---

Typed message models. `EmailMessage`, `SmsMessage` and `PushMessage` are now `Schema.Class`es, the WhatsApp messages are `Schema.TaggedClass`es (`WhatsAppTextMessage`, `WhatsAppTemplateMessage`), and `EmailAddress`, `PhoneNumber` and `SmsSender` are branded strings, so a message that reaches a provider has been checked. The JSON wire format is unchanged: a message stored in a queue or an outbox decodes as before.

Migrating:

- Build messages with their constructors instead of object literals: `new Email.EmailMessage({ ... })`, `new Sms.SmsMessage({ ... })`, `new Push.PushMessage({ ... })`, `new WhatsApp.WhatsAppTemplateMessage({ to, template })` (no `_tag`). A constructor throws on an invalid message; `EmailMessage.makeEffect` fails instead. Untrusted input still goes through `decodeEmailMessage` and the other decoders.
- Wrap addresses: `Email.EmailAddress.make("ada@example.com")`, `Sms.PhoneNumber.make("+61412345678")`. `Suppression`, `Unsubscribe.headers`, `Delivery` recipients and `EmailTemplate`'s envelope take the branded types too.
- `Attachment.content` is a `Uint8Array` in code (still base64 on the wire). Pass the bytes, not base64 text.
- `EmailTemplate.toMessage` now fails `EmailTemplateError` when the rendered message is invalid (an address or header the schema refuses), rather than handing the provider an unchecked message.
