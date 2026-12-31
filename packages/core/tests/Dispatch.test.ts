// Each block gets a fresh in-memory backend; channel services are swapped per call.

import { describe, expect, it as test, layer } from "@effect/vitest";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import { Aggregate, Transaction } from "@thomasfosterau/effect-domain";
import type { Outbox } from "@thomasfosterau/effect-domain";
import * as Testing from "@thomasfosterau/effect-domain/Testing";
import { EmailAddress, type EmailMessage } from "../src/Email.ts";
import type { SmsMessage } from "../src/Sms.ts";
import { email, sms } from "./support/messages.ts";
import { EmailService } from "../src/EmailService.ts";
import { EmailSendError, Rejected, SmsSendError } from "../src/Errors.ts";
import { SmsService } from "../src/SmsService.ts";
import * as Delivery from "../src/Delivery.ts";
import * as Dispatch from "../src/Dispatch.ts";
import * as Message from "../src/Message.ts";
import { SuppressionList } from "../src/Suppression.ts";

const receiptFields = {
  from: { email: "shop@example.test" },
  to: [{ email: "ada@example.test" }],
  subject: "Thanks for your order",
  text: "It ships tomorrow.",
} as const;
const receipt = email(receiptFields);
/** The receipt as the provider got it: with the message id as its idempotency key. */
const keyedReceipt = (idempotencyKey: string) => email({ ...receiptFields, idempotencyKey });
const shippedTo = "+61412345678";
const shipped = sms({ to: shippedTo, body: "Your order has shipped." });

const dispatcher = Dispatch.make((event) =>
  Effect.succeed(
    Match.value(event._tag).pipe(
      Match.when("OrderPlaced", () => [Message.email(receipt), Message.sms(shipped)]),
      Match.when("OrderShipped", () => [Message.sms(shipped)]),
      Match.orElse(() => []),
    ),
  ),
);

const entry: Outbox.Entry = {
  aggregate: "Order",
  id: "o-1",
  version: 0n,
  events: [
    { _tag: "OrderPlaced", payload: {} },
    { _tag: "OrderNoted", payload: {} },
  ],
};
const emailId = Dispatch.messageId(entry, 0, 0);
const smsId = Dispatch.messageId(entry, 0, 1);

const backend = () => Testing.repository(Message.Messages).pipe(Layer.provideMerge(Testing.layer));

const load = (id: string) =>
  Transaction.atomically(
    Effect.flatMap(Message.Messages.Repository, (repository) => repository.load(id)),
  ).pipe(Effect.flatMap(Effect.fromOption), Effect.orDie);

const recordingResult = <M>(sent: Array<M>, message: M) => {
  sent.push(message);
  return { id: Option.some(`recorded-${sent.length}`) };
};

const emailsTo = (sent: Array<EmailMessage>) =>
  EmailService.of({
    send: (message) => Effect.sync(() => recordingResult(sent, message)),
    sendBatch: () => Effect.succeed([]),
  });

const textsTo = (sent: Array<SmsMessage>) =>
  SmsService.of({
    send: (message) => Effect.sync(() => recordingResult(sent, message)),
    sendBatch: () => Effect.succeed([]),
  });

const failingEmail = EmailService.of({
  send: () =>
    Effect.fail(
      new EmailSendError({
        provider: "stub",
        message: "upstream 503",
        reason: new Rejected({ status: Option.some(503) }),
      }),
    ),
  sendBatch: () => Effect.succeed([]),
});

const failingSms = SmsService.of({
  send: () =>
    Effect.fail(
      new SmsSendError({
        provider: "stub",
        message: "upstream 503",
        reason: new Rejected({ status: Option.some(503) }),
      }),
    ),
  sendBatch: () => Effect.succeed([]),
});

const droppingEmail = EmailService.of({
  send: () => Effect.succeed({ id: Option.none(), dropped: true as const }),
  sendBatch: () => Effect.succeed([]),
});

const rejectingWith = (status: Option.Option<number>) =>
  EmailService.of({
    send: () =>
      Effect.fail(
        new EmailSendError({
          provider: "stub",
          message: "refused",
          reason: new Rejected({ status }),
        }),
      ),
    sendBatch: () => Effect.succeed([]),
  });

const rejectingEmail = EmailService.of({
  send: () =>
    Effect.fail(
      new EmailSendError({
        provider: "stub",
        message: "invalid recipient",
        reason: new Rejected({ status: Option.some(422) }),
      }),
    ),
  sendBatch: () => Effect.succeed([]),
});

describe("Dispatch.handle", () => {
  layer(backend())((it) => {
    it.effect("sends each routed message once and records it sent", () =>
      Effect.gen(function* () {
        const emails: Array<EmailMessage> = [];
        const texts: Array<SmsMessage> = [];
        const handle = dispatcher
          .handle(entry)
          .pipe(
            Effect.provideService(EmailService, emailsTo(emails)),
            Effect.provideService(SmsService, textsTo(texts)),
          );
        expect(yield* handle).toEqual([
          { id: emailId, channel: "Email", outcome: "sent" },
          { id: smsId, channel: "Sms", outcome: "sent" },
        ]);
        expect(Array.map(yield* handle, (dispatched) => dispatched.outcome)).toEqual([
          "skipped",
          "skipped",
        ]);
        // The message id is the provider's idempotency key.
        expect(emails).toEqual([keyedReceipt(emailId)]);
        expect(texts).toEqual([shipped]);
        const { state, version } = yield* load(emailId);
        expect(state.fields).toEqual({
          content: Message.email(receipt),
          status: "sent",
          accepted: true,
          attempts: 1,
          providerId: "recorded-1",
        });
        expect(version).toBe(1n);
        const recorded = yield* Testing.recorded;
        expect(
          Array.flatMap(recorded, ({ id, events }) =>
            Array.map(events, (event) => `${id} ${event._tag}`),
          ),
        ).toEqual([
          `${emailId} MessageQueued`,
          `${emailId} MessageSent`,
          `${smsId} MessageQueued`,
          `${smsId} MessageSent`,
        ]);
      }),
    );
  });

  layer(backend())((it) => {
    it.effect("records a failed send, stops the entry and retries only what has not gone", () =>
      Effect.gen(function* () {
        const emails: Array<EmailMessage> = [];
        const texts: Array<SmsMessage> = [];
        const failed = yield* Effect.flip(
          dispatcher
            .handle(entry)
            .pipe(
              Effect.provideService(EmailService, failingEmail),
              Effect.provideService(SmsService, textsTo(texts)),
            ),
        );
        expect(failed).toMatchObject({ _tag: "SendFailed", id: emailId, message: "upstream 503" });
        expect(texts).toEqual([]);
        expect((yield* load(emailId)).state.fields).toMatchObject({
          status: "failed",
          accepted: false,
          attempts: 1,
          lastFailure: "upstream 503",
        });
        const retried = yield* dispatcher
          .handle(entry)
          .pipe(
            Effect.provideService(EmailService, emailsTo(emails)),
            Effect.provideService(SmsService, textsTo(texts)),
          );
        expect(Array.map(retried, (dispatched) => dispatched.outcome)).toEqual(["sent", "sent"]);
        // A retry sends under the same key, so a provider that honours it sends once.
        expect(emails).toEqual([keyedReceipt(emailId)]);
        expect(texts).toEqual([shipped]);
        expect((yield* load(emailId)).state.fields).toMatchObject({ status: "sent", attempts: 2 });
      }),
    );
  });

  layer(backend())((it) => {
    it.effect("fails ChannelUnavailable for a channel with no service, after queuing", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(dispatcher.handle(entry));
        expect(error).toMatchObject({ _tag: "ChannelUnavailable", id: emailId, channel: "Email" });
        expect((yield* load(emailId)).state.fields).toMatchObject({
          status: "queued",
          attempts: 0,
        });
      }),
    );
  });

  layer(backend())((it) => {
    it.effect("sends the stored content on retry, and nothing for the Message aggregate", () =>
      Effect.gen(function* () {
        const texts: Array<SmsMessage> = [];
        const shippedEntry: Outbox.Entry = {
          ...entry,
          version: 3n,
          events: [{ _tag: "OrderShipped", payload: {} }],
        };
        const rerouted = Dispatch.make(() =>
          Effect.succeed([Message.sms(sms({ to: shippedTo, body: "Rerouted." }))]),
        );
        yield* Effect.flip(
          dispatcher.handle(shippedEntry).pipe(Effect.provideService(SmsService, failingSms)),
        );
        yield* rerouted
          .handle(shippedEntry)
          .pipe(Effect.provideService(SmsService, textsTo(texts)));
        expect(texts).toEqual([shipped]);
        const own = yield* Effect.orDie(Effect.fromOption(Array.head(yield* Testing.recorded)));
        expect(own.aggregate).toBe("Message");
        expect(yield* dispatcher.handle(own)).toEqual([]);
      }),
    );
  });

  layer(backend())((it) => {
    it.effect("records a dropped send as failed, not accepted, and sends it later", () =>
      Effect.gen(function* () {
        const emails: Array<EmailMessage> = [];
        const texts: Array<SmsMessage> = [];
        const error = yield* Effect.flip(
          dispatcher
            .handle(entry)
            .pipe(
              Effect.provideService(EmailService, droppingEmail),
              Effect.provideService(SmsService, textsTo(texts)),
            ),
        );
        expect(error).toMatchObject({ _tag: "ChannelUnavailable", id: emailId, channel: "Email" });
        expect((yield* load(emailId)).state.fields).toMatchObject({
          status: "failed",
          accepted: false,
        });
        const retried = yield* dispatcher
          .handle(entry)
          .pipe(
            Effect.provideService(EmailService, emailsTo(emails)),
            Effect.provideService(SmsService, textsTo(texts)),
          );
        expect(Array.map(retried, (dispatched) => dispatched.outcome)).toEqual(["sent", "sent"]);
        expect(emails).toEqual([keyedReceipt(emailId)]);
      }),
    );
  });

  layer(backend())((it) => {
    it.effect("records a permanent rejection, moves on, and never retries it", () =>
      Effect.gen(function* () {
        const texts: Array<SmsMessage> = [];
        const handle = dispatcher
          .handle(entry)
          .pipe(
            Effect.provideService(EmailService, rejectingEmail),
            Effect.provideService(SmsService, textsTo(texts)),
          );
        expect(Array.map(yield* handle, (dispatched) => dispatched.outcome)).toEqual([
          "rejected",
          "sent",
        ]);
        expect(texts).toEqual([shipped]);
        expect((yield* load(emailId)).state.fields).toMatchObject({
          status: "rejected",
          accepted: false,
          lastFailure: "invalid recipient",
        });
        expect(Array.map(yield* handle, (dispatched) => dispatched.outcome)).toEqual([
          "skipped",
          "skipped",
        ]);
      }),
    );
  });

  // How each kind of send failure leaves the message, as a whole: a
  // permanent rejection is recorded and skipped from then on; anything a
  // retry can clear fails the entry and leaves the message to send again.
  const outcomes: ReadonlyArray<readonly [string, EmailService["Service"], "rejected" | "failed"]> =
    [
      ["400", rejectingWith(Option.some(400)), "rejected"],
      ["403", rejectingWith(Option.some(403)), "rejected"],
      ["422", rejectingWith(Option.some(422)), "rejected"],
      ["408", rejectingWith(Option.some(408)), "failed"],
      ["429", rejectingWith(Option.some(429)), "failed"],
      ["500", rejectingWith(Option.some(500)), "failed"],
      ["503", rejectingWith(Option.some(503)), "failed"],
      ["a transport failure", rejectingWith(Option.none()), "failed"],
      ["a dropped send", droppingEmail, "failed"],
    ];
  Array.forEach(outcomes, ([failure, service, status]) => {
    layer(backend())((it) => {
      it.effect(`records ${failure} as ${status}`, () =>
        Effect.gen(function* () {
          const texts: Array<SmsMessage> = [];
          const exit = yield* Effect.exit(
            dispatcher
              .handle(entry)
              .pipe(
                Effect.provideService(EmailService, service),
                Effect.provideService(SmsService, textsTo(texts)),
              ),
          );
          expect(exit._tag).toBe(status === "rejected" ? "Success" : "Failure");
          // A transient failure stops the entry before the next message.
          expect(texts).toHaveLength(status === "rejected" ? 1 : 0);
          expect((yield* load(emailId)).state.fields).toMatchObject({ status, accepted: false });
        }),
      );
    });
  });

  test("treats a 4xx as permanent except the ones a retry can clear", () => {
    expect(
      Array.map([400, 401, 403, 404, 422, 408, 409, 425, 429, 500, 503], (status) =>
        Dispatch.isPermanentStatus(Option.some(status)),
      ),
    ).toEqual([true, true, true, true, true, false, false, false, false, false, false]);
    expect(Dispatch.isPermanentStatus(Option.none())).toBe(false);
  });
});

const execute = (command: Message.RecordDelivery | Message.RecordSendFailed) =>
  Transaction.atomically(Aggregate.execute(Message.Messages, "m-1", command));

describe("Message.Messages", () => {
  layer(backend())((it) => {
    it.effect("records delivery callbacks, idempotently", () =>
      Effect.gen(function* () {
        yield* Transaction.atomically(
          Aggregate.execute(
            Message.Messages,
            "m-1",
            new Message.Queue({ content: Message.sms(shipped) }),
          ),
        );
        const delivered = yield* execute(new Message.RecordDelivery({ outcome: "delivered" }));
        expect(delivered.state.fields).toMatchObject({ status: "delivered", accepted: true });
        const repeated = yield* execute(new Message.RecordDelivery({ outcome: "delivered" }));
        expect(repeated.events).toEqual([]);
        const bounced = yield* execute(new Message.RecordDelivery({ outcome: "failed" }));
        expect(bounced.state.fields).toMatchObject({
          status: "failed",
          lastFailure: "the provider reported the message undeliverable",
        });
        const again = yield* execute(new Message.RecordDelivery({ outcome: "failed" }));
        expect(again.events).toEqual([]);
        // A send failure reported after a provider accepted the message changes nothing.
        const late = yield* execute(new Message.RecordSendFailed({ reason: "timeout" }));
        expect(late.events).toEqual([]);
      }),
    );
  });
});

describe("Dispatch.recordDelivery", () => {
  layer(backend())((it) => {
    it.effect("records a provider's delivery event on the message it sent", () =>
      Effect.gen(function* () {
        yield* dispatcher
          .handle(entry)
          .pipe(
            Effect.provideService(EmailService, emailsTo([])),
            Effect.provideService(SmsService, textsTo([])),
          );
        // The application maps provider ids to message ids; here, its only send.
        const messageId = (providerMessageId: string) =>
          Effect.succeed(providerMessageId === "recorded-1" ? Option.some(emailId) : Option.none());
        const at = DateTime.makeUnsafe(0);
        const bounced = Delivery.DeliveryEvent.cases.Bounced.make({
          providerMessageId: "recorded-1",
          at,
          permanent: true,
          recipients: [],
          reason: "mailbox does not exist",
        });
        expect(yield* Dispatch.recordDelivery(bounced, { messageId })).toBe("recorded");
        expect((yield* load(emailId)).state.fields).toMatchObject({
          status: "failed",
          lastFailure: "bounced: mailbox does not exist",
        });
        const complained = Delivery.DeliveryEvent.cases.Complained.make({
          providerMessageId: "recorded-1",
          at,
          recipients: [],
        });
        expect(yield* Dispatch.recordDelivery(complained, { messageId })).toBe("ignored");
        const stranger = Delivery.DeliveryEvent.cases.Delivered.make({
          providerMessageId: "elsewhere",
          at,
        });
        expect(yield* Dispatch.recordDelivery(stranger, { messageId })).toBe("unknown");
        // A message id nothing has queued is unknown too, not a defect.
        expect(
          yield* Dispatch.recordDelivery(stranger, {
            messageId: () => Effect.succeedSome("never-queued"),
          }),
        ).toBe("unknown");
      }),
    );
  });
});

describe("Dispatch.handle with a SuppressionList", () => {
  layer(Layer.merge(backend(), SuppressionList.layerMemory))((it) => {
    it.effect("never passes a suppressed recipient to a provider", () =>
      Effect.gen(function* () {
        const list = yield* SuppressionList;
        yield* list.suppress(EmailAddress.make("ada@example.test"), "marketing", "Unsubscribed");
        yield* list.suppress(EmailAddress.make("bea@example.test"), "*", "HardBounce");
        const newsletterFields = {
          ...receiptFields,
          cc: [{ email: "bea@example.test" }],
          subject: "News",
        };
        const newsletter = email(newsletterFields);
        const toBoth = email({ ...newsletterFields, to: [{ email: "cy@example.test" }] });
        const routed = Dispatch.make((event) =>
          Effect.succeed(
            Match.value(event._tag).pipe(
              Match.when("OrderPlaced", () => [
                Message.email(newsletter, { stream: "marketing" }),
                Message.email(toBoth, { stream: "marketing" }),
                Message.email(newsletter, { stream: "transactional" }),
              ]),
              Match.orElse(() => []),
            ),
          ),
        );
        const sent: Array<EmailMessage> = [];
        const outcomes = yield* routed
          .handle(entry)
          .pipe(Effect.provideService(EmailService, emailsTo(sent)));
        expect(Array.map(outcomes, ({ outcome }) => outcome)).toEqual([
          "suppressed",
          "sent",
          "sent",
        ]);
        // The hard bounce holds on every stream; the unsubscribe only on marketing.
        expect(Array.map(sent, ({ to, cc }) => [to, cc])).toEqual([
          [[{ email: "cy@example.test" }], undefined],
          [[{ email: "ada@example.test" }], undefined],
        ]);
        expect((yield* load(Dispatch.messageId(entry, 0, 0))).state.fields).toMatchObject({
          status: "rejected",
          lastFailure: "suppressed: every recipient is on the suppression list",
        });
      }),
    );

    it.effect("suppresses the recipients of a permanent bounce it records", () =>
      Effect.gen(function* () {
        const list = yield* SuppressionList;
        const bounced = Delivery.DeliveryEvent.cases.Bounced.make({
          providerMessageId: "elsewhere",
          at: DateTime.makeUnsafe(0),
          permanent: true,
          recipients: [EmailAddress.make("dee@example.test")],
          reason: "no such user",
        });
        expect(
          yield* Dispatch.recordDelivery(bounced, { messageId: () => Effect.succeedNone }),
        ).toBe("unknown");
        expect(yield* list.isSuppressed(EmailAddress.make("dee@example.test"), "default")).toBe(
          true,
        );
      }),
    );
  });
});
