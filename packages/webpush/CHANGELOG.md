# @thomasfosterau/effect-connect-webpush

## 0.11.0

### Minor Changes

- [#294](https://github.com/thomasfosterau/effect-connect/pull/294) [`9f8abc9`](https://github.com/thomasfosterau/effect-connect/commit/9f8abc944b66e51ac437000f0cbb695d3430a4fb) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Web Push. The core gains a `PushService` channel (`Push`, `PushService`, `Errors.PushSendError` with `gone`, `Errors.PushValidationError`, `Errors.isGone`) and `Http.discardBody`, for a provider that needs nothing from a 2xx body. The new `@thomasfosterau/effect-connect-webpush` package sends to browser push subscriptions with RFC 8291 payload encryption and RFC 8292 VAPID on `effect/crypto`, with `layer`, `layerConfig`, `noop`, `resolveTransport(env)` and `Vapid.generateKeys`. Its `effect` peer floor is `^4.1.1`, for `effect/jose`'s `Jwt`.

### Patch Changes

- Updated dependencies [[`cd85f56`](https://github.com/thomasfosterau/effect-connect/commit/cd85f5669435c198e790c9444dc65070d064680d), [`fe5853b`](https://github.com/thomasfosterau/effect-connect/commit/fe5853be541d78d5d21db023b0a19b274f553b95), [`cbaf897`](https://github.com/thomasfosterau/effect-connect/commit/cbaf897dc6d74f15effbd2256f71c8f0d3b022a6), [`9e47992`](https://github.com/thomasfosterau/effect-connect/commit/9e479928485a62f4d3276fff395e54e47c5a1e0e), [`227fb14`](https://github.com/thomasfosterau/effect-connect/commit/227fb14e9c074a44911b8cf27e047ae9d89aaa8b), [`9f8abc9`](https://github.com/thomasfosterau/effect-connect/commit/9f8abc944b66e51ac437000f0cbb695d3430a4fb)]:
  - @thomasfosterau/effect-connect@0.11.0
