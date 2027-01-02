# @thomasfosterau/effect-connect

## 0.19.0

### Minor Changes

- [#362](https://github.com/thomasfosterau/effect-connect/pull/362) [`299b7b9`](https://github.com/thomasfosterau/effect-connect/commit/299b7b91a8c48844a0d598b6d636c992108f7733) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The packages can be installed together, and beside the newest releases of the libraries they build on.
  
  - `effect-connect` accepts `@thomasfosterau/effect-xml` 0.6 to 0.9 (it was 0.6 only).
  - `effect-ical` accepts effect-xml 0.8 and 0.9, and `@thomasfosterau/effect-parse` 0.6.2 to 0.11 (they were 0.8 and 0.6 only). effect-xml 0.9 needs effect-parse 0.7 or newer.
  - `effect-connect-l10n` accepts `@thomasfosterau/effect-l10n` 0.1 and 0.2 (it was 0.1 only).

### Patch Changes

- [#364](https://github.com/thomasfosterau/effect-connect/pull/364) [`ad74cfd`](https://github.com/thomasfosterau/effect-connect/commit/ad74cfdad5166fe085935ea2946e86112ad079c1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - **Security:** `Smtp.send` and `Smtp.dotStuff` write a bare CR or LF in the message as CRLF. They passed it through, so on a server that ends a message at `\n.\r\n`, the author of a message you forward could have sent another one from your account. `Smtp.layerEmailService` was not affected.

## 0.18.1

### Patch Changes

- [#357](https://github.com/thomasfosterau/effect-connect/pull/357) [`ee27106`](https://github.com/thomasfosterau/effect-connect/commit/ee271061c9564fbbb299fc89050f232caaa3eae8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Bundlers now drop the parts of the library an app doesn't use: `dist/` has one file per module, and the calls each makes while loading are marked pure.

## 0.18.0

### Minor Changes

- [#356](https://github.com/thomasfosterau/effect-connect/pull/356) [`3860c21`](https://github.com/thomasfosterau/effect-connect/commit/3860c216a9e2a09f542573febd1881a9e9df2aac) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Accept `@thomasfosterau/effect-domain` 0.2 as a peer of `./Message` and `./Dispatch`, and no longer its bootstrap release 0.0.0.
  
  **Breaking:** `Dispatch.CommitError` includes effect-domain's `StoredStateInvalid`, which `Dispatch`'s effects could already fail with on effect-domain 0.1: a stored message that no longer decodes. Code that handles every error of a dispatcher's `handle` by tag needs a case for it.

### Patch Changes

- [#355](https://github.com/thomasfosterau/effect-connect/pull/355) [`a7dbc74`](https://github.com/thomasfosterau/effect-connect/commit/a7dbc7438783be1b3c98b33861e6f202eb9d1cb0) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Spell out the one-letter parameter names in the declarations and doc comments, so an editor shows what each argument is. Behaviour is unchanged.

## 0.17.0

No changes in this release.

## 0.16.0

No changes in this release.

## 0.15.0

### Minor Changes

- [#332](https://github.com/thomasfosterau/effect-connect/pull/332) [`02d0102`](https://github.com/thomasfosterau/effect-connect/commit/02d01025124cc5e805a55ca87039908f61417769) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `./Imap`, an IMAP client (RFC 3501, implicit TLS or STARTTLS, `LOGIN` / `AUTHENTICATE PLAIN` / `XOAUTH2`) over a `TcpConnector`: mailboxes with their roles, typed search, message metadata and bodies by UID, flags, copy, move, expunge, append, and `idle` to wait for new mail.

- [#331](https://github.com/thomasfosterau/effect-connect/pull/331) [`337ab9e`](https://github.com/thomasfosterau/effect-connect/commit/337ab9ed8d91017f264428ffe72b0d7cb5e19641) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add JMAP push and JMAP for Contacts. `Jmap.events` is a stream of the changes a server pushes, reconnecting with backoff. The new `./JmapContacts` subpath lists address books, and queries, gets, follows and changes contact cards. `JmapMail.query` also returns the emails' `state`, to call `JmapMail.changes` with. A `Jmap.Client` written by hand now needs an `eventSource`.

### Patch Changes

- [#329](https://github.com/thomasfosterau/effect-connect/pull/329) [`539d6fa`](https://github.com/thomasfosterau/effect-connect/commit/539d6faa6a043e4e71a4328b6293d71306298b48) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `EmailText.fromHtml`, `VCard.parse` and `ICalendar.parse` take time in proportion to their input, however malformed it is. In `fromHtml`, an unclosed comment now runs to the end of the markup, a link opened inside another closes it, an unquoted `<` ends a tag, and list indentation stops at 16 levels.

## 0.14.0

### Minor Changes

- [#317](https://github.com/thomasfosterau/effect-connect/pull/317) [`d0a6f8f`](https://github.com/thomasfosterau/effect-connect/commit/d0a6f8f88e7aa3fd57b5d105f10c6bca85cd6864) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `./ICalendar`, an iCalendar (RFC 5545) codec with typed TEXT and DATE / DATE-TIME readers, and `./CalDav`, a CalDAV client over `WebDavClient`: discovery, calendar listing, `calendar-query` and `calendar-multiget` reports, free-busy, new calendars by extended `MKCOL` (or `MKCALENDAR`), and calendar objects as iCalendar. `WebDavClient`'s `Client` gains `report`, `resolve` and `url`, and `mkcol` takes a body and a method.

- [#318](https://github.com/thomasfosterau/effect-connect/pull/318) [`4555e6e`](https://github.com/thomasfosterau/effect-connect/commit/4555e6ea2e1547e4a65aee6814bba411dc0057a4) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `./VCard`, a vCard (RFC 6350 and 3.0) codec with groups and TEXT and structured readers, and `./CardDav`, a CardDAV client over `WebDavClient`: discovery, address book listing, `addressbook-query` and `addressbook-multiget` reports, new address books by extended `MKCOL`, and contacts as vCard cards.

- [#315](https://github.com/thomasfosterau/effect-connect/pull/315) [`9a1b799`](https://github.com/thomasfosterau/effect-connect/commit/9a1b79988cbf550507afd50f2d799e19804f202a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `./DavStore`: the filesystem-shaped storage a WebDAV server serves (files, collections, entity tags, dead properties, optional locks and RFC 6578 change log), with an in-memory store.

- [#320](https://github.com/thomasfosterau/effect-connect/pull/320) [`17d0840`](https://github.com/thomasfosterau/effect-connect/commit/17d08409abdc405ac8652c7b6441caaeec4b3fbc) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `./Jmap`, a JMAP client (RFC 8620: session, batched method calls with result references, blob upload and download), and `./JmapMail`, JMAP for Mail (RFC 8621): mailboxes, email queries, bodies and changes, and `layerEmailService`, an `EmailService` that uploads the core's MIME and submits it.

- [#309](https://github.com/thomasfosterau/effect-connect/pull/309) [`78e7ca7`](https://github.com/thomasfosterau/effect-connect/commit/78e7ca7bc84183fdc2992421781776ea36215500) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Send errors say why they failed. `EmailSendError`, `SmsSendError`, `WhatsAppSendError` and `PushSendError` keep their tags and gain a tagged `reason`: `TransportFailure` (no answer, or a timeout), `Rejected` (the vendor refused: `status`, `rateLimited`, `retryAfter`), `UnexpectedResponse` (an answer the provider could not use, or a refused redirect), `EncodeFailure` (the request could not be built) or `Refused` (refused before any request). Handle one with `Effect.catchReason("EmailSendError", "Rejected", …)`.
  
  Breaking: the errors' own `status`, `rateLimited` and `retryAfter` fields are gone, and the encoded error changes with them.
  
  - `error.status` → `Errors.statusOf(error)`.
  - `error.rateLimited` / `error.retryAfter` → the `Rejected` reason's fields; `Errors.isRateLimited`, `Errors.retryAfterSchedule` and `Errors.isGone` read them as before.
  - `new EmailSendError({ provider, message, status })` → `new EmailSendError({ provider, message, reason: new Errors.Rejected({ status }) })`, or `new Errors.TransportFailure()` where `status` was `none` for want of an answer.
  - An encoded error queued by an earlier version no longer decodes: drain queues that carry send errors before upgrading.
  
  `Http.requestFailureReason` and `Http.rejectedReason` build the reasons for a provider.

- [#321](https://github.com/thomasfosterau/effect-connect/pull/321) [`e6519de`](https://github.com/thomasfosterau/effect-connect/commit/e6519de19ed78f96559c3fbbfab1132d9d465099) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `./TcpConnector`, the port the core's TCP protocols open connections through, and `./Smtp`, an SMTP submission client (RFC 5321, STARTTLS, `AUTH PLAIN` / `LOGIN` / `XOAUTH2`) with `layerEmailService`, an `EmailService` that submits the core's MIME. Add `@thomasfosterau/effect-connect-node`, whose `NodeTcpConnector.layer()` implements the port over `node:net` and `node:tls`.

- [#323](https://github.com/thomasfosterau/effect-connect/pull/323) [`12c76cb`](https://github.com/thomasfosterau/effect-connect/commit/12c76cb496d18181070a7f7f865bd6f6291986db) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Typed message models. `EmailMessage`, `SmsMessage` and `PushMessage` are now `Schema.Class`es, the WhatsApp messages are `Schema.TaggedClass`es (`WhatsAppTextMessage`, `WhatsAppTemplateMessage`), and `EmailAddress`, `PhoneNumber` and `SmsSender` are branded strings, so a message that reaches a provider has been checked. The JSON wire format is unchanged: a message stored in a queue or an outbox decodes as before.
  
  Migrating:
  
  - Build messages with their constructors instead of object literals: `new Email.EmailMessage({ ... })`, `new Sms.SmsMessage({ ... })`, `new Push.PushMessage({ ... })`, `new WhatsApp.WhatsAppTemplateMessage({ to, template })` (no `_tag`). A constructor throws on an invalid message; `EmailMessage.makeEffect` fails instead. Untrusted input still goes through `decodeEmailMessage` and the other decoders.
  - Wrap addresses: `Email.EmailAddress.make("ada@example.com")`, `Sms.PhoneNumber.make("+61412345678")`. `Suppression`, `Unsubscribe.headers`, `Delivery` recipients and `EmailTemplate`'s envelope take the branded types too.
  - `Attachment.content` is a `Uint8Array` in code (still base64 on the wire). Pass the bytes, not base64 text.
  - `EmailTemplate.toMessage` now fails `EmailTemplateError` when the rendered message is invalid (an address or header the schema refuses), rather than handing the provider an unchecked message.

- [#314](https://github.com/thomasfosterau/effect-connect/pull/314) [`01e887e`](https://github.com/thomasfosterau/effect-connect/commit/01e887e1ebfdc9461a2eb23a31bbd6f9a7f2ec4f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `./WebDavClient`: a WebDAV client for one collection over `effect/http`, with guarded writes, copy, move, locks and collection sync (`sync`, and `changes` as a stream), failing with a `WebDavError` whose `reason` says what went wrong.

- [#316](https://github.com/thomasfosterau/effect-connect/pull/316) [`25c6cb0`](https://github.com/thomasfosterau/effect-connect/commit/25c6cb0f6751e88a367a25a71ab6f0b889d50dc4) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `./WebDavServer`: a WebDAV server over a `DavStore`, as `HttpRouter` routes or a request handler. It serves class 1, locks (class 2) and collection sync when the store keeps them, enforces lock tokens, and runs an authorization hook before every store call. `./WebDav` gains the server-side codecs (PROPFIND, PROPPATCH, LOCK and sync-collection bodies, multistatus and error bodies, the `If` and `Timeout` headers).

- [#312](https://github.com/thomasfosterau/effect-connect/pull/312) [`4e533cb`](https://github.com/thomasfosterau/effect-connect/commit/4e533cbb7725fdd9daf2be64e14346647048a4fa) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `./WebDav`: WebDAV and collection-sync request bodies and headers, and total parsers for multistatus, error and lock answers. It needs the new optional peer `@thomasfosterau/effect-xml`, and is a subpath only, so nothing else requires it.

## 0.13.0

### Minor Changes

- [#303](https://github.com/thomasfosterau/effect-connect/pull/303) [`ce0a104`](https://github.com/thomasfosterau/effect-connect/commit/ce0a1041e95ae5bca0a5e5d8f47949f012332fbe) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add Effect-managed recording test accessors. Each `*Service` module now exports a `Recording` service; calling `layerRecording()` without an argument provides that accessor alongside the channel service. Its `sent` effect reads a read-only snapshot from a fresh `Ref` for each layer build, so tests no longer need a caller-owned mutable array.
  
  To migrate, replace `layerRecording(sent)` with `layerRecording()`, provide the resulting layer, then yield `Recording` and run `recording.sent` inside the same provided effect. The array overload is deprecated for one release and will be removed in the next release.

## 0.12.0

### Minor Changes

- [#299](https://github.com/thomasfosterau/effect-connect/pull/299) [`cd5780b`](https://github.com/thomasfosterau/effect-connect/commit/cd5780b712b8743b9f7b508ef1cead229859d389) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add the `effect_connect_sends_total` counter for accepted, rejected, unreachable and dropped sends, partitioned only by channel, provider and outcome.

- [#301](https://github.com/thomasfosterau/effect-connect/pull/301) [`c7dafa7`](https://github.com/thomasfosterau/effect-connect/commit/c7dafa76216c9cb3f087f959f13b809e54933b45) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add an optional `timeout` (`Duration.Input`) to the Resend, Twilio and Web Push literal provider configs. The timeout covers the HTTP request and response body processing, fails as the provider's `*SendError` with `status: none`, and never retries; callers choose `Effect.retry` around the send or `HttpClient.retryTransient` on the provided client for transient request failures.

## 0.11.0

### Minor Changes

- [#292](https://github.com/thomasfosterau/effect-connect/pull/292) [`fe5853b`](https://github.com/thomasfosterau/effect-connect/commit/fe5853be541d78d5d21db023b0a19b274f553b95) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `Mime`, which serialises an `EmailMessage` as RFC 5322 / MIME bytes (alternative, related and mixed parts, quoted-printable bodies, RFC 2047 and RFC 2231 encoding, CRLF line ends, no `Bcc`), and `Preview.layerFiles(directory)`, a development `EmailService` that writes each message to `<message-id>.eml`. An attachment can now carry a `contentId`, which makes it inline; Resend sends it as `content_id`.

- [#279](https://github.com/thomasfosterau/effect-connect/pull/279) [`cbaf897`](https://github.com/thomasfosterau/effect-connect/commit/cbaf897dc6d74f15effbd2256f71c8f0d3b022a6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Send errors say when a provider refused for rate. `EmailSendError`, `SmsSendError` and `WhatsAppSendError` gain `rateLimited` and `retryAfter` (the wait the vendor's `Retry-After` asked for, seconds or HTTP date). Resend and Twilio fill them on a refusal. New in core: `Errors.isRateLimited`, `Errors.retryAfterSchedule` (a retry schedule that waits what the vendor asked, falling back otherwise), `Errors.SendError`, and `Http.parseRetryAfter` / `Http.rateLimitOf` for providers.

- [#289](https://github.com/thomasfosterau/effect-connect/pull/289) [`9e47992`](https://github.com/thomasfosterau/effect-connect/commit/9e479928485a62f4d3276fff395e54e47c5a1e0e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Suppression list and RFC 8058 one-click unsubscribe. `Suppression.SuppressionList` (with `layerMemory`) records who must not be mailed per stream, and `Dispatch.handle` honours it when it is in context: suppressed `cc` and `bcc` recipients are dropped, and an email whose every `to` recipient is suppressed is recorded `rejected` with the new `suppressed` outcome, without reaching the provider. `Message.email(message, { stream })` names the stream. `Dispatch.recordDelivery` suppresses the recipients of permanent bounces and complaints on every stream. `Unsubscribe.headers` builds the `List-Unsubscribe` and `List-Unsubscribe-Post` headers with an AES-256-GCM sealed token, and `Unsubscribe.handler` is the POST-only endpoint that honours them. The core now uses `effect/crypto`, so it needs `effect` 4.1 or later.

- [#288](https://github.com/thomasfosterau/effect-connect/pull/288) [`227fb14`](https://github.com/thomasfosterau/effect-connect/commit/227fb14e9c074a44911b8cf27e047ae9d89aaa8b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Verified delivery webhooks. The core's new `Delivery` module is the provider-neutral delivery report (`DeliveryEvent`: `Delivered`, `Bounced`, `Complained`, `Failed`) and `WebhookVerificationError`, and `Dispatch.recordDelivery` records an event on the outbox's `Message`. `Resend.Webhook` verifies Resend's Svix signatures (with a timestamp tolerance and secret rotation) and `Twilio.Webhook` verifies `X-Twilio-Signature` (form and JSON bodies, and shared signing keys), each decoding the payload into `DeliveryEvent`s only after the signature checks out, with an `effect/http` handler that answers 204, 400 or 401. Twilio's config takes a `statusCallback` (`TWILIO_STATUS_CALLBACK`) that each send passes on. The webhook modules use `effect/crypto`, so the Resend and Twilio packages now need `effect` 4.1 or later.

- [#294](https://github.com/thomasfosterau/effect-connect/pull/294) [`9f8abc9`](https://github.com/thomasfosterau/effect-connect/commit/9f8abc944b66e51ac437000f0cbb695d3430a4fb) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Web Push. The core gains a `PushService` channel (`Push`, `PushService`, `Errors.PushSendError` with `gone`, `Errors.PushValidationError`, `Errors.isGone`) and `Http.discardBody`, for a provider that needs nothing from a 2xx body. The new `@thomasfosterau/effect-connect-webpush` package sends to browser push subscriptions with RFC 8291 payload encryption and RFC 8292 VAPID on `effect/crypto`, with `layer`, `layerConfig`, `noop`, `resolveTransport(env)` and `Vapid.generateKeys`. Its `effect` peer floor is `^4.1.1`, for `effect/jose`'s `Jwt`.

### Patch Changes

- [#285](https://github.com/thomasfosterau/effect-connect/pull/285) [`cd85f56`](https://github.com/thomasfosterau/effect-connect/commit/cd85f5669435c198e790c9444dc65070d064680d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Apply Effect v4 idioms across the core and the providers. No public signature or serialised shape changes.
  
  - `truncateUpstreamBody` counts code points, so a vendor body cut at `UPSTREAM_BODY_LIMIT` never ends in half a surrogate pair.
  - Every channel's send and validation errors are built from one shared field set; their tags and encoded JSON are unchanged.
  - Resend redacts its API key from a rejection body that echoes it, as Twilio already does for its token.
  - Resend's and Twilio's request spans carry `effect_connect.provider` and `http.response.status_code`, never a recipient, subject or body.

## 0.10.0

### Minor Changes

- [#276](https://github.com/thomasfosterau/effect-connect/pull/276) [`5161a6e`](https://github.com/thomasfosterau/effect-connect/commit/5161a6ed7647627821f061949cdad08b99f48d37) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Harden sending.
  
  - `EmailMessage` refuses line breaks and control characters in `subject`, custom header values and attachment `filename` / `contentType`, and custom header names that aren't RFC 5322 field names or that a provider sets itself (`from`, `to`, `subject`, `content-type`, …). Strip line breaks from user-supplied subjects before sending.
  - `idempotencyKey` is at most 256 characters. Resend hashes a longer key (`Email.fitIdempotencyKey`), and `sendBatch` now sends `Email.batchIdempotencyKey` over its messages' keys; a batch that mixes keyed and unkeyed messages fails before any request.
  - `RESEND_BASE_URL` and `TWILIO_BASE_URL` are no longer read: `layerConfig` always talks to the vendor's own host. A `baseUrl` passed to `layer` must be https, or http on a loopback host (`Http.isSafeBaseUrl`), or the layer dies.
  - Send results carry `dropped: true` when a no-op transport dropped the message. `Dispatch` records that as a failure, not a send, and fails `ChannelUnavailable`, so the message goes out once a credential is bound.
  - `Dispatch` treats a permanent rejection (a 4xx other than 408, 409, 425 and 429; `Dispatch.isPermanentStatus`) as final: the message is recorded `rejected`, never retried, and the entry moves on. `SendFailed` gains `status`, `Message.Status` gains `"rejected"` and `Dispatched.outcome` gains `"rejected"`.

## 0.9.0

### Minor Changes

- [#266](https://github.com/thomasfosterau/effect-connect/pull/266) [`39b4e94`](https://github.com/thomasfosterau/effect-connect/commit/39b4e943d69c8bdf5d985e39709a1d797c5945e9) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Email.EmailAddress` is stricter: the local part must be an unquoted dot-string (`atext` words joined by single dots, non-ASCII allowed) and the domain dotted labels of letters, digits and inner hyphens (IDN labels in Unicode allowed). Addresses holding whitespace, control characters or an address-list special (`<`, `>`, `,`, `;`, `:`, `"`, `(`, `)`, `[`, `]`, `\`), quoted local parts, domain literals (`a@[192.0.2.1]`), and leading, trailing or doubled dots now fail to decode, so an address can't smuggle a second recipient into a provider's header.
  
  Migration: an address that decoded before and now fails is one no supported provider accepts as a single mailbox. If you decode user input, surface the `EmailValidationError` as before; if you build messages from stored addresses, re-validate them with `Schema.decodeUnknownEffect(Email.EmailAddress)` before relying on them.
  
  The core gains `Email.formatAddress`, the `Name <address>` writer that quotes a display name that isn't a plain phrase; Resend's `formatAddress` is now that function, unchanged in behaviour.

### Patch Changes

- [#266](https://github.com/thomasfosterau/effect-connect/pull/266) [`39b4e94`](https://github.com/thomasfosterau/effect-connect/commit/39b4e943d69c8bdf5d985e39709a1d797c5945e9) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `EmailText` fixes. `text` dedents only the template's own lines, so an interpolated multi-line value keeps its indentation. `fromHtml` writes a link whose label is its URL once inside a list item (the list marker no longer counts as part of the label), numbers `<ol start="0">` (and negative starts) from that value, and runs in time linear in its output instead of quadratic: a 500 KiB newsletter converts in about 18 ms instead of 1.8 s.

## 0.8.0

### Minor Changes

- [#259](https://github.com/thomasfosterau/effect-connect/pull/259) [`f9a1671`](https://github.com/thomasfosterau/effect-connect/commit/f9a167149402d13a31640b52ae1f866187db8446) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Display names can no longer add a recipient. The Resend provider now writes a display name that isn't a plain phrase (one holding `,`, `<`, `;`, `"`, `.` and the like) as an RFC 5322 quoted-string, escaping `\` and `"`, so `a, b <c@d.e>` stays one address; control characters in a name become spaces, and an empty name gives the bare address. The core's `Recipient.name` is now the new `DisplayName` schema, which rejects control characters (CR, LF, tab, the rest of Unicode `Cc`) and U+2028 / U+2029: a message whose decoded recipient name holds one now fails with `EmailValidationError` instead of decoding.

## 0.7.0

### Minor Changes

- [#243](https://github.com/thomasfosterau/effect-connect/pull/243) [`6e5ae68`](https://github.com/thomasfosterau/effect-connect/commit/6e5ae6884140a7d2e024681cf0ae26a3643fc535) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `./Message` and `./Dispatch`, subpaths that send from the effect-domain outbox: a `Message` aggregate recording each email, SMS or WhatsApp send and its delivery status, and `Dispatch.make(route)`, the consumer that sends what an application's events ask for once per message. `@thomasfosterau/effect-domain` is a new optional peer, needed only by these two subpaths. `EmailMessage` gains an optional `idempotencyKey`, which `Dispatch` sets to the message id.

## 0.6.0

### Minor Changes

- [#225](https://github.com/thomasfosterau/effect-connect/pull/225) [`929d1dd`](https://github.com/thomasfosterau/effect-connect/commit/929d1dd5cc6ba7619bf9f7e550107e4799b654df) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The package root now exports each module as a namespace, as Effect does, instead of re-exporting every module's members flat: `Email`, `EmailService`, `Sms`, `SmsService`, `WhatsApp`, `WhatsAppService`, `Errors`, `Http` and `Transport` join `EmailHtml`, `EmailText` and `EmailTemplate`. The subpaths (`./Email`, `./EmailService`, …) are unchanged.
  
  Migration: prefix each root import with its module, or import it from the module's subpath unchanged.
  
  - `import { EmailService, send } from "@thomasfosterau/effect-connect"` becomes `import { EmailService } from "@thomasfosterau/effect-connect"`, with `yield* EmailService.EmailService`, `EmailService.send(…)` and `EmailService.EmailService.layerRecording(sent)`; or `import { EmailService, send } from "@thomasfosterau/effect-connect/EmailService"`.
  - The email model (`EmailMessage`, `Recipient`, …), `decodeEmailMessage` and `recipientAddresses` → `Email.*`; `SmsMessage`, `decodeSmsMessage` → `Sms.*`; `sendSms`, `sendSmsBatch` → `SmsService.*`; the WhatsApp names likewise under `WhatsApp` and `WhatsAppService`.
  - `EmailSendError`, `SmsSendError`, `WhatsAppSendError`, the `*ValidationError`s, `EmailTemplateError`, `truncateUpstreamBody` and `UPSTREAM_BODY_LIMIT` → `Errors.*`.
  - `refuseRedirects`, `rejectionMessage`, `describeHttpError` and the other transport rules → `Http.*`; `boundString`, `boundSecret`, `selectTransport`, `droppingSender` and the `Env*Binding` types → `Transport.*`.

- [#195](https://github.com/thomasfosterau/effect-connect/pull/195) [`8ad498f`](https://github.com/thomasfosterau/effect-connect/commit/8ad498f982daaf7ef367ea617e047902c98f3e2c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Remove the chat channel in favour of Effect's own `effect/chat` (effect 4.1.5+). `ChatMessage`, `ChatSendResult`, `ChatService`, `sendChat`, `sendChatBatch`, `decodeChatMessage`, `ChatSendError`, `ChatValidationError` and the `./Chat` and `./ChatService` subpaths are gone. Post through `Chat.Chat` instead: `sendChat({ text })` becomes `chat.post(thread, { markdown: text })`, with `@effect/chat-slack` or `@effect/chat-discord` as the adapter and `ChatTest.layer()` in tests. See the Chat section of docs/core.md.

### Patch Changes

- [#185](https://github.com/thomasfosterau/effect-connect/pull/185) [`ec80a94`](https://github.com/thomasfosterau/effect-connect/commit/ec80a94f90d9580f2d7abda8999bf3643a73d7ce) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `rejectionMessage` now reads only a bounded prefix of a vendor's error body and cancels the rest, so a huge or never-ending error body is no longer buffered whole before it is truncated. The message is unchanged: the status, then at most 200 characters with any secrets redacted. A failed read or cancel still leaves the status.

- [#183](https://github.com/thomasfosterau/effect-connect/pull/183) [`23ecaa8`](https://github.com/thomasfosterau/effect-connect/commit/23ecaa86e1e18aa47d1057faec5e6ad198a7c489) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `executeWithSecretUrl` now redacts a vendor error body before truncating it, so a secret that straddles the 200-character bound can no longer leave its leading part in the error message. `rejectionMessage` takes an optional `secrets` list and applies the same order; the Twilio provider uses it instead of its own copy.

## 0.5.0

### Minor Changes

- [#187](https://github.com/thomasfosterau/effect-connect/pull/187) [`8ad9ffb`](https://github.com/thomasfosterau/effect-connect/commit/8ad9ffbc48c0a607a40de1b952e10bf74bb361a3) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Email templates: `EmailTemplate` renders Schema-typed data into a subject, an accessible HTML document and a plain-text body (written alongside or derived from the HTML), in a locale negotiated by BCP 47 lookup, and `toMessage` turns that into an `EmailMessage`. `EmailHtml` is the escaping `html` tag with URL sanitising, the document shell (`lang`, `dir`, a `<title>` equal to the subject, a hidden preheader) and accessible helpers; `EmailText` has the `text` tag and `fromHtml`. Rendering fails `EmailTemplateError`.

- [#196](https://github.com/thomasfosterau/effect-connect/pull/196) [`a5da9a1`](https://github.com/thomasfosterau/effect-connect/commit/a5da9a166a858b5a15c076b670a596abc5953a3e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Provider-side email templates: `EmailMessage` gains an optional `template` (`EmailProviderTemplate`: an id or alias and its variables), which excludes `text` and `html`, and `EmailTemplate.provider` builds one from typed data with per-locale ids through the same `toMessage`. Resend sends it as its `template` payload.

## 0.3.0

### Minor Changes

- [#171](https://github.com/thomasfosterau/effect-connect/pull/171) [`c80c9ee`](https://github.com/thomasfosterau/effect-connect/commit/c80c9ee77dde4cfc0fcd345fdc2a76c307591300) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Each module is now importable from its own subpath (`@thomasfosterau/effect-connect/Email`, `@thomasfosterau/effect-connect-resend/Resend`, …), alongside the root entry. Doc comments are shorter.

## 0.2.1

### Patch Changes

- [#158](https://github.com/thomasfosterau/effect-connect/pull/158) [`4cf63cd`](https://github.com/thomasfosterau/effect-connect/commit/4cf63cd06820181c64fad175e6d236ec0361e567) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Sends work on Cloudflare Workers again. `refuseRedirects` pinned `redirect: "error"` on the underlying `fetch`, and Workers rejects that value before sending anything, so every request that went through it failed there, a 200 included; every Resend send does.
  
  `refuseRedirects` now pins `redirect: "manual"` and refuses the redirect itself: a 3xx answer (or the opaque redirect, status `0`, that other runtimes give) fails as an `HttpClientError` whose reason is a `StatusCodeError` described `redirect refused`. The redirect is never followed, there is exactly one request, and the response's body and `Location` are never read: the body is cancelled, and the response the error keeps has the status and no headers.
  
  Every call 0.2.0 accepted still compiles, point-free in a pipe included. Its signature is still `<A, E, R>(effect: Effect<A, E, R>)`; the result's error type is now `E | HttpClientError`, which is the same type as before for a request (whose `E` is already `HttpClientError`). An effect that answers something other than an `HttpClientResponse` only has the option pinned, as before.
  
  `describeHttpError` and `describeHttpErrorWithoutUrl` describe such a failure as `redirect refused (302)`: the status alone, with no method and no URL. A Resend send answered by a redirect fails as `EmailSendError` with `Resend was unreachable: redirect refused (302)` and `status: some(302)`.
  
  `@thomasfosterau/effect-connect-resend` has no code change of its own; its patch release raises its `@thomasfosterau/effect-connect` dependency to the fixed version, so upgrading the provider alone brings the fix.

## 0.2.0

### Minor Changes

- [#142](https://github.com/thomasfosterau/effect-connect/pull/142) [`5fffc73`](https://github.com/thomasfosterau/effect-connect/commit/5fffc730f652e3e92479dbf39b20d40dec0df419) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Every error class (`EmailSendError`, `EmailValidationError`, and the SMS, WhatsApp and chat equivalents) is now nominally branded (`Schema.TaggedError<Self, { readonly brand: unique symbol }>`). A plain object with the same fields is no longer assignable to the error type: construct the error with `new`. Runtime behaviour and the encoded form are unchanged.

### Patch Changes

- [#139](https://github.com/thomasfosterau/effect-connect/pull/139) [`a36997e`](https://github.com/thomasfosterau/effect-connect/commit/a36997ee7d23b7c8c12758a68012c6b12089f496) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The published tarballs now include `CHANGELOG.md`, so the release notes can be read from `node_modules`.

## 0.1.0

### Minor Changes

- [#89](https://github.com/thomasfosterau/effect-connect/pull/89) [`82bb51d`](https://github.com/thomasfosterau/effect-connect/commit/82bb51d12add1c232d472cd58d376fcf43393b93) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The core adds a chat channel beside email and SMS, as its own service:

  - `ChatMessage` (`{ text, username? }`: non-empty text and an optional display-name override) and `ChatSendResult` as `effect/Schema` schemas.
  - `ChatService` (`Context.Service`: `send`, `sendBatch`), the `sendChat` / `sendChatBatch` accessors and `ChatService.layerRecording(sent)`.
  - `ChatSendError` / `ChatValidationError` (`Schema.TaggedError`) and `decodeChatMessage`.
  - `executeWithSecretUrl` (with `SecretUrlRequestOptions`), `describeHttpErrorWithoutUrl` and `redactSecrets` in `Http`, for a provider whose request URL is the credential: Effect's own `HttpClientError` message names the request URL, so these compose every failure message without it.

- [#81](https://github.com/thomasfosterau/effect-connect/pull/81) [`51d489d`](https://github.com/thomasfosterau/effect-connect/commit/51d489d93584bf2a9d3f37373ab6be8fabcd1321) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The core gains an `Http` module with the transport rules every provider applies over `effect/http`: `refuseRedirects` (pins `redirect: "error"` over the consumer's `FetchHttpClient.RequestInit`), `rejectionMessage` (a non-2xx as the status plus the truncated body), `describeHttpError`, `httpErrorStatus` and `isSuccessStatus`. The Resend provider uses them in place of their own copies; its behaviour and error messages are unchanged.

- [#91](https://github.com/thomasfosterau/effect-connect/pull/91) [`7a1e87e`](https://github.com/thomasfosterau/effect-connect/commit/7a1e87ec5ee00f912ff21cf5aac0f20ac208dd4c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The core gains a `Transport` module with the Worker-edge helpers every provider's `configFromEnv`, `resolveTransport(env)` and `noop` are built from: `boundString` / `boundSecret` (a binding is `some` when present and non-blank; a secret may arrive plain or `Redacted`), the `EnvBinding` / `EnvSecretBinding` types, `selectTransport(config, live, fallback)` and `droppingSender(line)`. The Resend provider uses them in place of its own copies. Its behaviour and log lines are unchanged, and `ResendEnv` now names its bindings with the shared types.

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

- [#88](https://github.com/thomasfosterau/effect-connect/pull/88) [`e551db8`](https://github.com/thomasfosterau/effect-connect/commit/e551db805e0f1f89229cc2aa414b7adc2214adf9) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - A WhatsApp channel. The core gains `WhatsAppMessage`, a union on `_tag` of a free-form text message (`{ _tag: "Text", to, from?, body }`, valid only inside WhatsApp's 24-hour customer-service window) and a template message (`{ _tag: "Template", to, from?, template: { id, variables? } }`), with `WhatsAppSendResult`, `decodeWhatsAppMessage`, the `WhatsAppService` contract (`send`, `sendBatch`, `layerRecording`), the `sendWhatsApp` / `sendWhatsAppBatch` accessors and the `WhatsAppSendError` / `WhatsAppValidationError` errors.

### Patch Changes

- [#34](https://github.com/thomasfosterau/effect-connect/pull/34) [`7d8ea4e`](https://github.com/thomasfosterau/effect-connect/commit/7d8ea4ee126c1fa52d6399dda1e031455e8bcaa8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Doc comments state each provider's failure modes: Resend's `layerConfig` fails at layer construction with a `ConfigError` on an unset or empty API key variable.

- [#34](https://github.com/thomasfosterau/effect-connect/pull/34) [`c03d582`](https://github.com/thomasfosterau/effect-connect/commit/c03d5820a314658f268b9615775260b9a041c6b8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Each package tarball ships `dist`, `src` (without tests), `README.md` and `LICENSE`; the README carries everything a consumer needs.

- [#35](https://github.com/thomasfosterau/effect-connect/pull/35) [`66ed5cf`](https://github.com/thomasfosterau/effect-connect/commit/66ed5cfc4a86e8ecdec236cc6fa44838ad8ff31c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Tested against effect 4.0.0; peer floor unchanged (`>=4.0.0-rc.118`).

- [#123](https://github.com/thomasfosterau/effect-connect/pull/123) [`314f7e6`](https://github.com/thomasfosterau/effect-connect/commit/314f7e695306e3441818283b1f826376947c0af5) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The `effect` peer range is now `^4.0.0` (was `>=4.0.0-rc.118`), per the peer-range policy: every 4.x release from 4.0.0 is supported, and a package's floor is raised only when one of its own dependencies requires it. Only the form of the range changes; Effect 4 release candidates are no longer in range.

- [#103](https://github.com/thomasfosterau/effect-connect/pull/103) [`d22f8e8`](https://github.com/thomasfosterau/effect-connect/commit/d22f8e856f3c82b0bcc6ae454398f63be8ecb2cd) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Spell `Redacted.Redacted<string>` as `Redacted.Redacted` (its default type argument) in the emitted declarations. No behaviour change.
