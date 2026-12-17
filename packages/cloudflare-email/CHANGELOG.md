# @thomasfosterau/effect-connect-cloudflare-email

## 0.11.0

### Minor Changes

- [#295](https://github.com/thomasfosterau/effect-connect/pull/295) [`c1b31f9`](https://github.com/thomasfosterau/effect-connect/commit/c1b31f9886d43d564f70d6acdeceede28c7d2de8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - A new provider, `@thomasfosterau/effect-connect-cloudflare-email`: the `EmailService` over a Worker's Cloudflare Email Service (`send_email`) binding, with its limits checked before sending, every documented error code mapped onto an `EmailSendError` (`rateLimited` for the rate and daily limits), and the service's sending events from a Cloudflare Queue decoded into the core's `DeliveryEvent`s (`Events.decodeEvents`). `@thomasfosterau/effect-connect-alchemy-cloudflare` adds `CloudflareEmail.cloudflareEmailBindings`, which binds a `Cloudflare.Email.SendEmail` as `EMAIL`.

### Patch Changes

- Updated dependencies [[`cd85f56`](https://github.com/thomasfosterau/effect-connect/commit/cd85f5669435c198e790c9444dc65070d064680d), [`fe5853b`](https://github.com/thomasfosterau/effect-connect/commit/fe5853be541d78d5d21db023b0a19b274f553b95), [`cbaf897`](https://github.com/thomasfosterau/effect-connect/commit/cbaf897dc6d74f15effbd2256f71c8f0d3b022a6), [`9e47992`](https://github.com/thomasfosterau/effect-connect/commit/9e479928485a62f4d3276fff395e54e47c5a1e0e), [`227fb14`](https://github.com/thomasfosterau/effect-connect/commit/227fb14e9c074a44911b8cf27e047ae9d89aaa8b), [`9f8abc9`](https://github.com/thomasfosterau/effect-connect/commit/9f8abc944b66e51ac437000f0cbb695d3430a4fb)]:
  - @thomasfosterau/effect-connect@0.11.0
