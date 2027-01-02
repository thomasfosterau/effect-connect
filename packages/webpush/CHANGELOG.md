# @thomasfosterau/effect-connect-webpush

## 0.19.0

### Patch Changes

- Updated dependencies [[`299b7b9`](https://github.com/thomasfosterau/effect-connect/commit/299b7b91a8c48844a0d598b6d636c992108f7733), [`ad74cfd`](https://github.com/thomasfosterau/effect-connect/commit/ad74cfdad5166fe085935ea2946e86112ad079c1)]:
  - @thomasfosterau/effect-connect@0.19.0

## 0.18.1

### Patch Changes

- [#357](https://github.com/thomasfosterau/effect-connect/pull/357) [`ee27106`](https://github.com/thomasfosterau/effect-connect/commit/ee271061c9564fbbb299fc89050f232caaa3eae8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Bundlers now drop the parts of the library an app doesn't use: `dist/` has one file per module, and the calls each makes while loading are marked pure.
- Updated dependencies [[`ee27106`](https://github.com/thomasfosterau/effect-connect/commit/ee271061c9564fbbb299fc89050f232caaa3eae8)]:
  - @thomasfosterau/effect-connect@0.18.1

## 0.18.0

### Patch Changes

- [#355](https://github.com/thomasfosterau/effect-connect/pull/355) [`a7dbc74`](https://github.com/thomasfosterau/effect-connect/commit/a7dbc7438783be1b3c98b33861e6f202eb9d1cb0) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Spell out the one-letter parameter names in the declarations and doc comments, so an editor shows what each argument is. Behaviour is unchanged.
- Updated dependencies [[`3860c21`](https://github.com/thomasfosterau/effect-connect/commit/3860c216a9e2a09f542573febd1881a9e9df2aac), [`a7dbc74`](https://github.com/thomasfosterau/effect-connect/commit/a7dbc7438783be1b3c98b33861e6f202eb9d1cb0)]:
  - @thomasfosterau/effect-connect@0.18.0

## 0.17.0

### Patch Changes

- Updated dependencies []:
  - @thomasfosterau/effect-connect@0.17.0

## 0.16.0

### Patch Changes

- Updated dependencies []:
  - @thomasfosterau/effect-connect@0.16.0

## 0.15.0

### Patch Changes

- Updated dependencies [[`02d0102`](https://github.com/thomasfosterau/effect-connect/commit/02d01025124cc5e805a55ca87039908f61417769), [`337ab9e`](https://github.com/thomasfosterau/effect-connect/commit/337ab9ed8d91017f264428ffe72b0d7cb5e19641), [`539d6fa`](https://github.com/thomasfosterau/effect-connect/commit/539d6faa6a043e4e71a4328b6293d71306298b48)]:
  - @thomasfosterau/effect-connect@0.15.0

## 0.14.0

### Minor Changes

- [#309](https://github.com/thomasfosterau/effect-connect/pull/309) [`78e7ca7`](https://github.com/thomasfosterau/effect-connect/commit/78e7ca7bc84183fdc2992421781776ea36215500) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Send errors say why they failed. `EmailSendError`, `SmsSendError`, `WhatsAppSendError` and `PushSendError` keep their tags and gain a tagged `reason`: `TransportFailure` (no answer, or a timeout), `Rejected` (the vendor refused: `status`, `rateLimited`, `retryAfter`), `UnexpectedResponse` (an answer the provider could not use, or a refused redirect), `EncodeFailure` (the request could not be built) or `Refused` (refused before any request). Handle one with `Effect.catchReason("EmailSendError", "Rejected", …)`.
  
  Breaking: the errors' own `status`, `rateLimited` and `retryAfter` fields are gone, and the encoded error changes with them.
  
  - `error.status` → `Errors.statusOf(error)`.
  - `error.rateLimited` / `error.retryAfter` → the `Rejected` reason's fields; `Errors.isRateLimited`, `Errors.retryAfterSchedule` and `Errors.isGone` read them as before.
  - `new EmailSendError({ provider, message, status })` → `new EmailSendError({ provider, message, reason: new Errors.Rejected({ status }) })`, or `new Errors.TransportFailure()` where `status` was `none` for want of an answer.
  - An encoded error queued by an earlier version no longer decodes: drain queues that carry send errors before upgrading.
  
  `Http.requestFailureReason` and `Http.rejectedReason` build the reasons for a provider.

- [#323](https://github.com/thomasfosterau/effect-connect/pull/323) [`12c76cb`](https://github.com/thomasfosterau/effect-connect/commit/12c76cb496d18181070a7f7f865bd6f6291986db) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Typed message models. `EmailMessage`, `SmsMessage` and `PushMessage` are now `Schema.Class`es, the WhatsApp messages are `Schema.TaggedClass`es (`WhatsAppTextMessage`, `WhatsAppTemplateMessage`), and `EmailAddress`, `PhoneNumber` and `SmsSender` are branded strings, so a message that reaches a provider has been checked. The JSON wire format is unchanged: a message stored in a queue or an outbox decodes as before.
  
  Migrating:
  
  - Build messages with their constructors instead of object literals: `new Email.EmailMessage({ ... })`, `new Sms.SmsMessage({ ... })`, `new Push.PushMessage({ ... })`, `new WhatsApp.WhatsAppTemplateMessage({ to, template })` (no `_tag`). A constructor throws on an invalid message; `EmailMessage.makeEffect` fails instead. Untrusted input still goes through `decodeEmailMessage` and the other decoders.
  - Wrap addresses: `Email.EmailAddress.make("ada@example.com")`, `Sms.PhoneNumber.make("+61412345678")`. `Suppression`, `Unsubscribe.headers`, `Delivery` recipients and `EmailTemplate`'s envelope take the branded types too.
  - `Attachment.content` is a `Uint8Array` in code (still base64 on the wire). Pass the bytes, not base64 text.
  - `EmailTemplate.toMessage` now fails `EmailTemplateError` when the rendered message is invalid (an address or header the schema refuses), rather than handing the provider an unchecked message.

### Patch Changes

- Updated dependencies [[`d0a6f8f`](https://github.com/thomasfosterau/effect-connect/commit/d0a6f8f88e7aa3fd57b5d105f10c6bca85cd6864), [`4555e6e`](https://github.com/thomasfosterau/effect-connect/commit/4555e6ea2e1547e4a65aee6814bba411dc0057a4), [`9a1b799`](https://github.com/thomasfosterau/effect-connect/commit/9a1b79988cbf550507afd50f2d799e19804f202a), [`17d0840`](https://github.com/thomasfosterau/effect-connect/commit/17d08409abdc405ac8652c7b6441caaeec4b3fbc), [`78e7ca7`](https://github.com/thomasfosterau/effect-connect/commit/78e7ca7bc84183fdc2992421781776ea36215500), [`e6519de`](https://github.com/thomasfosterau/effect-connect/commit/e6519de19ed78f96559c3fbbfab1132d9d465099), [`12c76cb`](https://github.com/thomasfosterau/effect-connect/commit/12c76cb496d18181070a7f7f865bd6f6291986db), [`01e887e`](https://github.com/thomasfosterau/effect-connect/commit/01e887e1ebfdc9461a2eb23a31bbd6f9a7f2ec4f), [`25c6cb0`](https://github.com/thomasfosterau/effect-connect/commit/25c6cb0f6751e88a367a25a71ab6f0b889d50dc4), [`4e533cb`](https://github.com/thomasfosterau/effect-connect/commit/4e533cbb7725fdd9daf2be64e14346647048a4fa)]:
  - @thomasfosterau/effect-connect@0.14.0

## 0.13.0

### Patch Changes

- Updated dependencies [[`ce0a104`](https://github.com/thomasfosterau/effect-connect/commit/ce0a1041e95ae5bca0a5e5d8f47949f012332fbe)]:
  - @thomasfosterau/effect-connect@0.13.0

## 0.12.0

### Minor Changes

- [#299](https://github.com/thomasfosterau/effect-connect/pull/299) [`cd5780b`](https://github.com/thomasfosterau/effect-connect/commit/cd5780b712b8743b9f7b508ef1cead229859d389) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add the `effect_connect_sends_total` counter for accepted, rejected, unreachable and dropped sends, partitioned only by channel, provider and outcome.

- [#301](https://github.com/thomasfosterau/effect-connect/pull/301) [`c7dafa7`](https://github.com/thomasfosterau/effect-connect/commit/c7dafa76216c9cb3f087f959f13b809e54933b45) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add an optional `timeout` (`Duration.Input`) to the Resend, Twilio and Web Push literal provider configs. The timeout covers the HTTP request and response body processing, fails as the provider's `*SendError` with `status: none`, and never retries; callers choose `Effect.retry` around the send or `HttpClient.retryTransient` on the provided client for transient request failures.

### Patch Changes

- Updated dependencies [[`cd5780b`](https://github.com/thomasfosterau/effect-connect/commit/cd5780b712b8743b9f7b508ef1cead229859d389), [`c7dafa7`](https://github.com/thomasfosterau/effect-connect/commit/c7dafa76216c9cb3f087f959f13b809e54933b45)]:
  - @thomasfosterau/effect-connect@0.12.0

## 0.11.0

### Minor Changes

- [#294](https://github.com/thomasfosterau/effect-connect/pull/294) [`9f8abc9`](https://github.com/thomasfosterau/effect-connect/commit/9f8abc944b66e51ac437000f0cbb695d3430a4fb) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Web Push. The core gains a `PushService` channel (`Push`, `PushService`, `Errors.PushSendError` with `gone`, `Errors.PushValidationError`, `Errors.isGone`) and `Http.discardBody`, for a provider that needs nothing from a 2xx body. The new `@thomasfosterau/effect-connect-webpush` package sends to browser push subscriptions with RFC 8291 payload encryption and RFC 8292 VAPID on `effect/crypto`, with `layer`, `layerConfig`, `noop`, `resolveTransport(env)` and `Vapid.generateKeys`. Its `effect` peer floor is `^4.1.1`, for `effect/jose`'s `Jwt`.

### Patch Changes

- Updated dependencies [[`cd85f56`](https://github.com/thomasfosterau/effect-connect/commit/cd85f5669435c198e790c9444dc65070d064680d), [`fe5853b`](https://github.com/thomasfosterau/effect-connect/commit/fe5853be541d78d5d21db023b0a19b274f553b95), [`cbaf897`](https://github.com/thomasfosterau/effect-connect/commit/cbaf897dc6d74f15effbd2256f71c8f0d3b022a6), [`9e47992`](https://github.com/thomasfosterau/effect-connect/commit/9e479928485a62f4d3276fff395e54e47c5a1e0e), [`227fb14`](https://github.com/thomasfosterau/effect-connect/commit/227fb14e9c074a44911b8cf27e047ae9d89aaa8b), [`9f8abc9`](https://github.com/thomasfosterau/effect-connect/commit/9f8abc944b66e51ac437000f0cbb695d3430a4fb)]:
  - @thomasfosterau/effect-connect@0.11.0
