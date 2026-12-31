// The network is stubbed at `FetchHttpClient.Fetch`; nothing reaches a push service.

import { assert, describe, expect, layer, test } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Aead from "effect/crypto/Aead";
import * as Kdf from "effect/crypto/Kdf";
import * as KeyAgreement from "effect/crypto/KeyAgreement";
import * as KeyFormat from "effect/crypto/KeyFormat";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Jwk from "effect/jose/Jwk";
import * as Jwt from "effect/jose/Jwt";
import { PushSendError, isGone, statusOf } from "@thomasfosterau/effect-connect/Errors";
import { PushMessage } from "@thomasfosterau/effect-connect/Push";
import { PushService } from "@thomasfosterau/effect-connect/PushService";
import { Vapid, WebPush } from "../src/index.ts";
import { sendCount, withFreshMetricRegistry } from "../../../tests/metricHelpers.ts";

/** RFC 8291 Appendix A's application server key pair, as the known VAPID keys. */
const VAPID_PUBLIC =
  "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const VAPID_PRIVATE = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
/** RFC 8291 Appendix A's user agent key pair and secret, as the subscription. */
const UA_PUBLIC =
  "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const UA_PRIVATE = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";

const ENDPOINT = "https://push.example.net/wpush/v2/capability-token";
const PAYLOAD = '{"title":"Hello","body":"From the test"}';

const vapid: Vapid.VapidKeys = {
  publicKey: VAPID_PUBLIC,
  privateKey: Redacted.make(VAPID_PRIVATE),
  subject: "mailto:push@example.net",
};

const bytes = (text: string): Uint8Array =>
  Result.getOrElse(Base64Url.decode(text), () => assert.fail(`not base64url: ${text}`));

const message = (overrides: Partial<typeof PushMessage.Encoded> = {}) =>
  Schema.decodeSync(PushMessage)({
    subscription: { endpoint: ENDPOINT, keys: { p256dh: UA_PUBLIC, auth: AUTH } },
    payload: PAYLOAD,
    ...overrides,
  });

/** The wake-up message with no payload, as a real `PushMessage`. */
const bareMessage = () =>
  Schema.decodeSync(PushMessage)({
    subscription: { endpoint: ENDPOINT, keys: { p256dh: UA_PUBLIC, auth: AUTH } },
  });

interface CapturedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: Uint8Array;
}

class StubCalls extends Context.Service<StubCalls, Array<CapturedRequest>>()(
  "effect-connect-webpush/tests/StubCalls",
) {}

class StubFailure extends Schema.TaggedError<StubFailure, { readonly brand: unique symbol }>()(
  "StubFailure",
  { message: Schema.String },
) {}

const call = (calls: ReadonlyArray<CapturedRequest>, count = 0): CapturedRequest => {
  const request = calls[count];
  assert.ok(request, `no request ${String(count)}`);
  return request;
};

const stubHttp = (respond: (request: CapturedRequest) => Response | Promise<Response>) =>
  FetchHttpClient.layer.pipe(
    Layer.provideMerge(
      Layer.unwrap(
        Effect.sync(() => {
          const calls: Array<CapturedRequest> = [];
          const fetch: typeof globalThis.fetch = async (input, init) => {
            const request = new Request(input, init);
            const captured: CapturedRequest = {
              url: request.url,
              method: request.method,
              headers: request.headers,
              body: new Uint8Array(await request.arrayBuffer()),
            };
            calls.push(captured);
            return respond(captured);
          };
          return Layer.merge(
            Layer.succeed(StubCalls, calls),
            Layer.succeed(FetchHttpClient.Fetch, fetch),
          );
        }),
      ),
    ),
  );

const created = () =>
  new Response(null, { status: 201, headers: { location: "https://push.example.net/m/42" } });

const pendingBody = (status: number) =>
  new Response(
    new ReadableStream({
      pull: () => new Promise<void>(() => {}),
      cancel: () => new Promise<void>(() => {}),
    }),
    { status },
  );

const pushOver = (
  respond: (request: CapturedRequest) => Response | Promise<Response>,
  config: { readonly defaultTtl?: number; readonly timeout?: Duration.Input } = {},
) =>
  WebPush.layer({ vapid, ...config }).pipe(
    Layer.provideMerge(stubHttp(respond)),
    Layer.provideMerge(WebPush.layerWebCrypto),
  );

const send = (overrides: Partial<PushMessage> = {}) =>
  Effect.flatMap(PushService, (push) => push.send(message(overrides)));

const flipAfterTimeout = <A, E, R>(effect: Effect.Effect<A, E, R>, calls: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect);
    yield* Effect.whileLoop({
      while: () => calls[0] === undefined,
      body: () => Effect.yieldNow,
      step: () => undefined,
    });
    yield* TestClock.adjust("1 second");
    return yield* Fiber.join(fiber).pipe(Effect.flip);
  });

const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array =>
  Uint8Array.from(parts.flatMap((part) => [...part]));

const ascii = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The user agent's side of RFC 8291: decrypt a request body with the subscription's private key. */
const decrypt = Effect.fn("test.decrypt")(function* (body: Uint8Array) {
  const keyAgreement = yield* KeyAgreement.KeyAgreement;
  const kdf = yield* Kdf.Kdf;
  const aead = yield* Aead.Aead;
  const salt = body.subarray(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
  const idLength = body[20] ?? 0;
  const senderPublic = body.subarray(21, 21 + idLength);
  const record = body.subarray(21 + idLength);
  const uaPublic = bytes(UA_PUBLIC);
  const privateKey = yield* KeyFormat.decodePrivate(KeyFormat.jwk, KeyAgreement.ecdhP256, {
    kty: "EC",
    crv: "P-256",
    x: Base64Url.encode(uaPublic.subarray(1, 33)),
    y: Base64Url.encode(uaPublic.subarray(33)),
    d: UA_PRIVATE,
  });
  const secret = yield* keyAgreement.deriveSharedSecret(
    privateKey,
    yield* KeyAgreement.publicKey(KeyAgreement.ecdhP256, senderPublic),
  );
  const ikm = yield* kdf.derive(Kdf.hkdfSha256, secret, {
    salt: bytes(AUTH),
    info: concat([ascii("WebPush: info\0"), uaPublic, senderPublic]),
    length: 32,
  });
  const cek = yield* kdf.derive(Kdf.hkdfSha256, ikm, {
    salt,
    info: ascii("Content-Encoding: aes128gcm\0"),
    length: 16,
  });
  const nonce = yield* kdf.derive(Kdf.hkdfSha256, ikm, {
    salt,
    info: ascii("Content-Encoding: nonce\0"),
    length: 12,
  });
  const padded = yield* aead.decrypt(yield* Aead.key(Aead.aes128Gcm, cek), record, { nonce });

  return {
    recordSize,
    idLength,
    delimiter: padded[padded.length - 1],
    text: new TextDecoder().decode(padded.subarray(0, -1)),
  };
});

/** The VAPID token and key an `Authorization: vapid` header carries. */
const vapidParts = (header: string) => {
  const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  assert.ok(match, `not a vapid header: ${header}`);
  return { token: match[1] ?? "", key: match[2] ?? "" };
};

const verifyToken = (token: string) =>
  Effect.gen(function* () {
    const publicKey = yield* Jwk.importPublic(
      {
        kty: "EC",
        crv: "P-256",
        x: Base64Url.encode(bytes(VAPID_PUBLIC).subarray(1, 33)),
        y: Base64Url.encode(bytes(VAPID_PUBLIC).subarray(33)),
      },
      "ES256",
    );
    return yield* Jwt.verify(Jwt.RegisteredClaims, token, publicKey);
  });

describe("Vapid", () => {
  layer(WebPush.layerWebCrypto)((it) => {
    it.effect("signs a token the known public key verifies, for the endpoint's origin", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_800_000_000_500);
        const signer = yield* Vapid.importKeys(vapid);
        const header = yield* Vapid.authorization(signer, ENDPOINT);
        const { token, key } = vapidParts(header);
        expect(key).toBe(VAPID_PUBLIC);
        const verified = yield* verifyToken(token);
        expect(verified.protectedHeader.alg).toBe("ES256");
        expect(verified.protectedHeader.typ).toBe("JWT");
        expect(verified.claims.aud).toBe("https://push.example.net");
        expect(verified.claims.sub).toBe("mailto:push@example.net");
        expect(verified.claims.exp).toBe(1_800_000_000 + 12 * 60 * 60);
      }),
    );

    it.effect("refuses keys it cannot use, without naming the private key", () =>
      Effect.gen(function* () {
        const cases: ReadonlyArray<Vapid.VapidKeys> = [
          { ...vapid, subject: "push@example.net" },
          { ...vapid, publicKey: VAPID_PUBLIC.slice(0, 40) },
          { ...vapid, publicKey: "not base64url!" },
          { ...vapid, privateKey: Redacted.make(VAPID_PRIVATE.slice(0, 20)) },
          { ...vapid, privateKey: Redacted.make(UA_PRIVATE) },
          { ...vapid, publicKey: `A${VAPID_PUBLIC.slice(1)}` },
        ];
        const errors = yield* Effect.forEach(cases, (keys) => Effect.flip(Vapid.importKeys(keys)), {
          concurrency: 1,
        });
        expect(errors.map((error) => error._tag)).toStrictEqual(cases.map(() => "VapidKeyError"));
        const messages = errors.map((error) => error.message).join("\n");
        expect(messages).not.toContain(VAPID_PRIVATE);
        expect(messages).not.toContain(UA_PRIVATE);
      }),
    );

    it.effect("generates keys that import and sign", () =>
      Effect.gen(function* () {
        const keys = yield* Vapid.generateKeys();
        expect(bytes(keys.publicKey)).toHaveLength(65);
        expect(bytes(Redacted.value(keys.privateKey))).toHaveLength(32);
        const signer = yield* Vapid.importKeys({ ...keys, subject: "https://example.net/contact" });
        const header = yield* Vapid.authorization(signer, ENDPOINT);
        expect(vapidParts(header).key).toBe(keys.publicKey);
      }),
    );
  });
});

describe("PushService.send", () => {
  layer(pushOver(created), { buildPerTest: true })((it) => {
    it.effect("POSTs the encrypted payload to the endpoint with VAPID and the hints", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        const result = yield* send({ urgency: "high", topic: "inbox", ttl: 60 });

        expect(result.id).toStrictEqual(Option.some("https://push.example.net/m/42"));
        const request = call(calls);
        expect(request.url).toBe(ENDPOINT);
        expect(request.method).toBe("POST");
        expect(request.headers.get("ttl")).toBe("60");
        expect(request.headers.get("urgency")).toBe("high");
        expect(request.headers.get("topic")).toBe("inbox");
        expect(request.headers.get("content-encoding")).toBe("aes128gcm");
        expect(request.headers.get("content-type")).toBe("application/octet-stream");
        yield* verifyToken(vapidParts(request.headers.get("authorization") ?? "").token);

        const opened = yield* decrypt(request.body);
        expect(opened).toStrictEqual({
          recordSize: 4096,
          idLength: 65,
          delimiter: 2,
          text: PAYLOAD,
        });
      }),
    );

    it.effect("draws a fresh salt and key pair for every message", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        yield* send();
        yield* send();
        expect(call(calls, 0).body.subarray(0, 86)).not.toStrictEqual(
          call(calls, 1).body.subarray(0, 86),
        );
      }),
    );

    it.effect("sends a bare wake-up with an empty body and the default TTL", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        yield* Effect.flatMap(PushService, (push) => push.send(bareMessage()));
        const request = call(calls);
        expect(request.body).toHaveLength(0);
        expect(request.headers.get("content-encoding")).toBeNull();
        expect(request.headers.get("ttl")).toBe(String(WebPush.DEFAULT_TTL_SECONDS));
        expect(request.headers.get("urgency")).toBeNull();
      }),
    );

    it.effect("refuses before any request a payload over one record", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        const error = yield* Effect.flip(send({ payload: "x".repeat(3994) }));
        expect(error.message).toBe("The payload is 3994 bytes; Web Push carries at most 3993");
        expect(error.reason._tag).toBe("Refused");
        expect(calls).toHaveLength(0);
        yield* send({ payload: "x".repeat(3993) });
        expect(calls).toHaveLength(1);
      }),
    );

    it.effect("refuses before any request a subscription whose keys are malformed", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        const short = yield* Effect.flip(
          send({ subscription: { endpoint: ENDPOINT, keys: { p256dh: AUTH, auth: AUTH } } }),
        );
        expect(short.message).toContain("malformed");
        const notBase64 = yield* Effect.flip(
          send({ subscription: { endpoint: ENDPOINT, keys: { p256dh: "a", auth: AUTH } } }),
        );
        expect(notBase64.message).toBe("The subscription's keys are not base64url");
        expect(calls).toHaveLength(0);
      }),
    );

    it.effect("batches one request per message", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        const results = yield* Effect.flatMap(PushService, (push) =>
          push.sendBatch([message(), message()]),
        );
        expect(results).toHaveLength(2);
        expect(calls).toHaveLength(2);
      }),
    );
  });

  layer(pushOver(created, { defaultTtl: 600 }), { buildPerTest: true })((it) => {
    it.effect("uses the configured default TTL", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        yield* send();
        expect(call(calls).headers.get("ttl")).toBe("600");
      }),
    );
  });

  layer(
    pushOver(
      (request) =>
        new Response(`no subscription at ${request.url}`, {
          status: Number(request.url.split("/").at(-1)),
        }),
    ),
    { buildPerTest: true },
  )((it) => {
    it.effect("marks a 404 or a 410 as gone, without naming the endpoint", () =>
      Effect.forEach(
        [404, 410],
        (status) =>
          Effect.gen(function* () {
            const error = yield* Effect.flip(
              send({
                subscription: {
                  endpoint: `${ENDPOINT}/${String(status)}`,
                  keys: { p256dh: UA_PUBLIC, auth: AUTH },
                },
              }),
            );
            expect(error).toBeInstanceOf(PushSendError);
            expect(isGone(error)).toBe(true);
            expect(error.gone).toBe(true);
            expect(statusOf(error)).toStrictEqual(Option.some(status));
            expect(error.message).not.toContain("capability-token");
          }),
        { concurrency: 1 },
      ),
    );
  });

  layer(
    pushOver(() => new Response("slow down", { status: 429, headers: { "retry-after": "30" } })),
    { buildPerTest: true },
  )((it) => {
    it.effect("carries a 429's Retry-After", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(send());
        expect(error.reason).toMatchObject({
          _tag: "Rejected",
          rateLimited: true,
          retryAfter: Option.some(Duration.seconds(30)),
        });
        expect(isGone(error)).toBe(false);
      }),
    );
  });

  layer(
    pushOver(() => new Response(null, { status: 302, headers: { location: "https://evil.test" } })),
    { buildPerTest: true },
  )((it) => {
    it.effect("refuses a redirect after one request", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        const error = yield* Effect.flip(send());
        expect(error.message).toBe("The push service was unreachable: redirect refused (302)");
        expect(calls).toHaveLength(1);
      }),
    );
  });

  layer(
    pushOver(() => new Promise<Response>(() => {}), { timeout: "1 second" }),
    { buildPerTest: true },
  )((it) => {
    it.effect("times out a stalled request once, with no status", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        const error = yield* flipAfterTimeout(send(), calls);
        expect(error).toBeInstanceOf(PushSendError);
        expect(error.reason._tag).toBe("TransportFailure");
        expect(error.message).toContain("timed out");
        expect(error.message).not.toContain("capability-token");
        expect(calls).toHaveLength(1);
      }),
    );
  });

  layer(
    pushOver(() => pendingBody(201), { timeout: "1 second" }),
    { buildPerTest: true },
  )((it) => {
    it.effect("includes the response body cancellation in the timeout", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        const error = yield* flipAfterTimeout(send(), calls);
        expect(error).toBeInstanceOf(PushSendError);
        expect(error.reason._tag).toBe("TransportFailure");
        expect(error.message).toContain("timed out");
        expect(error.message).not.toContain("capability-token");
        expect(calls).toHaveLength(1);
      }),
    );
  });

  layer(
    pushOver(() => {
      throw new StubFailure({ message: `cannot reach ${ENDPOINT}` });
    }),
  )((it) => {
    it.effect("reports a transport failure without the endpoint", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(send());
        expect(error.message.startsWith("The push service was unreachable")).toBe(true);
        expect(error.message).not.toContain("capability-token");
        expect(error.reason._tag).toBe("TransportFailure");
      }),
    );
  });

  layer(Layer.empty)((it) => {
    it.effect("dies at construction on VAPID keys it cannot use", () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Layer.build(
            WebPush.layer({ vapid: { ...vapid, privateKey: Redacted.make(UA_PRIVATE) } }).pipe(
              Layer.provide(stubHttp(created)),
            ),
          ),
        );
        assert.ok(Exit.isFailure(exit));
        expect(Exit.hasDies(exit)).toBe(true);
        expect(Cause.pretty(exit.cause)).not.toContain(UA_PRIVATE);
      }),
    );
  });
});

describe("send metrics", () => {
  layer(pushOver(created))("accepted sends and local rejections", (it) => {
    it.effect("counts an accepted send", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* send();
          expect(yield* sendCount("push", "webpush", "accepted")).toBe(1);
        }),
      ),
    );

    it.effect("counts local rejections", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          const offCurve = Base64Url.encode(Uint8Array.from([0x04, ...new Uint8Array(64)]));
          yield* Effect.flip(
            send({
              subscription: {
                endpoint: ENDPOINT,
                keys: { p256dh: offCurve, auth: AUTH },
              },
            }),
          );
          yield* Effect.flip(
            send({
              subscription: {
                endpoint: ENDPOINT,
                keys: { p256dh: "a", auth: AUTH },
              },
            }),
          );
          expect(yield* sendCount("push", "webpush", "rejected")).toBe(2);
        }),
      ),
    );
  });

  layer(pushOver(() => new Response("no", { status: 400 })))("rejected sends", (it) => {
    it.effect("counts a rejected send", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* Effect.flip(send());
          expect(yield* sendCount("push", "webpush", "rejected")).toBe(1);
        }),
      ),
    );
  });

  layer(
    pushOver(() => {
      throw new StubFailure({ message: "network down" });
    }),
  )("unreachable sends", (it) => {
    it.effect("counts an unreachable send", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* Effect.flip(send());
          expect(yield* sendCount("push", "webpush", "unreachable")).toBe(1);
        }),
      ),
    );
  });

  layer(WebPush.resolveTransport({}))("dropped sends", (it) => {
    it.effect("counts a dropped send", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* send();
          expect(yield* sendCount("push", "webpush", "dropped")).toBe(1);
        }),
      ),
    );
  });
});

describe("transports", () => {
  test("reads the VAPID bindings from a Worker env", () => {
    expect(Option.isNone(WebPush.configFromEnv({}))).toBe(true);
    expect(
      Option.isNone(
        WebPush.configFromEnv({
          VAPID_PUBLIC_KEY: VAPID_PUBLIC,
          VAPID_PRIVATE_KEY: " ",
          VAPID_SUBJECT: "mailto:a@b",
        }),
      ),
    ).toBe(true);
    const config = WebPush.configFromEnv({
      VAPID_PUBLIC_KEY: VAPID_PUBLIC,
      VAPID_PRIVATE_KEY: VAPID_PRIVATE,
      VAPID_SUBJECT: "mailto:a@b",
    });
    assert.ok(Option.isSome(config));
    expect(Redacted.value(config.value.vapid.privateKey)).toBe(VAPID_PRIVATE);
  });

  layer(WebPush.resolveTransport({}))((it) => {
    it.effect("drops sends when no keys are bound", () =>
      Effect.gen(function* () {
        const result = yield* send();
        expect(result.dropped).toBe(true);
        const batch = yield* Effect.flatMap(PushService, (push) => push.sendBatch([message()]));
        expect(batch).toHaveLength(1);
      }),
    );
  });

  layer(
    WebPush.resolveTransport({
      VAPID_PUBLIC_KEY: VAPID_PUBLIC,
      VAPID_PRIVATE_KEY: VAPID_PRIVATE,
      VAPID_SUBJECT: "mailto:a@b",
    }),
  )((it) => {
    it.effect("builds the live sender from bound keys", () =>
      Effect.gen(function* () {
        const push = yield* PushService;
        expect(push.send).toBeTypeOf("function");
      }),
    );
  });

  layer(
    WebPush.layerConfig.pipe(
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            VAPID_PUBLIC_KEY: VAPID_PUBLIC,
            VAPID_PRIVATE_KEY: VAPID_PRIVATE,
            VAPID_SUBJECT: "mailto:a@b",
          }),
        ),
      ),
      Layer.provideMerge(stubHttp(created)),
    ),
  )((it) => {
    it.effect("reads the keys through effect/Config", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        yield* send();
        expect(calls).toHaveLength(1);
      }),
    );
  });
});
