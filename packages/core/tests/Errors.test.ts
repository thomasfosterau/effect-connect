import { describe, expect, it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import {
  EmailSendError,
  isRateLimited,
  Rejected,
  retryAfterSchedule,
  SmsSendError,
  statusOf,
  TransportFailure,
} from "../src/Errors.ts";
import { parseRetryAfter } from "../src/Http.ts";

const NOW = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-21T07:28:00Z"));

describe("parseRetryAfter", () => {
  it.each([
    ["0", Option.some(Duration.zero)],
    [" 120 ", Option.some(Duration.seconds(120))],
    ["Wed, 21 Oct 2026 07:28:30 GMT", Option.some(Duration.seconds(30))],
    // A date already past asks for no wait, not a negative one.
    ["Wed, 21 Oct 2026 07:00:00 GMT", Option.some(Duration.zero)],
    ["1.5", Option.none()],
    ["-3", Option.none()],
    ["soon", Option.none()],
    ["", Option.none()],
  ])("%j", (value, expected) => {
    expect(parseRetryAfter(value, NOW)).toStrictEqual(expected);
  });
});

describe("isRateLimited", () => {
  it("is a 429, or a provider's own rate-limit code", () => {
    const base = { provider: "x", message: "m" };
    const rejected = (fields: ConstructorParameters<typeof Rejected>[0]) =>
      new SmsSendError({ ...base, reason: new Rejected(fields) });
    expect(isRateLimited(rejected({ status: Option.some(429) }))).toBe(true);
    expect(isRateLimited(rejected({ status: Option.none(), rateLimited: true }))).toBe(true);
    expect(isRateLimited(rejected({ status: Option.some(503) }))).toBe(false);
    expect(isRateLimited(new SmsSendError({ ...base, reason: new TransportFailure() }))).toBe(
      false,
    );
  });

  it("round-trips through the error's schema", () => {
    const error = new EmailSendError({
      provider: "x",
      message: "m",
      reason: new Rejected({
        status: Option.some(429),
        rateLimited: true,
        retryAfter: Option.some(Duration.seconds(5)),
      }),
    });
    const codec = Schema.fromJsonString(Schema.toCodecJson(EmailSendError));
    const json = Schema.encodeSync(codec)(error);
    expect(json).toContain(
      '"reason":{"_tag":"Rejected","status":429,"rateLimited":true,"retryAfter":5000}',
    );
    const decoded = Schema.decodeSync(codec)(json);
    expect(decoded).toStrictEqual(error);
    expect(statusOf(decoded)).toStrictEqual(Option.some(429));
  });
});

describe("retryAfterSchedule", () => {
  it.effect("waits the advertised time, and the fallback's otherwise", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const errors = [
        new EmailSendError({
          provider: "x",
          message: "slow down",
          reason: new Rejected({
            status: Option.some(429),
            retryAfter: Option.some(Duration.seconds(10)),
          }),
        }),
        new EmailSendError({
          provider: "x",
          message: "busy",
          reason: new Rejected({ status: Option.some(503) }),
        }),
      ];
      const fiber = yield* Ref.getAndUpdate(attempts, (count) => count + 1).pipe(
        Effect.flatMap((count) =>
          Option.match(Array.get(errors, count), {
            onNone: () => Effect.succeed(count),
            onSome: (error) => Effect.fail(error),
          }),
        ),
        Effect.retry(retryAfterSchedule(Schedule.spaced("1 second"))),
        Effect.forkChild,
      );
      yield* TestClock.adjust("9 seconds");
      expect(yield* Ref.get(attempts)).toBe(1);
      yield* TestClock.adjust("1 second");
      expect(yield* Ref.get(attempts)).toBe(2);
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(fiber)).toBe(2);
    }),
  );
});
