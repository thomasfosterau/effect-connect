---
"@thomasfosterau/effect-connect-l10n": minor
---

New package: effect-l10n messages in email templates. `L10n.make(runtime, options)` is `EmailTemplate.make` whose `t` is a translator for the negotiated locale, with the runtime's base locale as the default: `t.text(message, params)` formats a compiled MessageFormat 2 message to plain text, and `t.html(message, params, markup)` to escaped `EmailHtml` with markup mapped to tags. `L10n.messages(runtime)` and `L10n.translator(locale)` give the translators directly.
