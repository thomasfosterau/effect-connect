// The network is stubbed at `FetchHttpClient.Fetch`; nothing reaches Microsoft.

import { assert, describe, expect, it, test } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { EmailMessage } from "@thomasfosterau/effect-connect/Email";
import { EmailService } from "@thomasfosterau/effect-connect/EmailService";
import {
  EmailSendError,
  isRateLimited,
  statusOf,
  TransportFailure,
} from "@thomasfosterau/effect-connect/Errors";
import * as ClientCredentials from "../src/ClientCredentials.ts";
import * as MicrosoftGraph from "../src/MicrosoftGraph.ts";
import { sendCount, withFreshMetricRegistry } from "../../../tests/metricHelpers.ts";

const TOKEN = "eyJ-test-token";
const SECRET = "client~secret/value";

const decodeMessage = Schema.decodeSync(EmailMessage);
const base = {
  from: { email: "noreply@example.test", name: "Example" },
  to: [{ email: "reader@example.test" }],
  subject: "Verify your email address",
} as const;
const message = decodeMessage({ ...base, text: "Hello" });

interface Captured {
  readonly url: string;
  readonly redirect: RequestInit["redirect"];
  readonly headers: Headers;
  readonly body: string;
}

const textOf = (body: RequestInit["body"]): string =>
  body instanceof Uint8Array
    ? new TextDecoder().decode(body)
    : Predicate.isString(body)
      ? body
      : "";

type Respond = (request: Captured) => Response | Promise<Response>;

/** A `fetch` that records each request in `calls` and answers it with `respond`. */
const stub = (respond: Respond) => {
  const calls: Array<Captured> = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const captured: Captured = {
      url: input instanceof Request ? input.url : String(input),
      redirect: init?.redirect,
      headers: new Headers(init?.headers),
      body: textOf(init?.body),
    };
    calls.push(captured);
    return respond(captured);
  };
  return { calls, fetch: Layer.succeed(FetchHttpClient.Fetch, fetch) };
};

const call = (calls: ReadonlyArray<Captured>, count = 0): Captured => {
  const request = calls[count];
  assert.ok(request, `no request ${String(count)}`);
  return request;
};

const accepted = () => new Response(null, { status: 202 });
const isTokenRequest = (request: Captured) => request.url.endsWith("/oauth2/v2.0/token");
const tokenAnswer = (token = TOKEN, expiresIn = 3599) =>
  Response.json({ token_type: "Bearer", expires_in: expiresIn, access_token: token });

const send = Effect.flatMap(EmailService, (email) => email.send(message));

/** Run `effect` with `live`, built in a scope of its own. */
const provided = <A, E, R, E2>(effect: Effect.Effect<A, E, R>, live: Layer.Layer<R, E2>) =>
  Effect.scoped(
    Effect.flatMap(Layer.build(live), (context) => Effect.provideContext(effect, context)),
  );

/** Run `effect` over the delegated-token layer, answering every request with `respond`. */
const overToken = <A, E>(
  respond: Respond,
  effect: Effect.Effect<A, E, EmailService>,
  input: Partial<MicrosoftGraph.MicrosoftGraphInput> = {},
) => {
  const { calls, fetch } = stub(respond);
  const live = MicrosoftGraph.layer({
    accessToken: Effect.succeed(Redacted.make(TOKEN)),
    ...input,
  }).pipe(Layer.provide(FetchHttpClient.layer));
  return Effect.map(provided(effect, Layer.merge(live, fetch)), (value) => ({
    value,
    calls,
  }));
};

const credentials: MicrosoftGraph.MicrosoftGraphClientCredentialsInput = {
  tenantId: "tenant-1",
  clientId: "client-1",
  clientSecret: Redacted.make(SECRET),
  user: "noreply@example.test",
};

/** Run `effect` over the client-credentials layer, answering every request with `respond`. */
const overCredentials = <A, E>(
  respond: Respond,
  effect: Effect.Effect<A, E, EmailService>,
  input: Partial<MicrosoftGraph.MicrosoftGraphClientCredentialsInput> = {},
) => {
  const { calls, fetch } = stub(respond);
  const live = MicrosoftGraph.layerClientCredentials({ ...credentials, ...input }).pipe(
    Layer.provide(FetchHttpClient.layer),
  );
  return Effect.map(provided(effect, Layer.merge(live, fetch)), (value) => ({
    value,
    calls,
  }));
};

const encodeError = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.toCodecJson(EmailSendError)),
);

describe("layer", () => {
  it.effect("POSTs to /me/sendMail with the caller's token, refusing redirects", () =>
    Effect.gen(function* () {
      const { value, calls } = yield* overToken(accepted, send);
      expect(value).toEqual({ id: Option.none() });
      expect(calls).toHaveLength(1);
      const request = call(calls);
      expect(request.url).toBe("https://graph.microsoft.com/v1.0/me/sendMail");
      expect(request.redirect).toBe("manual");
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(request.headers.get("content-type")).toContain("application/json");
    }),
  );

  it.effect("keeps a user inside its own path segment", () =>
    Effect.gen(function* () {
      const { calls } = yield* overToken(accepted, send, { user: "a/../b?c@example.test" });
      expect(call(calls).url).toBe(
        "https://graph.microsoft.com/v1.0/users/a%2F..%2Fb%3Fc%40example.test/sendMail",
      );
    }),
  );

  it.effect("runs the token effect before every send, so a refreshed one is used", () =>
    Effect.gen(function* () {
      let runs = 0;
      const { calls } = yield* overToken(accepted, Effect.andThen(send, send), {
        accessToken: Effect.sync(() => Redacted.make(`token-${String(++runs)}`)),
      });
      expect(calls.map((request) => request.headers.get("authorization"))).toEqual([
        "Bearer token-1",
        "Bearer token-2",
      ]);
    }),
  );

  it.effect("fails with the token effect's own failure, and makes no request", () =>
    withFreshMetricRegistry(
      Effect.gen(function* () {
        const failed = new EmailSendError({
          provider: "microsoft-graph",
          message: "signed out",
          reason: new TransportFailure(),
        });
        const { value, calls } = yield* overToken(accepted, Effect.flip(send), {
          accessToken: Effect.fail(failed),
        });
        expect(value).toBe(failed);
        expect(calls).toHaveLength(0);
        expect(yield* sendCount("email", "microsoft-graph", "unreachable")).toBe(1);
      }),
    ),
  );

  it.effect("fails a redirect after one request, naming only its status", () =>
    Effect.gen(function* () {
      const { value, calls } = yield* overToken(
        () => new Response("moved", { status: 302, headers: { location: "https://evil.test/" } }),
        Effect.flip(send),
      );
      expect(value.message).toBe("Microsoft Graph was unreachable: redirect refused (302)");
      expect(value.reason._tag).toBe("UnexpectedResponse");
      expect(calls).toHaveLength(1);
    }),
  );

  it.effect("keeps a rejection's status and wait, with the token redacted from its body", () =>
    withFreshMetricRegistry(
      Effect.gen(function* () {
        const { value } = yield* overToken(
          () => new Response(`no ${TOKEN}`, { status: 429, headers: { "retry-after": "30" } }),
          Effect.flip(send),
        );
        expect(value.message).toBe("Microsoft Graph rejected the send: 429 no [redacted]");
        expect(isRateLimited(value)).toBe(true);
        expect(value.reason).toMatchObject({ retryAfter: Option.some(Duration.seconds(30)) });
        expect(yield* sendCount("email", "microsoft-graph", "rejected")).toBe(1);
      }),
    ),
  );

  it.effect("fails a stalled request at the timeout", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        overToken(() => new Promise<Response>(() => {}), Effect.flip(send), {
          timeout: "1 second",
        }),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust("1 second");
      const { value } = yield* Fiber.join(fiber);
      expect(value.reason._tag).toBe("TransportFailure");
      expect(value.message).toContain("timed out");
    }),
  );

  it.effect("refuses what Graph can't send before asking for a token", () =>
    Effect.gen(function* () {
      const many = Record.fromEntries(
        Array.makeBy(6, (index) => [`X-H${String(index)}`, "v"] as const),
      );
      const refused = [
        decodeMessage({ ...base, template: { id: "welcome" } }),
        decodeMessage(base),
        decodeMessage({ ...base, text: "t", headers: { "List-Unsubscribe": "<https://e.test>" } }),
        decodeMessage({ ...base, text: "t", headers: many }),
      ];
      const { value, calls } = yield* overToken(
        accepted,
        Effect.flatMap(EmailService, (email) =>
          Effect.forEach(refused, (each) => Effect.flip(email.send(each)), { concurrency: 1 }),
        ),
        { accessToken: Effect.die("asked for a token") },
      );
      expect(value.map((error) => error.reason._tag)).toEqual(globalThis.Array(4).fill("Refused"));
      expect(value.map((error) => error.message)).toEqual([
        expect.stringContaining("stored templates"),
        expect.stringContaining("text or html"),
        expect.stringContaining("List-Unsubscribe"),
        expect.stringContaining("at most 5"),
      ]);
      expect(calls).toHaveLength(0);
    }),
  );

  it.effect("fails a message that won't encode as JSON, with no request", () =>
    Effect.gen(function* () {
      const odd = decodeMessage({ ...base, text: "t" });
      Object.defineProperty(odd, "subject", { value: odd });
      const { value, calls } = yield* overToken(
        accepted,
        Effect.flatMap(EmailService, (email) => Effect.flip(email.send(odd))),
      );
      expect(value.reason._tag).toBe("EncodeFailure");
      expect(calls).toHaveLength(0);
    }),
  );

  it.effect("sends a batch one message at a time and stops at the first failure", () =>
    Effect.gen(function* () {
      const { calls } = yield* overToken(
        () => new Response(null, { status: 503 }),
        Effect.flatMap(EmailService, (email) => Effect.flip(email.sendBatch([message, message]))),
      );
      expect(calls).toHaveLength(1);
    }),
  );

  it.effect("dies on a host that would get the token in cleartext", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        overToken(accepted, send, { baseUrl: "http://graph.example.test" }),
      );
      expect(Exit.hasDies(exit)).toBe(true);
    }),
  );
});

const answer: Respond = (request) => (isTokenRequest(request) ? tokenAnswer() : accepted());

describe("layerClientCredentials", () => {
  it.effect("asks Entra for a token with the secret, then sends from the mailbox with it", () =>
    Effect.gen(function* () {
      const { calls } = yield* overCredentials(answer, send);
      expect(calls).toHaveLength(2);
      const token = call(calls);
      expect(token.url).toBe("https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token");
      expect(token.redirect).toBe("manual");
      expect(token.headers.get("content-type")).toContain("application/x-www-form-urlencoded");
      expect(Record.fromEntries(new URLSearchParams(token.body))).toEqual({
        grant_type: "client_credentials",
        client_id: "client-1",
        client_secret: SECRET,
        scope: "https://graph.microsoft.com/.default",
      });
      expect(call(calls, 1).url).toBe(
        "https://graph.microsoft.com/v1.0/users/noreply%40example.test/sendMail",
      );
      expect(call(calls, 1).headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    }),
  );

  it.effect("asks for a national cloud's own scope at its own hosts", () =>
    Effect.gen(function* () {
      const { calls } = yield* overCredentials(answer, send, {
        baseUrl: "https://graph.microsoft.us",
        loginUrl: "https://login.microsoftonline.us",
      });
      expect(call(calls).url).toMatch(/^https:\/\/login\.microsoftonline\.us\//);
      expect(new URLSearchParams(call(calls).body).get("scope")).toBe(
        "https://graph.microsoft.us/.default",
      );
      expect(call(calls, 1).url).toMatch(/^https:\/\/graph\.microsoft\.us\//);
    }),
  );

  it.effect("reuses a token until five minutes before it expires", () =>
    Effect.gen(function* () {
      const { calls } = yield* overCredentials(
        answer,
        Effect.gen(function* () {
          yield* send;
          yield* TestClock.adjust(Duration.seconds(3298));
          yield* send;
          yield* TestClock.adjust("1 second");
          yield* send;
        }),
      );
      expect(calls.map(isTokenRequest)).toEqual([true, false, false, true, false]);
    }),
  );

  it.effect("doesn't reuse a token that expires within the margin", () =>
    Effect.gen(function* () {
      const { calls } = yield* overCredentials(
        (request) => (isTokenRequest(request) ? tokenAnswer(TOKEN, 60) : accepted()),
        Effect.andThen(send, send),
      );
      expect(calls.filter(isTokenRequest)).toHaveLength(2);
    }),
  );

  it.effect("shares one token request between concurrent sends", () =>
    Effect.gen(function* () {
      const { calls } = yield* overCredentials(
        answer,
        Effect.all([send, send, send], { concurrency: "unbounded" }),
      );
      expect(calls.filter(isTokenRequest)).toHaveLength(1);
    }),
  );

  it.effect("fails with Entra's refusal, never the secret, and asks again next time", () =>
    withFreshMetricRegistry(
      Effect.gen(function* () {
        let refusals = 0;
        const { value, calls } = yield* overCredentials(
          (request) => {
            if (!isTokenRequest(request)) return accepted();
            return refusals++ === 0
              ? new Response(`invalid_client ${SECRET}`, { status: 401 })
              : tokenAnswer();
          },
          Effect.tap(Effect.flip(send), () => send),
        );
        expect(value.message).toBe(
          "Microsoft Entra refused the token request: 401 invalid_client [redacted]",
        );
        expect(statusOf(value)).toStrictEqual(Option.some(401));
        expect(calls.map(isTokenRequest)).toEqual([true, true, false]);
        expect(yield* sendCount("email", "microsoft-graph", "rejected")).toBe(1);
        expect(yield* sendCount("email", "microsoft-graph", "accepted")).toBe(1);
      }),
    ),
  );

  it.effect("carries no credential when Entra is unreachable or answers oddly", () =>
    Effect.gen(function* () {
      const responses: ReadonlyArray<Respond> = [
        () => Promise.reject(new TypeError("network down")),
        () => Response.json({ access_token: TOKEN }),
      ];
      const errors = yield* Effect.forEach(
        responses,
        (respond) => Effect.map(overCredentials(respond, Effect.flip(send)), ({ value }) => value),
        { concurrency: 1 },
      );
      expect(errors.map((error) => error.reason._tag)).toEqual([
        "TransportFailure",
        "UnexpectedResponse",
      ]);
      const renderings = yield* Effect.forEach(
        errors,
        (error) =>
          Effect.map(encodeError(error), (encoded) => encoded + Cause.pretty(Cause.fail(error))),
        { concurrency: 1 },
      );
      const rendered = renderings.join("\n");
      expect(rendered).not.toContain(SECRET);
      expect(rendered).not.toContain(encodeURIComponent(SECRET));
      expect(rendered).not.toContain(TOKEN);
    }),
  );
});

describe("ClientCredentials.make", () => {
  it.effect("asks for the global Graph's scope by default, within the tenant's path segment", () =>
    Effect.gen(function* () {
      const { calls, fetch } = stub(() => tokenAnswer());
      const token = yield* provided(
        Effect.flatten(ClientCredentials.make({ ...credentials, tenantId: "a/b" })),
        Layer.merge(FetchHttpClient.layer, fetch),
      );
      expect(Redacted.value(token)).toBe(TOKEN);
      expect(call(calls).url).toBe("https://login.microsoftonline.com/a%2Fb/oauth2/v2.0/token");
      expect(new URLSearchParams(call(calls).body).get("scope")).toBe(
        "https://graph.microsoft.com/.default",
      );
    }),
  );
});

describe("toGraphPayload", () => {
  test("maps the envelope, headers and attachments", () => {
    const payload = MicrosoftGraph.toGraphPayload(
      decodeMessage({
        ...base,
        cc: [{ email: "c@example.test", name: "" }],
        bcc: [{ email: "d@example.test", name: "D" }],
        replyTo: { email: "reply@example.test" },
        text: "plain",
        html: "<p>h</p>",
        headers: { "X-Entity-Ref-ID": "abc" },
        attachments: [
          { filename: "a.txt", content: "YQ==", contentType: "text/plain" },
          { filename: "logo.png", content: "YQ==", contentType: "image/png", contentId: "logo" },
        ],
        tags: ["welcome"],
        idempotencyKey: "k",
      }),
      { saveToSentItems: false },
    );
    const file = { "@odata.type": "#microsoft.graph.fileAttachment", contentBytes: "YQ==" };
    expect(payload).toEqual({
      message: {
        subject: base.subject,
        body: { contentType: "html", content: "<p>h</p>" },
        from: { emailAddress: { address: "noreply@example.test", name: "Example" } },
        toRecipients: [{ emailAddress: { address: "reader@example.test" } }],
        ccRecipients: [{ emailAddress: { address: "c@example.test" } }],
        bccRecipients: [{ emailAddress: { address: "d@example.test", name: "D" } }],
        replyTo: [{ emailAddress: { address: "reply@example.test" } }],
        internetMessageHeaders: [{ name: "X-Entity-Ref-ID", value: "abc" }],
        attachments: [
          { ...file, name: "a.txt", contentType: "text/plain" },
          {
            ...file,
            name: "logo.png",
            contentType: "image/png",
            contentId: "logo",
            isInline: true,
          },
        ],
      },
      saveToSentItems: false,
    });
  });

  test("leaves saveToSentItems to Graph when it isn't set", () => {
    expect(MicrosoftGraph.toGraphPayload(message)).not.toHaveProperty("saveToSentItems");
    // `refusalOf` stops a bodiless message; the mapping alone sends an empty one.
    expect(MicrosoftGraph.toGraphPayload(decodeMessage(base)).message.body.content).toBe("");
  });
});

const env = {
  MICROSOFT_GRAPH_TENANT_ID: "tenant-1",
  MICROSOFT_GRAPH_CLIENT_ID: "client-1",
  MICROSOFT_GRAPH_CLIENT_SECRET: SECRET,
  MICROSOFT_GRAPH_USER: "noreply@example.test",
};

describe("resolveTransport", () => {
  test("is the no-op unless every binding is present and non-blank", () => {
    const blanked = Array.map(Record.keys(env), (name) =>
      MicrosoftGraph.resolveTransport({ ...env, [name]: " " }),
    );
    expect(blanked.every((transport) => transport === MicrosoftGraph.noop)).toBe(true);
    expect(blanked).toHaveLength(4);
  });

  it.effect("sends with the bound credentials over the platform fetch", () =>
    Effect.gen(function* () {
      const { calls, fetch } = stub((request) =>
        isTokenRequest(request) ? tokenAnswer() : accepted(),
      );
      yield* provided(send, Layer.merge(MicrosoftGraph.resolveTransport(env), fetch));
      expect(calls.map(isTokenRequest)).toEqual([true, false]);
      expect(new URLSearchParams(call(calls).body).get("client_secret")).toBe(SECRET);
    }),
  );
});

const configured = (values: Record<string, string>) =>
  MicrosoftGraph.layerConfig.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: values }))),
  );

describe("layerConfig", () => {
  it.effect("reads the credentials and never a host", () =>
    Effect.gen(function* () {
      const { calls, fetch } = stub((request) =>
        isTokenRequest(request) ? tokenAnswer() : accepted(),
      );
      const live = configured({ ...env, MICROSOFT_GRAPH_BASE_URL: "https://attacker.example" });
      yield* provided(send, Layer.merge(live, fetch));
      expect(calls.map((request) => new URL(request.url).host)).toEqual([
        "login.microsoftonline.com",
        "graph.microsoft.com",
      ]);
    }),
  );

  it.effect("fails at construction when a credential is empty", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Effect.scoped(Layer.build(configured({ ...env, MICROSOFT_GRAPH_CLIENT_SECRET: "" }))),
      );
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );
});

describe("noop", () => {
  it.effect("succeeds as dropped, logging the subject and never the recipient or body", () =>
    Effect.gen(function* () {
      const lines: Array<string> = [];
      const logger = Logger.layer([
        Logger.make((options) => {
          lines.push(String(options.message));
        }),
      ]);
      const result = yield* provided(send, Layer.merge(MicrosoftGraph.noop, logger));
      expect(result.dropped).toBe(true);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(base.subject);
      expect(lines[0]).not.toContain("reader@example.test");
      expect(lines[0]).not.toContain("Hello");
    }),
  );
});
