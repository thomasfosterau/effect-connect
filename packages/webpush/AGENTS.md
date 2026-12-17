# @thomasfosterau/effect-connect-webpush

The Web Push provider: `POST` to each subscription's endpoint, with the payload encrypted per RFC 8291 (`aes128gcm`) and a VAPID token per RFC 8292, on `effect/crypto`, `effect/jose` and `effect/http`, no SDK.

## Boundary

Imports the core only; never another provider.

## Invariants

- **`index.ts` only re-exports modules as namespaces**: `Encryption` (RFC 8291), `Vapid` (RFC 8292) and `WebPush` (the layers, `noop` and the Worker resolver).
- **`Encryption.encryptWith` reproduces RFC 8291 Appendix A byte for byte**; `tests/encryption.test.ts` pins it. One record, `rs` 4096, so a payload holds at most `MAX_PLAINTEXT` (3993) bytes; a longer one fails before any request.
- **The endpoint is a capability**: it never appears in an error message (`describeHttpErrorWithoutUrl`, and `rejectionMessage` with the URL and its path redacted), and the VAPID private key never appears anywhere, including a `VapidKeyError`.
- **VAPID keys are checked at layer construction**; keys that cannot sign are a defect (the layer dies), since every send would fail.
- **Redirects are refused** through the core's `refuseRedirects`; a 2xx body is cancelled unread (`Http.discardBody`), since under workerd an unread body holds the request open. `tests/workerd` runs a send under the real runtime.
- **404 and 410 set `gone`**: the caller deletes the subscription. A 429 carries `rateLimited` and `retryAfter`. No retry: the caller decides.
- **`sendBatch` sends each message** (each has its own endpoint), at most 10 at once, failing on the first failure.
- **`noop` succeeds with `dropped: true`** and logs one fixed line, never the endpoint or the payload.
