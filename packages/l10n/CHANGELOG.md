# @thomasfosterau/effect-connect-l10n

## 0.19.0

### Minor Changes

- [#362](https://github.com/thomasfosterau/effect-connect/pull/362) [`299b7b9`](https://github.com/thomasfosterau/effect-connect/commit/299b7b91a8c48844a0d598b6d636c992108f7733) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The packages can be installed together, and beside the newest releases of the libraries they build on.
  
  - `effect-connect` accepts `@thomasfosterau/effect-xml` 0.6 to 0.9 (it was 0.6 only).
  - `effect-ical` accepts effect-xml 0.8 and 0.9, and `@thomasfosterau/effect-parse` 0.6.2 to 0.11 (they were 0.8 and 0.6 only). effect-xml 0.9 needs effect-parse 0.7 or newer.
  - `effect-connect-l10n` accepts `@thomasfosterau/effect-l10n` 0.1 and 0.2 (it was 0.1 only).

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

- [#325](https://github.com/thomasfosterau/effect-connect/pull/325) [`a4e6331`](https://github.com/thomasfosterau/effect-connect/commit/a4e6331e7b01f221998f0debd631d06a1e589107) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Ship the built package: 0.14.0 was published without `dist/`, so it can't be imported.
- Updated dependencies [[`02d0102`](https://github.com/thomasfosterau/effect-connect/commit/02d01025124cc5e805a55ca87039908f61417769), [`337ab9e`](https://github.com/thomasfosterau/effect-connect/commit/337ab9ed8d91017f264428ffe72b0d7cb5e19641), [`539d6fa`](https://github.com/thomasfosterau/effect-connect/commit/539d6faa6a043e4e71a4328b6293d71306298b48)]:
  - @thomasfosterau/effect-connect@0.15.0

## 0.14.0

### Minor Changes

- [#308](https://github.com/thomasfosterau/effect-connect/pull/308) [`dc5f05e`](https://github.com/thomasfosterau/effect-connect/commit/dc5f05e75744441c2bede927d53cbf221cbe565a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - New package: effect-l10n messages in email templates. `L10n.make(runtime, options)` is `EmailTemplate.make` whose `t` is a translator for the negotiated locale, with the runtime's base locale as the default: `t.text(message, params)` formats a compiled MessageFormat 2 message to plain text, and `t.html(message, params, markup)` to escaped `EmailHtml` with markup mapped to tags. `L10n.messages(runtime)` and `L10n.translator(locale)` give the translators directly.

### Patch Changes

- Updated dependencies [[`d0a6f8f`](https://github.com/thomasfosterau/effect-connect/commit/d0a6f8f88e7aa3fd57b5d105f10c6bca85cd6864), [`4555e6e`](https://github.com/thomasfosterau/effect-connect/commit/4555e6ea2e1547e4a65aee6814bba411dc0057a4), [`9a1b799`](https://github.com/thomasfosterau/effect-connect/commit/9a1b79988cbf550507afd50f2d799e19804f202a), [`17d0840`](https://github.com/thomasfosterau/effect-connect/commit/17d08409abdc405ac8652c7b6441caaeec4b3fbc), [`78e7ca7`](https://github.com/thomasfosterau/effect-connect/commit/78e7ca7bc84183fdc2992421781776ea36215500), [`e6519de`](https://github.com/thomasfosterau/effect-connect/commit/e6519de19ed78f96559c3fbbfab1132d9d465099), [`12c76cb`](https://github.com/thomasfosterau/effect-connect/commit/12c76cb496d18181070a7f7f865bd6f6291986db), [`01e887e`](https://github.com/thomasfosterau/effect-connect/commit/01e887e1ebfdc9461a2eb23a31bbd6f9a7f2ec4f), [`25c6cb0`](https://github.com/thomasfosterau/effect-connect/commit/25c6cb0f6751e88a367a25a71ab6f0b889d50dc4), [`4e533cb`](https://github.com/thomasfosterau/effect-connect/commit/4e533cbb7725fdd9daf2be64e14346647048a4fa)]:
  - @thomasfosterau/effect-connect@0.14.0
