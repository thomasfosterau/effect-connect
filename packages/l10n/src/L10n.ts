/**
 * effect-l10n's compiled messages in `EmailTemplate`s: each locale's `t`
 * formats a message as escaped `EmailHtml`, with its MessageFormat 2 markup
 * mapped to tags, or as plain text for a subject or a written text part.
 *
 * @module L10n
 * @since 0.14.0
 */

import * as Record from "effect/Record";
import type * as Schema from "effect/Schema";
import * as Rich from "@thomasfosterau/effect-l10n/adapter/Rich";
import type * as Runtime from "@thomasfosterau/effect-l10n/adapter/Runtime";
import * as EmailHtml from "@thomasfosterau/effect-connect/EmailHtml";
import * as EmailTemplate from "@thomasfosterau/effect-connect/EmailTemplate";

/**
 * A markup element's options, as the message's markup gives them.
 *
 * @since 0.14.0
 */
export type MarkupOptions = Extract<Rich.Node, { readonly type: "markup" }>["options"];

/**
 * How markup elements render: one function per markup name, given the
 * element's rendered children and its options. An element without one
 * renders its children alone, so unknown markup never reaches the email.
 *
 * @since 0.14.0
 */
export type Markup<M extends string> = {
  readonly [K in M]?: (children: EmailHtml.Html, options: MarkupOptions) => EmailHtml.Html;
};

/**
 * A template's messages in one locale, the `t` its render functions get:
 * `text` formats a compiled message as plain text (markup dropped, its
 * content kept), for a subject or a written text part; `html` formats it as
 * escaped `Html`, with markup rendered by `markup`.
 *
 * @since 0.14.0
 */
export interface Translator {
  readonly locale: string;
  readonly text: <P>(message: Runtime.Message<P, string, string>, params: P) => string;
  readonly html: <P, M extends string>(
    message: Runtime.Message<P, M, string>,
    params: P,
    markup?: Markup<M>,
  ) => EmailHtml.Html;
}

/**
 * What {@link messages} and {@link make} read of the runtime effect-l10n
 * generates: its locales and base locale. Pass the generated `runtime.js`
 * module itself.
 *
 * @since 0.14.0
 */
export type RuntimeLocales = Pick<Runtime.Runtime<string>, "locales" | "baseLocale">;

const plain = (nodes: ReadonlyArray<Rich.Node>): string =>
  Rich.render<string, string>(nodes, {
    text: (value) => value,
    markup: (_, children) => children.join(""),
  }).join("");

const rendered = <M extends string>(
  nodes: ReadonlyArray<Rich.Node<M>>,
  markup: Markup<M>,
): EmailHtml.Html =>
  EmailHtml.join(
    Rich.render<M, EmailHtml.Html>(nodes, {
      text: (value) => EmailHtml.html`${value}`,
      markup: (node, children) => {
        const content = EmailHtml.join(children);
        const element = markup[node.name];
        return element === undefined ? content : element(content, node.options);
      },
    }),
  );

/**
 * The {@link Translator} for one locale. Each message is formatted with
 * effect-l10n's own `parts(params, { locale })`, so a locale that lacks a
 * translation falls back along effect-l10n's chain.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import { EmailHtml } from "@thomasfosterau/effect-connect";
 * import { L10n } from "@thomasfosterau/effect-connect-l10n";
 *
 * // Stands in for a message `effect-l10n compile` generates.
 * const greeting = {
 *   parts: (params: { readonly name: string }, options?: { readonly locale?: string }) => [
 *     { type: "text" as const, value: options?.locale === "fr" ? "Bonjour " : "Hello " },
 *     { type: "markup" as const, kind: "open" as const, name: "b" as const, options: {} },
 *     { type: "string" as const, value: params.name, parts: [], locale: options?.locale ?? "en" },
 *     { type: "markup" as const, kind: "close" as const, name: "b" as const, options: {} },
 *   ],
 * };
 *
 * const t = L10n.translator("fr");
 * assert.strictEqual(t.text(greeting, { name: "<Ada>" }), "Bonjour <Ada>");
 * assert.strictEqual(
 *   t.html(greeting, { name: "<Ada>" }, { b: (children) => EmailHtml.html`<b>${children}</b>` }).value,
 *   "Bonjour <b>&lt;Ada&gt;</b>",
 * );
 * ```
 *
 * @since 0.14.0
 */
export const translator = (locale: string): Translator => ({
  locale,
  text: (message, params) => plain(Rich.tree(message.parts(params, { locale }))),
  html: (message, params, markup = {}) =>
    rendered(Rich.tree(message.parts(params, { locale })), markup),
});

/**
 * A {@link Translator} for each of the runtime's locales, to be a template's
 * `messages`.
 *
 * @since 0.14.0
 */
export const messages = (runtime: RuntimeLocales): { readonly [locale: string]: Translator } =>
  Record.fromIterableWith(runtime.locales, (locale) => [locale, translator(locale)]);

/**
 * `EmailTemplate.make` over an effect-l10n runtime: `messages` from
 * {@link messages}, and the runtime's base locale as `defaultLocale`. Locale
 * negotiation, data decoding, the accessible shell and the text part are the
 * core's.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Schema from "effect/Schema";
 * import { EmailHtml, EmailTemplate } from "@thomasfosterau/effect-connect";
 * import { L10n } from "@thomasfosterau/effect-connect-l10n";
 *
 * // Stand in for the modules `effect-l10n compile` generates.
 * const runtime = { locales: ["en", "ar"], baseLocale: "en" };
 * const welcome = {
 *   parts: (_: Record<string, never>, options?: { readonly locale?: string }) => [
 *     { type: "text" as const, value: options?.locale === "ar" ? "مرحبا" : "Welcome" },
 *   ],
 * };
 *
 * const Welcome = L10n.make(runtime, {
 *   data: Schema.Struct({}),
 *   subject: (_, { t }) => t.text(welcome, {}),
 *   html: (_, { t }) => EmailHtml.html`<p>${t.html(welcome, {})}</p>`,
 * });
 *
 * const content = Effect.runSync(EmailTemplate.render(Welcome, {}, { locale: "ar-EG" }));
 * assert.strictEqual(content.subject, "مرحبا");
 * assert.ok(content.html.includes('<html lang="ar" dir="rtl">'));
 * ```
 *
 * @since 0.14.0
 */
export const make = <S extends Schema.Top, E = never, R = never>(
  runtime: RuntimeLocales,
  options: Omit<EmailTemplate.MakeOptions<S, Translator, E, R>, "messages" | "defaultLocale">,
): EmailTemplate.EmailTemplate<S, E, R> =>
  EmailTemplate.make<S, Translator, E, R>({
    ...options,
    messages: messages(runtime),
    defaultLocale: runtime.baseLocale,
  });
