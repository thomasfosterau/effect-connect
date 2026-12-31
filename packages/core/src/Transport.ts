/**
 * Choosing a provider's transport at a Worker's edge: reading the Worker's
 * `env` bindings, picking the live layer or the no-op, and the no-op sender
 * itself. Every provider's `configFromEnv` / `resolveTransport(env)` / `noop`
 * is built from these, so the rules are stated once:
 *
 * - a blank binding is the same case as an absent one, never a transport
 *   built around an empty credential;
 * - a secret may arrive as a plain string (a local `.dev.vars`) or already
 *   `Redacted` (alchemy wraps it);
 * - the live layer runs on the platform `fetch` (`FetchHttpClient`), so the
 *   resolved layer needs nothing from the caller;
 * - the no-op succeeds without sending and logs one line per message, which
 *   the provider words so that it names no recipient and no body.
 *
 * @module Transport
 * @since 0.1.0
 */

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as String from "effect/String";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";

/**
 * A plain Worker `env` binding as it arrives: a string, or absent. A
 * Cloudflare-materialised `env` leaves an unbound value as a missing key (or
 * a stage binds `null`), so this is the native nullable shape;
 * {@link boundString} is the adapter onto `Option`.
 *
 * @since 0.1.0
 */
export type EnvBinding = string | null | undefined;

/**
 * A secret Worker `env` binding as it arrives: a plain string, an already
 * `Redacted` one, or absent. {@link boundSecret} is the adapter onto `Option`.
 *
 * @since 0.1.0
 */
export type EnvSecretBinding = string | Redacted.Redacted | null | undefined;

/**
 * A plain binding as `some` when present and non-blank, else `none`.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Option from "effect/Option";
 * import { boundString } from "@thomasfosterau/effect-connect/Transport";
 *
 * assert.deepStrictEqual(boundString("+61400000000"), Option.some("+61400000000"));
 * assert.deepStrictEqual(boundString("  "), Option.none());
 * assert.deepStrictEqual(boundString(undefined), Option.none());
 * ```
 *
 * @since 0.1.0
 */
export const boundString = (value: EnvBinding): Option.Option<string> =>
  Option.filter(Option.fromNullishOr(value), (raw) => String.isNonEmpty(raw.trim()));

/**
 * A secret binding as `some(Redacted)` when present and non-blank, else
 * `none`. A plain string is wrapped; an already `Redacted` one is kept.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Option from "effect/Option";
 * import * as Redacted from "effect/Redacted";
 * import { boundSecret } from "@thomasfosterau/effect-connect/Transport";
 *
 * assert.deepStrictEqual(Option.map(boundSecret("re_key"), Redacted.value), Option.some("re_key"));
 * assert.ok(Option.isNone(boundSecret(Redacted.make(" "))));
 * assert.ok(Option.isNone(boundSecret(null)));
 * ```
 *
 * @since 0.1.0
 */
export const boundSecret = (value: EnvSecretBinding): Option.Option<Redacted.Redacted> =>
  Option.flatMap(Option.fromNullishOr(value), (raw) => {
    const secret = Redacted.isRedacted(raw) ? raw : Redacted.make(raw);
    return String.isEmpty(Redacted.value(secret).trim()) ? Option.none() : Option.some(secret);
  });

/**
 * The live layer, on the platform `fetch`, when `config` is `some`, else
 * `fallback` (a provider's no-op). One call site per Worker, so the fallback
 * cannot be forgotten at one of two.
 *
 * @since 0.1.0
 */
export const selectTransport = <C, S>(
  config: Option.Option<C>,
  live: (config: C) => Layer.Layer<S, never, HttpClient.HttpClient>,
  fallback: Layer.Layer<S>,
): Layer.Layer<S> =>
  Option.match(config, {
    onNone: () => fallback,
    onSome: (value) => live(value).pipe(Layer.provide(FetchHttpClient.layer)),
  });

/**
 * The outcome of one message send.
 *
 * @since 0.12.0
 */
export type SendOutcome = "accepted" | "rejected" | "unreachable" | "dropped";

/**
 * The only attributes recorded for a send. Message content and recipients are
 * deliberately absent.
 *
 * @since 0.12.0
 */
export type SendMetricAttributes = {
  readonly channel: string;
  readonly provider: string;
  readonly outcome: SendOutcome;
};

/**
 * The number of message sends, partitioned by channel, provider and outcome.
 *
 * @since 0.12.0
 */
export const sendsTotal = Metric.counter("effect_connect_sends_total", {
  description: "Total message sends by channel, provider and outcome",
  incremental: true,
});

/**
 * Increment {@link sendsTotal} for one outcome, without recording message data.
 *
 * @since 0.12.0
 */
export const recordSend = (attributes: SendMetricAttributes, count = 1): Effect.Effect<void> =>
  Metric.update(
    Metric.withAttributes(sendsTotal, {
      channel: attributes.channel,
      provider: attributes.provider,
      outcome: attributes.outcome,
    }),
    count,
  );

/**
 * A channel's `send` / `sendBatch` that succeed without sending: each message
 * logs one warning (`line(message)`) and answers `{ id: none, dropped: true }`
 * (`dropped` since 0.10.0, so `Dispatch` and other callers that record sends
 * can tell it from an acceptance); a batch is dropped one message at a time. The provider writes the line, and it must
 * name neither the recipient (PII) nor the body (a verification URL or a
 * one-time code is the secret): it exists only to answer "is this channel
 * being dropped for want of a credential?". When `attributes` names the
 * channel and provider, each dropped message also increments {@link sendsTotal}.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Option from "effect/Option";
 * import { PhoneNumber, SmsMessage } from "@thomasfosterau/effect-connect/Sms";
 * import { droppingSender } from "@thomasfosterau/effect-connect/Transport";
 *
 * const sender = droppingSender<SmsMessage>(() => "[example] no credentials; dropping an SMS");
 * const result = Effect.runSync(sender.send(new SmsMessage({ to: PhoneNumber.make("+61412345678"), body: "Your code is 123456" })));
 *
 * assert.ok(Option.isNone(result.id));
 * assert.strictEqual(result.dropped, true);
 * ```
 *
 * @since 0.1.0
 */
export const droppingSender = <M>(
  line: (message: M) => string,
  attributes?: { readonly channel: string; readonly provider: string },
) => {
  const dropOne = (
    message: M,
  ): Effect.Effect<{ readonly id: Option.Option<string>; readonly dropped: true }> =>
    Effect.gen(function* () {
      yield* Effect.logWarning(line(message));
      if (attributes !== undefined) {
        yield* recordSend({ ...attributes, outcome: "dropped" });
      }

      return { id: Option.none<string>(), dropped: true as const };
    });
  return {
    send: dropOne,
    sendBatch: (messages: ReadonlyArray<M>) =>
      Effect.forEach(messages, dropOne, { concurrency: 1 }),
  };
};
