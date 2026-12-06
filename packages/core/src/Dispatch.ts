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
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Aggregate, Transaction } from "@thomasfosterau/effect-domain";
import type { Outbox, Repository } from "@thomasfosterau/effect-domain";
import type {
  AggregateAlreadyExists,
  TransientFailure,
  VersionConflict,
} from "@thomasfosterau/effect-domain/Errors";
import { EmailService } from "./EmailService.ts";
import { SmsService } from "./SmsService.ts";
import { WhatsAppService } from "./WhatsAppService.ts";
import * as Message from "./Message.ts";

/**
 * A send that failed. The message is recorded `failed` first, so handling
 * the entry again retries it.
 *
 * @since 0.7.0
 */
export class SendFailed extends Schema.TaggedError<SendFailed, { readonly brand: unique symbol }>()(
  "SendFailed",
  {
    id: Schema.String,
    channel: Schema.String,
    message: Schema.String,
  },
) {}

/**
 * A message's channel has no service in the context: provide that channel's
 * provider layer. Nothing is recorded, so handling the entry again retries it.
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
 * What handling did with one message: `sent` now, or `skipped` because a
 * provider had already accepted it.
 *
 * @since 0.7.0
 */
export interface Dispatched {
  readonly id: string;
  readonly channel: Message.Content["_tag"];
  readonly outcome: "sent" | "skipped";
}

/**
 * The failures a commit of a `Message` can report: another dispatcher
 * moving the same message, or the backend.
 *
 * @since 0.7.0
 */
export type CommitError = AggregateAlreadyExists | VersionConflict | TransientFailure;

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

/** Send through `service` when the context holds it, as `channel`, answering the provider's id. */
const through = <S>(
  id: string,
  channel: Message.Content["_tag"],
  service: Effect.Effect<Option.Option<S>>,
  sendWith: (
    service: S,
  ) => Effect.Effect<{ readonly id: Option.Option<string> }, { readonly message: string }>,
) =>
  Effect.flatMap(Effect.flatMap(service, Effect.fromOption), (found) =>
    sendWith(found).pipe(
      Effect.map((result) => result.id),
      Effect.mapError((error) => new SendFailed({ id, channel, message: error.message })),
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
        service.send({ idempotencyKey: id, ...message }),
      ),
    Sms: ({ message }) =>
      through(id, "Sms", Effect.serviceOption(SmsService), (service) => service.send(message)),
    WhatsApp: ({ message }) =>
      through(id, "WhatsApp", Effect.serviceOption(WhatsAppService), (service) =>
        service.send(message),
      ),
  });

/** Queue, send and record one message. */
const dispatchOne = Effect.fnUntraced(function* (id: string, content: Message.Content) {
  const message = yield* queued(id, content);
  const stored = message.fields.content;
  if (message.fields.accepted) {
    return { id, channel: stored._tag, outcome: "skipped" } satisfies Dispatched;
  }
  const providerId = yield* send(id, stored).pipe(
    Effect.catchTag("SendFailed", (failed) =>
      Effect.andThen(
        record(id, new Message.RecordSendFailed({ reason: failed.message })),
        Effect.fail(failed),
      ),
    ),
  );
  yield* record(
    id,
    new Message.RecordSent(
      Option.match(providerId, { onNone: () => ({}), onSome: (sent) => ({ providerId: sent }) }),
    ),
  );
  return { id, channel: stored._tag, outcome: "sent" } satisfies Dispatched;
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
   * only what has not gone; the first failure stops the entry, and handling
   * it again retries from there. Entries of the `Message` aggregate itself
   * send nothing. An email carries the message id as its `idempotencyKey`
   * (unless it has its own), so a provider that honours keys sends it once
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
 * import * as Message from "@thomasfosterau/effect-connect/Message"
 * import type { EmailMessage } from "@thomasfosterau/effect-connect/Email"
 * import { EmailService } from "@thomasfosterau/effect-connect/EmailService"
 * import * as Testing from "@thomasfosterau/effect-domain/Testing"
 * import * as Effect from "effect/Effect"
 * import * as Layer from "effect/Layer"
 * import { strictEqual } from "node:assert"
 *
 * const dispatcher = Dispatch.make((event) =>
 *   Effect.succeed(
 *     event._tag === "OrderPlaced"
 *       ? [
 *           Message.email({
 *             from: { email: "shop@example.com" },
 *             to: [{ email: "ada@example.com" }],
 *             subject: "Thanks for your order",
 *             text: "It ships tomorrow.",
 *           }),
 *         ]
 *       : [],
 *   ),
 * )
 *
 * const entry = { aggregate: "Order", id: "o-1", version: 0n, events: [{ _tag: "OrderPlaced", payload: {} }] }
 * const sent: Array<EmailMessage> = []
 * const layer = Layer.mergeAll(
 *   Testing.repository(Message.Messages).pipe(Layer.provideMerge(Testing.layer)),
 *   EmailService.layerRecording(sent),
 * )
 * const program = Effect.gen(function* () {
 *   yield* dispatcher.handle(entry)
 *   yield* dispatcher.handle(entry) // a redelivery sends nothing
 * })
 * Effect.runSync(program.pipe(Effect.provide(layer)))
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
          Arr.map(contents, (content, position) => ({
            id: messageId(entry, index, position),
            content,
          })),
        ),
      { concurrency: 1 },
    );
    return yield* Effect.forEach(
      Arr.flatten(planned),
      ({ id, content }) => dispatchOne(id, content),
      { concurrency: 1 },
    );
  }),
});
