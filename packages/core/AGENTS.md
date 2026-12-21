# @thomasfosterau/effect-connect

The provider-agnostic core: one message model and one service per channel (`Email`, `Sms`, `WhatsApp`, `Push` and their `*Service` modules), their errors (`Errors.ts`), email templates and their renderers (`EmailTemplate`, `EmailHtml`, `EmailText`), the transport rules every provider applies (`Http.ts`) and the Worker-edge helpers (`Transport.ts`). Peers: `effect`, `@thomasfosterau/effect-domain` (optional) for `./Message` and `./Dispatch`, and `@thomasfosterau/effect-xml` (optional) for `./WebDav` and `./WebDavClient`.

## Boundary

Imports nothing from this workspace and names no provider or vendor; providers depend on the core, never the reverse. Vendor-neutral HTTP code belongs here (`Http.ts`), so a new transport rule goes here, not into one provider.

## Invariants

- **effect-domain stays optional**: only `Message.ts` and `Dispatch.ts` import it, and neither is re-exported from `index.ts`, so the root entry and every other subpath load without it.
- **effect-xml stays optional**: only `WebDav.ts` imports it (`WebDavClient.ts` through it), and neither is re-exported from `index.ts`. DAV parsing is total: a server's body becomes a typed value or a `DavProtocolError` that never quotes it, and a client follows an href only on the origin it asked (`resolveHref`). The WebDAV client sends its non-standard methods through `internal/davMethod.ts`, the one cast `HttpMethod` needs, and goes through `refuseRedirects` like a provider.
- **`DavStore` needs only `effect`** and knows nothing of HTTP or XML: a dead property's value is kept as the serialised text the server hands it. Locks and the change log are optional capabilities (`Option`), so a backend without them still serves class 1 WebDAV.
- **`Dispatch` records before it sends** and skips a message a provider has accepted or rejected for good; an email carries its message id as `idempotencyKey` (hashed by `fitIdempotencyKey` past 256 characters). Email through a provider that honours keys is sent once; SMS and WhatsApp are at least once. A `dropped` result (a `noop` transport) is never recorded as accepted.
- **Header-bound text can't break a line**: `subject`, custom header values and attachment metadata are `HeaderText`; custom header names exclude the ones a provider sets.
- **A provider's base URL is checked at construction** (`checkedBaseUrl`: https, or http on loopback) and never read from the environment.
- **No chat channel**: chat is Effect's own `effect/chat` (with `@effect/chat-slack`, `@effect/chat-discord`), which applications use directly. Don't add a core chat model or service back.
- **One service per channel**, each `send` + `sendBatch` + `layerRecording` and a `Recording` test accessor, so a consumer's requirements name exactly its channels. A new channel copies `Sms.ts` / `SmsService.ts`: a model module, a service module, `<Channel>SendError` / `<Channel>ValidationError` in `Errors.ts` (from the shared `sendErrorFields` / `issuesFields`, so every channel serialises alike), a `decode<Channel>Message` on `internal/issues.ts`, and the shared recording helpers on `internal/recording.ts`.
- **Every provider request goes through `refuseRedirects`** (`redirect: "manual"`, never `"error"`, which Workers rejects); a non-2xx message comes from `rejectionMessage`, a transport failure's from `describeHttpError`. A provider whose URL is the credential (an incoming webhook) uses `executeWithSecretUrl`, which never names the URL.
- **A send error's `status` is `Option<number>`**: `none` for transport failures.
- **Providers build `configFromEnv` / `resolveTransport(env)` / `noop` from `Transport.ts`**: a blank binding is absent; every `noop` logs a line naming no recipient and no body, and answers `dropped: true`.
- **`internal/` is not public**: not re-exported, excluded from docgen.
- **`EmailMessage` is a rendered message, or a reference to a provider-rendered `template`** (never both: the schema rejects a `template` with `text` or `html`). An effect-auth `EmailSender` adapter is `render`, then `EmailService.send`; no dependency either way. A provider without template support fails such a send before any request.
- **Templates sit above `send`**: `EmailTemplate` renders to `EmailContent`, then an `EmailMessage`; nothing in a provider knows about `EmailTemplate`; providers see only the message's `template` reference. `EmailHtml` escapes every interpolation that is not `Html`, and `unsafeRaw` stays the only way around it. Renderer adapters are packages of their own, built on `fromRenderer`.
