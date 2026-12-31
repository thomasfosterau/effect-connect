import { assert, describe, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { Email, EmailText } from "../src/index.ts";

const chars = (
  alphabet: string,
  options?: { readonly minLength?: number; readonly maxLength?: number },
) =>
  Arbitrary.map(
    Arbitrary.array(Arbitrary.schema(Schema.Literals(String.split(alphabet, ""))), options),
    (picked) => picked.join(""),
  );

const atom = chars("abcxyzABZ019!#$%&'*+-/=?^_`{|}~é", { minLength: 1, maxLength: 6 });
const label = chars("abz09", { minLength: 1, maxLength: 5 });

const address = Arbitrary.map(
  Arbitrary.all([
    Arbitrary.array(atom, { minLength: 1, maxLength: 3 }),
    Arbitrary.array(label, { minLength: 2, maxLength: 3 }),
  ]),
  ([local, domain]) => `${local.join(".")}@${domain.join(".")}`,
);

// Every character that matters to an address list, plus plain ones.
const hostileName = chars('ab ,;:<>"\\()[]@.é\t', { maxLength: 12 });

const recipient = Arbitrary.map(Arbitrary.all([address, hostileName]), ([email, name]) => ({
  email,
  name,
}));

interface Mailbox {
  readonly name: string;
  readonly email: string;
}

// RFC 5322 forms of one mailbox, written apart from `formatAddress`: a
// quoted-string or a phrase of `atext` words before `<addr-spec>`, or a bare
// addr-spec. Anchored, so a second address anywhere fails every form.
const quotedForm = /^"((?:[^"\\]|\\.)*)" <([^<>]+)>$/u;
const phraseForm = /^([^\s()<>[\]:;@\\,."]+(?: [^\s()<>[\]:;@\\,."]+)*) <([^<>]+)>$/u;

const asAddress = (text: string): Option.Option<string> =>
  Option.liftPredicate(text, Schema.is(Email.EmailAddress));

/** The single mailbox `text` holds, or `none` when it isn't exactly one. */
const parseMailbox = (text: string): Option.Option<Mailbox> =>
  Option.firstSomeOf([
    Option.flatMap(Option.fromNullishOr(quotedForm.exec(text)), ([, quoted = "", spec = ""]) =>
      Option.map(asAddress(spec), (email) => ({ name: quoted.replace(/\\(.)/gu, "$1"), email })),
    ),
    Option.flatMap(Option.fromNullishOr(phraseForm.exec(text)), ([, name = "", spec = ""]) =>
      Option.map(asAddress(spec), (email) => ({ name, email })),
    ),
    Option.map(asAddress(text), (email) => ({ name: "", email })),
  ]);

describe("Email properties", () => {
  it.prop("a generated address decodes as an EmailAddress", [address], ([email]) =>
    Schema.is(Email.EmailAddress)(email),
  );

  it.prop(
    "formatAddress writes exactly one mailbox, whatever the display name",
    [recipient],
    ([{ email, name }]) => {
      const parsed = parseMailbox(
        Email.formatAddress({ email: Email.EmailAddress.make(email), name }),
      );
      const flat = name.replace(/\t/g, " ");
      assert.deepStrictEqual(parsed, Option.some({ name: flat, email }));
    },
  );

  it.prop(
    "a decoded EmailAddress has one @ and no address-list specials",
    [chars('a@.,;:<>"\\()[] b', { maxLength: 16 })],
    ([text]) => {
      if (!Schema.is(Email.EmailAddress)(text)) return true;
      return text.split("@").length === 2 && !/[,;:<>"\\()[\] ]/.test(text);
    },
  );
});

describe("EmailText properties", () => {
  it.prop("fromHtml never throws on arbitrary text", [Schema.String], ([markup]) => {
    assert.isString(EmailText.fromHtml(markup));
  });

  const tag = Arbitrary.schema(
    Schema.Literals(["p", "div", "b", "a", "span", "li", "h1", "script", "style", "br"]),
  );
  const text = chars("ab &;", { maxLength: 6 });
  const fragment = Arbitrary.map(
    Arbitrary.all([tag, text]),
    ([name, body]) => `<${name}>${body}</${name}>`,
  );

  it.prop(
    "fromHtml of well-formed markup leaves no tags behind",
    [Arbitrary.array(fragment, { maxLength: 6 })],
    ([fragments]) => {
      const output = EmailText.fromHtml(fragments.join(""));
      return !/<\/?[a-z]/i.test(output);
    },
  );
});
