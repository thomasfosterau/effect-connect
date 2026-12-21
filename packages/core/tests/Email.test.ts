import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  decodeEmailMessage,
  EmailAddress,
  EmailMessage,
  EmailSendResult,
  formatAddress,
  Recipient,
  recipientAddresses,
} from "../src/Email.ts";
import { EmailValidationError } from "../src/Errors.ts";

const decodeAddress = Schema.decodeUnknownSync(EmailAddress);
const decodeRecipient = Schema.decodeUnknownSync(Recipient);
const decodeMessage = Schema.decodeUnknownSync(EmailMessage);

describe("EmailAddress", () => {
  it("accepts a well-formed address", () => {
    expect(decodeAddress("test@example.com")).toBe("test@example.com");
  });

  it("rejects an address with no domain", () => {
    expect(() => decodeAddress("invalid-email")).toThrow(Schema.SchemaError);
  });

  it("rejects whitespace inside the address", () => {
    expect(() => decodeAddress("some one@example.com")).toThrow(Schema.SchemaError);
  });

  it.each([
    "first.last+tag@example.com",
    "o'brien@example.co.uk",
    "a!#$%&*/=?^_`{|}~-@example.com",
    "zoë@bücher.example",
    "用户@例子.广告",
    "a@xn--bcher-kva.example",
    "a@sub-domain.example.com",
  ])("accepts %j", (address) => {
    expect(decodeAddress(address)).toBe(address);
  });

  it.each([
    "<attacker@evil.example>",
    "a,b@example.com",
    "a;b@example.com",
    "a@example.com,b@example.com",
    "a@exam>ple.com",
    "a<b@example.com",
    '"a b"@example.com',
    "a(b)@example.com",
    "a\\b@example.com",
    "a:b@example.com",
    "a@[192.0.2.1]",
    "a@example.com\r\nBcc: x@evil.test",
    "a\u0000@example.com",
    "a\u0085@example.com",
    "a\u00a0@example.com",
    ".a@example.com",
    "a.@example.com",
    "a..b@example.com",
    "a@-example.com",
    "a@example-.com",
    "a@example..com",
    "a@example.com.",
    "a@example",
  ])("rejects %j", (address) => {
    expect(() => decodeAddress(address)).toThrow(Schema.SchemaError);
  });
});

describe("formatAddress", () => {
  it("formatAddress uses the bare address when there is no display name", () => {
    expect(formatAddress({ email: EmailAddress.make("a@example.test") })).toBe("a@example.test");
    expect(formatAddress({ email: EmailAddress.make("a@example.test"), name: "A B" })).toBe(
      "A B <a@example.test>",
    );
    expect(formatAddress({ email: EmailAddress.make("a@example.test"), name: "" })).toBe(
      "a@example.test",
    );
  });

  it.each([
    ["Zoë O'Brien-Smith", "Zoë O'Brien-Smith <v@example.test>"],
    ["a, b <c@d.e>", '"a, b <c@d.e>" <v@example.test>'],
    ["x <attacker@evil.example>, Bob", '"x <attacker@evil.example>, Bob" <v@example.test>'],
    ['say "hi"', '"say \\"hi\\"" <v@example.test>'],
    ["back\\slash", '"back\\\\slash" <v@example.test>'],
    ["trailing \\", '"trailing \\\\" <v@example.test>'],
    ["J. Smith", '"J. Smith" <v@example.test>'],
    ["a;b", '"a;b" <v@example.test>'],
    [" padded", '" padded" <v@example.test>'],
    ["a\r\nBcc: x@evil.test", '"a  Bcc: x@evil.test" <v@example.test>'],
  ])("formatAddress writes %j as a single address", (name, expected) => {
    expect(formatAddress({ email: EmailAddress.make("v@example.test"), name })).toBe(expected);
  });
});

describe("Recipient", () => {
  it("decodes an address with a display name", () => {
    const recipient = decodeRecipient({ email: "test@example.com", name: "Test User" });
    expect(recipient.email).toBe("test@example.com");
    expect(recipient.name).toBe("Test User");
  });

  it("leaves the name key absent when it was absent", () => {
    // `optionalKey`, not `optional`: an absent name must not become
    // `name: undefined`, which a provider would serialise as `"name": null`.
    expect(decodeRecipient({ email: "test@example.com" })).toEqual({ email: "test@example.com" });
  });

  it("accepts address-list punctuation and non-ASCII in a display name", () => {
    const name = 'Zoë "Z" O\'Brien, a <c@d.e>; \\';
    expect(decodeRecipient({ email: "test@example.com", name }).name).toBe(name);
  });

  it.each([
    "a\r\nBcc: x@evil.test",
    "a\nb",
    "a\tb",
    "a\u0000b",
    "a\u007fb",
    "a\u0085b",
    "a\u2028b",
  ])("rejects a display name with a control character or line break (%j)", (name) => {
    expect(() => decodeRecipient({ email: "test@example.com", name })).toThrow(Schema.SchemaError);
  });
});

describe("EmailMessage", () => {
  it("decodes a complete message", () => {
    const message = decodeMessage({
      from: { email: "sender@example.com", name: "Sender" },
      to: [{ email: "recipient@example.com", name: "Recipient" }],
      subject: "Test Subject",
      html: "<p>Test Body</p>",
      text: "Test Body",
    });
    expect(message.subject).toBe("Test Subject");
    expect(message.from.email).toBe("sender@example.com");
    expect(message.to).toHaveLength(1);
  });

  it("requires at least one recipient", () => {
    expect(() =>
      decodeMessage({ from: { email: "sender@example.com" }, to: [], subject: "s" }),
    ).toThrow(Schema.SchemaError);
  });

  it("rejects an invalid address anywhere in the envelope", () => {
    expect(() =>
      decodeMessage({
        from: { email: "sender@example.com" },
        to: [{ email: "recipient@example.com" }],
        bcc: [{ email: "not-an-address" }],
        subject: "s",
      }),
    ).toThrow(Schema.SchemaError);
  });

  it("accepts a provider template without a body, and rejects one with a body", () => {
    const base = {
      from: { email: "sender@example.com" },
      to: [{ email: "recipient@example.com" }],
      subject: "s",
    };
    const message = decodeMessage({ ...base, template: { id: "welcome", variables: { N: 1 } } });
    expect(message.template).toEqual({ id: "welcome", variables: { N: 1 } });
    expect(() => decodeMessage({ ...base, template: { id: "welcome" }, html: "<p>h</p>" })).toThrow(
      Schema.SchemaError,
    );
    expect(() => decodeMessage({ ...base, template: { id: "welcome" }, text: "t" })).toThrow(
      Schema.SchemaError,
    );
    expect(() => decodeMessage({ ...base, template: { id: "" } })).toThrow(Schema.SchemaError);
  });

  it("carries headers and tags through untouched", () => {
    const message = decodeMessage({
      from: { email: "sender@example.com" },
      to: [{ email: "recipient@example.com" }],
      subject: "s",
      headers: { "X-Entity-Ref-ID": "abc" },
      tags: ["welcome"],
    });
    expect(message.headers).toEqual({ "X-Entity-Ref-ID": "abc" });
    expect(message.tags).toEqual(["welcome"]);
  });
});

describe("decodeEmailMessage", () => {
  it.effect("succeeds with the typed message", () =>
    Effect.gen(function* () {
      const message = yield* decodeEmailMessage({
        from: { email: "sender@example.com" },
        to: [{ email: "recipient@example.com" }],
        subject: "s",
        text: "t",
      });
      expect(message.to[0].email).toBe("recipient@example.com");
    }),
  );

  it.effect("fails with an EmailValidationError listing each issue", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        decodeEmailMessage({ from: { email: "nope" }, to: [], subject: 1 }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      const error = yield* Effect.flip(
        decodeEmailMessage({ from: { email: "nope" }, to: [], subject: 1 }),
      );
      expect(error).toBeInstanceOf(EmailValidationError);
      expect(error._tag).toBe("EmailValidationError");
      expect(error.issues.length).toBeGreaterThan(0);
      expect(error.issues.join("\n")).toContain("subject");
    }),
  );
});

describe("EmailMessage header fields", () => {
  const base = {
    from: { email: "sender@example.com" },
    to: [{ email: "a@example.com" }],
    subject: "s",
  };
  const decodes = (input: Partial<typeof EmailMessage.Encoded>) =>
    Exit.isSuccess(Schema.decodeUnknownExit(EmailMessage)({ ...base, ...input }));
  const attachment = { filename: "a.txt", content: "YQ==", contentType: "text/plain" };

  it("rejects a line break in the subject, a header value or attachment metadata", () => {
    const accepted = ["x\r\nBcc: c@example.com", "x\ny", "x\u2028y"].flatMap((bad) => [
      decodes({ subject: bad }),
      decodes({ headers: { "X-Ref": bad } }),
      decodes({ attachments: [{ ...attachment, filename: bad }] }),
      decodes({ attachments: [{ ...attachment, contentType: bad }] }),
    ]);
    expect(accepted).toEqual(Array(12).fill(false));
    expect(decodes({ subject: "Ünïcode — fine", attachments: [attachment] })).toBe(true);
    expect(decodes({ subject: "x".repeat(999) })).toBe(false);
  });

  it("rejects a custom header that addresses the message or is not a header name", () => {
    expect(decodes({ headers: { "X-Entity-Ref-ID": "abc", "List-Unsubscribe": "<x>" } })).toBe(
      true,
    );
    const names = ["Bcc", "bcc", "To", "Reply-To", "Sender", "Content-Type", "X Ref", "X:Ref"];
    expect(names.map((name) => decodes({ headers: { [name]: "c@example.com" } }))).toEqual(
      names.map(() => false),
    );
  });

  it("bounds the idempotency key at 256 characters", () => {
    expect(decodes({ idempotencyKey: "k".repeat(256) })).toBe(true);
    expect(decodes({ idempotencyKey: "k".repeat(257) })).toBe(false);
  });
});

describe("EmailSendResult", () => {
  it("decodes the provider id from an optional key", () => {
    expect(Schema.decodeSync(EmailSendResult)({ id: "msg_1" }).id).toStrictEqual(
      Option.some("msg_1"),
    );
    expect(Schema.decodeSync(EmailSendResult)({}).id).toStrictEqual(Option.none());
  });

  it("encodes `none` as an absent key, so a result is plain JSON", () => {
    expect(Schema.encodeSync(EmailSendResult)({ id: Option.none() })).toEqual({});
    expect(Schema.encodeSync(EmailSendResult)({ id: Option.some("msg_1") })).toEqual({
      id: "msg_1",
    });
  });
});

describe("recipientAddresses", () => {
  it("lists to, cc and bcc addresses in that order", () => {
    const message = decodeMessage({
      from: { email: "sender@example.com" },
      to: [{ email: "a@example.com" }],
      cc: [{ email: "b@example.com" }],
      bcc: [{ email: "c@example.com" }, { email: "d@example.com" }],
      subject: "s",
    });
    expect(recipientAddresses(message)).toEqual([
      "a@example.com",
      "b@example.com",
      "c@example.com",
      "d@example.com",
    ]);
  });

  it("is just `to` when cc and bcc are absent", () => {
    const message = decodeMessage({
      from: { email: "sender@example.com" },
      to: [{ email: "a@example.com" }],
      subject: "s",
    });
    expect(recipientAddresses(message)).toEqual(["a@example.com"]);
  });
});
