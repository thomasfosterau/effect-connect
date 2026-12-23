# `@thomasfosterau/effect-connect`

Detail for the [package README](../packages/core/README.md): one message model and one service per channel (`EmailService`, `SmsService`, `WhatsAppService`, `PushService`), and their errors. [Resend](./resend.md), [Cloudflare Email](./cloudflare-email.md) and [Microsoft Graph](./microsoft-graph.md) implement email, [Twilio](./twilio.md) SMS and [Web Push](./webpush.md) push; no provider in this repository implements WhatsApp yet, so provide your own layer for it. Chat is not a channel here: use Effect's own `effect/chat` ([below](#chat)).

## Imports

Each module is a namespace on the package root, as in Effect itself, and also a subpath of its own:

```ts
import { Email, EmailService, Errors } from "@thomasfosterau/effect-connect";
// or, one module at a time:
import { send } from "@thomasfosterau/effect-connect/EmailService";
```

The modules are `Email`, `EmailService`, `EmailTemplate`, `EmailHtml`, `EmailText`, `Sms`, `SmsService`, `WhatsApp`, `WhatsAppService`, `Push`, `PushService`, `Errors`, `Http` and `Transport`. A service module holds its `Context.Service` under the same name, so the tag is `EmailService.EmailService` from the root, or `EmailService` from the `./EmailService` subpath.

Earlier versions of the root re-exported every module's members flat (`import { send, EmailService } from "@thomasfosterau/effect-connect"`). Prefix each name with its module (`EmailService.send`, `EmailService.EmailService`, `Errors.EmailSendError`), or import it from the module's subpath unchanged.

## Usage

Each channel is its own service, so an application that sends only email never provides an SMS layer, and a missing provider is a type error rather than a failure at the first send. Providers talk HTTP through Effect's `HttpClient`, so a test stubs that seam.

```ts
import * as Effect from "effect/Effect";
import { Email, EmailService } from "@thomasfosterau/effect-connect";

const welcome = (to: string) =>
  new Email.EmailMessage({
    from: { email: Email.EmailAddress.make("noreply@example.com"), name: "Example" },
    to: [{ email: Email.EmailAddress.make(to) }],
    subject: "Welcome",
    text: "Welcome aboard.",
    html: "<p>Welcome aboard.</p>",
  });

export const sendWelcome = (to: string) =>
  Effect.gen(function* () {
    const email = yield* EmailService.EmailService;
    const result = yield* email.send(welcome(to));
    yield* Effect.log("sent", { id: result.id });
  });
```

Provide a provider at the edge:

```ts
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { FetchHttpClient } from "effect/http";
import { Resend } from "@thomasfosterau/effect-connect-resend";

const EmailLive = Resend.layer({
  apiKey: Redacted.make(process.env.RESEND_API_KEY!),
}).pipe(Layer.provide(FetchHttpClient.layer));
```

SMS has the same shape:

```ts
import * as Effect from "effect/Effect";
import { Sms, SmsService } from "@thomasfosterau/effect-connect";

export const sendCode = (to: string, code: string) =>
  SmsService.sendSms(
    new Sms.SmsMessage({ to: Sms.PhoneNumber.make(to), body: `Your code is ${code}` }),
  ); // Effect<SmsSendResult, SmsSendError, SmsService>
```

So does WhatsApp, whose message is a tagged union: free-form text (valid only inside WhatsApp's 24-hour customer-service window) or a pre-approved template:

```ts
import { Sms, WhatsApp, WhatsAppService } from "@thomasfosterau/effect-connect";

export const sendCode = (to: string, code: string) =>
  WhatsAppService.sendWhatsApp(
    new WhatsApp.WhatsAppTemplateMessage({
      to: Sms.PhoneNumber.make(to),
      template: { id: "HX…", variables: { "1": code } },
    }),
  ); // Effect<WhatsAppSendResult, WhatsAppSendError, WhatsAppService>
```

## Multiple channels

A program that uses two channels names both in its requirements:

```ts
import * as Effect from "effect/Effect";
import { Sms, SmsService, WhatsApp, WhatsAppService } from "@thomasfosterau/effect-connect";

const notify = (to: Sms.PhoneNumber) =>
  Effect.all([
    SmsService.sendSms(new Sms.SmsMessage({ to, body: "Your order has shipped" })),
    // A WhatsApp message is free-form text (`WhatsAppTextMessage`, only inside
    // the 24-hour customer-service window) or a pre-approved template.
    WhatsAppService.sendWhatsApp(
      new WhatsApp.WhatsAppTemplateMessage({
        to,
        template: { id: "shipped", variables: { "1": "#1042" } },
      }),
    ),
  ]);

Effect.runPromise(
  notify(Sms.PhoneNumber.make("+61412345678")).pipe(
    Effect.provide(SmsService.SmsService.layerRecording()),
    Effect.provide(WhatsAppService.WhatsAppService.layerRecording()),
  ),
);
```

## Email templates

`EmailTemplate` turns Schema-typed data into a subject, an accessible HTML document and a matching plain-text body, in a negotiated locale. `EmailMessage` stays a rendered message: `toMessage` renders, then you `send`.

```ts
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  Email,
  EmailHtml,
  EmailService,
  EmailTemplate,
  EmailText,
} from "@thomasfosterau/effect-connect";

const { html } = EmailHtml;

const Welcome = EmailTemplate.make({
  data: Schema.Struct({ name: Schema.String, url: Schema.String }),
  // Strings per locale: the keys are the locales the template supports.
  messages: {
    en: {
      subject: "Welcome",
      hello: (name: string) => `Hello, ${name}!`,
      start: "Set up your account",
    },
    fr: {
      subject: "Bienvenue",
      hello: (name: string) => `Bonjour, ${name} !`,
      start: "Configurer votre compte",
    },
  },
  subject: (_, { t }) => t.subject,
  preheader: (_, { t }) => t.start,
  html: ({ name, url }, { t }) => html`
    ${EmailHtml.heading(1, t.hello(name))}
    <p>${EmailHtml.button({ href: url, label: t.start })}</p>
  `,
  // Optional: written alongside instead of derived from the HTML.
  text: ({ name, url }, { t }) => EmailText.text`
    ${t.hello(name)}

    ${t.start}: ${url}
  `,
});

export const sendWelcome = (to: string, locale: string) =>
  EmailTemplate.toMessage(
    Welcome,
    { name: "Ada", url: "https://example.com/start" },
    {
      from: { email: Email.EmailAddress.make("noreply@example.com") },
      to: [{ email: Email.EmailAddress.make(to) }],
      locale, // or a preference list, e.g. from Accept-Language
    },
  ).pipe(Effect.flatMap(EmailService.send));
```

- **Escaping.** `html` escapes every interpolation that is not already `Html`; `unsafeRaw` is the only way around it. Quote attributes, and pass URLs through `url` / `imageUrl` (or the helpers), which replace `javascript:` and other unsafe schemes with `about:invalid#unsafe-url`.
- **Accessible defaults.** The document shell sets `lang` and `dir` from the negotiated locale (right-to-left for Arabic, Hebrew, Persian, Urdu and the other RTL scripts), a `<title>` equal to the subject, `color-scheme`, a preheader hidden from view and from screen readers, and a `role="article"` wrapper labelled with the subject. `layout` tables are `role="presentation"`, `button` is a link, `image` requires `alt` (`""` for decorative), and `heading` is a real heading.
- **Plain text.** By default it is derived from the body with `EmailText.fromHtml`: paragraphs and headings separated by blank lines, list markers, links as `label (url)`, images as their `alt`, hidden content dropped. Pass `text` to write it alongside instead.
- **Localisation.** `messages` takes any per-locale strings, such as an effect-l10n catalog's compiled messages (bound per locale by [`effect-connect-l10n`](./l10n.md)); locale negotiation is BCP 47 lookup (`fr-CA` → `fr` → `defaultLocale`). A template without `messages` renders in whichever locale is asked for, which `Intl` formatters can use through `locale.tag`. `localised({ en, fr }, { defaultLocale })` puts one template per locale behind one template.
- **Provider-side templates.** `EmailTemplate.provider({ data, id, subject, variables })` references a template stored at the provider instead (one `id`, or one per locale). `toMessage` takes either kind, so moving a message between local and provider rendering changes the template, not the call site. The message carries `template: { id, variables }` and no `text` or `html`; a provider that cannot send provider templates fails the send.
- **Other renderers.** `fromRenderer` builds the same `EmailTemplate` from any `(data, locale) => Effect<EmailContent>`, which is how adapter packages plug in: [React Email](./react-email.md) and [MJML](./mjml.md).
- **Errors.** Data that does not decode against the template's schema, or a default locale the template does not have, fails `EmailTemplateError` with one line per issue.

## Message models

Each message is a `Schema.Class` (`Email.EmailMessage`, `Sms.SmsMessage`, `Push.PushMessage`) or a `Schema.TaggedClass` (`WhatsApp.WhatsAppTextMessage`, `WhatsApp.WhatsAppTemplateMessage`), and addresses are branded strings (`Email.EmailAddress`, `Sms.PhoneNumber`, `Sms.SmsSender`). A message is checked once, where it is made:

- **In code**, build it with its constructor, `new Email.EmailMessage({ ... })`, and each address with `Email.EmailAddress.make("ada@example.com")`. Both throw on an invalid value; `Email.EmailMessage.makeEffect` fails instead.
- **From untrusted input**, decode it with `Email.decodeEmailMessage` (and its SMS, WhatsApp and push counterparts), which fails a validation error listing every issue.

An attachment's `content` is a `Uint8Array`; on the wire it stays base64 text, and the JSON of every message (what `Schema.toCodecJson` encodes, and what a queue or an outbox stores) is unchanged.

## API

Each name is listed with its module (`Email.EmailMessage` is `EmailMessage` in the `Email` module).

### Email

| Export | What it is |
| --- | --- |
| `Email.EmailAddress`, `Email.DisplayName`, `Email.Recipient`, `Email.Attachment`, `Email.EmailProviderTemplate`, `Email.EmailMessage`, `Email.EmailSendResult` | The message model, as `effect/Schema` schemas with matching types. |
| `EmailService.EmailService` | The `Context.Service`: `send(message)` and `sendBatch(messages)`, failing `EmailSendError`. `EmailService.EmailService.layerRecording()` provides the test double and its recording accessor. |
| `EmailService.Recording` | The test accessor provided by `layerRecording()`; its `sent` effect reads a read-only snapshot of the recorded messages. |
| `EmailService.send`, `EmailService.sendBatch` | Accessors over the service in context. |
| `Email.decodeEmailMessage` | Decode untrusted input into a message, failing `EmailValidationError`. |
| `Email.recipientAddresses` | Every address a message is delivered to (`to`, `cc`, `bcc`). |
| `Email.formatAddress` | A recipient as one `Name <address>`, quoting a name that isn't a plain phrase; what every provider writes. |
| `Errors.EmailSendError`, `Errors.EmailValidationError` | The contract's errors (`Schema.TaggedError`). |
| `EmailTemplate` | Typed, localised templates: `make`, `localised`, `provider`, `fromRenderer`, `render`, `toMessage`, `lookup`, `locale`. Fails `Errors.EmailTemplateError`. |
| `EmailHtml` | The escaping `html` tag, `unsafeRaw`, `url` / `imageUrl`, the `document` shell, `preheader`, `layout`, `button`, `link`, `image`, `heading`. |
| `EmailText` | The `text` tag for hand-written bodies, and `fromHtml` to derive one. |

### SMS

| Export | What it is |
| --- | --- |
| `Sms.PhoneNumber`, `Sms.SmsSender`, `Sms.SmsMessage`, `Sms.SmsSendResult` | The SMS model, as `effect/Schema` schemas with matching types. `PhoneNumber` is E.164 (`+61412345678`); `SmsSender` also admits a short code or an alphanumeric sender ID (up to 11 characters). `SmsMessage` is `{ to, from?, body }`: one recipient, a non-empty body, and a `from` that overrides the provider's configured default. |
| `SmsService.SmsService` | The `Context.Service`: `send(message)` and `sendBatch(messages)`, failing `SmsSendError`. `SmsService.SmsService.layerRecording()` provides the test double and its recording accessor. |
| `SmsService.Recording` | The test accessor provided by `layerRecording()`; its `sent` effect reads a read-only snapshot of the recorded messages. |
| `SmsService.sendSms`, `SmsService.sendSmsBatch` | Accessors over the service in context. |
| `Sms.decodeSmsMessage` | Decode untrusted input into an SMS, failing `SmsValidationError`. |
| `Errors.SmsSendError`, `Errors.SmsValidationError` | The contract's errors (`Schema.TaggedError`), the same shape as the email ones. |

### WhatsApp

| Export | What it is |
| --- | --- |
| `WhatsApp.WhatsAppMessage`, `WhatsApp.WhatsAppTextMessage`, `WhatsApp.WhatsAppTemplateMessage`, `WhatsApp.WhatsAppTemplate`, `WhatsApp.WhatsAppSendResult` | The WhatsApp model, as `effect/Schema` schemas with matching types. `WhatsAppMessage` is a union on `_tag`: `"Text"` is `{ to, from?, body }`, valid only inside WhatsApp's 24-hour customer-service window; `"Template"` is `{ to, from?, template: { id, variables? } }`, a pre-approved template (its provider identifier and placeholder values), the only kind allowed outside it. Numbers are `PhoneNumber` (E.164); a provider adds its own channel prefix. |
| `WhatsAppService.WhatsAppService` | The `Context.Service`: `send(message)` and `sendBatch(messages)`, failing `WhatsAppSendError`. `WhatsAppService.WhatsAppService.layerRecording()` provides the test double and its recording accessor. |
| `WhatsAppService.Recording` | The test accessor provided by `layerRecording()`; its `sent` effect reads a read-only snapshot of the recorded messages. |
| `WhatsAppService.sendWhatsApp`, `WhatsAppService.sendWhatsAppBatch` | Accessors over the service in context. |
| `WhatsApp.decodeWhatsAppMessage` | Decode untrusted input into a WhatsApp message, failing `WhatsAppValidationError`. |
| `Errors.WhatsAppSendError`, `Errors.WhatsAppValidationError` | The contract's errors (`Schema.TaggedError`), the same shape as the SMS ones. |

### Web Push

| Export | What it is |
| --- | --- |
| `Push.PushSubscription`, `Push.PushEndpoint`, `Push.PushMessage`, `Push.PushUrgency`, `Push.PushTopic`, `Push.PushSendResult` | The push model, as `effect/Schema` schemas. `PushSubscription` is the browser's `PushSubscription.toJSON()` (`{ endpoint, expirationTime?, keys: { p256dh, auth } }`); the endpoint must be `https`, with no credentials or fragment. `PushMessage` is `{ subscription, payload?, ttl?, urgency?, topic? }`: no payload is a bare wake-up, `ttl` is seconds the push service may hold it, `topic` replaces an undelivered message with the same topic (1 to 32 URL-safe characters). |
| `PushService.PushService` | The `Context.Service`: `send(message)` and `sendBatch(messages)`, failing `PushSendError`. `PushService.PushService.layerRecording()` provides the test double and its recording accessor. |
| `PushService.Recording` | The test accessor provided by `layerRecording()`; its `sent` effect reads a read-only snapshot of the recorded messages. |
| `PushService.sendPush`, `PushService.sendPushBatch`, `Push.decodePushMessage` | Accessors, and decoding untrusted input (a subscription the browser posted) into a message, failing `PushValidationError`. |
| `Errors.PushSendError`, `Errors.PushValidationError`, `Errors.isGone` | The errors. `PushSendError` adds `gone`: the push service answered 404 or 410, so the subscription has expired or been revoked; delete it. `isGone(error)` reads it (or the status). |

The endpoint is a URL the browser chose, so a server that sends to stored subscriptions makes requests to whatever host was posted. Validate subscriptions where they arrive (`decodePushMessage` refuses non-`https` URLs) and, where it matters, allow only the push services you expect.

### Shared

| Export | What it is |
| --- | --- |
| `Errors.SendFailureReason`, `Errors.statusOf` | Why a send failed (`TransportFailure`, `Rejected`, `UnexpectedResponse`, `EncodeFailure`, `Refused`), and the vendor's status when it answered with one. |
| `Errors.truncateUpstreamBody`, `Errors.UPSTREAM_BODY_LIMIT` | The bound a provider applies to a vendor error body before it can reach a log line. |
| `Http.refuseRedirects` | Run a request with redirects refused, so a 3xx never replays the credential to another host: `redirect: "manual"` is pinned on the underlying `fetch`, layered over your own `FetchHttpClient.RequestInit`, and a 3xx (or opaque redirect) answer fails as a `StatusCodeError` described `redirect refused`, after one request, with its body and `Location` unread; the response that error keeps has the status and no headers. Works on Cloudflare Workers, which rejects `redirect: "error"`. |
| `Http.discardBody(response)` | Cancel a response's body unread: for a 2xx whose body a provider doesn't need, since under workerd an unread body holds the request open. |
| `Http.rejectionMessage(response, prefix, secrets?)` | A vendor's non-2xx as one loggable line: the status and the body, with each of `secrets` redacted and then truncated (just the status when the body can't be read). Only a bounded prefix of the body is read; the rest is cancelled. |
| `Http.describeHttpError`, `Http.httpErrorStatus`, `Http.isSuccessStatus` | A failed request's one-line description and its status (`none` for a transport failure); whether a status is 2xx. |
| `Http.requestFailureReason`, `Http.rejectedReason` | A send error's reason for a failed request (`UnexpectedResponse` for a refused redirect, else `TransportFailure`), and for a non-2xx answer (`Rejected`, with its rate limiting). |
| `Transport.boundString`, `Transport.boundSecret`, `Transport.EnvBinding`, `Transport.EnvSecretBinding` | Read a Worker `env` binding: `some` when present and non-blank, a secret as `Redacted` whether it arrives plain or already redacted. |
| `Transport.selectTransport(config, live, fallback)` | The live layer on the platform `fetch` when `config` is `some`, else the fallback (a provider's no-op): the body of every provider's `resolveTransport(env)`. |
| `Transport.droppingSender(line)` | A `send` / `sendBatch` pair that succeeds without sending and logs `line(message)` once per message: the body of every provider's `noop`. |
| `Http.executeWithSecretUrl(http, request, options)`, `Http.SecretUrlRequestOptions` | For a provider whose URL is the credential (an incoming webhook): execute with redirects refused, answering a 2xx with its body unread (read or cancel it: under workerd an unread body holds the request's I/O open) and failing anything else with a message that never names the URL. |
| `Http.describeHttpErrorWithoutUrl(error, secrets)`, `Http.redactSecrets(text, secrets)` | The parts it is built from: a failed request described without the request URL (Effect's own message names it), and any text with the given secrets replaced by `[redacted]`. |

## Sending from the effect-domain outbox

`./Message` and `./Dispatch` move a send out of the request: a command's events land in effect-domain's outbox, and a consumer sends what they ask for. Both need the optional peer `@thomasfosterau/effect-domain` and are subpaths only, so the root entry stays free of it.

```ts
import * as Dispatch from "@thomasfosterau/effect-connect/Dispatch";
import * as Message from "@thomasfosterau/effect-connect/Message";
import { Sms } from "@thomasfosterau/effect-connect";
import * as Effect from "effect/Effect";

const dispatcher = Dispatch.make((event) =>
  Effect.succeed(
    event._tag === "OrderShipped"
      ? [
          Message.sms(
            new Sms.SmsMessage({
              to: Sms.PhoneNumber.make("+61412345678"),
              body: "Your order has shipped.",
            }),
          ),
        ]
      : [],
  ),
);

// For each outbox entry the backend drains. Provide the Message repository,
// Transaction and Outbox, and each channel's provider layer.
const onEntry = dispatcher.handle;
```

`handle(entry)` records each message (id `Dispatch.messageId(entry, event, index)`) as a `Message` before sending it and marks it `sent` or `failed` after, so handling an entry again sends only what hasn't gone. An email carries its message id as its `idempotencyKey`, so Resend sends it once even when a crash falls between Resend accepting it and the record. SMS and WhatsApp have no such key at Twilio, so a crash in that window can send one twice. A provider's delivery callback records `delivered` or `failed` with `Message.RecordDelivery` on the message id. A send the provider refuses for good (a 4xx other than 408, 409, 425 and 429, see `Dispatch.isPermanentStatus`) is recorded `rejected` and never tried again, and the entry moves on to its next message; any other failure stops the entry for a retry. A send a no-op transport drops (its result has `dropped: true`) is recorded `failed` and fails `ChannelUnavailable`, so the message goes out once a credential is bound.

| Export | Purpose |
| --- | --- |
| `Message.Messages` | The aggregate, declared on the `Message` root type: `Queue`, `RecordSent`, `RecordSendFailed`, `RecordDelivery`. |
| `Message.email` / `sms` / `whatsApp` | The `Content` a route returns. |
| `Dispatch.make(route)` | The outbox consumer. Fails `SendFailed` or `ChannelUnavailable`. |
| `Dispatch.messageId` | The stable id of a message queued for an event. |
| `Dispatch.recordDelivery(event, { messageId })` | Records a provider's `Delivery.DeliveryEvent` on the message it reports on. |

## Delivery webhooks

`./Delivery` is the provider-neutral shape of a delivery report: `DeliveryEvent` (`Delivered`, `Bounced`, `Complained`, `Failed`, each with the provider's message id and a time), and `WebhookVerificationError` with its `reason` (`MissingHeader`, `BadSignature`, `StaleTimestamp`, `Malformed`), and `respond`, which turns a verification and a `record` into the 204, 400 or 401 answer. Each provider package verifies its own signature scheme and decodes its payloads into these events (`Resend.Webhook`, `Twilio.Webhook`); nothing is decoded before the signature checks out.

`Dispatch.recordDelivery(event, { messageId })` records an event on the outbox's `Message`: `Delivered` as delivered, `Bounced` and `Failed` as failed with the reason, and a `Complained` is ignored (suppressing the recipient is the application's call). `messageId` maps the provider's id to the message id, since only the application knows where it stored the id `send` returned (the `Message`'s `providerId`). It answers `recorded`, `unknown` (no such message) or `ignored`.

```ts
import * as Dispatch from "@thomasfosterau/effect-connect/Dispatch";
import { Webhook } from "@thomasfosterau/effect-connect-resend";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

declare const messageIdFor: (providerId: string) => Effect.Effect<Option.Option<string>>;

// POST /hooks/resend
const resendHook = Webhook.handler({ secret: Redacted.make("whsec_…") }, (events) =>
  Effect.forEach(events, (event) => Dispatch.recordDelivery(event, { messageId: messageIdFor }), {
    concurrency: 1,
  }),
);
```

## Suppression and one-click unsubscribe

`Suppression.SuppressionList` holds who must not be mailed, per stream: a `transactional` password reset still reaches someone who unsubscribed from `marketing`. `Suppression.allStreams` (`"*"`) covers every stream. `SuppressionList.layerMemory` is an in-memory list for tests; back a deployed one with your store (three methods: `isSuppressed`, `suppress`, `unsuppress`).

- **Dispatch consults it.** When the context holds a `SuppressionList`, `Dispatch.handle` drops suppressed `cc` and `bcc` recipients, and records an email whose every `to` recipient is suppressed as `rejected` (`suppressed: …`) with outcome `suppressed`, without calling the provider. `Message.email(message, { stream })` names the stream; without one it is `Suppression.defaultStream`.
- **Bounces and complaints suppress themselves.** `Dispatch.recordDelivery` (or `Suppression.fromDelivery`) suppresses the recipients of a permanent bounce (`HardBounce`) and of a complaint (`Complaint`) on every stream. A temporary bounce suppresses no one.

`Unsubscribe` implements RFC 8058. `Unsubscribe.UnsubscribeKey.layer({ secret, endpoint })` takes 32 random bytes in base64 and your public `https:` endpoint; `Unsubscribe.headers({ recipient, stream })` gives `List-Unsubscribe: <https://…?token=…>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. The token is sealed with AES-256-GCM: it hides the address, and a token the key didn't seal opens to nothing. `Unsubscribe.handler` is the endpoint: a `POST` with a good token suppresses `Unsubscribed` and answers 200, a bad token 400, any other method 405 (so a link scanner's `GET` unsubscribes no one); it never redirects and needs no session. A page that asks "unsubscribe?" on `GET` can open the token itself with `UnsubscribeKey.open`.

```ts
const headers =
  yield *
  Unsubscribe.headers({
    recipient: Email.EmailAddress.make("ada@example.com"),
    stream: "marketing",
  });
const message = new Email.EmailMessage({
  ...newsletter,
  to: [{ email: Email.EmailAddress.make("ada@example.com") }],
  headers: { ...newsletter.headers, ...headers },
});
```

Send a message carrying these headers to its one recipient. **DKIM must sign both headers**, which RFC 8058 requires: Resend and Cloudflare Email Service sign every header they send for a verified domain, so verify the sending domain there.

## Testing a consumer

```ts
import * as Effect from "effect/Effect";
import { Email, EmailService } from "@thomasfosterau/effect-connect";

const program = Effect.gen(function* () {
  yield* EmailService.send(
    new Email.EmailMessage({
      from: { email: Email.EmailAddress.make("noreply@example.com") },
      to: [{ email: Email.EmailAddress.make("reader@example.test") }],
      subject: "Welcome",
      text: "Welcome aboard.",
    }),
  );
  const recording = yield* EmailService.Recording;
  return yield* recording.sent;
});
const sent = await Effect.runPromise(
  program.pipe(Effect.provide(EmailService.EmailService.layerRecording())),
);
// sent[0].to[0].email === "reader@example.test"
```

Every channel has its own `Recording` service, and every layer build starts with fresh state. The old `layerRecording(sent)` array overload is deprecated and will be removed in the next release; provide `layerRecording()` instead and yield `Recording.sent` inside the same provided effect.

## MIME and `.eml` previews

`Mime.serialize(message, { messageIdDomain, date? })` turns an `EmailMessage` into RFC 5322 / MIME bytes, for a transport that takes a raw message (SMTP, Cloudflare's raw `EmailMessage`). `Mime.make` answers the `Message-ID` as well.

- `text` and `html` together become `multipart/alternative`. An attachment with a `contentId` is inline: it goes in a `multipart/related` with the HTML, which shows it as `<img src="cid:…">`. Other attachments make the message `multipart/mixed`.
- Bodies are UTF-8 quoted-printable, and attachments are base64. Every line ends CRLF and header lines fold at 78 characters.
- Non-ASCII subjects, display names and custom header values become RFC 2047 encoded words, and non-ASCII filenames RFC 2231 parameters. Addresses are written as they are (RFC 6532).
- `Bcc` is never written: the transport's envelope carries those recipients.
- The message is decoded again first, so a hand-built value with a line break in a header or address fails `EmailValidationError` instead of adding a header. A provider `template`, a message with neither `text` nor `html`, and an attachment that isn't base64 fail the same way.
- The `Message-ID` and the multipart boundaries come from the `Random` service, so `Random.withSeed` makes the output repeatable in a test.

`Preview.layerFiles(directory)` is an `EmailService` for development. It writes each message to `<directory>/<message-id>.eml` instead of sending it, so you can open a template in a real mail client. It needs `FileSystem` and `Path` (from `@effect/platform-node`, for example). Nothing is delivered and a send never answers `dropped`, so don't provide it outside development.

```ts
import { NodeServices } from "@effect/platform-node";
import * as Layer from "effect/Layer";
import { Preview } from "@thomasfosterau/effect-connect";

const EmailDev = Preview.layerFiles("./outbox").pipe(Layer.provide(NodeServices.layer));
```

## WebDAV on the wire

`./WebDav` is the WebDAV (RFC 4918) and collection sync (RFC 6578) protocol, without the sending: request bodies and headers, and parsers for what a server answers, so a client and a server share it. It needs the optional peer `@thomasfosterau/effect-xml` (and its own peer `@thomasfosterau/effect-parse`), and is a subpath only, so the root entry stays free of it.

```ts
import * as Effect from "effect/Effect";
import * as WebDav from "@thomasfosterau/effect-connect/WebDav";

const body = WebDav.propfindBody([WebDav.properties.etag, WebDav.properties.resourceType]);
// send it as PROPFIND with WebDav.depthHeader("1"), then:
const resources = (answer: string) =>
  Effect.map(WebDav.parseMultistatus(answer), (status) => status.responses.map(WebDav.resourceOf));
```

- **Parsing is total.** `parseMultistatus` fails with `DavProtocolError` on anything but a `DAV:multistatus` whose responses carry an `href` and whose propstats carry a status line, and the error never quotes the body. A property from a propstat that failed (a `404` for an unknown property) is not read, and a malformed value (a negative length, an unparseable date) is `none`.
- **Bodies are built, not concatenated.** `propfindBody`, `syncCollectionBody` and `lockInfoBody` write XML through effect-xml, so a sync token or lock owner is escaped. A property outside `DAV:` carries its own namespace declaration.
- **Headers:** `depthHeader`, `ifMatch` (quotes a bare entity tag), `ifNoneMatchAny` (create only), `destinationHeaders` (`Overwrite: F` refuses an existing destination), `timeoutHeader`, `ifLockToken` and `parseLockTokenHeader`.
- **Hrefs:** `resolveHref(base, href)` resolves a server's href against the request URL and answers `none` for one on another origin, so a client never follows a listing off the server it asked.
- **Conditions:** `parseErrorConditions` reads the pre- and postconditions of a `DAV:error` body (`valid-sync-token` means a sync must start again), and `hasCondition` tests for one; a response in a multistatus carries its own as `conditions`.

## A WebDAV client

`./WebDavClient` is a client for one WebDAV collection over `effect/http`, built on `./WebDav`: list, stat, read and write files, make collections, copy, move, lock, and follow a collection's changes with `sync` / `changes` (RFC 6578).

```ts
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { FetchHttpClient } from "effect/http";
import * as WebDavClient from "@thomasfosterau/effect-connect/WebDavClient";

const Files = WebDavClient.WebDavClient.layer({
  baseUrl: "https://dav.example.com/files/",
  authorization: WebDavClient.basic("ada", Redacted.make("app-password")),
}).pipe(Layer.provide(FetchHttpClient.layer));

const backup = Effect.gen(function* () {
  const files = yield* WebDavClient.WebDavClient;
  const etag = yield* files.put("notes/today.md", "# Today", { createOnly: true });
  const page = yield* files.sync("notes/", Option.none());
  return { etag, changed: page.changed.map((entry) => entry.path), token: page.token };
}).pipe(Effect.provide(Files));
```

- **Paths are relative to the base URL**, segment by segment: `.` and `..` fail with `InvalidPath` before any request, and every segment is percent-encoded. A collection's path ends in `/`.
- **Every failure is a `WebDavError`** whose `reason` says what to do: `NotFound`, `Conflict` (a missing parent), `PreconditionFailed` (a stale `ifMatch`, `createOnly` on an existing file, or `move` / `copy` onto one without `overwrite`), `Locked`, `Unauthorized`, `InvalidSyncToken` (start the sync again from `none`), `Rejected`, `Protocol` (a body that isn't DAV, or an href off the base URL), `Unreachable` (a transport failure or a redirect) or `InvalidPath`. `status` is the HTTP status when there was one; no message names a credential or quotes a body.
- **Credentials are an effect**, run for each request: `basic(user, password)` or `bearer(token)`, where the token effect can refresh an OAuth token. The base URL is checked like a provider's (https, or http on loopback), and redirects are refused.
- **Writes are guarded**: `ifMatch` sends the entity tag `put` returned, `createOnly` refuses an existing file, and `lockToken` writes under a lock from `lock`.
- **Sync pages**: `sync(path, token)` returns the changed entries, the removed paths, the next token and whether the server truncated the page (`limit` asks for one); `changes` is the same as a `Stream` that follows truncated pages to the end.

## A WebDAV store

`./DavStore` is the storage a WebDAV server serves, shaped like a filesystem: collections hold files and other collections, and each resource has an entity tag, a content type, times and the dead properties clients set with `PROPPATCH`. It needs only `effect`. `DavStore.layerMemory` (or `makeMemory()` for a value) keeps one in memory, for tests and small servers; a backend such as R2 or a database is a layer of the same `DavStore` service.

```ts
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { DavStore } from "@thomasfosterau/effect-connect/DavStore";

const program = Effect.gen(function* () {
  const store = yield* DavStore;
  yield* store.makeCollection("/notes");
  const { entry } = yield* store.write(
    "/notes/today.md",
    Stream.make(new TextEncoder().encode("# Today")),
    {
      contentType: "text/markdown",
    },
  );
  return entry.etag;
}).pipe(Effect.provide(DavStore.layerMemory));
```

- **Paths** are normalised (`normalizePath`): `/` and segments, no trailing slash; `.` and `..` fail `InvalidPath`. The root `/` is a collection that always exists.
- **Failures** are a `DavStoreError` whose `reason` maps onto a WebDAV status: `NotFound` (404), `Conflict` (409: a missing parent), `AlreadyExists` (405 for `MKCOL`), `PreconditionFailed` (412), `NotACollection` / `IsACollection`, `LockConflict` (423), `InvalidSyncToken`, `InvalidPath`, `Unavailable`.
- **Writes** take a `Stream` of bytes, are guarded by `ifMatch` (quoted or bare) and `createOnly`, and say whether they `created` the resource. `copy` and `move` refuse an existing destination unless `overwrite`, never put a collection inside itself, and carry dead properties; `move` keeps entity tags, `copy` makes new ones. `remove` takes a collection and everything in it.
- **Locks and sync are optional.** `locks` (exclusive and shared, depth `0` or `infinity`, with expiry) is present when the store keeps them, and a server then offers WebDAV class 2. `changes` (RFC 6578 tokens, pages with `limit`, members only or every depth) is present when the store keeps a change log. The memory store has both.

## A WebDAV server

`./WebDavServer` serves a `DavStore` over WebDAV as `HttpRouter` routes. It needs `@thomasfosterau/effect-xml`. Mount it with `layer`, or call `makeHandler(store, options)` on a request yourself.

```ts
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";
import { DavStore } from "@thomasfosterau/effect-connect/DavStore";
import * as WebDavServer from "@thomasfosterau/effect-connect/WebDavServer";

const Dav = WebDavServer.layer({
  mount: "/dav",
  authorize: ({ access }) =>
    access === "read"
      ? Effect.void
      : Effect.fail(new WebDavServer.DavAccessDenied({ reason: "Forbidden" })),
}).pipe(Layer.provide(DavStore.layerMemory));

const { handler } = HttpRouter.toWebHandler(Dav);
```

- **Methods**: `OPTIONS`, `GET`, `HEAD`, `PUT`, `DELETE`, `MKCOL`, `COPY`, `MOVE`, `PROPFIND` (depth `0` or `1`), `PROPPATCH`, and, when the store keeps them, `LOCK` / `UNLOCK` (class 2) and the `sync-collection` `REPORT` (RFC 6578). `DAV` says which classes the store supports.
- **Locks are enforced here**: a write to a locked resource, or into a locked collection, needs the lock's token in the `If` header, or answers `423` with `lock-token-submitted`. Lock timeouts default to ten minutes and are capped at an hour (`lockTimeout`).
- **Authorization** runs before the store is touched: `authorize` sees the request, the method, the path and whether it reads or writes, and fails with `DavAccessDenied` (`Unauthenticated` answers `401` with `challenge` as `WWW-Authenticate`, `Forbidden` answers `403`). A `COPY` or `MOVE` destination is authorized as a write too.
- **Refusals**: a destination on another host or outside the mount is `502`, `Depth: infinity` on `PROPFIND` is `403` with `propfind-finite-depth`, a `DAV:` property in `PROPPATCH` is `403` with `cannot-modify-protected-property`, and a request body over `maxXmlBytes` (1 MiB) is `413`. A path that decodes to `.`, `..` or an embedded `/` never reaches the store.
- **Store errors** map onto statuses: `NotFound` 404, `Conflict` 409, `AlreadyExists` 405, `PreconditionFailed` 412, `LockConflict` 423, `InvalidSyncToken` 403 with `valid-sync-token`, `Unavailable` 503.

## Calendars: iCalendar and CalDAV

`./ICalendar` reads and writes iCalendar (RFC 5545) as a tree of components (`VCALENDAR`, `VEVENT`, `VTIMEZONE`, …), each a list of properties with their parameters. It needs only `effect`. `parse` is total: text that is not one well-formed `VCALENDAR` fails with `ICalendarError`, naming the line and never quoting the text. `print` writes CRLF lines folded at 75 octets (never inside a character), quoting parameter values where they must be and escaping quotes and newlines in them with RFC 6868 carets. `ComponentFromString` is the same codec as a `Schema`.

A property keeps its value as written: `text(component, "SUMMARY")` unescapes a TEXT value, `textList` splits a multi-valued one (`CATEGORIES`), and `timeOf(property)` reads a DATE or DATE-TIME as a `Time`: an all-day `Date`, a `Utc` instant, a `Floating` wall-clock time, or a `Zoned` time with its `TZID`. `toDateTime` turns a `Time` into a `DateTime` where it can (a zoned time needs an IANA zone name). `event` and `calendar` build the common case; recurrence rules are left to the server.

`./CalDav` speaks CalDAV (RFC 4791) through a `WebDavClient` value, so every request goes through the same transport rules (no redirects, an `Authorization` per request). It needs `@thomasfosterau/effect-xml`.

```ts
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { FetchHttpClient } from "effect/http";
import * as CalDav from "@thomasfosterau/effect-connect/CalDav";
import * as WebDavClient from "@thomasfosterau/effect-connect/WebDavClient";

const thisMonth = Effect.gen(function* () {
  const client = yield* WebDavClient.makeClient({
    baseUrl: "https://caldav.fastmail.com",
    authorization: WebDavClient.basic("ada@fastmail.com", Redacted.make("app-password")),
  });
  const { homes } = yield* CalDav.discover(client);
  const [calendar] = yield* CalDav.calendars(client, homes[0]!);
  return yield* CalDav.query(client, calendar!.path, {
    timeRange: {
      start: DateTime.makeUnsafe("2026-03-01T00:00:00Z"),
      end: DateTime.makeUnsafe("2026-04-01T00:00:00Z"),
    },
    expand: true,
  });
}).pipe(Effect.provide(FetchHttpClient.layer));
```

- **Discovery** asks the base URL for `current-user-principal`, then the principal for `calendar-home-set`. Give the client the server's origin as its base URL, so every href it answers with is a path under it. The client refuses redirects, so `/.well-known/caldav` is not followed.
- **Reports**: `query` sends a `calendar-query` for one component type, optionally within a time range; with `expand`, the server answers each recurring event as its instances in the range. `multiget` fetches several objects by path in one request. `freeBusy` answers the server's `VFREEBUSY`.
- **Objects**: each `CalendarObject` holds its path, entity tag, the text the server sent and that text parsed as a `Result`, so one object another client wrote badly doesn't hide the rest. `putObject` writes `text/calendar`, guarded by `ifMatch` or `createOnly`; delete through the client's `delete`.
- **New calendars** are made with an extended `MKCOL` (RFC 5689) by default. `{ method: "MKCALENDAR" }` uses the older method instead, for servers without extended `MKCOL`, but Workers' `fetch` refuses that method, so it fails there.
- **Changes**: a calendar is a WebDAV collection, so the client's `sync` and `changes` follow it by sync token.

## Contacts: vCard and CardDAV

`./VCard` reads and writes vCard (RFC 6350's 4.0, and 3.0) over the same content-line codec as `./ICalendar`. It needs only `effect`. A card is a list of properties, each with an optional group (`item1.EMAIL` with its `item1.X-ABLABEL`). `parse` reads a `.vcf` file of one or more cards and `parseCard` exactly one; both are total, failing with `VCardError` (a card without `VERSION` included). `text` unescapes a TEXT value, `structured` splits `N` or `ADR` into components, each a list, and `card` builds a vCard 4.0 from a name, emails, phones, an organisation and a note.

`./CardDav` speaks CardDAV (RFC 6352) the way `./CalDav` speaks CalDAV, through a `WebDavClient` value, and needs `@thomasfosterau/effect-xml`:

- **Discovery** asks for `current-user-principal`, then `addressbook-home-set`; `addressBooks` lists a home's address books with their names, descriptions, `max-resource-size` and sync tokens.
- **Reports**: `query` sends an `addressbook-query` matching property values (`{ property: "FN", text: "ada" }`, case-insensitive, `contains` by default), any or all of them, optionally limited; `multiget` fetches contacts by path.
- **Contacts**: each `AddressObject` holds its path, entity tag, text and that text parsed as one card in a `Result`. `putObject` writes `text/vcard`; `makeAddressBook` makes an address book with an extended `MKCOL`.

## Mail over JMAP

`./Jmap` is the JMAP core (RFC 8620): it reads the session resource, sends batched method calls (with result references through `Jmap.ref`) and uploads and downloads blobs. The session's API, upload, download and event source URLs must be on the session's own origin, so the credential never leaves it. `./JmapMail` adds JMAP for Mail (RFC 8621): `mailboxes`, `query` (`Email/query` and `Email/get` in one request), `getEmails`, `getBodies`, `changes` and `identities`. Both need only `effect`.

```ts
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Jmap from "@thomasfosterau/effect-connect/Jmap";
import * as JmapMail from "@thomasfosterau/effect-connect/JmapMail";

const unread = Effect.gen(function* () {
  const client = yield* Jmap.makeClient({
    sessionUrl: "https://api.fastmail.com/jmap/session",
    authorization: Jmap.bearer(Effect.succeed(Redacted.make("fmu1-…"))),
  });
  return yield* JmapMail.query(client, {
    filter: { notKeyword: "$seen" },
    sort: [{ property: "receivedAt" }],
    limit: 20,
  });
});
```

`JmapMail.layerEmailService()` is an `EmailService` over `Jmap.JmapClient`: it serialises each message with `Mime.make`, uploads it, imports it into Drafts and submits it in one request, and moves it to Sent once the server accepts it. The envelope carries the `bcc` recipients, which never reach the headers. The sender must match one of the account's identities (a `*@domain` identity covers its domain). JMAP has no idempotency key, so a retried send may arrive twice.

### Push

`Jmap.events(client, options)` is a `Stream` of the changes the server pushes (RFC 8620 §7.3): each `StateChange` holds the new state of every type that changed, by account. It reconnects with backoff whenever the connection ends or goes silent, resuming from the last event, and fails only when connecting again wouldn't help. Fetch first, then ask for what changed since the `state` you hold:

```ts
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Jmap from "@thomasfosterau/effect-connect/Jmap";
import * as JmapMail from "@thomasfosterau/effect-connect/JmapMail";

const follow = (client: Jmap.Client) =>
  Effect.gen(function* () {
    const inbox = yield* JmapMail.query(client, { limit: 20 });
    const state = yield* Ref.make(inbox.state);
    yield* Jmap.events(client, { types: ["Email"] }).pipe(
      Stream.runForEach(() =>
        Effect.gen(function* () {
          const changes = yield* JmapMail.changes(client, yield* Ref.get(state));
          yield* Ref.set(state, changes.newState);
          yield* Effect.log(`${changes.created.length} new`);
        }),
      ),
    );
  });
```

`types` defaults to every type and `ping` to 5 minutes; `closeAfter: "state"` suits a proxy that buffers responses. A server that keeps no event ids can miss changes between connections, so call `changes` now and then as well. On Workers a stream lives only as long as the invocation or Durable Object that runs it.

## Contacts over JMAP

`./JmapContacts` is JMAP for Contacts (RFC 9610), and needs only `effect`: `addressBooks`, `query` (`ContactCard/query` and `ContactCard/get` in one request), `get`, `changes` and `set`. A `ContactCard` is a subset of JSContact (RFC 9553): names, organisations, titles, emails, phones, online services, addresses, anniversaries, links, media, notes and keywords.

```ts
import * as Effect from "effect/Effect";
import type * as Jmap from "@thomasfosterau/effect-connect/Jmap";
import * as JmapContacts from "@thomasfosterau/effect-connect/JmapContacts";

const rename = (client: Jmap.Client, uid: string, full: string) =>
  Effect.gen(function* () {
    const { cards, state } = yield* JmapContacts.query(client, { filter: { uid } });
    return yield* JmapContacts.set(client, {
      update: Object.fromEntries(cards.map((card) => [card.id, { "name/full": full }])),
      ifInState: state,
    });
  });
```

`set` updates cards with patches, so properties outside the subset stay as they are unless a patch replaces their parent. Each change stands or falls alone: the call succeeds, and `notCreated`, `notUpdated` and `notDestroyed` say what the server refused and why.

## Mail over SMTP

`./Smtp` submits mail over SMTP (RFC 5321) through a `TcpConnector`, the core's port for TCP connections (`./TcpConnector`). The core opens no socket itself: provide `NodeTcpConnector.layer()` from [`effect-connect-node`](./node.md) on Node, Bun or Deno, or `CloudflareTcpConnector.layer()` from [`effect-connect-cloudflare`](./cloudflare.md) on Workers. Both modules need only `effect`.

- **Security**: `security: "starttls"` (the default, on port 587) upgrades with `STARTTLS` and fails if the server doesn't offer it; `"tls"` (the default on port 465) is TLS from the first byte; `"none"` is allowed only to a loopback host, for a test server.
- **Authentication**: `auth` is `{ mechanism: "plain" | "login", username, password }` (a `Redacted`), or `{ mechanism: "xoauth2", username, token }`, where `token` is an `Effect` of a `Redacted` access token, read once per send. A mechanism the server doesn't advertise is refused before anything is sent.
- **Sending**: `Smtp.send(options, envelope, data)` sends one RFC 5322 message (`Mime.make`'s bytes, say) to the envelope's recipients, all or none: a refused recipient fails the send before `DATA`. Non-ASCII addresses need a server that offers `SMTPUTF8`. Each reply waits up to `timeout` (60 seconds).
- **Errors**: `SmtpError`'s `reason` is `Unreachable`, `Protocol` (an answer that isn't SMTP), `Unauthorized`, `Rejected` (with the reply `code`) or `Refused` (nothing unsafe was sent).

```ts
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Smtp from "@thomasfosterau/effect-connect/Smtp";
import { NodeTcpConnector } from "@thomasfosterau/effect-connect-node";

const EmailLive = Smtp.layerEmailService({
  host: "smtp.fastmail.com",
  auth: {
    mechanism: "plain",
    username: "ada@example.com",
    password: Redacted.make("app-password"),
  },
}).pipe(Layer.provide(NodeTcpConnector.layer()));
```

`Smtp.layerEmailService(options)` is an `EmailService` over SMTP: each message is serialised with `Mime.make` and submitted on its own connection, with `bcc` only in the envelope, and its result `id` is the message's `Message-ID`. A `Rejected` send error carries no status; a 4xx reply counts as rate limited. A provider `template` is refused. SMTP has no idempotency key, so a retried send may arrive twice.

## Reading mail over IMAP

`./Imap` reads and files mail over IMAP (IMAP4rev1, RFC 3501, which IMAP4rev2 servers also answer) through the same `TcpConnector`. It needs only `effect`.

`Imap.connect(options)` answers a `Session` that logs out when its scope closes:

- **Security**: implicit TLS (port 993) by default, or `starttls` (port 143), which the server must offer. Plain TCP goes only to a loopback host.
- **Authentication**: `login`, `plain` or `xoauth2`, whose token is an effect run per session. An error never quotes the credential, even when the server echoes it.
- **Mailboxes**: `mailboxes` lists them with their roles (`sent`, `trash`, …); `status`, `createMailbox` and `select` take names as Unicode text.
- **Messages** are named by UID. `search` takes typed criteria, `fetch` answers metadata (flags, dates, size, envelope and body structure), and `body` a message's bytes, or one section's, without marking it seen. A part's `section`, `encoding` and `charset` are in the structure; decoding its bytes is up to you.
- **Filing**: `store` changes flags; `copy`, `move`, `expunge` and `append` do what they say. `expunge` deletes only the UIDs it is given, and is refused where the server can't do that.
- **New mail**: `idle` answers once the selected mailbox changes, and at once when it changed during an earlier command. It can be interrupted. `poll` asks without waiting, for a server without `IDLE`.
- **Errors**: `ImapError`'s `reason` is `Unreachable` or `Protocol` (the session is over: connect again), or `Unauthorized`, `Rejected` (with the server's response `code`) or `Refused` (nothing was sent). Interrupting any other command than `idle` ends the session too.

Follow a mailbox by its UIDs:

```ts
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Imap from "@thomasfosterau/effect-connect/Imap";
import { NodeTcpConnector } from "@thomasfosterau/effect-connect-node";

const follow = Effect.gen(function* () {
  const session = yield* Imap.connect({
    host: "imap.fastmail.com",
    auth: {
      mechanism: "login",
      username: "ada@example.com",
      password: Redacted.make("app-password"),
    },
  });
  const { uidNext } = yield* session.status("INBOX");
  yield* session.select("INBOX");
  let next = uidNext;
  while (true) {
    const uids = yield* session.search({ uid: { from: next } });
    for (const message of yield* session.fetch(uids)) {
      yield* Effect.log(message.envelope.subject);
      next = message.uid + 1;
    }
    yield* session.idle;
  }
}).pipe(Effect.scoped, Effect.provide(NodeTcpConnector.layer()));
```

To carry on after a restart, keep the last UID with the mailbox's `uidValidity`: when that changes, the old UIDs mean nothing.

One session does one thing at a time: a command waits while another, or `idle`, runs. Open a second session to work in two mailboxes at once.

## Errors

The errors live in the `Errors` module. `EmailSendError` carries the provider name, a one-line `message` safe to log, a `reason` saying why the send failed, and the underlying `cause`. The vendor's error body is truncated to 200 characters before it is embedded, and the credential never appears in one.

Every channel's send error has the same `reason`, a tagged `SendFailureReason`:

| Reason | When | Retry? |
| --- | --- | --- |
| `TransportFailure` | No answer: the connection failed or the send timed out. | Yes |
| `Rejected` | The vendor refused: its `status` (`none` where it has no HTTP status), `rateLimited` and `retryAfter`. | Only when `isRateLimited`; `retryAfterSchedule` waits what it asked |
| `UnexpectedResponse` | The vendor answered with what the provider couldn't use: a 2xx with an unexpected body, or a refused redirect. The send may have happened. | With care |
| `EncodeFailure` | The provider couldn't build the request (encoding, signing, encrypting). | No |
| `Refused` | The provider refused before any request: a missing sender, a documented limit, a feature the vendor lacks. | No |

Branch on it with `Effect.catchReason("EmailSendError", "Rejected", …)` or `Effect.catchReasons`, and read the status with `Errors.statusOf(error)`.

Before 0.14.0, a send error carried `status`, `rateLimited` and `retryAfter` itself. `error.status` is now `Errors.statusOf(error)`; `error.rateLimited` and `error.retryAfter` are fields of a `Rejected` reason, and `Errors.isRateLimited` and `Errors.retryAfterSchedule` read them as before. A provider error built by hand takes `reason: new Errors.Rejected({ status: Option.some(503) })` (or another reason) in place of `status`.

`EmailValidationError` is what `Email.decodeEmailMessage` fails with; `issues` lists each schema issue as one line.

`EmailTemplateError` is what rendering a template fails with: its data did not decode, or it has no usable locale. `issues` lists each problem as one line.

`SmsSendError` and `SmsValidationError` mirror them for SMS. An SMS provider never puts the message body (often a one-time code) in an error message.

`WhatsAppSendError` and `WhatsAppValidationError` mirror them for WhatsApp; a provider never puts the body or a template's variables in an error message.

## Chat

Chat is not a channel of this library. Effect 4.1.5 added `effect/chat`: a `Chat` service that routes each call to the adapter registered for the address's platform, with official adapters in `@effect/chat-slack` and `@effect/chat-discord`, and `ChatTest` as an in-memory adapter for tests. It covers what the old `ChatService` did (posting a message) and much more: threads, history, edits, files, buttons, modals, slash commands and inbound events. Use it directly:

```ts
import * as Effect from "effect/Effect";
import * as Chat from "effect/chat/Chat";
import * as ChatThread from "effect/chat/ChatThread";

export const announce = (version: string) =>
  Effect.gen(function* () {
    const chat = yield* Chat.Chat;
    return yield* chat.post(ChatThread.make("slack", "T1/C1"), {
      markdown: `Deployed **${version}**`,
    });
  }); // Effect<ChatAdapter.Posted, ChatError, Chat>
```

Provide `Chat.layer` with an adapter layer on top (`SlackChat.layer({ botToken, teamId })` with `Layer.provideMerge(Chat.layer)`, over an `HttpClient`). `effect/chat` is marked unstable upstream.

Moving from the removed `ChatService`: `sendChat({ text })` becomes `chat.post(thread, { markdown: text })`. The thread is part of each call rather than the provider's configuration, the text is standard Markdown that the adapter renders, and there is no `username` (a post is the bot's). `ChatSendError` becomes `effect/chat`'s `ChatError`, whose `reason` says whether a retry is safe. `ChatService.layerRecording` becomes `ChatTest.layer()`.

## Relationship to effect-auth

`@thomasfosterau/effect-auth`'s `EmailSender` takes a purpose-keyed message; `EmailMessage` is its rendered form, so an adapter renders, then calls `EmailService.send`. Neither package depends on the other.

See also the [Resend](./resend.md) and [Twilio](./twilio.md) providers and [Alchemy Cloudflare bindings](./alchemy-cloudflare.md).
