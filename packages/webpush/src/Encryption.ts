/**
 * Web Push message encryption (RFC 8291): the `aes128gcm` content coding of
 * RFC 8188 with a key agreed by ECDH on P-256 between a one-off sender key
 * pair and the subscription's key, mixed with its authentication secret.
 * One record per message, so a payload holds at most {@link MAX_PLAINTEXT}
 * bytes.
 *
 * @module Encryption
 * @since 0.11.0
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Aead from "effect/crypto/Aead";
import type * as CryptoError from "effect/crypto/CryptoError";
import * as Kdf from "effect/crypto/Kdf";
import * as KeyAgreement from "effect/crypto/KeyAgreement";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";

/**
 * The most plaintext one message carries: a push service accepts 4096 bytes
 * of body, less the 86-byte header, the padding delimiter and the 16-byte
 * tag (RFC 8291 §4).
 *
 * @since 0.11.0
 */
export const MAX_PLAINTEXT = 3993;

/** The record size the header declares: the push service's 4096-byte bound. */
const RECORD_SIZE = 4096;

const SALT_BYTES = 16;
const AUTH_SECRET_BYTES = 16;
const PUBLIC_KEY_BYTES = 65;
/** The padding delimiter of the last (and only) record (RFC 8188 §2). */
const LAST_RECORD = 0x02;

const ascii = (text: string): Uint8Array => new TextEncoder().encode(text);

const KEY_INFO = ascii("WebPush: info\0");
const CEK_INFO = ascii("Content-Encoding: aes128gcm\0");
const NONCE_INFO = ascii("Content-Encoding: nonce\0");

/** Bytes laid end to end. */
const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(Array.reduce(parts, 0, (total, part) => total + part.length));
  Array.reduce(parts, 0, (offset, part) => {
    out.set(part, offset);
    return offset + part.length;
  });
  return out;
};

/** A 32-bit unsigned integer, big-endian. */
const uint32 = (value: number): Uint8Array => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};

/**
 * The subscription's keys, decoded: the user agent's P-256 public key (a
 * 65-byte uncompressed point) and its 16-byte authentication secret.
 *
 * @since 0.11.0
 */
export interface ReceiverKeys {
  readonly p256dh: Uint8Array;
  readonly auth: Uint8Array;
}

/**
 * The per-message inputs the sender draws at random: a 16-byte salt and a
 * P-256 key pair used for this message only. Fix them only to reproduce a
 * test vector; reusing either across messages breaks the encryption.
 *
 * @since 0.11.0
 */
export interface SenderInputs {
  readonly salt: Uint8Array;
  readonly keyPair: KeyAgreement.KeyPair<KeyAgreement.Ecdh<"P-256">>;
}

/**
 * The inputs cannot be encrypted: malformed subscription keys, a payload
 * over {@link MAX_PLAINTEXT}, or a salt that is not 16 bytes. `message`
 * names which, and never holds a key or the payload.
 *
 * @since 0.11.0
 */
export class EncryptionInputError extends Schema.TaggedError<
  EncryptionInputError,
  { readonly brand: unique symbol }
>()("EncryptionInputError", { message: Schema.String }) {}

/** Whether the receiver keys have the lengths RFC 8291 requires. */
const wellFormed = (keys: ReceiverKeys): boolean =>
  keys.p256dh.length === PUBLIC_KEY_BYTES &&
  keys.p256dh[0] === 0x04 &&
  keys.auth.length === AUTH_SECRET_BYTES;

/**
 * Encrypt `plaintext` for a subscription with the given salt and sender key
 * pair, answering the whole request body: the 86-byte header (salt, record
 * size, the sender's public key) followed by the one encrypted record.
 *
 * Fails with a `CryptoError` when a key is malformed or not on the curve, or
 * when the plaintext exceeds {@link MAX_PLAINTEXT}.
 *
 * @since 0.11.0
 */
export const encryptWith = Effect.fn("WebPush.encryptWith")(function* (
  plaintext: Uint8Array,
  receiver: ReceiverKeys,
  sender: SenderInputs,
): Effect.fn.Return<
  Uint8Array,
  CryptoError.CryptoError | EncryptionInputError,
  KeyAgreement.KeyAgreement | Kdf.Kdf | Aead.Aead
> {
  if (!wellFormed(receiver)) {
    return yield* new EncryptionInputError({
      message:
        "The subscription's keys are malformed: p256dh must be a 65-byte point and auth 16 bytes",
    });
  }
  if (plaintext.length > MAX_PLAINTEXT) {
    return yield* new EncryptionInputError({
      message: `The payload is ${String(plaintext.length)} bytes; Web Push carries at most ${String(MAX_PLAINTEXT)}`,
    });
  }
  if (sender.salt.length !== SALT_BYTES) {
    return yield* new EncryptionInputError({ message: "The salt must be 16 bytes" });
  }
  const keyAgreement = yield* KeyAgreement.KeyAgreement;
  const kdf = yield* Kdf.Kdf;
  const aead = yield* Aead.Aead;

  const receiverPublic = yield* KeyAgreement.publicKey(KeyAgreement.ecdhP256, receiver.p256dh);
  const senderPublic = yield* KeyAgreement.toBytes(sender.keyPair.publicKey);
  const ecdhSecret = yield* keyAgreement.deriveSharedSecret(
    sender.keyPair.privateKey,
    receiverPublic,
  );
  const ikm = yield* kdf.derive(Kdf.hkdfSha256, ecdhSecret, {
    salt: receiver.auth,
    info: concat([KEY_INFO, receiver.p256dh, senderPublic]),
    length: 32,
  });
  const cek = yield* kdf.derive(Kdf.hkdfSha256, ikm, {
    salt: sender.salt,
    info: CEK_INFO,
    length: 16,
  });
  const nonce = yield* kdf.derive(Kdf.hkdfSha256, ikm, {
    salt: sender.salt,
    info: NONCE_INFO,
    length: 12,
  });
  const key = yield* Aead.key(Aead.aes128Gcm, cek);
  const record = yield* aead.encrypt(key, concat([plaintext, Uint8Array.of(LAST_RECORD)]), {
    nonce,
  });

  return concat([
    sender.salt,
    uint32(RECORD_SIZE),
    Uint8Array.of(senderPublic.length),
    senderPublic,
    record,
  ]);
});

/**
 * Encrypt `plaintext` for a subscription with a fresh salt and sender key
 * pair, as every message must be: {@link encryptWith} with random inputs.
 *
 * @since 0.11.0
 */
export const encrypt = Effect.fn("WebPush.encrypt")(function* (
  plaintext: Uint8Array,
  receiver: ReceiverKeys,
): Effect.fn.Return<
  Uint8Array,
  CryptoError.CryptoError | EncryptionInputError,
  KeyAgreement.KeyAgreement | Kdf.Kdf | Aead.Aead | SecureRandom.SecureRandom
> {
  const random = yield* SecureRandom.SecureRandom;
  const keyAgreement = yield* KeyAgreement.KeyAgreement;
  const salt = yield* random.randomBytes(SALT_BYTES);
  const keyPair = yield* keyAgreement.generateKeyPair(KeyAgreement.ecdhP256);
  return yield* encryptWith(plaintext, receiver, { salt, keyPair });
});
