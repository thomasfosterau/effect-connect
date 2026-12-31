// Fixtures follow the payloads in Cloudflare's event subscription reference.

import { assert, layer } from "@effect/vitest";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { EmailAddress } from "@thomasfosterau/effect-connect/Email";
import { decodeEvent, decodeEvents } from "../src/Events.ts";

const event = (type: string, extra: Readonly<Record<string, Schema.Json>> = {}) => ({
  type: `cf.email.sending.message.${type}`,
  source: {
    type: "email.sending",
    zoneId: "023e105f4ecef8ad9ca31a8372d0c353",
    domain: "example.com",
  },
  payload: {
    eventId: "0190d0c4-7e9a-7b3c-9f12-1a2b3c4d5e6f",
    messageId: "0101018f7d0c4d9a-msg-deadbeef",
    sender: "noreply@example.com",
    recipient: "user@example.net",
    subject: "Welcome",
    terminal: type !== "deferred",
    delivery: { status: type },
    ...extra,
  },
  metadata: {
    accountId: "f9f79265f388666de8122cfb508d7776",
    eventSubscriptionId: "1830c4bb612e43c3af7f4cada31fbf3f",
    eventSchemaVersion: 1,
    eventTimestamp: "2026-06-01T02:48:57.132Z",
  },
});

const at = DateTime.makeUnsafe("2026-06-01T02:48:57.132Z");
const providerMessageId = "0101018f7d0c4d9a-msg-deadbeef";

layer(Layer.empty)("decodeEvent", (it) => {
  it.effect("maps each sending event onto a delivery event", () =>
    Effect.gen(function* () {
      const decoded = yield* Effect.forEach(
        [
          event("delivered", {
            delivery: { status: "delivered", provider: "gmail", smtpStatusCode: "250" },
          }),
          event("bounced", {
            bounce: {
              type: "hard",
              classification: "permanent_failure",
              reason: "5.1.1 no such user",
            },
          }),
          event("bounced"),
          event("complained", { complaint: { type: "abuse" } }),
          event("failed", { failure: { reason: "delivery_failed" } }),
          event("failed"),
          event("rejected", {
            rejection: {
              reason: "suppressed",
              party: "recipient",
              detail: "Recipient is suppressed",
            },
          }),
          event("rejected"),
        ],
        decodeEvent,
        { concurrency: 1 },
      );
      assert.deepStrictEqual(Array.getSomes(decoded), [
        { _tag: "Delivered", providerMessageId, at },
        {
          _tag: "Bounced",
          providerMessageId,
          at,
          permanent: true,
          recipients: [EmailAddress.make("user@example.net")],
          reason: "5.1.1 no such user",
        },
        {
          _tag: "Bounced",
          providerMessageId,
          at,
          permanent: true,
          recipients: [EmailAddress.make("user@example.net")],
          reason: "bounced",
        },
        {
          _tag: "Complained",
          providerMessageId,
          at,
          recipients: [EmailAddress.make("user@example.net")],
        },
        { _tag: "Failed", providerMessageId, at, reason: "delivery_failed" },
        { _tag: "Failed", providerMessageId, at, reason: "failed" },
        { _tag: "Failed", providerMessageId, at, reason: "rejected: suppressed" },
        { _tag: "Failed", providerMessageId, at, reason: "rejected: unknown" },
      ]);
    }),
  );

  it.effect("deferred and unknown types report nothing", () =>
    Effect.gen(function* () {
      const deferred = yield* decodeEvent(
        event("deferred", {
          bounce: { type: "soft", classification: "temporary_failure", reason: "4.2.0" },
        }),
      );
      const unknown = yield* decodeEvent({
        ...event("delivered"),
        type: "cf.email.sending.message.opened",
      });
      const foreign = yield* decodeEvent({ ...event("delivered"), type: "something.else" });
      assert.ok(Option.isNone(deferred) && Option.isNone(unknown) && Option.isNone(foreign));
    }),
  );

  it.effect(
    "decodeEvents keeps the batch's order, skips deferred, and fails on a malformed body",
    () =>
      Effect.gen(function* () {
        const events = yield* decodeEvents({
          messages: [
            { body: event("delivered") },
            { body: event("deferred") },
            { body: event("complained") },
          ],
        });
        assert.deepStrictEqual(
          events.map((entry) => entry._tag),
          ["Delivered", "Complained"],
        );
        const malformed = yield* Effect.exit(decodeEvents({ messages: [{ body: { type: "x" } }] }));
        assert.ok(Exit.isFailure(malformed));
      }),
  );

  it.effect("a timestamp that isn't ISO 8601 fails", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        decodeEvent({ ...event("delivered"), metadata: { eventTimestamp: "yesterday" } }),
      );
      assert.ok(Exit.isFailure(exit));
    }),
  );
});
