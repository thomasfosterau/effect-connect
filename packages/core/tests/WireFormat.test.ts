// The JSON every message model encodes to is a wire format (messages cross queues and the outbox):
// each fixture decodes and encodes back to itself, key for key.

import { describe, expect, it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Schema from "effect/Schema";
import { EmailMessage } from "../src/Email.ts";
import { PushMessage } from "../src/Push.ts";
import { SmsMessage } from "../src/Sms.ts";
import { WhatsAppMessage } from "../src/WhatsApp.ts";

const roundTrip =
  (schema: Schema.Codec<unknown, unknown>) =>
  (json: Schema.Json): Schema.Json =>
    Schema.encodeSync(Schema.toCodecJson(schema))(
      Schema.decodeSync(Schema.toCodecJson(schema))(json),
    );

const email = {
  from: { email: "noreply@example.com", name: "Example" },
  to: [{ email: "ada@example.com", name: "Ada" }, { email: "grace@example.com" }],
  cc: [{ email: "carol@example.com" }],
  bcc: [{ email: "dan@example.com" }],
  replyTo: { email: "help@example.com" },
  subject: "Welcome",
  text: "Hello",
  html: "<p>Hello</p>",
  attachments: [
    { filename: "a.txt", content: "aGVsbG8=", contentType: "text/plain" },
    { filename: "logo.png", content: "iVBORw0=", contentType: "image/png", contentId: "logo" },
  ],
  headers: { "X-Campaign": "launch" },
  tags: ["welcome"],
  idempotencyKey: "welcome:ada",
};

const emailTemplate = {
  from: { email: "noreply@example.com" },
  to: [{ email: "ada@example.com" }],
  subject: "Welcome",
  template: { id: "welcome", variables: { name: "Ada", count: 3 } },
};

const sms = { to: "+61400000000", from: "Example", body: "Your code is 123456" };

const whatsApp = [
  { _tag: "Text", to: "+61400000000", from: "+61400000001", body: "Hi" },
  { _tag: "Template", to: "+61400000000", template: { id: "HX123", variables: { "1": "Ada" } } },
];

const push = {
  subscription: {
    endpoint: "https://push.example.com/send/abc",
    keys: { p256dh: "BNcRdreALRFX", auth: "tBHItJI5svbpez7KI4CCXg" },
  },
  payload: '{"title":"Hi"}',
  ttl: 60,
  urgency: "high",
  topic: "news",
};

describe("message wire format", () => {
  it("encodes every email field as it decoded it", () => {
    expect(Array.map([email, emailTemplate], roundTrip(EmailMessage))).toStrictEqual([
      email,
      emailTemplate,
    ]);
  });

  it("encodes SMS, WhatsApp and push messages as they decoded", () => {
    expect(roundTrip(SmsMessage)(sms)).toStrictEqual(sms);
    expect(Array.map(whatsApp, roundTrip(WhatsAppMessage))).toStrictEqual(whatsApp);
    expect(roundTrip(PushMessage)(push)).toStrictEqual(push);
  });
});
