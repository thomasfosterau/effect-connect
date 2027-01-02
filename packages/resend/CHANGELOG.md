# @thomasfosterau/effect-connect-resend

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

- [#292](https://github.com/thomasfosterau/effect-connect/pull/292) [`fe5853b`](https://github.com/thomasfosterau/effect-connect/commit/fe5853be541d78d5d21db023b0a19b274f553b95) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `Mime`, which serialises an `EmailMessage` as RFC 5322 / MIME bytes (alternative, related and mixed parts, quoted-printable bodies, RFC 2047 and RFC 2231 encoding, CRLF line ends, no `Bcc`), and `Preview.layerFiles(directory)`, a development `EmailService` that writes each message to `<message-id>.eml`. An attachment can now carry a `contentId`, which makes it inline; Resend sends it as `content_id`.

- [#279](https://github.com/thomasfosterau/effect-connect/pull/279) [`cbaf897`](https://github.com/thomasfosterau/effect-connect/commit/cbaf897dc6d74f15effbd2256f71c8f0d3b022a6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Send errors say when a provider refused for rate. `EmailSendError`, `SmsSendError` and `WhatsAppSendError` gain `rateLimited` and `retryAfter` (the wait the vendor's `Retry-After` asked for, seconds or HTTP date). Resend and Twilio fill them on a refusal. New in core: `Errors.isRateLimited`, `Errors.retryAfterSchedule` (a retry schedule that waits what the vendor asked, falling back otherwise), `Errors.SendError`, and `Http.parseRetryAfter` / `Http.rateLimitOf` for providers.

- [#288](https://github.com/thomasfosterau/effect-connect/pull/288) [`227fb14`](https://github.com/thomasfosterau/effect-connect/commit/227fb14e9c074a44911b8cf27e047ae9d89aaa8b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Verified delivery webhooks. The core's new `Delivery` module is the provider-neutral delivery report (`DeliveryEvent`: `Delivered`, `Bounced`, `Complained`, `Failed`) and `WebhookVerificationError`, and `Dispatch.recordDelivery` records an event on the outbox's `Message`. `Resend.Webhook` verifies Resend's Svix signatures (with a timestamp tolerance and secret rotation) and `Twilio.Webhook` verifies `X-Twilio-Signature` (form and JSON bodies, and shared signing keys), each decoding the payload into `DeliveryEvent`s only after the signature checks out, with an `effect/http` handler that answers 204, 400 or 401. Twilio's config takes a `statusCallback` (`TWILIO_STATUS_CALLBACK`) that each send passes on. The webhook modules use `effect/crypto`, so the Resend and Twilio packages now need `effect` 4.1 or later.

### Patch Changes

- [#285](https://github.com/thomasfosterau/effect-connect/pull/285) [`cd85f56`](https://github.com/thomasfosterau/effect-connect/commit/cd85f5669435c198e790c9444dc65070d064680d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Apply Effect v4 idioms across the core and the providers. No public signature or serialised shape changes.
  
  - `truncateUpstreamBody` counts code points, so a vendor body cut at `UPSTREAM_BODY_LIMIT` never ends in half a surrogate pair.
  - Every channel's send and validation errors are built from one shared field set; their tags and encoded JSON are unchanged.
  - Resend redacts its API key from a rejection body that echoes it, as Twilio already does for its token.
  - Resend's and Twilio's request spans carry `effect_connect.provider` and `http.response.status_code`, never a recipient, subject or body.
- Updated dependencies [[`cd85f56`](https://github.com/thomasfosterau/effect-connect/commit/cd85f5669435c198e790c9444dc65070d064680d), [`fe5853b`](https://github.com/thomasfosterau/effect-connect/commit/fe5853be541d78d5d21db023b0a19b274f553b95), [`cbaf897`](https://github.com/thomasfosterau/effect-connect/commit/cbaf897dc6d74f15effbd2256f71c8f0d3b022a6), [`9e47992`](https://github.com/thomasfosterau/effect-connect/commit/9e479928485a62f4d3276fff395e54e47c5a1e0e), [`227fb14`](https://github.com/thomasfosterau/effect-connect/commit/227fb14e9c074a44911b8cf27e047ae9d89aaa8b), [`9f8abc9`](https://github.com/thomasfosterau/effect-connect/commit/9f8abc944b66e51ac437000f0cbb695d3430a4fb)]:
  - @thomasfosterau/effect-connect@0.11.0

## 0.10.0

### Minor Changes

- [#276](https://github.com/thomasfosterau/effect-connect/pull/276) [`5161a6e`](https://github.com/thomasfosterau/effect-connect/commit/5161a6ed7647627821f061949cdad08b99f48d37) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Harden sending.
  
  - `EmailMessage` refuses line breaks and control characters in `subject`, custom header values and attachment `filename` / `contentType`, and custom header names that aren't RFC 5322 field names or that a provider sets itself (`from`, `to`, `subject`, `content-type`, …). Strip line breaks from user-supplied subjects before sending.
  - `idempotencyKey` is at most 256 characters. Resend hashes a longer key (`Email.fitIdempotencyKey`), and `sendBatch` now sends `Email.batchIdempotencyKey` over its messages' keys; a batch that mixes keyed and unkeyed messages fails before any request.
  - `RESEND_BASE_URL` and `TWILIO_BASE_URL` are no longer read: `layerConfig` always talks to the vendor's own host. A `baseUrl` passed to `layer` must be https, or http on a loopback host (`Http.isSafeBaseUrl`), or the layer dies.
  - Send results carry `dropped: true` when a no-op transport dropped the message. `Dispatch` records that as a failure, not a send, and fails `ChannelUnavailable`, so the message goes out once a credential is bound.
  - `Dispatch` treats a permanent rejection (a 4xx other than 408, 409, 425 and 429; `Dispatch.isPermanentStatus`) as final: the message is recorded `rejected`, never retried, and the entry moves on. `SendFailed` gains `status`, `Message.Status` gains `"rejected"` and `Dispatched.outcome` gains `"rejected"`.

### Patch Changes

- Updated dependencies [[`5161a6e`](https://github.com/thomasfosterau/effect-connect/commit/5161a6ed7647627821f061949cdad08b99f48d37)]:
  - @thomasfosterau/effect-connect@0.10.0

## 0.9.0

### Patch Changes

- [#266](https://github.com/thomasfosterau/effect-connect/pull/266) [`39b4e94`](https://github.com/thomasfosterau/effect-connect/commit/39b4e943d69c8bdf5d985e39709a1d797c5945e9) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Email.EmailAddress` is stricter: the local part must be an unquoted dot-string (`atext` words joined by single dots, non-ASCII allowed) and the domain dotted labels of letters, digits and inner hyphens (IDN labels in Unicode allowed). Addresses holding whitespace, control characters or an address-list special (`<`, `>`, `,`, `;`, `:`, `"`, `(`, `)`, `[`, `]`, `\`), quoted local parts, domain literals (`a@[192.0.2.1]`), and leading, trailing or doubled dots now fail to decode, so an address can't smuggle a second recipient into a provider's header.
  
  Migration: an address that decoded before and now fails is one no supported provider accepts as a single mailbox. If you decode user input, surface the `EmailValidationError` as before; if you build messages from stored addresses, re-validate them with `Schema.decodeUnknownEffect(Email.EmailAddress)` before relying on them.
  
  The core gains `Email.formatAddress`, the `Name <address>` writer that quotes a display name that isn't a plain phrase; Resend's `formatAddress` is now that function, unchanged in behaviour.
- Updated dependencies [[`39b4e94`](https://github.com/thomasfosterau/effect-connect/commit/39b4e943d69c8bdf5d985e39709a1d797c5945e9), [`39b4e94`](https://github.com/thomasfosterau/effect-connect/commit/39b4e943d69c8bdf5d985e39709a1d797c5945e9)]:
  - @thomasfosterau/effect-connect@0.9.0

## 0.8.0

### Patch Changes

- [#259](https://github.com/thomasfosterau/effect-connect/pull/259) [`f9a1671`](https://github.com/thomasfosterau/effect-connect/commit/f9a167149402d13a31640b52ae1f866187db8446) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Display names can no longer add a recipient. The Resend provider now writes a display name that isn't a plain phrase (one holding `,`, `<`, `;`, `"`, `.` and the like) as an RFC 5322 quoted-string, escaping `\` and `"`, so `a, b <c@d.e>` stays one address; control characters in a name become spaces, and an empty name gives the bare address. The core's `Recipient.name` is now the new `DisplayName` schema, which rejects control characters (CR, LF, tab, the rest of Unicode `Cc`) and U+2028 / U+2029: a message whose decoded recipient name holds one now fails with `EmailValidationError` instead of decoding.
- Updated dependencies [[`f9a1671`](https://github.com/thomasfosterau/effect-connect/commit/f9a167149402d13a31640b52ae1f866187db8446)]:
  - @thomasfosterau/effect-connect@0.8.0

## 0.7.0

### Minor Changes

- [#243](https://github.com/thomasfosterau/effect-connect/pull/243) [`6e5ae68`](https://github.com/thomasfosterau/effect-connect/commit/6e5ae6884140a7d2e024681cf0ae26a3643fc535) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `send` passes an `EmailMessage`'s `idempotencyKey` as Resend's `Idempotency-Key` header, so a retried send within 24 hours goes once. `sendBatch` sends no key.

### Patch Changes

- Updated dependencies [[`6e5ae68`](https://github.com/thomasfosterau/effect-connect/commit/6e5ae6884140a7d2e024681cf0ae26a3643fc535)]:
  - @thomasfosterau/effect-connect@0.7.0

## 0.6.0

### Minor Changes

- [#225](https://github.com/thomasfosterau/effect-connect/pull/225) [`929d1dd`](https://github.com/thomasfosterau/effect-connect/commit/929d1dd5cc6ba7619bf9f7e550107e4799b654df) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The package root now exports two namespaces, `Resend` and `ResendConfig`, instead of their members flat. `layer`, `layerConfig`, `resolveTransport`, `apiKeyFromEnv` and `ResendEnv`, which were defined on the root alone, move into the `Resend` module (and so the `./Resend` subpath).
  
  Migration: `import * as Resend from "@thomasfosterau/effect-connect-resend"` becomes `import { Resend } from "@thomasfosterau/effect-connect-resend"`; `Resend.layer`, `Resend.resolveTransport`, `Resend.noop` and `Resend.toResendPayload` read as before. A named root import such as `import { resolveTransport } from "@thomasfosterau/effect-connect-resend"` becomes `Resend.resolveTransport`, or the same named import from `@thomasfosterau/effect-connect-resend/Resend`. `ResendConfig`, `ResendConfigInput` and `DEFAULT_BASE_URL` are `ResendConfig.*`.

### Patch Changes

- [#185](https://github.com/thomasfosterau/effect-connect/pull/185) [`ec80a94`](https://github.com/thomasfosterau/effect-connect/commit/ec80a94f90d9580f2d7abda8999bf3643a73d7ce) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `rejectionMessage` now reads only a bounded prefix of a vendor's error body and cancels the rest, so a huge or never-ending error body is no longer buffered whole before it is truncated. The message is unchanged: the status, then at most 200 characters with any secrets redacted. A failed read or cancel still leaves the status.
- Updated dependencies [[`ec80a94`](https://github.com/thomasfosterau/effect-connect/commit/ec80a94f90d9580f2d7abda8999bf3643a73d7ce), [`929d1dd`](https://github.com/thomasfosterau/effect-connect/commit/929d1dd5cc6ba7619bf9f7e550107e4799b654df), [`23ecaa8`](https://github.com/thomasfosterau/effect-connect/commit/23ecaa86e1e18aa47d1057faec5e6ad198a7c489), [`8ad498f`](https://github.com/thomasfosterau/effect-connect/commit/8ad498f982daaf7ef367ea617e047902c98f3e2c)]:
  - @thomasfosterau/effect-connect@0.6.0

## 0.5.0

### Minor Changes

- [#196](https://github.com/thomasfosterau/effect-connect/pull/196) [`a5da9a1`](https://github.com/thomasfosterau/effect-connect/commit/a5da9a166a858b5a15c076b670a596abc5953a3e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Provider-side email templates: `EmailMessage` gains an optional `template` (`EmailProviderTemplate`: an id or alias and its variables), which excludes `text` and `html`, and `EmailTemplate.provider` builds one from typed data with per-locale ids through the same `toMessage`. Resend sends it as its `template` payload.

### Patch Changes

- Updated dependencies [[`8ad9ffb`](https://github.com/thomasfosterau/effect-connect/commit/8ad9ffbc48c0a607a40de1b952e10bf74bb361a3), [`a5da9a1`](https://github.com/thomasfosterau/effect-connect/commit/a5da9a166a858b5a15c076b670a596abc5953a3e)]:
  - @thomasfosterau/effect-connect@0.5.0

## 0.3.0

### Minor Changes

- [#171](https://github.com/thomasfosterau/effect-connect/pull/171) [`c80c9ee`](https://github.com/thomasfosterau/effect-connect/commit/c80c9ee77dde4cfc0fcd345fdc2a76c307591300) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Each module is now importable from its own subpath (`@thomasfosterau/effect-connect/Email`, `@thomasfosterau/effect-connect-resend/Resend`, …), alongside the root entry. Doc comments are shorter.

### Patch Changes

- Updated dependencies [[`c80c9ee`](https://github.com/thomasfosterau/effect-connect/commit/c80c9ee77dde4cfc0fcd345fdc2a76c307591300)]:
  - @thomasfosterau/effect-connect@0.3.0

## 0.2.1

### Patch Changes

- [#158](https://github.com/thomasfosterau/effect-connect/pull/158) [`4cf63cd`](https://github.com/thomasfosterau/effect-connect/commit/4cf63cd06820181c64fad175e6d236ec0361e567) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Sends work on Cloudflare Workers again. `refuseRedirects` pinned `redirect: "error"` on the underlying `fetch`, and Workers rejects that value before sending anything, so every request that went through it failed there, a 200 included; every Resend send does.
  
  `refuseRedirects` now pins `redirect: "manual"` and refuses the redirect itself: a 3xx answer (or the opaque redirect, status `0`, that other runtimes give) fails as an `HttpClientError` whose reason is a `StatusCodeError` described `redirect refused`. The redirect is never followed, there is exactly one request, and the response's body and `Location` are never read: the body is cancelled, and the response the error keeps has the status and no headers.
  
  Every call 0.2.0 accepted still compiles, point-free in a pipe included. Its signature is still `<A, E, R>(effect: Effect<A, E, R>)`; the result's error type is now `E | HttpClientError`, which is the same type as before for a request (whose `E` is already `HttpClientError`). An effect that answers something other than an `HttpClientResponse` only has the option pinned, as before.
  
  `describeHttpError` and `describeHttpErrorWithoutUrl` describe such a failure as `redirect refused (302)`: the status alone, with no method and no URL. A Resend send answered by a redirect fails as `EmailSendError` with `Resend was unreachable: redirect refused (302)` and `status: some(302)`.
  
  `@thomasfosterau/effect-connect-resend` has no code change of its own; its patch release raises its `@thomasfosterau/effect-connect` dependency to the fixed version, so upgrading the provider alone brings the fix.
- Updated dependencies [[`4cf63cd`](https://github.com/thomasfosterau/effect-connect/commit/4cf63cd06820181c64fad175e6d236ec0361e567)]:
  - @thomasfosterau/effect-connect@0.2.1

## 0.2.0

### Patch Changes

- [#139](https://github.com/thomasfosterau/effect-connect/pull/139) [`a36997e`](https://github.com/thomasfosterau/effect-connect/commit/a36997ee7d23b7c8c12758a68012c6b12089f496) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The published tarballs now include `CHANGELOG.md`, so the release notes can be read from `node_modules`.
- Updated dependencies [[`5fffc73`](https://github.com/thomasfosterau/effect-connect/commit/5fffc730f652e3e92479dbf39b20d40dec0df419), [`a36997e`](https://github.com/thomasfosterau/effect-connect/commit/a36997ee7d23b7c8c12758a68012c6b12089f496)]:
  - @thomasfosterau/effect-connect@0.2.0

## 0.1.0

### Minor Changes

- [#78](https://github.com/thomasfosterau/effect-connect/pull/78) [`e6666ec`](https://github.com/thomasfosterau/effect-connect/commit/e6666ecc6a7f64ec237870f0664a2a8f94795f26) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The packages ship as effect-connect, a messaging abstraction over email and SMS: `@thomasfosterau/effect-connect` (the core, formerly `@thomasfosterau/effect-email`) and `@thomasfosterau/effect-connect-resend`. None was published under the old names. Every `Context.Service` key moves to the new package names (`@thomasfosterau/effect-connect/EmailService`, …), and the Resend no-op logs under `[effect-connect-resend]`.

  The core adds an SMS channel beside email, as its own service:

  - `PhoneNumber` (E.164), `SmsSender` (E.164, short code or alphanumeric sender ID), `SmsMessage` (`{ to, from?, body }`), `SmsSendResult` as `effect/Schema` schemas.
  - `SmsService` (`Context.Service`: `send`, `sendBatch`), the `sendSms` / `sendSmsBatch` accessors and `SmsService.layerRecording(sent)`.
  - `SmsSendError` / `SmsValidationError` (`Schema.TaggedError`) and `decodeSmsMessage`.

- [#11](https://github.com/thomasfosterau/effect-connect/pull/11) [`36ecd31`](https://github.com/thomasfosterau/effect-connect/commit/36ecd31031998ebd38933aaececc64d383c18b80) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Initial release, on Effect `4.0.0-rc.118`. The `effect` peer floor is `>=4.0.0-rc.118`: the packages import `effect/http/*`, which earlier rc releases spell `effect/unstable/http/*`.

  Under rc.118's `ConfigProvider` an empty environment variable counts as missing, so the Resend package's `layerConfig` falls back to the default base URL when `*_BASE_URL` is `""`, and Resend's `layerConfig` fails at layer construction with a `ConfigError` when `RESEND_API_KEY` is `""` or unset.

  `@thomasfosterau/effect-connect` (peer: `effect`) — the provider-agnostic core:

  - `EmailAddress`, `Recipient`, `Attachment`, `EmailMessage`, `EmailSendResult` as `effect/Schema` schemas.
  - `EmailService` (`Context.Service`: `send`, `sendBatch`), the `send` / `sendBatch` accessors and `EmailService.layerRecording(sent)` test double.
  - `EmailSendError` / `EmailValidationError` (`Schema.TaggedError`), `decodeEmailMessage`, `recipientAddresses`, `truncateUpstreamBody`.

  `@thomasfosterau/effect-connect-resend` (peer: `effect`; depends on the core) — the Resend provider, the library form of the applications' hand-rolled `POST /emails` senders:

  - `layer` / `layerConfig` over `effect/http` with a `Redacted` key, `redirect: "error"` pinned on the fetch, truncated error bodies, `POST /emails/batch` for `sendBatch`.
  - `noop` (succeeds, logs the subject only) and `resolveTransport(env)` / `apiKeyFromEnv`; `toResendPayload`, `formatAddress`, `ResendSendPayload`.

### Patch Changes

- [#81](https://github.com/thomasfosterau/effect-connect/pull/81) [`51d489d`](https://github.com/thomasfosterau/effect-connect/commit/51d489d93584bf2a9d3f37373ab6be8fabcd1321) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The core gains an `Http` module with the transport rules every provider applies over `effect/http`: `refuseRedirects` (pins `redirect: "error"` over the consumer's `FetchHttpClient.RequestInit`), `rejectionMessage` (a non-2xx as the status plus the truncated body), `describeHttpError`, `httpErrorStatus` and `isSuccessStatus`. The Resend provider uses them in place of their own copies; its behaviour and error messages are unchanged.

- [#91](https://github.com/thomasfosterau/effect-connect/pull/91) [`7a1e87e`](https://github.com/thomasfosterau/effect-connect/commit/7a1e87ec5ee00f912ff21cf5aac0f20ac208dd4c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The core gains a `Transport` module with the Worker-edge helpers every provider's `configFromEnv`, `resolveTransport(env)` and `noop` are built from: `boundString` / `boundSecret` (a binding is `some` when present and non-blank; a secret may arrive plain or `Redacted`), the `EnvBinding` / `EnvSecretBinding` types, `selectTransport(config, live, fallback)` and `droppingSender(line)`. The Resend provider uses them in place of its own copies. Its behaviour and log lines are unchanged, and `ResendEnv` now names its bindings with the shared types.

- [#34](https://github.com/thomasfosterau/effect-connect/pull/34) [`7d8ea4e`](https://github.com/thomasfosterau/effect-connect/commit/7d8ea4ee126c1fa52d6399dda1e031455e8bcaa8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Doc comments state each provider's failure modes: Resend's `layerConfig` fails at layer construction with a `ConfigError` on an unset or empty API key variable.

- [#34](https://github.com/thomasfosterau/effect-connect/pull/34) [`c03d582`](https://github.com/thomasfosterau/effect-connect/commit/c03d5820a314658f268b9615775260b9a041c6b8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Each package tarball ships `dist`, `src` (without tests), `README.md` and `LICENSE`; the README carries everything a consumer needs.

- [#35](https://github.com/thomasfosterau/effect-connect/pull/35) [`66ed5cf`](https://github.com/thomasfosterau/effect-connect/commit/66ed5cfc4a86e8ecdec236cc6fa44838ad8ff31c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Tested against effect 4.0.0; peer floor unchanged (`>=4.0.0-rc.118`).

- [#123](https://github.com/thomasfosterau/effect-connect/pull/123) [`314f7e6`](https://github.com/thomasfosterau/effect-connect/commit/314f7e695306e3441818283b1f826376947c0af5) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The `effect` peer range is now `^4.0.0` (was `>=4.0.0-rc.118`), per the peer-range policy: every 4.x release from 4.0.0 is supported, and a package's floor is raised only when one of its own dependencies requires it. Only the form of the range changes; Effect 4 release candidates are no longer in range.

- [#103](https://github.com/thomasfosterau/effect-connect/pull/103) [`d22f8e8`](https://github.com/thomasfosterau/effect-connect/commit/d22f8e856f3c82b0bcc6ae454398f63be8ecb2cd) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Spell `Redacted.Redacted<string>` as `Redacted.Redacted` (its default type argument) in the emitted declarations. No behaviour change.
- Updated dependencies [[`82bb51d`](https://github.com/thomasfosterau/effect-connect/commit/82bb51d12add1c232d472cd58d376fcf43393b93), [`51d489d`](https://github.com/thomasfosterau/effect-connect/commit/51d489d93584bf2a9d3f37373ab6be8fabcd1321), [`7a1e87e`](https://github.com/thomasfosterau/effect-connect/commit/7a1e87ec5ee00f912ff21cf5aac0f20ac208dd4c), [`7d8ea4e`](https://github.com/thomasfosterau/effect-connect/commit/7d8ea4ee126c1fa52d6399dda1e031455e8bcaa8), [`c03d582`](https://github.com/thomasfosterau/effect-connect/commit/c03d5820a314658f268b9615775260b9a041c6b8), [`66ed5cf`](https://github.com/thomasfosterau/effect-connect/commit/66ed5cfc4a86e8ecdec236cc6fa44838ad8ff31c), [`e6666ec`](https://github.com/thomasfosterau/effect-connect/commit/e6666ecc6a7f64ec237870f0664a2a8f94795f26), [`314f7e6`](https://github.com/thomasfosterau/effect-connect/commit/314f7e695306e3441818283b1f826376947c0af5), [`36ecd31`](https://github.com/thomasfosterau/effect-connect/commit/36ecd31031998ebd38933aaececc64d383c18b80), [`d22f8e8`](https://github.com/thomasfosterau/effect-connect/commit/d22f8e856f3c82b0bcc6ae454398f63be8ecb2cd), [`e551db8`](https://github.com/thomasfosterau/effect-connect/commit/e551db805e0f1f89229cc2aa414b7adc2214adf9)]:
  - @thomasfosterau/effect-connect@0.1.0
