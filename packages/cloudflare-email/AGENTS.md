# @thomasfosterau/effect-connect-cloudflare-email

The Cloudflare Email Service provider: the `EmailService` over a Worker's `send_email` binding, and the sending events from a Cloudflare Queue as the core's `DeliveryEvent`s. No HTTP and no SDK.

## Boundary

Imports the core only; never another provider. Takes the binding by its shape (`SendEmailBinding`), so it needs no `@cloudflare/workers-types`.

## Invariants

- **`index.ts` only re-exports modules as namespaces**: the layer, `noop` and the Worker resolver live in `CloudflareEmail.ts`, beside the payload mapping.
- **The documented limits are checked before the binding is called** (`limits`, `limitViolation`), and so is a `template`, which the service has no counterpart for.
- **Every documented error code has a kind** in `errorCodes`; `tests/cloudflareEmail.test.ts` pins the count. A new code from Cloudflare reads as `Transport` until it is added.
- **An error never carries the binding's own message in `message`**: it can name the recipient. The code and kind go in `message`; the rejection is the `cause`.
- **`sendBatch` sends one message at a time**, stopping at the first failure.
- **`noop` succeeds with `dropped: true` and logs the subject only.** Safe only while the mail is advisory.
- **`Events` maps only terminal events**: `deferred` and unknown types are `none`, so a new event type never fails a queue consumer.
