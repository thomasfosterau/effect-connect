# @thomasfosterau/effect-connect-microsoft-graph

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

### Minor Changes

- [#330](https://github.com/thomasfosterau/effect-connect/pull/330) [`0292952`](https://github.com/thomasfosterau/effect-connect/commit/02929525dd796028e8cc424faac8a9f87a968769) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `@thomasfosterau/effect-connect-microsoft-graph`: an `EmailService` that sends from Exchange Online and Microsoft 365 mailboxes through Microsoft Graph's `sendMail`. `MicrosoftGraph.layer` takes an access token as an effect, `MicrosoftGraph.layerClientCredentials` gets and caches an application's own, and `resolveTransport(env)`, `layerConfig` and `noop` work as in the other providers. Sending only: it doesn't read mail.

### Patch Changes

- Updated dependencies [[`02d0102`](https://github.com/thomasfosterau/effect-connect/commit/02d01025124cc5e805a55ca87039908f61417769), [`337ab9e`](https://github.com/thomasfosterau/effect-connect/commit/337ab9ed8d91017f264428ffe72b0d7cb5e19641), [`539d6fa`](https://github.com/thomasfosterau/effect-connect/commit/539d6faa6a043e4e71a4328b6293d71306298b48)]:
  - @thomasfosterau/effect-connect@0.15.0
