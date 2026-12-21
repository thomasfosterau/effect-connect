// One-click unsubscribe: sealed tokens, the RFC 8058 headers, the POST-only endpoint and the suppression it records.

import { describe, expect, layer, test } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Aead from "effect/crypto/Aead";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Delivery from "../src/Delivery.ts";
import { EmailAddress } from "../src/Email.ts";
import { SuppressionList, fromDelivery, suppressionsFor } from "../src/Suppression.ts";
import * as Unsubscribe from "../src/Unsubscribe.ts";

const SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
const crypto = Layer.provideMerge(Aead.layerWebCrypto, SecureRandom.layerWebCrypto);
const keyLayer = (secret = SECRET, endpoint = "https://example.com/unsubscribe?list=news") =>
  Unsubscribe.UnsubscribeKey.layer({ secret: Redacted.make(secret), endpoint }).pipe(
    Layer.provide(crypto),
  );
const env = Layer.mergeAll(keyLayer(), SuppressionList.layerMemory);
const ada = { recipient: EmailAddress.make("ada@example.com"), stream: "marketing" };

const tokenOf = (headers: Unsubscribe.Headers) =>
  new URL(headers["List-Unsubscribe"].slice(1, -1)).searchParams.get("token") ?? "";

const post = (url: string, method = "POST") =>
  Unsubscribe.handler.pipe(
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromWeb(
        new Request(url, {
          method,
          ...(method === "POST" && { body: "List-Unsubscribe=One-Click" }),
        }),
      ),
    ),
  );

const build = (secret: string, endpoint: string) =>
  Effect.exit(
    Effect.scoped(
      Layer.build(
        Unsubscribe.UnsubscribeKey.layer({ secret: Redacted.make(secret), endpoint }).pipe(
          Layer.provide(crypto),
        ),
      ),
    ),
  );

describe("Unsubscribe.headers", () => {
  layer(env)((it) => {
    it.effect("sets one https URI and the fixed one-click value, hiding the address", () =>
      Effect.gen(function* () {
        const headers = yield* Unsubscribe.headers(ada);
        expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
        expect(headers["List-Unsubscribe"]).toMatch(
          /^<https:\/\/example\.com\/unsubscribe\?list=news&token=[\w-]+>$/,
        );
        expect(headers["List-Unsubscribe"]).not.toContain("ada");
        const key = yield* Unsubscribe.UnsubscribeKey;
        expect(yield* key.open(tokenOf(headers))).toEqual(Option.some(ada));
        // Each token has its own nonce.
        expect(tokenOf(yield* Unsubscribe.headers(ada))).not.toBe(tokenOf(headers));
      }),
    );

    it.effect("opens nothing that this key did not seal", () =>
      Effect.gen(function* () {
        const key = yield* Unsubscribe.UnsubscribeKey;
        const token = tokenOf(yield* Unsubscribe.headers(ada));
        const flipped = `${token.slice(0, -2)}${token.at(-2) === "A" ? "B" : "A"}${token.slice(-1)}`;
        expect(yield* key.open(flipped)).toEqual(Option.none());
        expect(yield* key.open("!!")).toEqual(Option.none());
        expect(yield* key.open("")).toEqual(Option.none());
        const otherKey = yield* Effect.scoped(
          Layer.build(keyLayer("ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA=")),
        );
        const other = yield* Context.get(otherKey, Unsubscribe.UnsubscribeKey).open(token);
        expect(other).toEqual(Option.none());
      }),
    );
  });

  layer(Layer.empty)((it) => {
    it.effect("refuses a non-https endpoint and a secret that is not 32 bytes", () =>
      Effect.gen(function* () {
        expect(Exit.isFailure(yield* build(SECRET, "http://example.com/u"))).toBe(true);
        expect(Exit.isFailure(yield* build(SECRET, "not a url"))).toBe(true);
        expect(Exit.isFailure(yield* build("c2hvcnQ=", "https://example.com/u"))).toBe(true);
        expect(Exit.isFailure(yield* build("not base64!", "https://example.com/u"))).toBe(true);
        expect(Exit.isSuccess(yield* build(SECRET, "https://example.com/u"))).toBe(true);
      }),
    );
  });
});

describe("Unsubscribe.handler", () => {
  layer(env)((it) => {
    it.effect("suppresses only on POST, on the token's stream alone", () =>
      Effect.gen(function* () {
        const url = (yield* Unsubscribe.headers(ada))["List-Unsubscribe"].slice(1, -1);
        const list = yield* SuppressionList;
        const scanned = yield* post(url, "GET");
        expect(scanned.status).toBe(405);
        expect(scanned.headers["allow"]).toBe("POST");
        expect(yield* list.isSuppressed(EmailAddress.make("ada@example.com"), "marketing")).toBe(
          false,
        );
        const response = yield* post(url);
        expect(response.status).toBe(200);
        expect(response.headers["location"]).toBeUndefined();
        expect(yield* list.isSuppressed(EmailAddress.make("ADA@example.com"), "marketing")).toBe(
          true,
        );
        expect(
          yield* list.isSuppressed(EmailAddress.make("ada@example.com"), "transactional"),
        ).toBe(false);
      }),
    );

    it.effect("answers 400 to a missing or forged token", () =>
      Effect.gen(function* () {
        expect((yield* post("https://example.com/unsubscribe")).status).toBe(400);
        expect((yield* post("https://example.com/unsubscribe?token=AAAA")).status).toBe(400);
      }),
    );
  });
});

describe("Suppression", () => {
  layer(SuppressionList.layerMemory)((it) => {
    it.effect("suppresses permanent bounces and complaints on every stream", () =>
      Effect.gen(function* () {
        const list = yield* SuppressionList;
        const at = DateTime.makeUnsafe(0);
        const bounce = (permanent: boolean, recipient: string) =>
          Delivery.DeliveryEvent.cases.Bounced.make({
            providerMessageId: "e",
            at,
            permanent,
            recipients: [EmailAddress.make(recipient)],
            reason: "no such user",
          });
        yield* fromDelivery(bounce(false, "soft@example.com"));
        yield* fromDelivery(bounce(true, "gone@example.com"));
        yield* fromDelivery(
          Delivery.DeliveryEvent.cases.Complained.make({
            providerMessageId: "e",
            at,
            recipients: [EmailAddress.make("angry@example.com")],
          }),
        );
        expect(yield* list.isSuppressed(EmailAddress.make("soft@example.com"), "default")).toBe(
          false,
        );
        expect(
          yield* list.isSuppressed(EmailAddress.make("gone@example.com"), "transactional"),
        ).toBe(true);
        expect(yield* list.isSuppressed(EmailAddress.make("angry@example.com"), "marketing")).toBe(
          true,
        );
        yield* list.unsuppress(EmailAddress.make("gone@example.com"), "*");
        expect(
          yield* list.isSuppressed(EmailAddress.make("gone@example.com"), "transactional"),
        ).toBe(false);
      }),
    );
  });
});

describe("suppressionsFor", () => {
  test("suppresses nothing for a delivery or a failure", () => {
    const at = DateTime.makeUnsafe("2026-12-17T00:00:00Z");
    expect(
      suppressionsFor(Delivery.DeliveryEvent.cases.Delivered.make({ providerMessageId: "m", at })),
    ).toStrictEqual([]);
    expect(
      suppressionsFor(
        Delivery.DeliveryEvent.cases.Failed.make({ providerMessageId: "m", at, reason: "x" }),
      ),
    ).toStrictEqual([]);
  });
});
