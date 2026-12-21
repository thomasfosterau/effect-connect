# @thomasfosterau/effect-connect-l10n

The effect-l10n adapter: `translator(locale)` formats compiled messages (the web target's output) in one locale, `messages(runtime)` gives one translator per runtime locale as an `EmailTemplate`'s `t`, and `make` is `EmailTemplate.make` over them. Peers: `effect` and `@thomasfosterau/effect-l10n` (its `adapter` entry).

## Boundary

Imports the core and effect-l10n's `adapter/Rich` and `adapter/Runtime` only; never a provider, never effect-l10n's compiler or Node entries. Built on the core's `EmailTemplate.make`, so negotiation, decoding, the shell and the text part stay the core's.

## Invariants

- **Every message is escaped by construction**: text and values become `EmailHtml.html` interpolations; markup reaches the email only through a caller's `Markup` function, and unmapped markup keeps its children alone.
- **effect-l10n owns formatting and fallback**: a message is formatted with `parts(params, { locale })`, so a missing translation falls back along effect-l10n's chain, and the core never sees MessageFormat.
- **Runs on Workers**: `tests/workerd` renders a template in the real runtime.
