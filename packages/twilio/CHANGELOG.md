# @thomasfosterau/effect-connect-twilio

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

- Updated dependencies [[`39b4e94`](https://github.com/thomasfosterau/effect-connect/commit/39b4e943d69c8bdf5d985e39709a1d797c5945e9), [`39b4e94`](https://github.com/thomasfosterau/effect-connect/commit/39b4e943d69c8bdf5d985e39709a1d797c5945e9)]:
  - @thomasfosterau/effect-connect@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [[`f9a1671`](https://github.com/thomasfosterau/effect-connect/commit/f9a167149402d13a31640b52ae1f866187db8446)]:
  - @thomasfosterau/effect-connect@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [[`6e5ae68`](https://github.com/thomasfosterau/effect-connect/commit/6e5ae6884140a7d2e024681cf0ae26a3643fc535)]:
  - @thomasfosterau/effect-connect@0.7.0

## 0.6.0

### Minor Changes

- [#225](https://github.com/thomasfosterau/effect-connect/pull/225) [`929d1dd`](https://github.com/thomasfosterau/effect-connect/commit/929d1dd5cc6ba7619bf9f7e550107e4799b654df) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The package root now exports two namespaces, `Twilio` and `TwilioConfig`, instead of their members flat. `layer`, `layerConfig`, `resolveTransport`, `configFromEnv` and `TwilioEnv`, which were defined on the root alone, move into the `Twilio` module (and so the `./Twilio` subpath).
  
  Migration: `import * as Twilio from "@thomasfosterau/effect-connect-twilio"` becomes `import { Twilio } from "@thomasfosterau/effect-connect-twilio"`; `Twilio.layer`, `Twilio.resolveTransport`, `Twilio.noop` and `Twilio.toTwilioPayload` read as before. A named root import such as `import { resolveTransport } from "@thomasfosterau/effect-connect-twilio"` becomes `Twilio.resolveTransport`, or the same named import from `@thomasfosterau/effect-connect-twilio/Twilio`. `TwilioConfig`, `TwilioConfigInput` and `DEFAULT_BASE_URL` are `TwilioConfig.*`.

### Patch Changes

- [#185](https://github.com/thomasfosterau/effect-connect/pull/185) [`ec80a94`](https://github.com/thomasfosterau/effect-connect/commit/ec80a94f90d9580f2d7abda8999bf3643a73d7ce) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `rejectionMessage` now reads only a bounded prefix of a vendor's error body and cancels the rest, so a huge or never-ending error body is no longer buffered whole before it is truncated. The message is unchanged: the status, then at most 200 characters with any secrets redacted. A failed read or cancel still leaves the status.

- [#183](https://github.com/thomasfosterau/effect-connect/pull/183) [`23ecaa8`](https://github.com/thomasfosterau/effect-connect/commit/23ecaa86e1e18aa47d1057faec5e6ad198a7c489) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `executeWithSecretUrl` now redacts a vendor error body before truncating it, so a secret that straddles the 200-character bound can no longer leave its leading part in the error message. `rejectionMessage` takes an optional `secrets` list and applies the same order; the Twilio provider uses it instead of its own copy.
- Updated dependencies [[`ec80a94`](https://github.com/thomasfosterau/effect-connect/commit/ec80a94f90d9580f2d7abda8999bf3643a73d7ce), [`929d1dd`](https://github.com/thomasfosterau/effect-connect/commit/929d1dd5cc6ba7619bf9f7e550107e4799b654df), [`23ecaa8`](https://github.com/thomasfosterau/effect-connect/commit/23ecaa86e1e18aa47d1057faec5e6ad198a7c489), [`8ad498f`](https://github.com/thomasfosterau/effect-connect/commit/8ad498f982daaf7ef367ea617e047902c98f3e2c)]:
  - @thomasfosterau/effect-connect@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [[`8ad9ffb`](https://github.com/thomasfosterau/effect-connect/commit/8ad9ffbc48c0a607a40de1b952e10bf74bb361a3), [`a5da9a1`](https://github.com/thomasfosterau/effect-connect/commit/a5da9a166a858b5a15c076b670a596abc5953a3e)]:
  - @thomasfosterau/effect-connect@0.5.0

## 0.4.0

### Minor Changes

- [#179](https://github.com/thomasfosterau/effect-connect/pull/179) [`cc929dc`](https://github.com/thomasfosterau/effect-connect/commit/cc929dcd110cb7fb419670fdb8d0fc85a0a683fe) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - New package: the Twilio provider, the `SmsService` over Twilio's Messages API with `effect/http` and no SDK. Basic auth with a `Redacted` token, redirects refused, truncated error bodies with the credential redacted, the sender taken from the message, the configured `from` or a Messaging Service, `noop`, `layerConfig` and `resolveTransport(env)` for Workers.
