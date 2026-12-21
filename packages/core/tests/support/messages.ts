import * as Schema from "effect/Schema";
import { EmailMessage } from "../../src/Email.ts";
import { PushMessage } from "../../src/Push.ts";
import { SmsMessage } from "../../src/Sms.ts";

/** An email message from its wire (JSON) form: plain address strings, base64 attachments. */
export const email = (fields: typeof EmailMessage.Encoded): EmailMessage =>
  Schema.decodeSync(EmailMessage)(fields);

/** An SMS message from its wire form. */
export const sms = (fields: typeof SmsMessage.Encoded): SmsMessage =>
  Schema.decodeSync(SmsMessage)(fields);

/** A push message from its wire form. */
export const push = (fields: typeof PushMessage.Encoded): PushMessage =>
  Schema.decodeSync(PushMessage)(fields);

/**
 * An email message's wire form typed as a checked message, standing in for
 * one built without its checks, so a test can prove the boundary decode
 * still refuses it.
 */
export const forgedEmail = (fields: typeof EmailMessage.Encoded): EmailMessage =>
  // SAFETY: deliberately unchecked; the code under test must refuse it.
  fields as unknown as EmailMessage;
