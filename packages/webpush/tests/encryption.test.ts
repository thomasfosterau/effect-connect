import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Aead from "effect/crypto/Aead";
import * as Kdf from "effect/crypto/Kdf";
import * as KeyAgreement from "effect/crypto/KeyAgreement";
import * as KeyFormat from "effect/crypto/KeyFormat";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";
import { assert, describe, expect, layer } from "@effect/vitest";
import { Encryption } from "../src/index.ts";

const crypto = Layer.mergeAll(
  KeyAgreement.layerWebCrypto,
  Aead.layerWebCrypto,
  Kdf.layerWebCrypto,
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

/** RFC 8291's base64url, with the spaces its layout adds removed. */
const bytes = (text: string): Uint8Array =>
  Result.getOrElse(Base64Url.decode(text.replaceAll(" ", "")), () =>
    assert.fail(`not base64url: ${text}`),
  );

// RFC 8291 Appendix A.
const plaintext = bytes("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24");
const asPublic = bytes(
  "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
);
const asPrivate = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
const uaPublic = bytes(
  "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
);
const salt = bytes("DGv6ra1nlYgDCS1FRnbzlw");
const authSecret = bytes("BTBZMqHH6r4Tts7J_aSIgg");
const header = bytes(
  "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
);
const ciphertext = bytes(
  "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
);

describe("Encryption", () => {
  layer(crypto)((it) => {
    it.effect("reproduces RFC 8291 Appendix A byte for byte", () =>
      Effect.gen(function* () {
        const privateKey = yield* KeyFormat.decodePrivate(KeyFormat.jwk, KeyAgreement.ecdhP256, {
          kty: "EC",
          crv: "P-256",
          x: Base64Url.encode(asPublic.subarray(1, 33)),
          y: Base64Url.encode(asPublic.subarray(33)),
          d: asPrivate,
        });
        const publicKey = yield* KeyAgreement.publicKey(KeyAgreement.ecdhP256, asPublic);
        const body = yield* Encryption.encryptWith(
          plaintext,
          { p256dh: uaPublic, auth: authSecret },
          { salt, keyPair: { privateKey, publicKey } },
        );
        expect(Array.from(body)).toStrictEqual([...header, ...ciphertext]);
      }),
    );

    it.effect("refuses a salt that is not 16 bytes", () =>
      Effect.gen(function* () {
        const keyAgreement = yield* KeyAgreement.KeyAgreement;
        const keyPair = yield* keyAgreement.generateKeyPair(KeyAgreement.ecdhP256);
        const error = yield* Effect.flip(
          Encryption.encryptWith(
            plaintext,
            { p256dh: uaPublic, auth: authSecret },
            { salt: salt.subarray(1), keyPair },
          ),
        );
        expect(error.message).toBe("The salt must be 16 bytes");
      }),
    );
  });
});
