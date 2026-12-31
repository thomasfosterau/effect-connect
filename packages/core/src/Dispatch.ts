/**
 * The outbox consumer: sends the messages an application's events ask for,
 * each recorded as a `Message` first, so a redelivered entry sends nothing
 * twice.
 *
 * Needs the optional peer `@thomasfosterau/effect-domain`; subpath-only, so
 * the root entry stays free of it.
 *
 * @module Dispatch
 * @since 0.7.0
 */
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { Aggregate, Transaction } from "@thomasfosterau/effect-domain";
import type { Outbox, Repository } from "@thomasfosterau/effect-domain";
import type {
  AggregateAlreadyExists,
  StoredStateInvalid,
  TransientFailure,
  VersionConflict,
} from "@thomasfosterau/effect-domain/Errors";
import { EmailMessage, fitIdempotencyKey, type EmailAddress } from "./Email.ts";
import { statusOf, type SendError } from "./Errors.ts";
import { EmailService } from "./EmailService.ts";
import { SmsService } from "./SmsService.ts";
import { WhatsAppService } from "./WhatsAppService.ts";
import * as Delivery from "./Delivery.ts";
import * as Message from "./Message.ts";
import * as Suppression from "./Suppression.ts";

/**
 * A send that failed. The message is recorded `failed` first, so handling
 * the entry again retries it. `status` is the provider's HTTP status when it
 * answered (since 0.10.0).
 *
 * @since 0.7.0
 */
export class SendFailed extends Schema.TaggedError<SendFailed, { readonly brand: unique symbol }>()(
  "SendFailed",
  {
    id: Schema.String,
    channel: Schema.String,
    message: Schema.String,
    status: Schema.OptionFromOptionalKey(Schema.Int),
  },
) {}

/**
 * Whether a provider's answer refuses a send for good: a 4xx other than the
 * ones a retry can clear (408 timeout, 409 conflict, 425 too early, 429 rate
 * limited). A transport failure (`none`) and a 5xx are transient.
 *
 * @example
 * ```ts
 * import * as Option from "effect/Option"
 * import * as Dispatch from "@thomasfosterau/effect-connect/Dispatch"
 * import { strictEqual } from "node:assert"
 *
 * strictEqual(Dispatch.isPermanentStatus(Option.some(422)), true)
 * strictEqual(Dispatch.isPermanentStatus(Option.some(429)), false)
 * strictEqual(Dispatch.isPermanentStatus(Option.none()), false)
 * ```
 *
 * @since 0.10.0
 */
export const isPermanentStatus = (status: Option.Option<number>): boolean =>
  Option.exists(
    status,
    (code) => code >= 400 && code < 500 && !Array.contains([408, 409, 425, 429], code),
  );

/**
 * A message's channel has no service in the context, or its service is a
 * no-op that dropped the message for want of a credential: provide that
 * channel's provider layer (or bind its credential). The message is not
 * recorded as accepted, so handling the entry again retries it.
 *
 * @since 0.7.0
 */
export class ChannelUnavailable extends Schema.TaggedError<
  ChannelUnavailable,
  { readonly brand: unique symbol }
>()("ChannelUnavailable", {
  id: Schema.String,
  channel: Schema.String,
}) {}

/**
 * Maps one event of an outbox entry to the messages it sends, none for an
 * event that sends nothing. It may render templates or look up recipients.
 *
 * @since 0.7.0
 */
export type Route<E = never, R = never> = (
  event: Outbox.Event,
  entry: Outbox.Entry,
) => Effect.Effect<ReadonlyArray<Message.Content>, E, R>;

/**
 * What handling did with one message: `sent` now, `skipped` because a
 * provider had already accepted it or rejected it for good, `rejected`
 * now (since 0.10.0) because the provider refused it for good, or
 * `suppressed` (since 0.11.0) because every `to` recipient of an email is on
 * the suppression list.
 *
 * @since 0.7.0
 */
export interface Dispatched {
  readonly id: string;
  readonly channel: Message.Content["_tag"];
  readonly outcome: "sent" | "skipped" | "rejected" | "suppressed";
}

/**
 * The failures a commit of a `Message` can report: another dispatcher
 * moving the same message, a stored message that no longer decodes, or the
 * backend.
 *
 * @since 0.7.0
 */
export type CommitError =
  | AggregateAlreadyExists
  | StoredStateInvalid
  | VersionConflict
  | TransientFailure;

/**
 * What handling an entry needs: a transaction, the outbox the `Message`
 * events go to, and the `Message` repository.
 *
 * @since 0.7.0
 */
export type Requirements = Transaction.Transaction | Outbox.Outbox | Repository.For<"Message">;

/**
 * The id of the `index`th message of the `event`th event of `entry`:
 * stable, so a redelivered entry finds the messages it queued.
 *
 * @example
 * ```ts
 * import * as Dispatch from "@thomasfosterau/effect-connect/Dispatch"
 * import { strictEqual } from "node:assert"
 *
 * const entry = { aggregate: "Order", id: "o/1", version: 2n, events: [] }
 * strictEqual(Dispatch.messageId(entry, 0, 1), "Order:o%2F1:2:0:1")
 * ```
 *
 * @since 0.7.0
 */
export const messageId = (entry: Outbox.Entry, event: number, index: number): string =>
  [entry.aggregate, entry.id, String(entry.version), String(event), String(index)]
    .map(encodeURIComponent)
    .join(":");

/** The kernel's errors that cannot arise for a `Message`: it has no tenant, archive or missing instance. */
const orDieImpossible = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.catchTags(effect, {
    AggregateNotFound: Effect.die,
    CrossTenantAccess: Effect.die,
    InstanceArchived: Effect.die,
  });

/** Load the message `id`, queuing `content` under it when there is none. */
const queued = (id: string, content: Message.Content) =>
  Transaction.atomically(
    Effect.gen(function* () {
      const repository = yield* Message.Messages.Repository;
      const current = yield* repository.load(id);
      if (Option.isSome(current)) {
        return current.value.state;
      }
      const { state } = yield* Aggregate.execute(
        Message.Messages,
        id,
        new Message.Queue({ content }),
      );

      return state;
    }),
  ).pipe(orDieImpossible);

const record = (id: string, command: Message.RecordSent | Message.RecordSendFailed) =>
  Transaction.atomically(Aggregate.execute(Message.Messages, id, command)).pipe(orDieImpossible);

/** What a channel's `send` answers. */
interface SendResult {
  readonly id: Option.Option<string>;
  readonly dropped?: true;
}

/** Send through `service` when the context holds it, as `channel`. */
const through = <S>(
  id: string,
  channel: Message.Content["_tag"],
  service: Effect.Effect<Option.Option<S>>,
  sendWith: (service: S) => Effect.Effect<SendResult, SendError>,
) =>
  Effect.flatMap(Effect.flatMap(service, Effect.fromOption), (found) =>
    sendWith(found).pipe(
      Effect.mapError(
        (error) => new SendFailed({ id, channel, message: error.message, status: statusOf(error) }),
      ),
    ),
  ).pipe(
    Effect.catchTag("NoSuchElementError", () =>
      Effect.fail(new ChannelUnavailable({ id, channel })),
    ),
  );

/** Send `content` through its channel's service. */
const send = (id: string, content: Message.Content) =>
  Match.valueTags(content, {
    Email: ({ message }) =>
      through(id, "Email", Effect.serviceOption(EmailService), (service) =>
        Effect.flatMap(fitIdempotencyKey(message.idempotencyKey ?? id), (idempotencyKey) =>
          service.send(
            new EmailMessage(
              { ...Struct.omit(message, ["idempotencyKey"]), idempotencyKey },
              { disableChecks: true },
            ),
          ),
        ),
      ),
    Sms: ({ message }) =>
      through(id, "Sms", Effect.serviceOption(SmsService), (service) => service.send(message)),
    WhatsApp: ({ message }) =>
      through(id, "WhatsApp", Effect.serviceOption(WhatsAppService), (service) =>
        service.send(message),
      ),
  });

/**
 * The email without its suppressed recipients, or `none` when every `to`
 * recipient is suppressed. Other channels, and every message when the
 * context holds no `SuppressionList`, pass unchanged.
 */
const unsuppressedEmail = Effect.fnUntraced(function* (
  content: Extract<Message.Content, { readonly _tag: "Email" }>,
  list: Suppression.SuppressionList["Service"],
) {
  const stream = content.stream ?? Suppression.defaultStream;
  const kept = <A extends { readonly email: EmailAddress }>(recipients: ReadonlyArray<A>) =>
    Effect.filter(recipients, (recipient) =>
      Effect.map(list.isSuppressed(recipient.email, stream), (suppressed) => !suppressed),
    );
  const { message } = content;
  const to = yield* kept(message.to);
  if (!Array.isArrayNonEmpty(to)) {
    return Option.none<Message.Content>();
  }
  const cc = yield* kept(message.cc ?? []);
  const bcc = yield* kept(message.bcc ?? []);

  return Option.some<Message.Content>({
    ...content,
    message: new EmailMessage(
      {
        ...Struct.omit(message, ["to", "cc", "bcc"]),
        to,
        ...(Array.isArrayNonEmpty(cc) && { cc }),
        ...(Array.isArrayNonEmpty(bcc) && { bcc }),
      },
      { disableChecks: true },
    ),
  });
});

const unsuppressed = (content: Message.Content) =>
  Effect.flatMap(Effect.serviceOption(Suppression.SuppressionList), (list) =>
    Option.match(list, {
      onNone: () => Effect.succeedSome(content),
      onSome: (found) =>
        Match.valueTags(content, {
          Email: (email) => unsuppressedEmail(email, found),
          Sms: () => Effect.succeedSome(content),
          WhatsApp: () => Effect.succeedSome(content),
        }),
    }),
  );

/** Queue, send and record one message. */
const dispatchOne = Effect.fnUntraced(function* (id: string, content: Message.Content) {
  const message = yield* queued(id, content);
  const stored = message.fields.content;
  const dispatched = (outcome: Dispatched["outcome"]): Dispatched => ({
    id,
    channel: stored._tag,
    outcome,
  });
  if (message.fields.accepted || message.fields.status === "rejected") {
    return dispatched("skipped");
  }
  const sendable = yield* unsuppressed(stored);
  if (Option.isNone(sendable)) {
    yield* record(
      id,
      new Message.RecordSendFailed({
        reason: "suppressed: every recipient is on the suppression list",
        permanent: true,
      }),
    );
    return dispatched("suppressed");
  }
  const result = yield* send(id, sendable.value).pipe(
    Effect.map(Option.some<SendResult>),
    Effect.catchTag("SendFailed", (failed) => {
      const permanent = isPermanentStatus(failed.status);
      return Effect.andThen(
        record(id, new Message.RecordSendFailed({ reason: failed.message, permanent })),
        permanent ? Effect.succeed(Option.none<SendResult>()) : Effect.fail(failed),
      );
    }),
  );
  if (Option.isNone(result)) {
    return dispatched("rejected");
  }
  if (result.value.dropped === true) {
    yield* record(
      id,
      new Message.RecordSendFailed({
        reason: "no transport is configured for the channel, so the message was dropped",
      }),
    );
    return yield* new ChannelUnavailable({ id, channel: stored._tag });
  }
  yield* record(
    id,
    new Message.RecordSent(
      Option.match(result.value.id, {
        onNone: () => ({}),
        onSome: (sent) => ({ providerId: sent }),
      }),
    ),
  );

  return dispatched("sent");
});

/**
 * A dispatcher for the messages `route` asks for.
 *
 * @since 0.7.0
 */
export interface Dispatcher<E, R> {
  /**
   * Send every message the entry's events ask for, in order, each recorded
   * as a `Message` before it is sent and updated after (`sent`, or `failed`
   * with the reason). A message a provider has accepted is skipped, so
   * handling the same entry again (after a failure, or a redelivery) sends
   * only what has not gone; the first transient failure stops the entry, and
   * handling it again retries from there. A permanent rejection
   * ({@link isPermanentStatus}) is recorded `rejected`, never tried again, and
   * does not stop the entry. A send a no-op transport drops is recorded as
   * failed, not accepted, and fails {@link ChannelUnavailable}. Entries of the `Message` aggregate itself
   * send nothing. An email carries the message id as its `idempotencyKey`
   * (unless it has its own; either hashed by `Email.fitIdempotencyKey` past
   * 256 characters), so a provider that honours keys sends it once
   * even when a crash comes between its acceptance and the record. SMS and
   * WhatsApp have no such key at Twilio: a crash in that window can send one
   * of those twice, so they are at least once.
   */
  readonly handle: (
    entry: Outbox.Entry,
  ) => Effect.Effect<
    ReadonlyArray<Dispatched>,
    E | SendFailed | ChannelUnavailable | CommitError,
    R | Requirements
  >;
}

/**
 * Make a {@link Dispatcher}: the outbox consumer for an application's
 * events. Each message goes through the channel service in the context
 * (`EmailService`, `SmsService` or `WhatsAppService`); a channel with none
 * fails `ChannelUnavailable`.
 *
 * @example
 * ```ts
 * import * as Dispatch from "@thomasfosterau/effect-connect/Dispatch"
 * import * as Email from "@thomasfosterau/effect-connect/Email"
 * import * as Message from "@thomasfosterau/effect-connect/Message"
 * import { EmailService, Recording } from "@thomasfosterau/effect-connect/EmailService"
 * import * as Testing from "@thomasfosterau/effect-domain/Testing"
 * import * as Effect from "effect/Effect"
 * import * as Layer from "effect/Layer"
 * import { strictEqual } from "node:assert"
 *
 * const dispatcher = Dispatch.make((event) =>
 *   Effect.succeed(
 *     event._tag === "OrderPlaced"
 *       ? [
 *           Message.email(new Email.EmailMessage({
 *             from: { email: Email.EmailAddress.make("shop@example.com") },
 *             to: [{ email: Email.EmailAddress.make("ada@example.com") }],
 *             subject: "Thanks for your order",
 *             text: "It ships tomorrow.",
 *           })),
 *         ]
 *       : [],
 *   ),
 * )
 *
 * const entry = { aggregate: "Order", id: "o-1", version: 0n, events: [{ _tag: "OrderPlaced", payload: {} }] }
 * const layer = Layer.mergeAll(
 *   Testing.repository(Message.Messages).pipe(Layer.provideMerge(Testing.layer)),
 *   EmailService.layerRecording(),
 * )
 * const program = Effect.gen(function* () {
 *   yield* dispatcher.handle(entry)
 *   yield* dispatcher.handle(entry) // a redelivery sends nothing
 *   const recording = yield* Recording
 *   return yield* recording.sent
 * })
 * const sent = Effect.runSync(program.pipe(Effect.provide(layer)))
 * strictEqual(sent.length, 1)
 * ```
 *
 * @since 0.7.0
 */
export const make = <E = never, R = never>(route: Route<E, R>): Dispatcher<E, R> => ({
  handle: Effect.fn("Dispatch.handle")(function* (entry: Outbox.Entry) {
    if (entry.aggregate === Message.Messages.name) {
      return [];
    }
    const planned = yield* Effect.forEach(
      entry.events,
      (event, index) =>
        Effect.map(route(event, entry), (contents) =>
          Array.map(contents, (content, position) => ({
            id: messageId(entry, index, position),
            content,
          })),
        ),
      { concurrency: 1 },
    );
    return yield* Effect.forEach(
      Array.flatten(planned),
      ({ id, content }) => dispatchOne(id, content),
      { concurrency: 1 },
    );
  }),
});

/**
 * What {@link recordDelivery} did with an event: `recorded` on its message,
 * `unknown` when no message has the provider's id, or `ignored` when the
 * event changes no message's status (a complaint: the message was delivered).
 *
 * @since 0.11.0
 */
export type DeliveryRecorded = "recorded" | "unknown" | "ignored";

/**
 * Apply a provider's {@link Delivery.DeliveryEvent} to the `Message` it
 * reports on: `Delivered` marks it `delivered`; `Bounced` and `Failed` mark it
 * `failed` with the provider's reason. `messageId` finds the message for the
 * provider's id (the `providerId` a `Message` records when its send is
 * accepted); a backend with a query by `providerId` answers it. Delivery
 * reports can arrive out of order and more than once: each is applied as it
 * comes, and one that repeats the message's status changes nothing. When the
 * context holds a `SuppressionList` (since 0.11.0), a permanent bounce and a
 * complaint also suppress their recipients on every stream
 * (`Suppression.fromDelivery`).
 *
 * @example
 * ```ts
 * import * as Dispatch from "@thomasfosterau/effect-connect/Dispatch"
 * import * as Delivery from "@thomasfosterau/effect-connect/Delivery"
 * import * as Message from "@thomasfosterau/effect-connect/Message"
 * import * as Sms from "@thomasfosterau/effect-connect/Sms"
 * import { Aggregate, Transaction } from "@thomasfosterau/effect-domain"
 * import * as Testing from "@thomasfosterau/effect-domain/Testing"
 * import * as DateTime from "effect/DateTime"
 * import * as Effect from "effect/Effect"
 * import * as Layer from "effect/Layer"
 * import * as Option from "effect/Option"
 * import { strictEqual } from "node:assert"
 *
 * const content = Message.sms(new Sms.SmsMessage({ to: Sms.PhoneNumber.make("+61412345678"), body: "Your order has shipped." }))
 * const delivered = Delivery.DeliveryEvent.cases.Delivered.make({
 *   providerMessageId: "SM1",
 *   at: DateTime.makeUnsafe(0),
 * })
 * const program = Effect.gen(function* () {
 *   yield* Transaction.atomically(Aggregate.execute(Message.Messages, "m-1", new Message.Queue({ content })))
 *   return yield* Dispatch.recordDelivery(delivered, {
 *     messageId: (providerId) => Effect.succeed(providerId === "SM1" ? Option.some("m-1") : Option.none()),
 *   })
 * })
 * const backend = Testing.repository(Message.Messages).pipe(Layer.provideMerge(Testing.layer))
 * strictEqual(Effect.runSync(program.pipe(Effect.provide(backend))), "recorded")
 * ```
 *
 * @since 0.11.0
 */
export const recordDelivery = Effect.fn("Dispatch.recordDelivery")(function* <E = never, R = never>(
  event: Delivery.DeliveryEvent,
  options: {
    readonly messageId: (providerMessageId: string) => Effect.Effect<Option.Option<string>, E, R>;
  },
) {
  const list = yield* Effect.serviceOption(Suppression.SuppressionList);
  if (Option.isSome(list)) {
    yield* Suppression.fromDelivery(event).pipe(
      Effect.provideService(Suppression.SuppressionList, list.value),
    );
  }
  const command = Delivery.DeliveryEvent.match(event, {
    Delivered: () => Option.some(new Message.RecordDelivery({ outcome: "delivered" })),
    Bounced: ({ reason, permanent }) =>
      Option.some(
        new Message.RecordDelivery({
          outcome: "failed",
          reason: `${permanent ? "bounced" : "bounced (temporary)"}: ${reason}`,
        }),
      ),
    Complained: () => Option.none<Message.RecordDelivery>(),
    Failed: ({ reason }) => Option.some(new Message.RecordDelivery({ outcome: "failed", reason })),
  });
  if (Option.isNone(command)) {
    const ignored: DeliveryRecorded = "ignored";
    return ignored;
  }
  const id = yield* options.messageId(event.providerMessageId);
  if (Option.isNone(id)) {
    const unknown: DeliveryRecorded = "unknown";
    return unknown;
  }
  const recorded: DeliveryRecorded = "recorded";
  const missing: DeliveryRecorded = "unknown";
  return yield* Transaction.atomically(
    Aggregate.execute(Message.Messages, id.value, command.value),
  ).pipe(
    Effect.as(recorded),
    Effect.catchTag("AggregateNotFound", () => Effect.succeed(missing)),
    orDieImpossible,
  );
});
