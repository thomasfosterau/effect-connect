/**
 * RFC 8058 one-click unsubscribe: the `List-Unsubscribe` headers for one
 * recipient and stream, and the endpoint that suppresses them when a mailbox
 * provider posts to it. The token in the URL is sealed (AES-256-GCM), so it
 * neither shows the address nor can be forged.
 *
 * @module Unsubscribe
 * @since 0.11.0
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Aead from "effect/crypto/Aead";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { EmailAddress } from "./Email.ts";
import { SuppressionList } from "./Suppression.ts";

/**
 * The unsubscribe key or endpoint is unusable: the secret is not 32 bytes of
 * base64, or the endpoint is not an `https:` URL. Raised when the layer is
 * built, as a defect.
 *
 * @since 0.11.0
 */
export class InvalidUnsubscribeConfig extends Schema.TaggedError<
  InvalidUnsubscribeConfig,
  { readonly brand: unique symbol }
>()("InvalidUnsubscribeConfig", { message: Schema.String }) {}

/**
 * Who a token unsubscribes, and from what.
 *
 * @since 0.11.0
 */
export interface Subscription {
  readonly recipient: EmailAddress;
  readonly stream: string;
}

/**
 * How {@link UnsubscribeKey.layer} is configured. `secret` is 32 random bytes
 * in base64 (`openssl rand -base64 32`, or a generated secret in your
 * infrastructure code); `endpoint` is the public `https:` URL the
 * {@link handler} answers on, to which each token is added as `?token=`.
 *
 * @since 0.11.0
 */
export interface KeyOptions {
  readonly secret: Redacted.Redacted;
  readonly endpoint: string;
}

const AAD = new TextEncoder().encode("effect-connect unsubscribe v1");
const NONCE_LENGTH = 12;
const Payload = Schema.fromJsonString(Schema.Tuple([Schema.String, EmailAddress]));
const encodePayload = Schema.encodeSync(Payload);
const decodePayload = Schema.decodeUnknownOption(Payload);

const invalid = (message: string) => Effect.die(new InvalidUnsubscribeConfig({ message }));

const checkedEndpoint = (endpoint: string) =>
  Result.match(
    Result.try(() => new URL(endpoint)),
    {
      onFailure: () => invalid("The unsubscribe endpoint is not a URL"),
      onSuccess: (url) =>
        url.protocol === "https:"
          ? Effect.succeed(url)
          : invalid("RFC 8058 needs an https: unsubscribe endpoint"),
    },
  );

/**
 * Seals and opens unsubscribe tokens, and knows the endpoint they go to.
 * `open` answers `none` for a token this key did not seal.
 *
 * @since 0.11.0
 */
export class UnsubscribeKey extends Context.Service<
  UnsubscribeKey,
  {
    readonly url: (subscription: Subscription) => Effect.Effect<string>;
    readonly open: (token: string) => Effect.Effect<Option.Option<Subscription>>;
  }
>()("@thomasfosterau/effect-connect/UnsubscribeKey") {
  /**
   * The key from `options`. Dies with {@link InvalidUnsubscribeConfig} on a
   * bad secret or endpoint.
   *
   * @since 0.11.0
   */
  static readonly layer = (
    options: KeyOptions,
  ): Layer.Layer<UnsubscribeKey, never, Aead.Aead | SecureRandom.SecureRandom> =>
    Layer.effect(
      UnsubscribeKey,
      Effect.gen(function* () {
        const endpoint = yield* checkedEndpoint(options.endpoint);
        const bytes = yield* Result.match(Base64.decode(Redacted.value(options.secret)), {
          onFailure: () => invalid("The unsubscribe secret is not base64"),
          onSuccess: Effect.succeed,
        });
        const key = yield* Aead.key(Aead.aes256Gcm, bytes).pipe(
          Effect.catch(() => invalid("The unsubscribe secret must be 32 bytes")),
        );
        const aead = yield* Aead.Aead;
        const random = yield* SecureRandom.SecureRandom;

        return UnsubscribeKey.of({
          url: Effect.fn("UnsubscribeKey.url")(function* ({ recipient, stream }: Subscription) {
            const nonce = yield* random.randomBytes(NONCE_LENGTH);
            const plaintext = new TextEncoder().encode(encodePayload([stream, recipient]));
            const sealed = yield* aead.encrypt(key, plaintext, { nonce, aad: AAD });

            const token = new Uint8Array(NONCE_LENGTH + sealed.length);
            token.set(nonce);
            token.set(sealed, NONCE_LENGTH);
            const url = new URL(endpoint);
            url.searchParams.set("token", Base64Url.encode(token));
            return url.toString();
          }, Effect.orDie),
          open: (token) =>
            Result.match(Base64Url.decode(token), {
              onFailure: () => Effect.succeedNone,
              onSuccess: (sealed) =>
                aead
                  .decrypt(key, sealed.subarray(NONCE_LENGTH), {
                    nonce: sealed.subarray(0, NONCE_LENGTH),
                    aad: AAD,
                  })
                  .pipe(
                    Effect.map((plaintext) =>
                      Option.map(
                        decodePayload(new TextDecoder().decode(plaintext)),
                        ([stream, recipient]): Subscription => ({ recipient, stream }),
                      ),
                    ),
                    Effect.orElseSucceed(Option.none<Subscription>),
                  ),
            }),
        });
      }),
    );
}

/**
 * The two headers RFC 8058 asks of a one-click unsubscribe.
 *
 * @since 0.11.0
 */
export interface Headers {
  readonly "List-Unsubscribe": string;
  readonly "List-Unsubscribe-Post": "List-Unsubscribe=One-Click";
}

/**
 * The RFC 8058 headers for one recipient on one stream: exactly one `https:`
 * URI in `List-Unsubscribe`, and the fixed `List-Unsubscribe-Post`. Merge
 * them into the message's `headers`; send a message with these headers to
 * that recipient alone. Both headers must be covered by the message's DKIM
 * signature, which Resend and Cloudflare Email Service add for a verified
 * domain.
 *
 * @example
 * ```ts
 * import * as Email from "@thomasfosterau/effect-connect/Email"
 * import * as Unsubscribe from "@thomasfosterau/effect-connect/Unsubscribe"
 * import * as Effect from "effect/Effect"
 * import * as Layer from "effect/Layer"
 * import * as Redacted from "effect/Redacted"
 * import * as Aead from "effect/crypto/Aead"
 * import * as SecureRandom from "effect/crypto/SecureRandom"
 * import { ok, strictEqual } from "node:assert"
 *
 * const key = Unsubscribe.UnsubscribeKey.layer({
 *   secret: Redacted.make("MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="),
 *   endpoint: "https://example.com/unsubscribe",
 * }).pipe(Layer.provide(Layer.provideMerge(Aead.layerWebCrypto, SecureRandom.layerWebCrypto)))
 *
 * const headers = await Effect.runPromise(
 *   Unsubscribe.headers({ recipient: Email.EmailAddress.make("ada@example.com"), stream: "marketing" }).pipe(Effect.provide(key)),
 * )
 * ok(headers["List-Unsubscribe"].startsWith("<https://example.com/unsubscribe?token="))
 * strictEqual(headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click")
 * ```
 *
 * @since 0.11.0
 */
export const headers = (
  subscription: Subscription,
): Effect.Effect<Headers, never, UnsubscribeKey> =>
  Effect.flatMap(UnsubscribeKey, (key) => key.url(subscription)).pipe(
    Effect.map((url): Headers => ({
      "List-Unsubscribe": `<${url}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    })),
  );

const respondTo = Effect.fn("Unsubscribe.handler")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  if (request.method !== "POST") {
    return HttpServerResponse.empty({ status: 405, headers: { allow: "POST" } });
  }
  const token = Option.fromNullishOr(
    new URL(request.url, "http://localhost").searchParams.get("token"),
  );
  const key = yield* UnsubscribeKey;
  const subscription = yield* Option.match(token, {
    onNone: () => Effect.succeedNone,
    onSome: key.open,
  });
  if (Option.isNone(subscription)) {
    return HttpServerResponse.empty({ status: 400 });
  }
  const list = yield* SuppressionList;
  yield* list.suppress(subscription.value.recipient, subscription.value.stream, "Unsubscribed");

  return HttpServerResponse.empty({ status: 200 });
});

/**
 * The one-click endpoint for the server request in context. A `POST` with a
 * token this key sealed suppresses its recipient on its stream
 * (`Unsubscribed`) and answers `200`; a bad or missing token answers `400`;
 * any other method answers `405`, so a link scanner's `GET` unsubscribes no
 * one. It never redirects, and needs no cookie or session. Mount it on the
 * endpoint's path for every method: `HttpRouter.add("*", "/unsubscribe", Unsubscribe.handler)`.
 *
 * @since 0.11.0
 */
export const handler: Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  UnsubscribeKey | SuppressionList | HttpServerRequest.HttpServerRequest
> = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => respondTo(request));
