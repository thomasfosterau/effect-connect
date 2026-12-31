// The network is stubbed at `FetchHttpClient.Fetch`; nothing reaches Resend.

import { assert, describe, expect, layer, test } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { EmailAddress, EmailMessage } from "@thomasfosterau/effect-connect/Email";
import { EmailService } from "@thomasfosterau/effect-connect/EmailService";
import {
  EmailSendError,
  isRateLimited,
  statusOf,
  UPSTREAM_BODY_LIMIT,
} from "@thomasfosterau/effect-connect/Errors";
import {
  apiKeyFromEnv,
  layer as resendLayer,
  layerConfig,
  noop,
  resolveTransport,
  toResendPayload,
  type ResendEnv,
} from "../src/Resend.ts";
import { ResendConfig } from "../src/ResendConfig.ts";
import { sendCount, withFreshMetricRegistry } from "../../../tests/metricHelpers.ts";

const VERIFY_URL = "https://example.test/api/auth/verify-email?token=secret-token-value";

const decodeMessage = Schema.decodeSync(EmailMessage);

/** A message; an `idempotencyKey` past the core's 256 characters skips the checks, as a forged one would. */
const message = (
  to = "reader@example.test",
  subject = "Verify your email address",
  keyed: { readonly idempotencyKey?: string } = {},
) =>
  new EmailMessage(
    {
      from: { email: EmailAddress.make("noreply@example.test"), name: "Example" },
      to: [{ email: EmailAddress.make(to) }],
      subject,
      text: `Confirm: ${VERIFY_URL}`,
      html: `<a href="${VERIFY_URL}">Confirm</a>`,
      ...keyed,
    },
    { disableChecks: true },
  );

interface CapturedRequest {
  readonly url: string;
  readonly init: RequestInit;
  readonly headers: Headers;
  /** The JSON the client sent, decoded; `none` when it sent no body. */
  readonly body: Option.Option<Schema.Json>;
}

/** The `n`th captured request; the test fails if there is none. */
const call = (calls: ReadonlyArray<CapturedRequest>, count = 0): CapturedRequest => {
  const request = calls[count];
  assert.ok(request, `no request ${String(count)}`);
  return request;
};

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Json));
/** Encodes a payload whose absent members are `undefined` — what JSON encoding drops. */
const encodePayload = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const textOf = (raw: RequestInit["body"]): Option.Option<string> =>
  Predicate.isString(raw)
    ? Option.some(raw)
    : raw instanceof Uint8Array
      ? Option.some(new TextDecoder().decode(raw))
      : Option.none();
const Subjects = Schema.Array(Schema.Struct({ subject: Schema.String }));

/** The requests the stub `fetch` behind the current test's layer has seen. */
class StubCalls extends Context.Service<StubCalls, Array<CapturedRequest>>()(
  "effect-connect-resend/tests/StubCalls",
) {}

/**
 * A stub `fetch` that records every call in {@link StubCalls} and replies
 * with `respond`. The recorded body is the JSON the client sent, decoded.
 * Each build of the layer starts a fresh record.
 */
const stubFetch = (respond: (request: CapturedRequest) => Response | Promise<Response>) =>
  Layer.unwrap(
    Effect.sync(() => {
      const calls: Array<CapturedRequest> = [];
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const headers = new Headers(init?.headers);
        const raw = init?.body;
        const captured: CapturedRequest = {
          url: input instanceof Request ? input.url : String(input),
          init: init ?? {},
          headers,
          body: Option.map(textOf(raw), decodeJson),
        };
        calls.push(captured);
        return respond(captured);
      };
      return Layer.merge(
        Layer.succeed(StubCalls, calls),
        Layer.succeed(FetchHttpClient.Fetch, fetch),
      );
    }),
  );

/** `FetchHttpClient` over {@link stubFetch}. */
const stubHttp = (respond: (request: CapturedRequest) => Response | Promise<Response>) =>
  FetchHttpClient.layer.pipe(Layer.provideMerge(stubFetch(respond)));

const json = (body: Schema.Json, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(encodeJson(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const accepted = () => json({ id: "email_1" });

const API_KEY = "test-api-key";

/** A stand-in for a platform failure (a fetch rejecting, a stream erroring). */
class StubFailure extends Schema.TaggedError<StubFailure, { readonly brand: unique symbol }>()(
  "StubFailure",
  { message: Schema.String },
) {}

/** The Resend provider over a stub `fetch` answering `respond`. */
const resendOver = (
  respond: (request: CapturedRequest) => Response | Promise<Response>,
  config: Parameters<typeof resendLayer>[0] = { apiKey: Redacted.make(API_KEY) },
) => resendLayer(config).pipe(Layer.provideMerge(stubHttp(respond)));

const sendMessage = Effect.flatMap(EmailService, (email) => email.send(message()));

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

const pendingBody = (status: number) =>
  new Response(new ReadableStream({ pull: () => new Promise<void>(() => {}) }), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Whether building `ResendConfig.layer` over `baseUrl` dies. */
const diesBuilding = (baseUrl: string) =>
  Exit.hasDies(
    Effect.runSyncExit(
      Layer.build(ResendConfig.layer({ apiKey: Redacted.make(API_KEY), baseUrl })).pipe(
        Effect.scoped,
      ),
    ),
  );

describe("EmailService.send", () => {
  layer(resendOver(accepted), { buildPerTest: true })((it) => {
    it.effect("POSTs the message to Resend's fixed endpoint with a bearer credential", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        const result = yield* sendMessage;

        expect(result.id).toStrictEqual(Option.some("email_1"));
        expect(calls).toHaveLength(1);
        const request = call(calls);
        // A compile-time-constant host: nothing derived from input may steer it.
        expect(request.url).toBe("https://api.resend.com/emails");
        expect(request.init.method).toBe("POST");
        expect(request.headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
        expect(request.headers.get("content-type")).toContain("application/json");
        expect(request.headers.has("idempotency-key")).toBe(false);
        expect(request.body).toEqual(
          Option.some({
            from: "Example <noreply@example.test>",
            to: ["reader@example.test"],
            subject: "Verify your email address",
            text: `Confirm: ${VERIFY_URL}`,
            html: `<a href="${VERIFY_URL}">Confirm</a>`,
          }),
        );
      }),
    );

    it.effect(
      "refuses to follow redirects, so a 3xx can never carry the bearer token elsewhere",
      () =>
        Effect.gen(function* () {
          const calls = yield* StubCalls;
          yield* sendMessage;
          expect(call(calls).init.redirect).toBe("manual");
        }),
    );

    it.effect(
      "sends a message's idempotencyKey as the Idempotency-Key header, not in the body",
      () =>
        Effect.gen(function* () {
          const calls = yield* StubCalls;
          yield* Effect.flatMap(EmailService, (email) =>
            email.send(message(undefined, undefined, { idempotencyKey: "Order:o-1:0:0:0" })),
          );
          const request = call(calls);
          expect(request.headers.get("idempotency-key")).toBe("Order:o-1:0:0:0");
          expect(Option.getOrUndefined(request.body)).not.toHaveProperty("idempotencyKey");
        }),
    );

    it.effect("layers the redirect refusal over the consumer's own RequestInit defaults", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        yield* sendMessage.pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { credentials: "omit" }),
        );
        expect(call(calls).init.redirect).toBe("manual");
        expect(call(calls).init.credentials).toBe("omit");
      }),
    );
  });

  layer(
    resendOver(
      () =>
        new Response("moved", {
          status: 302,
          headers: { location: "https://elsewhere.example.test/emails" },
        }),
    ),
  )((it) => {
    it.effect("fails a redirect after one request, naming only its status", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        const error = yield* Effect.flip(sendMessage);

        expect(error).toBeInstanceOf(EmailSendError);
        expect(error.reason._tag).toBe("UnexpectedResponse");
        expect(statusOf(error)).toStrictEqual(Option.some(302));
        expect(error.message).toBe("Resend was unreachable: redirect refused (302)");
        expect(error.message).not.toContain("elsewhere.example.test");
        expect(error.message).not.toContain(API_KEY);
        expect(calls).toHaveLength(1);
      }),
    );
  });

  layer(resendOver(() => new Response("x".repeat(5_000), { status: 422 })))((it) => {
    it.effect("fails with EmailSendError on a non-2xx, truncating the upstream body", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(sendMessage);

        expect(error).toBeInstanceOf(EmailSendError);
        expect(error.provider).toBe("resend");
        expect(error.reason._tag).toBe("Rejected");
        expect(statusOf(error)).toStrictEqual(Option.some(422));
        expect(error.message).toMatch(/422/);
        // Bounded: a vendor error body can echo request context back, so it
        // must never be embedded raw and unbounded in an error message.
        expect(error.message.length).toBeLessThan(UPSTREAM_BODY_LIMIT + 100);
        expect(error.message).not.toContain(API_KEY);
      }),
    );
  });

  layer(resendOver(() => json({ message: "Too many requests" }, 429, { "retry-after": "30" })))(
    (it) => {
      it.effect("marks a 429 rate limited, with the wait its Retry-After seconds ask for", () =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(sendMessage);
          expect(isRateLimited(error)).toBe(true);
          expect(error.reason).toMatchObject({
            _tag: "Rejected",
            rateLimited: true,
            retryAfter: Option.some(Duration.seconds(30)),
          });
        }),
      );
    },
  );

  layer(
    resendOver(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new StubFailure({ message: "stream already consumed" }));
            },
          }),
          { status: 500 },
        ),
    ),
  )((it) => {
    it.effect("still fails with the status when the error body cannot be read", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(sendMessage);
        expect(error.reason._tag).toBe("Rejected");
        expect(statusOf(error)).toStrictEqual(Option.some(500));
        expect(error.message).toMatch(/500/);
      }),
    );
  });

  layer(resendOver(() => Promise.reject(new StubFailure({ message: "network down" }))))((it) => {
    it.effect("fails with EmailSendError and no status when Resend is unreachable", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(sendMessage);
        expect(error).toBeInstanceOf(EmailSendError);
        expect(error.reason._tag).toBe("TransportFailure");
        expect(error.message).toContain("unreachable");
      }),
    );
  });

  layer(
    resendOver(() => new Promise<Response>(() => {}), {
      apiKey: Redacted.make(API_KEY),
      timeout: "1 second",
    }),
  )((it) => {
    it.effect("times out a stalled request once, with no status", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          const calls = yield* StubCalls;
          const error = yield* flipAfterTimeout(sendMessage, calls);
          expect(error).toBeInstanceOf(EmailSendError);
          expect(error.reason._tag).toBe("TransportFailure");
          expect(error.message).toContain("timed out");
          expect(calls).toHaveLength(1);
          expect(yield* sendCount("email", "resend", "unreachable")).toBe(1);
          expect(yield* sendCount("email", "resend", "accepted")).toBe(0);
          expect(yield* sendCount("email", "resend", "rejected")).toBe(0);
        }),
      ),
    );
  });

  layer(
    resendOver(() => pendingBody(502), {
      apiKey: Redacted.make(API_KEY),
      timeout: "1 second",
    }),
  )((it) => {
    it.effect("includes an error response body read in the timeout", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          const calls = yield* StubCalls;
          const error = yield* flipAfterTimeout(sendMessage, calls);
          expect(error).toBeInstanceOf(EmailSendError);
          expect(error.reason._tag).toBe("TransportFailure");
          expect(error.message).toContain("timed out");
          expect(calls).toHaveLength(1);
          expect(yield* sendCount("email", "resend", "unreachable")).toBe(1);
          expect(yield* sendCount("email", "resend", "accepted")).toBe(0);
          expect(yield* sendCount("email", "resend", "rejected")).toBe(0);
        }),
      ),
    );
  });

  layer(resendOver(() => Promise.reject(new StubFailure({ message: "network down" }))))((it) => {
    it.effect("never carries the key in the error's message, log rendering or encoded form", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(sendMessage);
        // The cause is an HttpClientError whose request holds the Authorization header.
        expect(Predicate.isNotUndefined(error.cause)).toBe(true);
        const encoded = yield* Schema.encodeUnknownEffect(
          Schema.fromJsonString(Schema.toCodecJson(EmailSendError)),
        )(error);
        const renderings = [error.message, String(error), Cause.pretty(Cause.fail(error)), encoded];
        expect(renderings.join("\n")).not.toContain(API_KEY);
      }),
    );
  });

  layer(resendOver(() => new Response(`invalid key ${API_KEY}`, { status: 401 })))((it) => {
    it.effect("redacts the key from a rejection body that echoes it", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(sendMessage);
        expect(error.message).toBe("Resend rejected the send: 401 invalid key [redacted]");
      }),
    );
  });

  layer(resendOver(() => json({ ok: true })))((it) => {
    it.effect("fails when a 2xx body is not the shape Resend documents", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(sendMessage);
        expect(error.reason._tag).toBe("UnexpectedResponse");
        expect(statusOf(error)).toStrictEqual(Option.some(200));
        expect(error.message).toContain("unexpected body");
      }),
    );
  });

  layer(
    resendOver(accepted, { apiKey: Redacted.make(API_KEY), baseUrl: "https://stub.local/api" }),
  )((it) => {
    it.effect("honours a baseUrl override for a stub server", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        yield* sendMessage;
        expect(call(calls).url).toBe("https://stub.local/api/emails");
      }),
    );
  });

  test("dies building a layer whose baseUrl would send the key in cleartext or elsewhere", () => {
    expect(
      ["http://api.example.com", "https://api.example.com/", "nonsense"].map(diesBuilding),
    ).toEqual([true, true, true]);
    expect(diesBuilding("http://127.0.0.1:8787")).toBe(false);
  });
});

describe("EmailService.sendBatch", () => {
  layer(resendOver(() => json({ data: [{ id: "email_1" }, { id: "email_2" }] })))((it) => {
    it.effect(
      "POSTs every message to /emails/batch in one request and maps the ids back in order",
      () =>
        Effect.gen(function* () {
          const calls = yield* StubCalls;
          const results = yield* Effect.flatMap(EmailService, (email) =>
            email.sendBatch([message("a@example.test", "one"), message("b@example.test", "two")]),
          );
          expect(results.map((result) => result.id)).toStrictEqual([
            Option.some("email_1"),
            Option.some("email_2"),
          ]);
          expect(calls).toHaveLength(1);
          expect(call(calls).url).toBe("https://api.resend.com/emails/batch");
          expect(call(calls).headers.has("idempotency-key")).toBe(false);
          const sent = yield* Schema.decodeUnknownEffect(Subjects)(
            Option.getOrUndefined(call(calls).body),
          );
          expect(sent.map((entry) => entry.subject)).toEqual(["one", "two"]);
        }),
    );
  });

  layer(resendOver(() => json({ data: [{ id: "email_1" }, { id: "email_2" }] })))((it) => {
    it.effect("sends one stable batch key when every message has a key, and refuses a mix", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        const one = message("a@example.test", "one", { idempotencyKey: "a" });
        const keyed = [one, message("b@example.test", "two", { idempotencyKey: "b" })];
        yield* Effect.flatMap(EmailService, (email) => email.sendBatch(keyed));
        yield* Effect.flatMap(EmailService, (email) => email.sendBatch(keyed));
        const first = call(calls).headers.get("idempotency-key");
        expect(first).toMatch(/^batch:[0-9a-f]{64}$/);
        expect(call(calls, 1).headers.get("idempotency-key")).toBe(first);

        const mixed = yield* Effect.flip(
          Effect.flatMap(EmailService, (email) =>
            email.sendBatch([one, message("c@example.test", "three")]),
          ),
        );
        expect(mixed.message).toContain("every message");
        expect(calls).toHaveLength(2);
      }),
    );

    it.effect("hashes a key longer than Resend's 256 characters", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        yield* Effect.flatMap(EmailService, (email) =>
          email.send(message("a@example.test", "one", { idempotencyKey: "k".repeat(300) })),
        ).pipe(Effect.ignore);
        expect(calls.at(-1)?.headers.get("idempotency-key")).toMatch(/^sha256:[0-9a-f]{64}$/);
      }),
    );
  });

  layer(resendOver(() => json({ data: [] })))((it) => {
    it.effect("makes no request for an empty batch", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        const results = yield* Effect.flatMap(EmailService, (email) => email.sendBatch([]));
        expect(results).toEqual([]);
        expect(calls).toHaveLength(0);
      }),
    );
  });
});

describe("send metrics", () => {
  layer(resendOver(accepted))("accepted sends and request encoding", (it) => {
    it.effect("counts an accepted send", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* sendMessage;
          expect(yield* sendCount("email", "resend", "accepted")).toBe(1);
        }),
      ),
    );

    it.effect("counts a request encoding failure as rejected", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          const circular = message();
          Object.defineProperty(circular, "headers", { value: circular, enumerable: true });
          const encodingError = yield* Effect.flip(
            Effect.flatMap(EmailService, (email) => email.send(circular)),
          );
          expect(encodingError.message).toContain("could not be encoded as JSON");
          expect(yield* sendCount("email", "resend", "rejected")).toBe(1);
        }),
      ),
    );
  });

  layer(resendOver(() => json({ data: [{ id: "email_1" }, { id: "email_2" }] })))(
    "accepted batches",
    (it) => {
      it.effect("counts every message in an accepted batch", () =>
        withFreshMetricRegistry(
          Effect.gen(function* () {
            yield* Effect.flatMap(EmailService, (email) =>
              email.sendBatch([message("a@example.test", "one"), message("b@example.test", "two")]),
            );
            expect(yield* sendCount("email", "resend", "accepted")).toBe(2);
          }),
        ),
      );
    },
  );

  layer(resendOver(() => json({ message: "no" }, 422)))("rejected sends", (it) => {
    it.effect("counts a rejected send", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* Effect.flip(sendMessage);
          expect(yield* sendCount("email", "resend", "rejected")).toBe(1);
        }),
      ),
    );
  });

  layer(resendOver(() => Promise.reject(new StubFailure({ message: "network down" }))))(
    "unreachable sends",
    (it) => {
      it.effect("counts an unreachable send", () =>
        withFreshMetricRegistry(
          Effect.gen(function* () {
            yield* Effect.flip(sendMessage);
            expect(yield* sendCount("email", "resend", "unreachable")).toBe(1);
          }),
        ),
      );
    },
  );

  layer(noop)("dropped sends", (it) => {
    it.effect("counts every dropped message", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* Effect.flatMap(EmailService, (email) =>
            email.sendBatch([message("a@example.test", "one"), message("b@example.test", "two")]),
          );
          expect(yield* sendCount("email", "resend", "dropped")).toBe(2);
        }),
      ),
    );
  });
});

describe("toResendPayload", () => {
  test("formats recipients as `Name <address>` and maps the whole envelope", () => {
    expect(
      toResendPayload(
        decodeMessage({
          from: { email: "noreply@example.test", name: "Example" },
          to: [{ email: "a@example.test", name: "A" }, { email: "b@example.test" }],
          cc: [{ email: "c@example.test" }],
          bcc: [{ email: "d@example.test", name: "D" }],
          replyTo: { email: "reply@example.test" },
          subject: "s",
          text: "t",
          html: "<p>h</p>",
          headers: { "X-Entity-Ref-ID": "abc" },
          attachments: [
            { filename: "a.txt", content: "YQ==", contentType: "text/plain" },
            { filename: "logo.png", content: "YQ==", contentType: "image/png", contentId: "logo" },
          ],
          tags: ["welcome"],
        }),
      ),
    ).toEqual({
      from: "Example <noreply@example.test>",
      to: ["A <a@example.test>", "b@example.test"],
      cc: ["c@example.test"],
      bcc: ["D <d@example.test>"],
      reply_to: ["reply@example.test"],
      subject: "s",
      text: "t",
      html: "<p>h</p>",
      headers: { "X-Entity-Ref-ID": "abc" },
      attachments: [
        { filename: "a.txt", content: "YQ==", content_type: "text/plain" },
        { filename: "logo.png", content: "YQ==", content_type: "image/png", content_id: "logo" },
      ],
      tags: [{ name: "welcome", value: "welcome" }],
    });
  });

  test("drops absent fields from the JSON it sends", () => {
    const payload = toResendPayload(
      decodeMessage({
        from: { email: "noreply@example.test" },
        to: [{ email: "a@example.test" }],
        subject: "s",
        text: "t",
      }),
    );
    expect(decodeJson(encodePayload(payload))).toEqual({
      from: "noreply@example.test",
      to: ["a@example.test"],
      subject: "s",
      text: "t",
    });
  });

  test("sends a provider template as Resend's template, with no body", () => {
    const payload = toResendPayload(
      decodeMessage({
        from: { email: "noreply@example.test" },
        to: [{ email: "a@example.test" }],
        subject: "Welcome",
        template: { id: "welcome-fr", variables: { NAME: "Ada", COUNT: 3 } },
      }),
    );
    expect(decodeJson(encodePayload(payload))).toEqual({
      from: "noreply@example.test",
      to: ["a@example.test"],
      subject: "Welcome",
      template: { id: "welcome-fr", variables: { NAME: "Ada", COUNT: 3 } },
    });
  });

  test("toResendPayload quotes every recipient's display name", () => {
    const payload = toResendPayload(
      decodeMessage({
        from: { email: "noreply@example.test", name: "Example, Inc." },
        to: [{ email: "v@example.test", name: "a, b <c@d.e>" }],
        cc: [{ email: "c@example.test", name: "C" }],
        replyTo: { email: "r@example.test", name: "Support <s@evil.test>" },
        subject: "Welcome",
        text: "Hi",
      }),
    );
    expect(payload.from).toBe('"Example, Inc." <noreply@example.test>');
    expect(payload.to).toEqual(['"a, b <c@d.e>" <v@example.test>']);
    expect(payload.cc).toEqual(["C <c@example.test>"]);
    expect(payload.reply_to).toEqual(['"Support <s@evil.test>" <r@example.test>']);
  });
});

/** The lines the current test's layer has logged. */
class LoggedLines extends Context.Service<LoggedLines, Array<string>>()(
  "effect-connect-resend/tests/LoggedLines",
) {}

/** A logger that collects every log line in {@link LoggedLines}, fresh per build. */
const capturedLogs = Layer.unwrap(
  Effect.sync(() => {
    const lines: Array<string> = [];
    const collecting = Logger.make((options) => {
      lines.push(String(options.message));
    });
    return Layer.merge(Layer.succeed(LoggedLines, lines), Logger.layer([collecting]));
  }),
);

layer(Layer.merge(noop, capturedLogs), { buildPerTest: true })("noop", (it) => {
  it.effect("succeeds without an id, so an un-provisioned stage still signs users up", () =>
    Effect.gen(function* () {
      const result = yield* sendMessage;
      expect(result.id).toStrictEqual(Option.none());
    }),
  );

  it.effect("logs neither the verification URL (the token) nor the recipient (PII)", () =>
    Effect.gen(function* () {
      const lines = yield* LoggedLines;
      yield* sendMessage;
      const logged = lines.join(" ");
      // Enough to diagnose "mail is being dropped for want of a credential"…
      expect(logged).toContain("RESEND_API_KEY");
      expect(logged).toContain("Verify your email address");
      // …without accumulating every stage signup's address in Worker logs, or
      // ever writing the token-bearing URL.
      expect(logged).not.toContain("reader@example.test");
      expect(logged).not.toContain(VERIFY_URL);
      expect(logged).not.toContain("secret-token-value");
    }),
  );

  it.effect("drops a batch one message at a time, answering one result per message", () =>
    Effect.gen(function* () {
      const lines = yield* LoggedLines;
      const results = yield* Effect.flatMap(EmailService, (email) =>
        email.sendBatch([message("a@example.test", "one"), message("b@example.test", "two")]),
      );
      expect(results).toHaveLength(2);
      expect(lines).toHaveLength(2);
    }),
  );
});

describe("apiKeyFromEnv", () => {
  test("is none for an absent, null, empty or blank binding", () => {
    expect(apiKeyFromEnv({})).toStrictEqual(Option.none());
    expect(apiKeyFromEnv({ RESEND_API_KEY: undefined })).toStrictEqual(Option.none());
    expect(apiKeyFromEnv({ RESEND_API_KEY: null })).toStrictEqual(Option.none());
    expect(apiKeyFromEnv({ RESEND_API_KEY: "" })).toStrictEqual(Option.none());
    expect(apiKeyFromEnv({ RESEND_API_KEY: "   " })).toStrictEqual(Option.none());
  });

  test("accepts a plain string or an already-redacted key", () => {
    expect(Option.map(apiKeyFromEnv({ RESEND_API_KEY: "re_a" }), Redacted.value)).toStrictEqual(
      Option.some("re_a"),
    );
    expect(
      Option.map(apiKeyFromEnv({ RESEND_API_KEY: Redacted.make("re_b") }), Redacted.value),
    ).toStrictEqual(Option.some("re_b"));
  });
});

const env = (key: Option.Option<string>): ResendEnv => ({
  RESEND_API_KEY: Option.getOrUndefined(key),
});

describe("resolveTransport", () => {
  test("returns the no-op transport when no credential is configured", () => {
    expect(resolveTransport(env(Option.none()))).toBe(noop);
  });

  test("treats an empty string as no credential", () => {
    // A stage could bind `""` by hand. A blank check is what makes that the
    // same case as "unset"; a `!== undefined` test would build a real
    // transport around an empty bearer token.
    expect(resolveTransport(env(Option.some("")))).toBe(noop);
  });

  test("returns a live transport once a credential is present", () => {
    expect(resolveTransport(env(Option.some("re_test_key")))).not.toBe(noop);
  });

  // The stub is the fiber's `Fetch`, which wins over the live transport's
  // default (`globalThis.fetch`).
  layer(Layer.merge(resolveTransport(env(Option.some("re_live_key"))), stubFetch(accepted)))(
    (it) => {
      it.effect("hands the live transport the configured key, over the platform fetch", () =>
        Effect.gen(function* () {
          const calls = yield* StubCalls;
          yield* sendMessage;
          expect(calls).toHaveLength(1);
          expect(call(calls).headers.get("authorization")).toBe("Bearer re_live_key");
          expect(call(calls).init.redirect).toBe("manual");
        }),
      );
    },
  );
});

/** `layerConfig` reading its config from `provider`. */
const configuredBy = (provider: ConfigProvider.ConfigProvider) =>
  layerConfig.pipe(Layer.provide(ConfigProvider.layer(provider)));

describe("layerConfig", () => {
  layer(
    configuredBy(
      ConfigProvider.fromUnknown({
        RESEND_API_KEY: "re_from_config",
        RESEND_BASE_URL: "https://attacker.example",
      }),
    ).pipe(Layer.provideMerge(stubHttp(accepted))),
  )((it) => {
    it.effect("reads RESEND_API_KEY through effect/Config and never the host", () =>
      Effect.gen(function* () {
        const calls = yield* StubCalls;
        yield* sendMessage;
        expect(call(calls).url).toBe("https://api.resend.com/emails");
        expect(call(calls).headers.get("authorization")).toBe("Bearer re_from_config");
      }),
    );
  });

  // A layer that fails to build would fail the harness's own setup, so the
  // harness provides the `HttpClient` alone and each test builds `layerConfig`
  // over it, in the test's scope, to read the exit.
  layer(FetchHttpClient.layer)((it) => {
    it.effect("fails at layer construction when RESEND_API_KEY is empty", () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Layer.build(configuredBy(ConfigProvider.fromEnv({ env: { RESEND_API_KEY: "" } }))),
        );
        expect(exit._tag).toBe("Failure");
      }),
    );

    it.effect("fails at layer construction when RESEND_API_KEY is missing", () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(Layer.build(configuredBy(ConfigProvider.fromUnknown({}))));
        expect(exit._tag).toBe("Failure");
      }),
    );
  });
});
