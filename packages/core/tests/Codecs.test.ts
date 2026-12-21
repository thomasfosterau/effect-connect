// Messages cross queues and Worker bindings as their encoded form, so each
// channel's codec must give back the message it encoded.
// (EmailMessage is pinned by Email.test.ts instead: its address pattern has no generator.)

import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import {
  EmailSendError,
  SendFailureReason,
  SmsSendError,
  WhatsAppSendError,
} from "../src/Errors.ts";
import { SmsMessage } from "../src/Sms.ts";
import { WhatsAppMessage } from "../src/WhatsApp.ts";

const roundTrips =
  <S extends Schema.Codec<unknown, unknown>>(schema: S) =>
  ([value]: readonly [S["Type"]]) => {
    const json = Schema.encodeUnknownSync(Schema.fromJsonString(schema))(value);
    assert.deepStrictEqual(Schema.decodeSync(Schema.fromJsonString(schema))(json), value);
  };

describe("message codecs", () => {
  it.prop("SmsMessage survives JSON", [SmsMessage], roundTrips(SmsMessage));
  it.prop("WhatsAppMessage survives JSON", [WhatsAppMessage], roundTrips(WhatsAppMessage));
});

describe("send errors", () => {
  const SendErrorFields = Schema.Struct({
    provider: Schema.String,
    message: Schema.String,
    reason: SendFailureReason,
  });

  it.prop("every channel's send error encodes to the same shape", [SendErrorFields], ([fields]) => {
    const encoded = [
      Schema.encodeUnknownSync(EmailSendError)(new EmailSendError(fields)),
      Schema.encodeUnknownSync(SmsSendError)(new SmsSendError(fields)),
      Schema.encodeUnknownSync(WhatsAppSendError)(new WhatsAppSendError(fields)),
    ].map(({ _tag, ...rest }) => rest);
    assert.deepStrictEqual(encoded[1], encoded[0]);
    assert.deepStrictEqual(encoded[2], encoded[0]);
  });

  it.prop("a send error survives JSON, reason and all", [SendErrorFields], ([fields]) =>
    roundTrips(Schema.toCodecJson(EmailSendError))([new EmailSendError(fields)]),
  );
});
