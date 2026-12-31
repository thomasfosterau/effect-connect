// A stand-in `send_email` binding records each payload; nothing reaches Cloudflare.

import { assert, describe, expect, layer, test } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { EmailMessage } from "@thomasfosterau/effect-connect/Email";
import * as EmailService from "@thomasfosterau/effect-connect/EmailService";
import { isRateLimited } from "@thomasfosterau/effect-connect/Errors";
import {
  errorCodes,
  errorKind,
  layer as cloudflareLayer,
  limits,
  limitViolation,
  resolveTransport,
  toCloudflarePayload,
  toSendError,
  type CloudflarePayload,
  type SendEmailBinding,
} from "../src/CloudflareEmail.ts";
import { sendCount, withFreshMetricRegistry } from "../../../tests/metricHelpers.ts";

const message = (overrides: Partial<typeof EmailMessage.Encoded> = {}) =>
  Schema.decodeSync(EmailMessage)({
    from: { email: "noreply@example.test", name: "Example" },
    to: [{ email: "reader@example.test" }],
    subject: "Verify your email address",
    ...(overrides.template === undefined && {
      text: "Confirm: https://example.test/verify?token=secret",
    }),
    ...overrides,
  });

/** A message past a core check the binding has its own limit for (a header value over 998 characters). */
const unchecked = (overrides: Partial<EmailMessage>) => {
  const fields = Struct.pick(message(), ["from", "to", "subject", "text"]);
  return new EmailMessage({ ...fields, ...overrides }, { disableChecks: true });
};

// What the binding rejects with: an `Error` carrying a `code`.
const coded = (code: string) => ({
  name: "Error",
  message: `${code} for reader@example.test`,
  code,
});

const many = (count: number) =>
  Array.makeBy(count, (index) => ({ email: `r${index}@example.test` }));
const headers = (count: number, prefix: string, value = "v") =>
  Record.fromEntries(Array.makeBy(count, (index) => [`${prefix}${index}`, value] as const));

/** A binding that records each payload and answers from `answer`, by call number. */
const recording = (answer: (n: number) => Promise<{ readonly messageId: string }>) => {
  const calls: Array<CloudflarePayload> = [];
  const binding: SendEmailBinding = {
    send: (payload) => {
      calls.push(payload);
      return answer(calls.length);
    },
  };
  return { calls, binding };
};

describe("toCloudflarePayload", () => {
  test("names become { email, name } and attachments base64 content", () => {
    const payload = toCloudflarePayload(
      message({
        cc: [{ email: "cc@example.test", name: "" }],
        bcc: [{ email: "bcc@example.test" }],
        replyTo: { email: "support@example.test", name: "Support" },
        html: "<p>Hi</p>",
        attachments: [{ filename: "a.txt", content: "aGk=", contentType: "text/plain" }],
        headers: { "X-Entity-Ref-ID": "1" },
        tags: ["welcome"],
        idempotencyKey: "k",
      }),
    );
    expect(payload).toStrictEqual({
      from: { email: "noreply@example.test", name: "Example" },
      to: ["reader@example.test"],
      cc: ["cc@example.test"],
      bcc: ["bcc@example.test"],
      replyTo: { email: "support@example.test", name: "Support" },
      subject: "Verify your email address",
      text: "Confirm: https://example.test/verify?token=secret",
      html: "<p>Hi</p>",
      attachments: [
        { content: "aGk=", filename: "a.txt", type: "text/plain", disposition: "attachment" },
      ],
      headers: { "X-Entity-Ref-ID": "1" },
    });
  });
});

describe("limitViolation", () => {
  test.each([
    ["recipients across to, cc and bcc", message({ cc: many(25), bcc: many(25) })],
    [
      "attachments",
      message({
        attachments: globalThis.Array.from({ length: limits.attachments + 1 }, () => ({
          filename: "a",
          content: "",
          contentType: "text/plain",
        })),
      }),
    ],
    [
      "size, counting decoded attachments",
      message({
        attachments: [{ filename: "a", content: "A".repeat(36_000_000), contentType: "x/y" }],
      }),
    ],
    ["non-X headers", message({ headers: headers(limits.headers + 1, "List-") })],
    ["a long header name", message({ headers: { [`X-${"n".repeat(100)}`]: "v" } })],
    ["a long header value", unchecked({ headers: { "X-Long": "v".repeat(2049) } })],
    [
      "header bytes, all together",
      unchecked({
        headers: headers(9, "X-V", "v".repeat(2000)),
      }),
    ],
  ])("refuses too many %s", (_, refused) => {
    expect(Option.isSome(limitViolation(refused))).toBe(true);
  });

  test("X- headers don't count towards the 20", () => {
    expect(
      limitViolation(
        message({
          to: many(limits.recipients),
          headers: headers(30, "X-H"),
          attachments: [{ filename: "a", content: "aGk=", contentType: "text/plain" }],
        }),
      ),
    ).toStrictEqual(Option.none());
  });
});

describe("error codes", () => {
  test("every documented code has a kind", () => {
    expect(Record.keys(errorCodes)).toHaveLength(24);
    expect(errorKind("E_RECIPIENT_SUPPRESSED")).toBe("Rejected");
    expect(errorKind("E_HEADERS_TOO_MANY")).toBe("Rejected");
    expect(errorKind("E_RATE_LIMIT_EXCEEDED")).toBe("RateLimited");
    expect(errorKind("E_DAILY_LIMIT_EXCEEDED")).toBe("RateLimited");
    expect(errorKind("E_INTERNAL_SERVER_ERROR")).toBe("Transport");
    expect(errorKind("E_UNKNOWN")).toBe("Transport");
  });

  test.each(Record.toEntries(errorCodes))(
    "%s becomes a send error that never names the recipient",
    (code, kind) => {
      const error = toSendError(coded(code));
      expect(error.message).toContain(code);
      expect(error.message).not.toContain("reader@example.test");
      expect(isRateLimited(error)).toBe(kind === "RateLimited");
    },
  );

  test("a TypeError is a refused shape, and anything else a failure", () => {
    expect(toSendError(new TypeError("bad")).message).toContain("shape");
    expect(toSendError("boom").message).toBe("Cloudflare Email failed to send");
  });
});

describe("send metrics", () => {
  const accepted: SendEmailBinding = {
    send: () => Promise.resolve({ messageId: "msg-1" }),
  };
  const rejected: SendEmailBinding = {
    send: () => Promise.reject(coded("E_RECIPIENT_SUPPRESSED")),
  };
  const unreachable: SendEmailBinding = {
    send: () => Promise.reject(coded("E_INTERNAL_SERVER_ERROR")),
  };
  const malformedBinding: SendEmailBinding = {
    send: () => Promise.reject(new TypeError("bad shape")),
  };
  const failed: SendEmailBinding = {
    send: () => Promise.reject("boom"),
  };

  layer(cloudflareLayer(accepted))("accepted sends and local rejections", (it) => {
    it.effect("counts an accepted send", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* EmailService.send(message());
          expect(yield* sendCount("email", "cloudflare-email", "accepted")).toBe(1);
        }),
      ),
    );

    it.effect("counts a local rejection", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* Effect.flip(EmailService.send(message({ template: { id: "welcome" } })));
          expect(yield* sendCount("email", "cloudflare-email", "rejected")).toBe(1);
        }),
      ),
    );
  });

  layer(cloudflareLayer(rejected))("rejected sends", (it) => {
    it.effect("counts a rejected send", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* Effect.flip(EmailService.send(message()));
          expect(yield* sendCount("email", "cloudflare-email", "rejected")).toBe(1);
        }),
      ),
    );
  });

  layer(cloudflareLayer(unreachable))("unreachable sends", (it) => {
    it.effect("counts an unreachable send", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* Effect.flip(EmailService.send(message()));
          expect(yield* sendCount("email", "cloudflare-email", "unreachable")).toBe(1);
        }),
      ),
    );
  });

  layer(cloudflareLayer(malformedBinding))("malformed binding rejections", (it) => {
    it.effect("counts a malformed binding rejection", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* Effect.flip(EmailService.send(message()));
          expect(yield* sendCount("email", "cloudflare-email", "rejected")).toBe(1);
        }),
      ),
    );
  });

  layer(cloudflareLayer(failed))("binding failures without a code", (it) => {
    it.effect("counts a binding failure as unreachable", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* Effect.flip(EmailService.send(message()));
          expect(yield* sendCount("email", "cloudflare-email", "unreachable")).toBe(1);
        }),
      ),
    );
  });

  layer(resolveTransport({}))("dropped sends", (it) => {
    it.effect("counts a dropped send", () =>
      withFreshMetricRegistry(
        Effect.gen(function* () {
          yield* EmailService.send(message());
          expect(yield* sendCount("email", "cloudflare-email", "dropped")).toBe(1);
        }),
      ),
    );
  });
});

describe("layer", () => {
  const ok = recording((count) => Promise.resolve({ messageId: `msg-${count}` }));

  layer(cloudflareLayer(ok.binding))("over a binding that accepts", (it) => {
    it.effect("send answers the binding's message id", () =>
      Effect.gen(function* () {
        const result = yield* EmailService.send(message());
        assert.deepStrictEqual(result.id, Option.some("msg-1"));
        assert.strictEqual(ok.calls[0]?.subject, "Verify your email address");
      }),
    );

    it.effect("a template or a limit fails before the binding is called", () =>
      Effect.gen(function* () {
        const before = ok.calls.length;
        const template = yield* Effect.flip(EmailService.send(message({ template: { id: "t" } })));
        const tooBig = yield* Effect.flip(
          EmailService.send(unchecked({ headers: { "X-Long": "v".repeat(3000) } })),
        );
        assert.include(template.message, "templates");
        assert.include(tooBig.message, "header value");
        assert.strictEqual(ok.calls.length, before);
      }),
    );
  });

  const limited = recording((count) =>
    count === 2
      ? Promise.reject(coded("E_RATE_LIMIT_EXCEEDED"))
      : Promise.resolve({ messageId: `m${count}` }),
  );

  layer(cloudflareLayer(limited.binding))("over a binding that rate limits", (it) => {
    it.effect("sendBatch sends one at a time and stops at the first failure", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(EmailService.sendBatch([message(), message(), message()]));
        assert.ok(isRateLimited(error));
        assert.strictEqual(limited.calls.length, 2);
      }),
    );
  });

  layer(resolveTransport({}))("with no EMAIL binding", (it) => {
    it.effect("drops the send", () =>
      Effect.gen(function* () {
        const result = yield* EmailService.send(message());
        assert.strictEqual(result.dropped, true);
      }),
    );
  });

  const bound = recording(() => Promise.resolve({ messageId: "bound" }));
  layer(resolveTransport({ EMAIL: bound.binding }))("with an EMAIL binding", (it) => {
    it.effect("sends through it", () =>
      Effect.gen(function* () {
        const result = yield* EmailService.send(message());
        assert.deepStrictEqual(result.id, Option.some("bound"));
      }),
    );
  });
});
