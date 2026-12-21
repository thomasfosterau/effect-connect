import { describe, expect, layer, test } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { isGone, PushSendError, PushValidationError, Rejected } from "../src/Errors.ts";
import { decodePushMessage, PushEndpoint, PushMessage } from "../src/Push.ts";
import { push } from "./support/messages.ts";
import { PushService, Recording, sendPush, sendPushBatch } from "../src/PushService.ts";

const decodeEndpoint = Schema.decodeUnknownSync(PushEndpoint);
const subscription = {
  endpoint: "https://push.example.net/send/abc",
  keys: { p256dh: "BCVxsr7N", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
};

describe("PushEndpoint", () => {
  test("accepts an https URL", () => {
    expect(decodeEndpoint(subscription.endpoint)).toBe(subscription.endpoint);
  });

  test("rejects http, credentials, a fragment and a relative URL", () => {
    expect(() => decodeEndpoint("http://push.example.net/x")).toThrow(Schema.SchemaError);
    expect(() => decodeEndpoint("https://user:pw@push.example.net/x")).toThrow(Schema.SchemaError);
    expect(() => decodeEndpoint("https://push.example.net/x#frag")).toThrow(Schema.SchemaError);
    expect(() => decodeEndpoint("/send/abc")).toThrow(Schema.SchemaError);
  });
});

describe("PushMessage", () => {
  test("rejects a negative TTL, a topic with spaces and keys that are not base64url", () => {
    const decode = Schema.decodeUnknownSync(PushMessage);
    expect(() => decode({ subscription, ttl: -1 })).toThrow(Schema.SchemaError);
    expect(() => decode({ subscription, topic: "two words" })).toThrow(Schema.SchemaError);
    expect(() =>
      decode({ subscription: { ...subscription, keys: { p256dh: "a+b", auth: "c" } } }),
    ).toThrow(Schema.SchemaError);
  });
});

describe("decodePushMessage", () => {
  layer(PushService.layerRecording())((it) => {
    it.effect("fails PushValidationError with every issue", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          decodePushMessage({ subscription: { ...subscription, endpoint: "ftp://x" }, ttl: -1 }),
        );
        expect(error).toBeInstanceOf(PushValidationError);
        expect(error.issues.length).toBeGreaterThanOrEqual(2);
        const message = yield* decodePushMessage({ subscription, urgency: "high" });
        expect(message.urgency).toBe("high");
      }),
    );
  });
});

describe("PushService.layerRecording", () => {
  layer(PushService.layerRecording())((it) => {
    it.effect("records sends and batches in order", () =>
      Effect.gen(function* () {
        const one = yield* sendPush(push({ subscription }));
        const batch = yield* sendPushBatch([
          push({ subscription }),
          push({ subscription, payload: "x" }),
        ]);
        const recording = yield* Recording;
        const sent = yield* recording.sent;
        expect(one.id).toStrictEqual(Option.some("recorded-1"));
        expect(batch.map((result) => result.id)).toStrictEqual([
          Option.some("recorded-2"),
          Option.some("recorded-3"),
        ]);
        expect(sent).toHaveLength(3);
      }),
    );
  });
});

const sendError = (status: Option.Option<number>, gone?: boolean) =>
  new PushSendError({
    provider: "x",
    message: "m",
    reason: new Rejected({ status }),
    ...(gone === true && { gone }),
  });

describe("isGone", () => {
  test("reads the flag or a 404 or 410 status", () => {
    expect(isGone(sendError(Option.some(404)))).toBe(true);
    expect(isGone(sendError(Option.some(410)))).toBe(true);
    expect(isGone(sendError(Option.none(), true))).toBe(true);
    expect(isGone(sendError(Option.some(500)))).toBe(false);
    expect(isGone(sendError(Option.none()))).toBe(false);
  });
});
