import { describe, expect, layer, test } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { EmailMessage } from "../src/Email.ts";
import { email } from "./support/messages.ts";
import { EmailService, Recording, send, sendBatch } from "../src/EmailService.ts";
import { truncateUpstreamBody, UPSTREAM_BODY_LIMIT } from "../src/Errors.ts";

const message = (to: string) =>
  email({ from: { email: "sender@example.com" }, to: [{ email: to }], subject: "s", text: "t" });

describe("EmailService.layerRecording", () => {
  layer(EmailService.layerRecording())((it) => {
    it.effect("records every send and numbers the ids from 1", () =>
      Effect.gen(function* () {
        const first = yield* send(message("a@example.com"));
        const rest = yield* sendBatch([message("b@example.com"), message("c@example.com")]);
        const results = [first, ...rest];
        const recording = yield* Recording;
        const sent = yield* recording.sent;
        expect(sent.map((emailMessage) => emailMessage.to[0].email)).toEqual([
          "a@example.com",
          "b@example.com",
          "c@example.com",
        ]);
        expect(results.map((result) => result.id)).toStrictEqual([
          Option.some("recorded-1"),
          Option.some("recorded-2"),
          Option.some("recorded-3"),
        ]);
      }),
    );

    it.effect("is a fresh recorder per layer build", () =>
      Effect.gen(function* () {
        const recordingLayer = EmailService.layerRecording();
        const first = yield* Layer.build(recordingLayer);
        const second = yield* Layer.build(recordingLayer);
        const firstResult = yield* Context.get(first, EmailService).send(message("a@example.com"));
        const secondResult = yield* Context.get(second, EmailService).send(
          message("b@example.com"),
        );
        const firstSent = yield* Context.get(first, Recording).sent;
        const secondSent = yield* Context.get(second, Recording).sent;
        expect(firstSent.map((emailMessage) => emailMessage.to[0].email)).toEqual([
          "a@example.com",
        ]);
        expect(secondSent.map((emailMessage) => emailMessage.to[0].email)).toEqual([
          "b@example.com",
        ]);
        expect(firstResult.id).toStrictEqual(Option.some("recorded-1"));
        expect(secondResult.id).toStrictEqual(Option.some("recorded-1"));
      }),
    );
  });
});

describe("EmailService.layerRecording array compatibility", () => {
  const sent: Array<EmailMessage> = [];

  layer(EmailService.layerRecording(sent))((it) => {
    it.effect("keeps the deprecated array overload for one release", () =>
      Effect.gen(function* () {
        yield* send(message("a@example.com"));
        expect(sent.map((emailMessage) => emailMessage.to[0].email)).toEqual(["a@example.com"]);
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
