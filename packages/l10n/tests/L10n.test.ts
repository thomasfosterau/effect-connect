import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import type * as Runtime from "@thomasfosterau/effect-l10n/adapter/Runtime";
import * as EmailHtml from "@thomasfosterau/effect-connect/EmailHtml";
import * as EmailTemplate from "@thomasfosterau/effect-connect/EmailTemplate";
import { make, messages, translator } from "../src/L10n.ts";

const { html } = EmailHtml;

type Locale = "en" | "fr" | "he";

const runtime = { locales: ["en", "fr", "he"], baseLocale: "en" } as const;

const text = (value: string): Runtime.Part<never> => ({ type: "text", value });
const open = <M extends string>(name: M, options = {}): Runtime.Part<M> => ({
  type: "markup",
  kind: "open",
  name,
  options,
});
const close = <M extends string>(name: M): Runtime.Part<M> => ({
  type: "markup",
  kind: "close",
  name,
  options: {},
});
const value = (innerValue: string, locale: string): Runtime.Part<never> => ({
  type: "string",
  value: innerValue,
  parts: [],
  locale,
});

const words: Record<Locale, { readonly hello: string; readonly docs: string }> = {
  en: { hello: "Hello", docs: "Read the docs" },
  fr: { hello: "Bonjour", docs: "Lire la doc" },
  he: { hello: "שלום", docs: "קראו את התיעוד" },
};

/** Stands in for a message `effect-l10n compile` generates. */
const greeting: Runtime.Message<{ readonly name: string }, "b", Locale> = {
  parts: ({ name }, options) => {
    const locale = options?.locale ?? "en";
    return [
      text(`${words[locale].hello}, `),
      open("b"),
      value(name, locale),
      close("b"),
      text("!"),
    ];
  },
};

const docs: Runtime.Message<{ readonly href: string }, "link" | "em", Locale> = {
  parts: ({ href }, options) => [
    open("link", { href }),
    open("em"),
    text(words[options?.locale ?? "en"].docs),
    close("em"),
    close("link"),
    { type: "markup", kind: "standalone", name: "em", options: {} },
    { type: "fallback", source: "$missing" },
  ],
};

const en = translator("en");
const fr = translator("fr");
const he = translator("he");

describe("translator", () => {
  it("formats each message in its own locale, as plain text with markup dropped", () => {
    expect(en.text(greeting, { name: "Ada" })).toBe("Hello, Ada!");
    expect(fr.text(greeting, { name: "Ada" })).toBe("Bonjour, Ada!");
    expect(he.text(docs, { href: "https://example.com" })).toBe("קראו את התיעוד{$missing}");
  });

  it("escapes values and text, and renders markup through its function", () => {
    const rendered = en.html(
      greeting,
      { name: "<script>" },
      { b: (children) => html`<strong>${children}</strong>` },
    );
    expect(rendered.value).toBe("Hello, <strong>&lt;script&gt;</strong>!");
  });

  it("renders every markup element as its children when given no markup", () => {
    expect(en.html(greeting, { name: "<Ada>" }).value).toBe("Hello, &lt;Ada&gt;!");
  });

  it("nests markup, passes its options, and keeps only the children of unmapped markup", () => {
    const rendered = fr.html(
      docs,
      { href: "https://example.com/?a=1&b=2" },
      {
        link: (children, options) =>
          html`<a href="${EmailHtml.url(String(options["href"]))}">${children}</a>`,
      },
    );
    expect(rendered.value).toBe(
      '<a href="https://example.com/?a=1&amp;b=2">Lire la doc</a>{$missing}',
    );
  });
});

describe("messages", () => {
  it("has a translator for each of the runtime's locales", () => {
    expect(Record.keys(messages(runtime))).toEqual(["en", "fr", "he"]);
  });
});

describe("make", () => {
  const Welcome = make(runtime, {
    data: Schema.Struct({ name: Schema.String }),
    subject: ({ name }, { t: target }) => target.text(greeting, { name }),
    html: ({ name }, { t: target }) => {
      const message = target.html(
        greeting,
        { name },
        { b: (children) => html`<b>${children}</b>` },
      );
      return html`<p>${message}</p>`;
    },
  });
  it.effect("negotiates the locale and renders a right-to-left document", () =>
    Effect.gen(function* () {
      const content = yield* EmailTemplate.render(Welcome, { name: "<Dana>" }, { locale: "he-IL" });
      expect(content.subject).toBe("שלום, <Dana>!");
      expect(content.html).toContain('<html lang="he" dir="rtl">');
      expect(content.html).toContain("<p>שלום, <b>&lt;Dana&gt;</b>!</p>");
      expect(content.text).toBe("שלום, <Dana>!");
    }),
  );

  it.effect("falls back to the runtime's base locale", () =>
    Effect.gen(function* () {
      const content = yield* EmailTemplate.render(Welcome, { name: "Ada" }, { locale: "de" });
      expect(content.subject).toBe("Hello, Ada!");
      expect(content.html).toContain('<html lang="en" dir="ltr">');
    }),
  );
});
