# `@thomasfosterau/effect-connect-l10n`

[effect-l10n](https://github.com/thomasfosterau/effect-l10n) messages for [`@thomasfosterau/effect-connect`](https://github.com/thomasfosterau/effect-connect/tree/trunk/packages/core#readme) email templates. The template's `t` is a translator for the negotiated locale: it formats any compiled MessageFormat 2 message to escaped HTML, with markup mapped to tags you choose, or to plain text for the subject. Created using Claude Code; the API is in flux, so expect breaking changes.

## Install

```bash
pnpm add @thomasfosterau/effect-connect-l10n @thomasfosterau/effect-connect @thomasfosterau/effect-l10n effect
```

`effect` (`^4.1.2`) and `@thomasfosterau/effect-l10n` (0.1 or 0.2) are required peer dependencies. Node.js 22 or newer, or Cloudflare Workers.

## Example

```ts
import * as Schema from "effect/Schema";
import { EmailHtml } from "@thomasfosterau/effect-connect";
import { L10n } from "@thomasfosterau/effect-connect-l10n";
import * as runtime from "./generated/l10n/web/runtime.js";
import { greeting } from "./generated/l10n/web/messages.js";

const { html } = EmailHtml;

const Welcome = L10n.make(runtime, {
  data: Schema.Struct({ name: Schema.String }),
  subject: ({ name }, { t }) => t.text(greeting, { name }),
  html: ({ name }, { t }) =>
    html`<p>
      ${t.html(greeting, { name }, { b: (children) => html`<strong>${children}</strong>` })}
    </p>`,
});
```

`Welcome` is an ordinary `EmailTemplate`, so `EmailTemplate.render` and `toMessage` negotiate the locale (`fr-CA` → `fr` → the runtime's base locale) and build the accessible shell.

## Entry points

The entry point `.` exports one namespace, `L10n`, which is also the subpath `./L10n`.

| Export | Purpose |
| --- | --- |
| `L10n.translator(locale)` | A `Translator` for one locale: `text(message, params)` and `html(message, params, markup?)`. |
| `L10n.messages(runtime)` | A translator per runtime locale, for `EmailTemplate.make`'s `messages`. |
| `L10n.make(runtime, options)` | `EmailTemplate.make` with those translators and the runtime's base locale. |
| `L10n.Translator`, `L10n.Markup` | The translator type and its markup renderers. |

## Documentation

- [effect-l10n reference](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/l10n.md)
- [Core reference](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/core.md): templates, locales, escaping, plain text

## License

MIT
