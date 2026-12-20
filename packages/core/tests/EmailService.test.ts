import { describe, expect, it as effectIt, test } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import { type EmailMessage } from "../src/Email.ts";
import { EmailRecording, EmailService, send, sendBatch, sent } from "../src/EmailService.ts";
import { truncateUpstreamBody, UPSTREAM_BODY_LIMIT } from "../src/Errors.ts";

const message = (to: string): EmailMessage => ({
  from: { email: "sender@example.com" },
  to: [{ email: to }],
  subject: "s",
  text: "t",
});

describe("EmailService.layerRecording", () => {
  effectIt.layer(EmailService.layerRecording(), { buildPerTest: true })((it) => {
    it.effect("records every send and numbers the ids from 1", () =>
      Effect.gen(function* () {
        const first = yield* send(message("a@example.com"));
        const rest = yield* sendBatch([message("b@example.com"), message("c@example.com")]);
        const results = [first, ...rest];
        const recorded = yield* sent;
        expect(recorded.map((m) => m.to[0].email)).toEqual([
          "a@example.com",
          "b@example.com",
          "c@example.com",
        ]);
        expect(results.map((r) => r.id)).toStrictEqual([
          Option.some("recorded-1"),
          Option.some("recorded-2"),
          Option.some("recorded-3"),
        ]);
      }),
    );

    it.effect("is a fresh recorder per layer build, sharing nothing between builds", () =>
      Effect.gen(function* () {
        const first = yield* Layer.build(EmailService.layerRecording());
        const second = yield* Layer.build(EmailService.layerRecording());
        yield* Context.get(first, EmailService).send(message("a@example.com"));
        yield* Context.get(second, EmailService).send(message("b@example.com"));
        expect(yield* Context.get(first, EmailRecording).sent).toHaveLength(1);
        expect(yield* Context.get(second, EmailRecording).sent).toHaveLength(1);
      }),
    );

    it.effect("numbers concurrent sends atomically", () =>
      Effect.gen(function* () {
        const results = yield* Effect.forEach(
          ["a@example.com", "b@example.com", "c@example.com"],
          (to) => send(message(to)),
          { concurrency: 3 },
        );
        expect(yield* sent).toHaveLength(3);
        expect(
          Arr.sort(
            results.map((result) => Option.getOrElse(result.id, () => "")),
            Order.String,
          ),
        ).toEqual(["recorded-1", "recorded-2", "recorded-3"]);
      }),
    );

    it.effect("keeps the deprecated array overload for migration", () =>
      Effect.gen(function* () {
        const recorded: Array<EmailMessage> = [];
        const context = yield* Layer.build(EmailService.layerRecording(recorded));
        yield* send(message("a@example.com")).pipe(Effect.provideContext(context));
        expect(recorded).toHaveLength(1);
      }),
    );
  });
});

describe("truncateUpstreamBody", () => {
  test("bounds a vendor body to the limit", () => {
    expect(truncateUpstreamBody("x".repeat(5_000))).toHaveLength(UPSTREAM_BODY_LIMIT);
  });

  test("leaves a short body alone", () => {
    expect(truncateUpstreamBody("short")).toBe("short");
  });
});
