/**
 * VAPID (RFC 8292): the application server's identity, a P-256 key pair
 * whose public half the browser was given as `applicationServerKey` when it
 * subscribed, and the ES256 token that proves it on each push.
 *
 * @module Vapid
 * @since 0.11.0
 */

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as KeyFormat from "effect/crypto/KeyFormat";
import * as Signature from "effect/crypto/Signature";
import type * as CryptoError from "effect/crypto/CryptoError";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Jwk from "effect/jose/Jwk";
import * as Jwt from "effect/jose/Jwt";

/**
 * How long a token stays valid: 12 hours, half of RFC 8292's 24-hour bound,
 * so a push service whose clock runs ahead still accepts it.
 *
 * @since 0.11.0
 */
export const TOKEN_LIFETIME_SECONDS = 12 * 60 * 60;

/**
 * The application server's VAPID keys and contact, as the `web-push`
 * tooling writes them: the public key as a base64url uncompressed P-256
 * point (65 bytes, the browser's `applicationServerKey`), the private key as
 * the base64url 32-byte scalar, and a `mailto:` or `https:` contact for the
 * push service's operator.
 *
 * @since 0.11.0
 */
export interface VapidKeys {
  readonly publicKey: string;
  readonly privateKey: Redacted.Redacted;
  readonly subject: string;
}

/**
 * The VAPID keys could not be used: a key of the wrong length, a private key
 * that does not match the public one, or a subject that is neither
 * `mailto:` nor `https:`. `message` never holds the private key.
 *
 * @since 0.11.0
 */
export class VapidKeyError extends Schema.TaggedError<
  VapidKeyError,
  { readonly brand: unique symbol }
>()("VapidKeyError", { message: Schema.String }) {}

/**
 * VAPID keys checked and imported, ready to sign tokens. Opaque: build one
 * with {@link importKeys}.
 *
 * @since 0.11.0
 */
export interface Signer {
  readonly publicKey: string;
  readonly subject: string;
  readonly key: Jwk.PrivateKey;
}

const PUBLIC_KEY_BYTES = 65;
const PRIVATE_KEY_BYTES = 32;

const keyError = (message: string): VapidKeyError => new VapidKeyError({ message });

const decoded = (
  text: string,
  length: number,
  what: string,
): Effect.Effect<Uint8Array, VapidKeyError> =>
  Result.match(Base64Url.decode(text), {
    onFailure: () => Effect.fail(keyError(`The VAPID ${what} is not base64url`)),
    onSuccess: (bytes) =>
      bytes.length === length
        ? Effect.succeed(bytes)
        : Effect.fail(keyError(`The VAPID ${what} must be ${String(length)} bytes`)),
  });

/** Whether `subject` is a contact RFC 8292 §2.1 allows. */
const isSubject = (subject: string): boolean =>
  URL.canParse(subject) && ["mailto:", "https:"].includes(new URL(subject).protocol);

/**
 * Check VAPID keys and import the private key for ES256 signing. Fails with
 * a {@link VapidKeyError} when a key has the wrong length, the private key
 * is not the public key's, or the subject is not a `mailto:` or `https:`
 * URL.
 *
 * @since 0.11.0
 */
export const importKeys = Effect.fn("Vapid.importKeys")(function* (keys: VapidKeys) {
  if (!isSubject(keys.subject)) {
    return yield* keyError("The VAPID subject must be a mailto: or https: URL");
  }
  const publicKey = yield* decoded(keys.publicKey, PUBLIC_KEY_BYTES, "public key");
  if (publicKey[0] !== 0x04) {
    return yield* keyError("The VAPID public key must be an uncompressed P-256 point");
  }
  yield* decoded(Redacted.value(keys.privateKey), PRIVATE_KEY_BYTES, "private key");
  const key = yield* Jwk.importPrivate(
    Redacted.make({
      kty: "EC" as const,
      crv: "P-256" as const,
      x: Base64Url.encode(publicKey.subarray(1, 33)),
      y: Base64Url.encode(publicKey.subarray(33)),
      d: Redacted.value(keys.privateKey),
    }),
    "ES256",
  ).pipe(
    Effect.mapError(() =>
      keyError("The VAPID private key could not be imported, or does not match the public key"),
    ),
  );

  const signer: Signer = { publicKey: keys.publicKey, subject: keys.subject, key };
  return signer;
});

/**
 * The `Authorization` header value for a push to `endpoint` (RFC 8292 §3):
 * `vapid t=<JWT>, k=<public key>`, where the token is signed ES256 for the
 * endpoint's origin (`aud`), expires {@link TOKEN_LIFETIME_SECONDS} from
 * now (`exp`) and names the contact (`sub`).
 *
 * @since 0.11.0
 */
export const authorization = Effect.fn("Vapid.authorization")(function* (
  signer: Signer,
  endpoint: string,
): Effect.fn.Return<string, Jwt.JwtError, Signature.Signature> {
  const now = yield* Clock.currentTimeMillis;
  const token = yield* Jwt.sign(
    Jwt.RegisteredClaims,
    {
      aud: new URL(endpoint).origin,
      exp: Math.floor(now / 1000) + TOKEN_LIFETIME_SECONDS,
      sub: signer.subject,
    },
    signer.key,
    { typ: "JWT" },
  );

  return `vapid t=${Redacted.value(token)}, k=${signer.publicKey}`;
});

/**
 * A fresh VAPID key pair, in the form {@link VapidKeys} takes. Generate it
 * once, keep the private key secret, and give the public key to the browser
 * as `applicationServerKey`: changing it invalidates every subscription.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 * import * as SecureRandom from "effect/crypto/SecureRandom";
 * import * as Signature from "effect/crypto/Signature";
 * import { Vapid } from "@thomasfosterau/effect-connect-webpush";
 *
 * const keys = await Effect.runPromise(
 *   Vapid.generateKeys().pipe(
 *     Effect.provide(Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))),
 *   ),
 * );
 * assert.strictEqual(keys.publicKey.length, 87);
 * ```
 *
 * @since 0.11.0
 */
export const generateKeys = Effect.fn("Vapid.generateKeys")(function* (): Effect.fn.Return<
  { readonly publicKey: string; readonly privateKey: Redacted.Redacted },
  CryptoError.CryptoError | VapidKeyError,
  Signature.Signature
> {
  const signature = yield* Signature.Signature;
  const pair = yield* signature.generateKeyPair(Signature.ecdsaP256);
  const jwk = yield* KeyFormat.encode(KeyFormat.jwk, pair.privateKey);
  const parts = Option.all({
    x: Option.fromNullishOr(jwk.x),
    y: Option.fromNullishOr(jwk.y),
    d: Option.fromNullishOr(jwk.d),
  });
  const {
    x: firstText,
    y: secondText,
    d: digits,
  } = yield* Effect.fromOption(parts).pipe(
    Effect.mapError(() => keyError("The generated key could not be exported")),
  );
  const point = yield* Effect.all(
    [decoded(firstText, 32, "public key's x"), decoded(secondText, 32, "public key's y")],
    { concurrency: 1 },
  );

  return {
    publicKey: Base64Url.encode(Uint8Array.from([0x04, ...point[0], ...point[1]])),
    privateKey: Redacted.make(digits),
  };
});
