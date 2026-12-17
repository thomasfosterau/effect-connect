/**
 * Resend's delivery webhooks: verify a request's Svix signature (Standard
 * Webhooks: HMAC-SHA256 over `id.timestamp.body` with the endpoint's
 * `whsec_` secret) before reading anything in it, then decode the event into
 * the core's `Delivery.DeliveryEvent`s.
 *
 * @module Webhook
 * @since 0.11.0
 */

import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Mac from "effect/crypto/Mac";
import * as Base64 from "effect/encoding/Base64";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import {
  DeliveryEvent,
  WebhookVerificationError,
  fromServerRequest,
  header,
  type VerificationFailure,
  type WebhookRequest,
} from "@thomasfosterau/effect-connect/Delivery";
import { EmailAddress } from "@thomasfosterau/effect-connect/Email";

const PROVIDER = "resend";

/**
 * How far a signed timestamp may be from now, either way, by default: five
 * minutes, as the Standard Webhooks libraries use.
 *
 * @since 0.11.0
 */
export const DEFAULT_TOLERANCE: Duration.Duration = Duration.minutes(5);

/**
 * What {@link verify} needs: the endpoint's signing secret (`whsec_…`, from
 * Resend's webhook settings), and how far a signed timestamp may drift from
 * now (default {@link DEFAULT_TOLERANCE}).
 *
 * @since 0.11.0
 */
export interface VerifyOptions {
  readonly secret: Redacted.Redacted;
  readonly tolerance?: Duration.Input;
}

const refuse = (reason: VerificationFailure) =>
  new WebhookVerificationError({ provider: PROVIDER, reason });

const encoder = new TextEncoder();

/**
 * The configured signing secret is not a Resend secret (`whsec_` and base64).
 * A misconfiguration, not a bad request: {@link verify} dies with it.
 *
 * @since 0.11.0
 */
export class InvalidSecret extends Schema.TaggedError<
  InvalidSecret,
  { readonly brand: unique symbol }
>()("InvalidSecret", {}) {}

/** The secret's key bytes: the base64 after `whsec_` (the prefix is optional). */
const signingKey = (secret: Redacted.Redacted) =>
  Base64.decode(
    Str.startsWith("whsec_")(Redacted.value(secret))
      ? Redacted.value(secret).slice(6)
      : Redacted.value(secret),
  ).pipe(
    Result.match({
      onFailure: () => Effect.die(new InvalidSecret()),
      onSuccess: (bytes) => Mac.key(Mac.hmacSha256, bytes).pipe(Effect.orDie),
    }),
  );

/** The `v1` signatures of a `svix-signature` header, decoded; others are skipped. */
const signatures = (value: string): ReadonlyArray<Uint8Array> =>
  Arr.filterMap(Str.split(value, " "), (entry) => {
    const [version, signature] = Str.split(entry, ",");
    return version === "v1" && signature !== undefined
      ? Result.mapError(Base64.decode(signature), () => undefined)
      : Result.failVoid;
  });

const missing = () => refuse("MissingHeader");

/**
 * Check a request's Svix signature and timestamp, then return its body.
 * Any `v1` signature in the header may match, so a rotated secret verifies
 * while both are listed. Fails `MissingHeader`, `StaleTimestamp` or
 * `BadSignature`; compares in constant time.
 *
 * @since 0.11.0
 */
export const verifySignature = Effect.fn("Resend.Webhook.verifySignature")(function* (
  request: WebhookRequest,
  options: VerifyOptions,
) {
  const id = yield* Effect.fromOption(header(request, "svix-id")).pipe(Effect.mapError(missing));
  const timestamp = yield* Effect.fromOption(header(request, "svix-timestamp")).pipe(
    Effect.mapError(missing),
  );
  const signature = yield* Effect.fromOption(header(request, "svix-signature")).pipe(
    Effect.mapError(missing),
  );
  const seconds = Number(timestamp);
  if (!/^\d+$/.test(timestamp) || !Number.isSafeInteger(seconds)) {
    return yield* refuse("StaleTimestamp");
  }
  const now = yield* DateTime.now;
  const drift = Math.abs(DateTime.toEpochMillis(now) - seconds * 1000);
  if (drift > Duration.toMillis(Duration.fromInputUnsafe(options.tolerance ?? DEFAULT_TOLERANCE))) {
    return yield* refuse("StaleTimestamp");
  }
  const key = yield* signingKey(options.secret);
  const mac = yield* Mac.Mac;
  const signed = encoder.encode(`${id}.${timestamp}.${request.body}`);
  const matches = yield* Effect.forEach(
    signatures(signature),
    (candidate) => mac.verify(key, candidate, signed).pipe(Effect.orDie),
    { concurrency: 1 },
  );
  if (!Arr.some(matches, (match) => match)) {
    return yield* refuse("BadSignature");
  }
  return request.body;
});

const Recipients = Schema.Array(Schema.String);

/** The part of Resend's event body the delivery events read. */
const ResendEvent = Schema.Struct({
  type: Schema.String,
  created_at: Schema.DateTimeUtcFromString,
  data: Schema.Struct({
    email_id: Schema.String,
    to: Schema.optional(Recipients),
    bounce: Schema.optional(
      Schema.Struct({
        message: Schema.optional(Schema.String),
        type: Schema.optional(Schema.String),
        subType: Schema.optional(Schema.String),
      }),
    ),
    failed: Schema.optional(Schema.Struct({ reason: Schema.optional(Schema.String) })),
    suppressed: Schema.optional(
      Schema.Struct({
        message: Schema.optional(Schema.String),
        type: Schema.optional(Schema.String),
      }),
    ),
  }),
});
type ResendEvent = typeof ResendEvent.Type;

const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(ResendEvent));
const isEmailAddress = Schema.is(EmailAddress);

/** The bare addresses of a `to` list, whose entries may be `Name <address>`. */
const addresses = (to: ReadonlyArray<string>): ReadonlyArray<EmailAddress> =>
  Arr.filter(
    Arr.map(to, (entry) => /<([^<>]+)>\s*$/.exec(entry)?.[1] ?? Str.trim(entry)),
    isEmailAddress,
  );

/** The non-empty parts, joined; Resend leaves any of them out. */
const describe = (parts: ReadonlyArray<string>) =>
  Arr.match(Arr.filter(parts, Str.isNonEmpty), {
    onEmpty: () => "no reason given",
    onNonEmpty: (present) => present.join(": "),
  });

/** The delivery events of one decoded Resend event; none for the types that report no outcome. */
const toDeliveryEvents = (event: ResendEvent): ReadonlyArray<DeliveryEvent> => {
  const providerMessageId = event.data.email_id;
  const at = event.created_at;
  const recipients = addresses(event.data.to ?? []);
  return Match.value(event.type).pipe(
    Match.when("email.delivered", () => [
      DeliveryEvent.cases.Delivered.make({ providerMessageId, at }),
    ]),
    Match.when("email.bounced", () => [
      DeliveryEvent.cases.Bounced.make({
        providerMessageId,
        at,
        permanent: event.data.bounce?.type === "Permanent",
        recipients,
        reason: describe([
          event.data.bounce?.type ?? "",
          event.data.bounce?.subType ?? "",
          event.data.bounce?.message ?? "",
        ]),
      }),
    ]),
    Match.when("email.complained", () => [
      DeliveryEvent.cases.Complained.make({ providerMessageId, at, recipients }),
    ]),
    Match.when("email.failed", () => [
      DeliveryEvent.cases.Failed.make({
        providerMessageId,
        at,
        reason: describe([event.data.failed?.reason ?? ""]),
      }),
    ]),
    Match.when("email.suppressed", () => [
      DeliveryEvent.cases.Failed.make({
        providerMessageId,
        at,
        reason: describe([
          "suppressed",
          event.data.suppressed?.type ?? "",
          event.data.suppressed?.message ?? "",
        ]),
      }),
    ]),
    Match.orElse((): ReadonlyArray<DeliveryEvent> => []),
  );
};

/**
 * Verify a Resend webhook request ({@link verifySignature}), then decode its
 * body into delivery events: `email.delivered`, `email.bounced` (permanent
 * when Resend says `Permanent`), `email.complained`, `email.failed`, and
 * `email.suppressed` (Resend would not send to the address) as a `Failed`.
 * Event types that report no outcome (`email.sent`, `email.opened`,
 * `email.delivery_delayed`, …) yield none. A body that verifies but does not
 * decode as a Resend email event fails `Malformed`.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect"
 * import * as Layer from "effect/Layer"
 * import * as Redacted from "effect/Redacted"
 * import * as Mac from "effect/crypto/Mac"
 * import * as SecureRandom from "effect/crypto/SecureRandom"
 * import { Webhook } from "@thomasfosterau/effect-connect-resend"
 * import { strictEqual } from "node:assert"
 *
 * // A request with no Svix headers is refused before its body is read.
 * const result = Effect.runSync(
 *   Webhook.verify(
 *     { url: "https://example.com/hooks/resend", headers: {}, body: "{}" },
 *     { secret: Redacted.make("whsec_c2VjcmV0") },
 *   ).pipe(
 *     Effect.flip,
 *     Effect.provide(Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))),
 *   ),
 * )
 * strictEqual(result.reason, "MissingHeader")
 * ```
 *
 * @since 0.11.0
 */
export const verify = Effect.fn("Resend.Webhook.verify")(function* (
  request: WebhookRequest,
  options: VerifyOptions,
) {
  const body = yield* verifySignature(request, options);
  const event = yield* decodeEvent(body).pipe(Effect.mapError(() => refuse("Malformed")));
  return toDeliveryEvents(event);
});

/**
 * A ready webhook endpoint for the server request in context: verifies it,
 * hands its events to `record`, and answers `204`. A request that does not
 * verify gets `401` (`400` when malformed) and never reaches `record`. A
 * failure of `record` fails the handler, so the server answers 5xx and Resend
 * retries the delivery. Mount it on `POST`:
 * `HttpRouter.add("POST", "/hooks/resend", Webhook.handler(options, record))`.
 *
 * @since 0.11.0
 */
export const handler = <E, R>(
  options: VerifyOptions,
  record: (events: ReadonlyArray<DeliveryEvent>) => Effect.Effect<unknown, E, R>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  E,
  R | Mac.Mac | HttpServerRequest.HttpServerRequest
> =>
  fromServerRequest({ provider: PROVIDER, origin: "https://resend.invalid" }).pipe(
    Effect.flatMap((request) => verify(request, options)),
    Effect.matchEffect({
      onFailure: (error) =>
        Effect.succeed(
          HttpServerResponse.empty({ status: error.reason === "Malformed" ? 400 : 401 }),
        ),
      onSuccess: (events) => Effect.as(record(events), HttpServerResponse.empty({ status: 204 })),
    }),
  );
