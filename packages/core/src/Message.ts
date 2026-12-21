/**
 * The `Message` aggregate: one outgoing email, SMS or WhatsApp message and
 * its delivery status, declared on the `Message` root type.
 *
 * Needs the optional peer `@thomasfosterau/effect-domain`; subpath-only, so
 * the root entry stays free of it.
 *
 * @module Message
 * @since 0.7.0
 */
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Aggregate, Decision, Ontology, Type } from "@thomasfosterau/effect-domain";
import { EmailMessage } from "./Email.ts";
import { SmsMessage } from "./Sms.ts";
import { WhatsAppMessage } from "./WhatsApp.ts";

/**
 * What a message sends, on which channel.
 *
 * @example
 * ```ts
 * import * as Message from "@thomasfosterau/effect-connect/Message"
 * import * as Sms from "@thomasfosterau/effect-connect/Sms"
 * import { strictEqual } from "node:assert"
 *
 * const content = Message.sms(new Sms.SmsMessage({ to: Sms.PhoneNumber.make("+61412345678"), body: "Your order has shipped." }))
 * strictEqual(content._tag, "Sms")
 * ```
 *
 * @since 0.7.0
 */
export const Content = Schema.Union([
  Schema.TaggedStruct("Email", {
    message: EmailMessage,
    stream: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("Sms", { message: SmsMessage }),
  Schema.TaggedStruct("WhatsApp", { message: WhatsAppMessage }),
]);

/**
 * The decoded type of the {@link Content} schema.
 *
 * @since 0.7.0
 */
export type Content = typeof Content.Type;

/**
 * Email {@link Content}. `stream` (since 0.11.0) names the suppression
 * stream it is sent on (`transactional`, `marketing`, …); without one it is
 * `Suppression.defaultStream`.
 *
 * @since 0.7.0
 */
export const email = (message: EmailMessage, options?: { readonly stream?: string }): Content =>
  options?.stream === undefined
    ? { _tag: "Email", message }
    : { _tag: "Email", message, stream: options.stream };

/**
 * SMS {@link Content}.
 *
 * @since 0.7.0
 */
export const sms = (message: SmsMessage): Content => ({ _tag: "Sms", message });

/**
 * WhatsApp {@link Content}.
 *
 * @since 0.7.0
 */
export const whatsApp = (message: WhatsAppMessage): Content => ({ _tag: "WhatsApp", message });

/**
 * Where a message is: `queued` until a send is attempted, then `sent` once
 * the provider accepts it or `failed` when the send or the delivery fails, and
 * `delivered` when the provider reports it so. `rejected` (since 0.10.0) is a
 * send the provider refused for good (an invalid address, an unverified
 * sender): it is never tried again.
 *
 * @since 0.7.0
 */
export const Status = Schema.Literals(["queued", "sent", "failed", "delivered", "rejected"]);

/**
 * The decoded type of the {@link Status} schema.
 *
 * @since 0.7.0
 */
export type Status = typeof Status.Type;

/**
 * The root type of the aggregate. `accepted` is whether a provider has
 * accepted the message, after which it is never sent again; `attempts`
 * counts the sends tried.
 *
 * @since 0.7.0
 */
export const Message = Type.make("Message", {
  fields: {
    content: Content,
    status: Status,
    accepted: Schema.Boolean,
    attempts: Schema.Int,
    providerId: Schema.optionalKey(Schema.String),
    lastFailure: Schema.optionalKey(Schema.String),
  },
});

/**
 * A stored message: an instance of {@link Message}.
 *
 * @since 0.7.0
 */
export type Instance = Type.Instance<typeof Message>;

/**
 * The ontology the aggregate is declared on. A backend that checks
 * relationships or derives tables reads it.
 *
 * @since 0.7.0
 */
export const ontology = Ontology.make([Message]);

/**
 * Recorded when a message is queued.
 *
 * @since 0.7.0
 */
export class MessageQueued extends Schema.TaggedClass<
  MessageQueued,
  { readonly brand: unique symbol }
>()("MessageQueued", {
  channel: Schema.Literals(["Email", "Sms", "WhatsApp"]),
}) {}

/**
 * Recorded when a provider accepts a message.
 *
 * @since 0.7.0
 */
export class MessageSent extends Schema.TaggedClass<
  MessageSent,
  { readonly brand: unique symbol }
>()("MessageSent", {
  attempt: Schema.Int,
  providerId: Schema.optionalKey(Schema.String),
}) {}

/**
 * Recorded when a send fails, or a provider reports the message undeliverable.
 *
 * @since 0.7.0
 */
export class MessageFailed extends Schema.TaggedClass<
  MessageFailed,
  { readonly brand: unique symbol }
>()("MessageFailed", {
  reason: Schema.String,
}) {}

/**
 * Recorded when a provider reports a message delivered.
 *
 * @since 0.7.0
 */
export class MessageDelivered extends Schema.TaggedClass<
  MessageDelivered,
  { readonly brand: unique symbol }
>()("MessageDelivered", {}) {}

/**
 * Create a message, `queued`.
 *
 * @since 0.7.0
 */
export class Queue extends Schema.TaggedClass<Queue, { readonly brand: unique symbol }>()("Queue", {
  content: Content,
}) {}

/**
 * Record that a provider accepted the message. Unchanged once one has.
 *
 * @since 0.7.0
 */
export class RecordSent extends Schema.TaggedClass<RecordSent, { readonly brand: unique symbol }>()(
  "RecordSent",
  {
    providerId: Schema.optionalKey(Schema.String),
  },
) {}

/**
 * Record that a send failed. Unchanged once a provider has accepted the
 * message, so a late failure cannot undo a send. A `permanent` failure
 * (since 0.10.0) marks the message `rejected`, so it is never sent again.
 *
 * @since 0.7.0
 */
export class RecordSendFailed extends Schema.TaggedClass<
  RecordSendFailed,
  { readonly brand: unique symbol }
>()("RecordSendFailed", {
  reason: Schema.String,
  permanent: Schema.optionalKey(Schema.Boolean),
}) {}

/**
 * Record a provider's delivery callback: `delivered`, or `failed` with a
 * reason (a bounce, a block). Unchanged when the message already has that
 * status.
 *
 * @example
 * ```ts
 * import * as Message from "@thomasfosterau/effect-connect/Message"
 * import * as Sms from "@thomasfosterau/effect-connect/Sms"
 * import { Aggregate, Transaction } from "@thomasfosterau/effect-domain"
 * import * as Testing from "@thomasfosterau/effect-domain/Testing"
 * import * as Effect from "effect/Effect"
 * import * as Layer from "effect/Layer"
 * import { strictEqual } from "node:assert"
 *
 * // In a provider's webhook handler, for the message id it reports.
 * const onDelivered = (id: string) =>
 *   Transaction.atomically(
 *     Aggregate.execute(Message.Messages, id, new Message.RecordDelivery({ outcome: "delivered" })),
 *   )
 *
 * const content = Message.sms(new Sms.SmsMessage({ to: Sms.PhoneNumber.make("+61412345678"), body: "Your order has shipped." }))
 * const program = Effect.gen(function* () {
 *   yield* Transaction.atomically(Aggregate.execute(Message.Messages, "m-1", new Message.Queue({ content })))
 *   return yield* onDelivered("m-1")
 * })
 * const backend = Testing.repository(Message.Messages).pipe(Layer.provideMerge(Testing.layer))
 * const { state } = Effect.runSync(program.pipe(Effect.provide(backend)))
 * strictEqual(state.fields.status, "delivered")
 * ```
 *
 * @since 0.7.0
 */
export class RecordDelivery extends Schema.TaggedClass<
  RecordDelivery,
  { readonly brand: unique symbol }
>()("RecordDelivery", {
  outcome: Schema.Literals(["delivered", "failed"]),
  reason: Schema.optionalKey(Schema.String),
}) {}

const partition = Aggregate.partition(ontology, { roots: [Message] });

const channelOf = (content: Content) => content._tag;

const failureOf = (reason: Option.Option<string>) =>
  Option.getOrElse(reason, () => "the provider reported the message undeliverable");

const delivery = (message: Instance, command: RecordDelivery) =>
  Match.value(command.outcome).pipe(
    Match.when("delivered", () =>
      message.fields.status === "delivered"
        ? Decision.unchanged
        : Decision.accept(Type.patch(message, { status: "delivered", accepted: true }), [
            new MessageDelivered(),
          ]),
    ),
    Match.when("failed", () => {
      if (message.fields.status === "failed" && message.fields.accepted) {
        return Decision.unchanged;
      }
      const reason = failureOf(Option.fromUndefinedOr(command.reason));
      return Decision.accept(
        Type.patch(message, { status: "failed", accepted: true, lastFailure: reason }),
        [new MessageFailed({ reason })],
      );
    }),
    Match.exhaustive,
  );

/**
 * The aggregate, keyed by the message id. A dispatcher derives the id from
 * the outbox event that asked for the message, so the same event never
 * queues a second message.
 *
 * @since 0.7.0
 */
export const Messages = Aggregate.forRoot(Message, {
  partition,
  id: Schema.String,
  events: [MessageQueued, MessageSent, MessageFailed, MessageDelivered],
})
  .creates(Queue, ({ content }) =>
    Effect.succeed(
      Decision.accept(
        Type.of(Message, { content, status: "queued", accepted: false, attempts: 0 }),
        [new MessageQueued({ channel: channelOf(content) })],
      ),
    ),
  )
  .handles(RecordSent, (message, { providerId }) => {
    if (message.fields.accepted) {
      return Effect.succeed(Decision.unchanged);
    }
    const attempt = message.fields.attempts + 1;
    const sent = Type.patch(message, { status: "sent", accepted: true, attempts: attempt });
    return Effect.succeed(
      Decision.accept(providerId === undefined ? sent : Type.patch(sent, { providerId }), [
        new MessageSent({ attempt, ...(providerId !== undefined && { providerId }) }),
      ]),
    );
  })
  .handles(RecordSendFailed, (message, { reason, permanent }) =>
    Effect.succeed(
      message.fields.accepted
        ? Decision.unchanged
        : Decision.accept(
            Type.patch(message, {
              status: permanent === true ? "rejected" : "failed",
              attempts: message.fields.attempts + 1,
              lastFailure: reason,
            }),
            [new MessageFailed({ reason })],
          ),
    ),
  )
  .handles(RecordDelivery, (message, command) => Effect.succeed(delivery(message, command)));
