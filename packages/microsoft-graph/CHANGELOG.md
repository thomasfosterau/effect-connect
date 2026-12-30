# @thomasfosterau/effect-connect-microsoft-graph

## 0.17.0

### Patch Changes

- Updated dependencies []:
  - @thomasfosterau/effect-connect@0.17.0

## 0.16.0

### Patch Changes

- Updated dependencies []:
  - @thomasfosterau/effect-connect@0.16.0

## 0.15.0

### Minor Changes

- [#330](https://github.com/thomasfosterau/effect-connect/pull/330) [`0292952`](https://github.com/thomasfosterau/effect-connect/commit/02929525dd796028e8cc424faac8a9f87a968769) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `@thomasfosterau/effect-connect-microsoft-graph`: an `EmailService` that sends from Exchange Online and Microsoft 365 mailboxes through Microsoft Graph's `sendMail`. `MicrosoftGraph.layer` takes an access token as an effect, `MicrosoftGraph.layerClientCredentials` gets and caches an application's own, and `resolveTransport(env)`, `layerConfig` and `noop` work as in the other providers. Sending only: it doesn't read mail.

### Patch Changes

- Updated dependencies [[`02d0102`](https://github.com/thomasfosterau/effect-connect/commit/02d01025124cc5e805a55ca87039908f61417769), [`337ab9e`](https://github.com/thomasfosterau/effect-connect/commit/337ab9ed8d91017f264428ffe72b0d7cb5e19641), [`539d6fa`](https://github.com/thomasfosterau/effect-connect/commit/539d6faa6a043e4e71a4328b6293d71306298b48)]:
  - @thomasfosterau/effect-connect@0.15.0
