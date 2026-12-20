import * as Effect from "effect/Effect";
import * as Metric from "effect/Metric";
import { sendsTotal, type SendOutcome } from "@thomasfosterau/effect-connect/Transport";

export const withFreshMetricRegistry = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.provideService(effect, Metric.MetricRegistry, Metric.MetricRegistry.defaultValue());

export const sendCount = (
  channel: string,
  provider: string,
  outcome: SendOutcome,
): Effect.Effect<number> =>
  Metric.value(Metric.withAttributes(sendsTotal, { channel, provider, outcome })).pipe(
    Effect.map((state) => state.count),
  );
