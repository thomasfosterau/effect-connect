/**
 * Recipients who must not be mailed: those who unsubscribed from a stream,
 * and those whose address bounced for good or who complained, on every
 * stream. `Dispatch` consults it before each email it sends.
 *
 * @module Suppression
 * @since 0.11.0
 */
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Delivery from "./Delivery.ts";
import type { EmailAddress } from "./Email.ts";

/**
 * Why a recipient is suppressed. `HardBounce` and `Complaint` come from
 * delivery reports ({@link fromDelivery}); `Unsubscribed` from the one-click
 * endpoint; `Manual` from an operator.
 *
 * @since 0.11.0
 */
export const Reason = Schema.Literals(["Unsubscribed", "HardBounce", "Complaint", "Manual"]);

/**
 * The decoded type of the {@link Reason} schema.
 *
 * @since 0.11.0
 */
export type Reason = typeof Reason.Type;

/**
 * The stream a message without one belongs to.
 *
 * @since 0.11.0
 */
export const defaultStream = "default";

/**
 * The stream that stands for every stream: a recipient suppressed on it is
 * suppressed everywhere. Bounces and complaints suppress here.
 *
 * @since 0.11.0
 */
export const allStreams = "*";

const keyOf = (recipient: EmailAddress, stream: string) =>
  `${stream}\u0000${recipient.toLowerCase()}`;

/**
 * The suppression list. A stream (`transactional`, `marketing`, …) separates
 * what a recipient opted out of, so an unsubscribe from marketing mail still
 * lets a password reset through. `isSuppressed` is true when the recipient is
 * suppressed on the stream or on {@link allStreams}. Addresses compare
 * case-insensitively.
 *
 * @since 0.11.0
 */
export class SuppressionList extends Context.Service<
  SuppressionList,
  {
    readonly isSuppressed: (recipient: EmailAddress, stream: string) => Effect.Effect<boolean>;
    readonly suppress: (
      recipient: EmailAddress,
      stream: string,
      reason: Reason,
    ) => Effect.Effect<void>;
    readonly unsuppress: (recipient: EmailAddress, stream: string) => Effect.Effect<void>;
  }
>()("@thomasfosterau/effect-connect/SuppressionList") {
  /**
   * A list held in memory, empty at first and lost with the process: for
   * tests and single-instance tools. Back a deployed list with a store.
   *
   * @since 0.11.0
   */
  static readonly layerMemory: Layer.Layer<SuppressionList> = Layer.effect(
    SuppressionList,
    Effect.map(Ref.make(HashMap.empty<string, Reason>()), (entries) => {
      return SuppressionList.of({
        isSuppressed: (recipient, stream) =>
          Effect.map(Ref.get(entries), (map) =>
            Array.some([stream, allStreams], (scope) => HashMap.has(map, keyOf(recipient, scope))),
          ),
        suppress: (recipient, stream, reason) =>
          Ref.update(entries, HashMap.set(keyOf(recipient, stream), reason)),
        unsuppress: (recipient, stream) =>
          Ref.update(entries, HashMap.remove(keyOf(recipient, stream))),
      });
    }),
  );
}

/**
 * The suppressions a delivery report calls for: each recipient of a
 * permanent bounce as `HardBounce`, and each recipient of a complaint as
 * `Complaint`, on {@link allStreams}. Other events, and reports that name no
 * recipient, call for none.
 *
 * @example
 * ```ts
 * import * as Delivery from "@thomasfosterau/effect-connect/Delivery"
 * import * as Suppression from "@thomasfosterau/effect-connect/Suppression"
 * import * as Email from "@thomasfosterau/effect-connect/Email"
 * import * as DateTime from "effect/DateTime"
 * import { deepStrictEqual } from "node:assert"
 *
 * const complaint = Delivery.DeliveryEvent.cases.Complained.make({
 *   providerMessageId: "e-1",
 *   at: DateTime.makeUnsafe(0),
 *   recipients: [Email.EmailAddress.make("ada@example.com")],
 * })
 * deepStrictEqual(Suppression.suppressionsFor(complaint), [
 *   { recipient: "ada@example.com", stream: "*", reason: "Complaint" },
 * ])
 * ```
 *
 * @since 0.11.0
 */
export const suppressionsFor = (
  event: Delivery.DeliveryEvent,
): ReadonlyArray<{
  readonly recipient: EmailAddress;
  readonly stream: string;
  readonly reason: Reason;
}> => {
  const each = (recipients: ReadonlyArray<EmailAddress>, reason: Reason) =>
    Array.map(recipients, (recipient) => ({ recipient, stream: allStreams, reason }));
  return Delivery.DeliveryEvent.match(event, {
    Bounced: ({ permanent, recipients }) => (permanent ? each(recipients, "HardBounce") : []),
    Complained: ({ recipients }) => each(recipients, "Complaint"),
    Delivered: () => [],
    Failed: () => [],
  });
};

/**
 * Apply {@link suppressionsFor} to the list in context.
 *
 * @since 0.11.0
 */
export const fromDelivery = (
  event: Delivery.DeliveryEvent,
): Effect.Effect<void, never, SuppressionList> =>
  Effect.flatMap(SuppressionList, (list) =>
    Effect.forEach(
      suppressionsFor(event),
      ({ recipient, stream, reason }) => list.suppress(recipient, stream, reason),
      { concurrency: 1, discard: true },
    ),
  );
