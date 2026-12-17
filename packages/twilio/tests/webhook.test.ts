// X-Twilio-Signature: Twilio's documented known answer, exact URLs, JSON bodies, shared keys and decoding.

import { describe, expect, layer } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type { DeliveryEvent, WebhookRequest } from "@thomasfosterau/effect-connect/Delivery";
import * as Webhook from "../src/Webhook.ts";

const crypto = Layer.mergeAll(
  Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
  Digest.layerWebCrypto,
);
const options = { authToken: Redacted.make("12345") };

const form = (
  url: string,
  body: string,
  signature: string,
  headers: Record<string, string> = {},
): WebhookRequest => ({
  url,
  headers: {
    "content-type": "application/x-www-form-urlencoded",
    "x-twilio-signature": signature,
    ...headers,
  },
  body,
});

// Twilio's security docs: auth token 12345, this URL and these parameters.
const KAT = form(
  "https://mycompany.com/myapp.php?foo=1&bar=2",
  new URLSearchParams({
    CallSid: "CA1234567890ABCDE",
    Caller: "+12349013030",
    Digits: "1234",
    From: "+12349013030",
    To: "+18005551212",
  }).toString(),
  "0/KCTR6DLpKmkAf8muzZqo1nDgQ=",
);

const STATUS_URL = "https://example.com/hooks/twilio?x=a%20b";
const STATUS_BODY = new URLSearchParams({
  MessageSid: "SM123",
  MessageStatus: "undelivered",
  ErrorCode: "30003",
  To: "+61412345678",
}).toString();

describe("Webhook.verifySignature", () => {
  layer(crypto)((it) => {
    it.effect("accepts Twilio's documented known answer", () =>
      Effect.gen(function* () {
        const params = yield* Webhook.verifySignature(KAT, options);
        expect(params.get("Digits")).toBe("1234");
      }),
    );

    it.effect("refuses a re-encoded URL", () =>
      Effect.gen(function* () {
        const signed = form(STATUS_URL, STATUS_BODY, "ga1sGax4dwzakMR+HLQZiRCnzRQ=");
        expect((yield* Webhook.verifySignature(signed, options)).get("MessageSid")).toBe("SM123");
        const reencoded = { ...signed, url: "https://example.com/hooks/twilio?x=a+b" };
        const error = yield* Effect.flip(Webhook.verifySignature(reencoded, options));
        expect(error.reason).toBe("BadSignature");
      }),
    );

    it.effect("refuses a changed parameter, a wrong token and a missing header", () =>
      Effect.gen(function* () {
        const tampered = { ...KAT, body: KAT.body.replace("1234", "9999") };
        expect((yield* Effect.flip(Webhook.verifySignature(tampered, options))).reason).toBe(
          "BadSignature",
        );
        const wrongToken = yield* Effect.flip(
          Webhook.verifySignature(KAT, { authToken: Redacted.make("54321") }),
        );
        expect(wrongToken.reason).toBe("BadSignature");
        const unsigned = {
          ...KAT,
          headers: { "content-type": "application/x-www-form-urlencoded" },
        };
        expect((yield* Effect.flip(Webhook.verifySignature(unsigned, options))).reason).toBe(
          "MissingHeader",
        );
        const notBase64 = { ...KAT, headers: { ...KAT.headers, "x-twilio-signature": "%%%" } };
        expect((yield* Effect.flip(Webhook.verifySignature(notBase64, options))).reason).toBe(
          "BadSignature",
        );
        const badUrl: WebhookRequest = {
          url: "not a url",
          headers: { "content-type": "application/json", "x-twilio-signature": "AAAA" },
          body: "{}",
        };
        expect((yield* Effect.flip(Webhook.verifySignature(badUrl, options))).reason).toBe(
          "Malformed",
        );
      }),
    );

    it.effect("verifies a JSON body through bodySHA256", () =>
      Effect.gen(function* () {
        const body = '{"MessageSid":"SM1","MessageStatus":"delivered"}';
        const url =
          "https://example.com/hooks/twilio?bodySHA256=ce8c3c8da52a17f7dd3e526b3b67d41402b438513f6b2faf55189573f2873f02";
        const json: WebhookRequest = {
          url,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "x-twilio-signature": "uDvKSL8/hGSIB8wzaFHAijWXbVc=",
          },
          body,
        };
        yield* Webhook.verifySignature(json, options);
        const altered = yield* Effect.flip(
          Webhook.verifySignature({ ...json, body: body.replace("SM1", "SM2") }, options),
        );
        expect(altered.reason).toBe("BadSignature");
      }),
    );

    it.effect("uses the shared key the signature settings name, and only then", () =>
      Effect.gen(function* () {
        const settings = {
          "x-twilio-webhooks-signature-settings": "key=KS1,algorithm=HMAC_SHA256",
        };
        const signed = form(
          STATUS_URL,
          STATUS_BODY,
          "Tdeb/bXazCrsOIF+yDuaNc1T76Ayoh99+DreJpvLlo4=",
          settings,
        );
        yield* Webhook.verifySignature(signed, {
          ...options,
          sharedKey: Redacted.make("shared-key"),
        });
        const noKey = yield* Effect.flip(Webhook.verifySignature(signed, options));
        expect(noKey.reason).toBe("BadSignature");
        const sha1 = yield* Effect.flip(
          Webhook.verifySignature(
            {
              ...signed,
              headers: { ...signed.headers, "x-twilio-webhooks-signature-settings": "key=KS1" },
            },
            { ...options, sharedKey: Redacted.make("shared-key") },
          ),
        );
        expect(sha1.reason).toBe("BadSignature");
      }),
    );
  });
});

describe("Webhook.verify", () => {
  layer(crypto)((it) => {
    it.effect("maps failed and undelivered to Failed, delivered and read to Delivered", () =>
      Effect.gen(function* () {
        const signed = form(STATUS_URL, STATUS_BODY, "ga1sGax4dwzakMR+HLQZiRCnzRQ=");
        const [failed] = yield* Webhook.verify(signed, options);
        expect(failed).toMatchObject({
          _tag: "Failed",
          providerMessageId: "SM123",
          reason: "undelivered (Twilio error 30003)",
        });
        const at = DateTime.makeUnsafe(0);
        const statuses = (status: string) =>
          Webhook.toDeliveryEvents(
            new URLSearchParams({ MessageSid: "SM1", MessageStatus: status }),
            at,
          );
        expect(statuses("delivered")).toEqual([
          { _tag: "Delivered", providerMessageId: "SM1", at },
        ]);
        expect(statuses("read")).toHaveLength(1);
        expect(statuses("failed")).toEqual([
          { _tag: "Failed", providerMessageId: "SM1", at, reason: "failed" },
        ]);
        expect(statuses("sent")).toEqual([]);
        expect(Webhook.toDeliveryEvents(new URLSearchParams(), at)).toEqual([]);
      }),
    );
  });
});

const serve = (web: Request) => {
  const recorded: Array<DeliveryEvent> = [];
  return Webhook.handler({ ...options, origin: "https://example.com/" }, (events) =>
    Effect.sync(() => recorded.push(...events)),
  ).pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(web)),
    Effect.map((response) => ({ status: response.status, recorded })),
  );
};

describe("Webhook.handler", () => {
  layer(crypto)((it) => {
    it.effect("verifies against the public origin and the request target as received", () =>
      Effect.gen(function* () {
        const result = yield* serve(
          new Request("http://internal:8787/hooks/twilio?x=a%20b", {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              "x-twilio-signature": "ga1sGax4dwzakMR+HLQZiRCnzRQ=",
            },
            body: STATUS_BODY,
          }),
        );
        expect(result.status).toBe(204);
        expect(result.recorded).toHaveLength(1);
      }),
    );

    it.effect("answers 401 without recording an unsigned request", () =>
      Effect.gen(function* () {
        const result = yield* serve(
          new Request("http://internal:8787/hooks/twilio", { method: "POST", body: STATUS_BODY }),
        );
        expect(result).toEqual({ status: 401, recorded: [] });
      }),
    );
  });
});
