// Svix signatures for Resend's webhooks: the documented known answer, rotation, staleness and decoding.

import { describe, expect, layer } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64 from "effect/encoding/Base64";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type { DeliveryEvent, WebhookRequest } from "@thomasfosterau/effect-connect/Delivery";
import * as Webhook from "../src/Webhook.ts";

// The example in Svix's and Resend's verification docs.
const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const KAT_ID = "msg_p5jXN8AQM9LWM0D4loKWxJek";
const KAT_TIMESTAMP = 1614265330;
const KAT_BODY = '{"test": 2432232314}';
const KAT_SIGNATURE = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=";

const options = { secret: Redacted.make(SECRET) };
const crypto = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto));

const request = (
  signature: string,
  body = KAT_BODY,
  timestamp = KAT_TIMESTAMP,
): WebhookRequest => ({
  url: "https://example.test/hooks/resend",
  headers: {
    "svix-id": KAT_ID,
    "svix-timestamp": String(timestamp),
    "svix-signature": signature,
  },
  body,
});

/** Sign `body` as Svix would with `secret`'s key. */
const sign = (
  body: string,
  timestamp = KAT_TIMESTAMP,
  secret = SECRET,
): Effect.Effect<string, never, Mac.Mac> =>
  Effect.gen(function* () {
    const bytes = yield* Effect.fromResult(Base64.decode(secret.slice(6)));
    const key = yield* Mac.key(Mac.hmacSha256, bytes);
    const mac = yield* Mac.Mac;
    const tag = yield* mac.sign(key, new TextEncoder().encode(`${KAT_ID}.${timestamp}.${body}`));

    return `v1,${Base64.encode(tag)}`;
  }).pipe(Effect.orDie);

const atKatTime = TestClock.setTime(KAT_TIMESTAMP * 1000);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Json));
const event = (type: string, data: { readonly [key: string]: Schema.Json } = {}) =>
  encodeJson({
    type,
    created_at: "2026-12-17T01:02:03.000Z",
    data: { email_id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c", to: ["ada@example.test"], ...data },
  });

const eventsOf = (body: string) =>
  Effect.gen(function* () {
    yield* atKatTime;
    return yield* Webhook.verify(request(yield* sign(body), body), options);
  });

describe("Webhook.verifySignature", () => {
  layer(crypto)((it) => {
    it.effect("accepts the documented known answer", () =>
      Effect.gen(function* () {
        yield* atKatTime;
        expect(yield* Webhook.verifySignature(request(KAT_SIGNATURE), options)).toBe(KAT_BODY);
      }),
    );

    it.effect("accepts any v1 entry, so a rotated secret verifies", () =>
      Effect.gen(function* () {
        yield* atKatTime;
        const old = yield* sign(KAT_BODY, KAT_TIMESTAMP, "whsec_b2xkLXNlY3JldC1rZXktYnl0ZXM=");
        const body = yield* Webhook.verifySignature(
          request(`${old} v1a,ignored ${KAT_SIGNATURE}`),
          options,
        );
        expect(body).toBe(KAT_BODY);
      }),
    );

    it.effect("refuses a signature over another body", () =>
      Effect.gen(function* () {
        yield* atKatTime;
        const error = yield* Effect.flip(
          Webhook.verifySignature(request(KAT_SIGNATURE, '{"test": 1}'), options),
        );
        expect(error.reason).toBe("BadSignature");
      }),
    );

    it.effect("refuses a timestamp outside the tolerance, either way", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime((KAT_TIMESTAMP + 301) * 1000);
        const late = yield* Effect.flip(Webhook.verifySignature(request(KAT_SIGNATURE), options));
        expect(late.reason).toBe("StaleTimestamp");
        yield* TestClock.setTime((KAT_TIMESTAMP - 301) * 1000);
        const early = yield* Effect.flip(Webhook.verifySignature(request(KAT_SIGNATURE), options));
        expect(early.reason).toBe("StaleTimestamp");
        const wide = yield* Webhook.verifySignature(request(KAT_SIGNATURE), {
          ...options,
          tolerance: "10 minutes",
        });
        expect(wide).toBe(KAT_BODY);
      }),
    );

    it.effect("refuses a missing header and a non-numeric timestamp", () =>
      Effect.gen(function* () {
        yield* atKatTime;
        const missing = yield* Effect.flip(
          Webhook.verifySignature({ ...request(KAT_SIGNATURE), headers: {} }, options),
        );
        expect(missing.reason).toBe("MissingHeader");
        const odd = request(KAT_SIGNATURE);
        const bad = yield* Effect.flip(
          Webhook.verifySignature(
            { ...odd, headers: { ...odd.headers, "svix-timestamp": "1e9" } },
            options,
          ),
        );
        expect(bad.reason).toBe("StaleTimestamp");
      }),
    );

    it.effect("accepts the secret without its whsec_ prefix", () =>
      Effect.gen(function* () {
        yield* atKatTime;
        expect(
          yield* Webhook.verifySignature(request(KAT_SIGNATURE), {
            secret: Redacted.make(SECRET.slice(6)),
          }),
        ).toBe(KAT_BODY);
      }),
    );

    it.effect("dies on a secret that is not base64", () =>
      Effect.gen(function* () {
        yield* atKatTime;
        const exit = yield* Effect.exit(
          Webhook.verifySignature(request(KAT_SIGNATURE), {
            secret: Redacted.make("whsec_not base64!"),
          }),
        );
        expect(exit._tag).toBe("Failure");
      }),
    );
  });
});

describe("Webhook.verify", () => {
  layer(crypto)((it) => {
    it.effect("decodes each delivery outcome", () =>
      Effect.gen(function* () {
        const at = DateTime.makeUnsafe("2026-12-17T01:02:03.000Z");
        const providerMessageId = "4ef9a417-02e9-4d39-ad75-9611e0fcc33c";
        const delivered = yield* eventsOf(event("email.delivered"));
        expect(delivered).toEqual([{ _tag: "Delivered", providerMessageId, at }]);

        const bounced = yield* eventsOf(
          event("email.bounced", {
            to: ["Ada <ada@example.test>", "not an address"],
            bounce: { type: "Permanent", subType: "General", message: "mailbox does not exist" },
          }),
        );
        expect(bounced).toEqual([
          {
            _tag: "Bounced",
            providerMessageId,
            at,
            permanent: true,
            recipients: ["ada@example.test"],
            reason: "Permanent: General: mailbox does not exist",
          },
        ]);

        const [temporary] = yield* eventsOf(
          event("email.bounced", { bounce: { type: "Transient" } }),
        );
        expect(temporary).toMatchObject({ _tag: "Bounced", permanent: false });

        const complained = yield* eventsOf(event("email.complained"));
        expect(complained).toEqual([
          { _tag: "Complained", providerMessageId, at, recipients: ["ada@example.test"] },
        ]);

        const failed = yield* eventsOf(event("email.failed", { failed: {} }));
        expect(failed).toEqual([
          { _tag: "Failed", providerMessageId, at, reason: "no reason given" },
        ]);

        const [suppressed] = yield* eventsOf(
          event("email.suppressed", { suppressed: { type: "OnAccountSuppressionList" } }),
        );
        expect(suppressed).toMatchObject({
          _tag: "Failed",
          reason: "suppressed: OnAccountSuppressionList",
        });

        const [bare] = yield* eventsOf(event("email.bounced"));
        expect(bare).toMatchObject({
          _tag: "Bounced",
          permanent: false,
          reason: "no reason given",
        });
        const [bareFailed] = yield* eventsOf(event("email.failed"));
        expect(bareFailed).toMatchObject({ _tag: "Failed", reason: "no reason given" });
        const [bareSuppressed] = yield* eventsOf(event("email.suppressed"));
        expect(bareSuppressed).toMatchObject({ _tag: "Failed", reason: "suppressed" });

        const [noRecipients] = yield* eventsOf(
          encodeJson({
            type: "email.complained",
            created_at: "2026-12-17T01:02:03.000Z",
            data: { email_id: providerMessageId },
          }),
        );
        expect(noRecipients).toMatchObject({ _tag: "Complained", recipients: [] });

        expect(yield* eventsOf(event("email.opened"))).toEqual([]);
      }),
    );

    it.effect("fails Malformed on a signed body that is not a Resend event", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(eventsOf('{"type":"email.delivered"}'));
        expect(error.reason).toBe("Malformed");
      }),
    );
  });
});

const serve = (web: Request) => {
  const recorded: Array<DeliveryEvent> = [];
  return Webhook.handler(options, (events) => Effect.sync(() => recorded.push(...events))).pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(web)),
    Effect.map((response) => ({ status: response.status, recorded })),
  );
};

describe("Webhook.handler", () => {
  layer(crypto)((it) => {
    it.effect("records a verified request and answers 204", () =>
      Effect.gen(function* () {
        yield* atKatTime;
        const body = event("email.delivered");
        const result = yield* serve(
          new Request("http://localhost/hooks/resend", {
            method: "POST",
            headers: request(yield* sign(body), body).headers,
            body,
          }),
        );
        expect(result.status).toBe(204);
        expect(result.recorded).toHaveLength(1);
      }),
    );

    it.effect("answers 401 without recording a forged request", () =>
      Effect.gen(function* () {
        yield* atKatTime;
        const body = event("email.delivered");
        const result = yield* serve(
          new Request("http://localhost/hooks/resend", {
            method: "POST",
            headers: request(KAT_SIGNATURE, body).headers,
            body,
          }),
        );
        expect(result).toEqual({ status: 401, recorded: [] });
      }),
    );
  });
});
