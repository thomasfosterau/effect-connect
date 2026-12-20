# @thomasfosterau/effect-connect-webpush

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
