# `@thomasfosterau/effect-connect`

An Effect-native messaging abstraction: one message model and one service contract per channel (email, SMS, WhatsApp, Web Push), and their errors, provider-agnostic. The Resend (email), Twilio (SMS) and Web Push providers ship as sibling packages, [`@thomasfosterau/effect-connect-resend`](https://github.com/thomasfosterau/effect-connect/tree/trunk/packages/resend#readme), [`@thomasfosterau/effect-connect-twilio`](https://github.com/thomasfosterau/effect-connect/tree/trunk/packages/twilio#readme) and [`@thomasfosterau/effect-connect-webpush`](https://github.com/thomasfosterau/effect-connect/tree/trunk/packages/webpush#readme); no first-party provider implements `WhatsAppService` yet. For chat, use Effect's own [`effect/chat`](https://github.com/Effect-TS/effect-smol) with `@effect/chat-slack` or `@effect/chat-discord`.

> [!WARNING]
> Experimental and pre-1.0, largely written with Claude Code; the API may change without notice. Not production-ready.

## Install

```bash
pnpm add @thomasfosterau/effect-connect effect
```

`effect` (`^4.0.0`) is a required peer dependency. `@thomasfosterau/effect-domain` is an optional peer, needed only by `./Message` and `./Dispatch`; `@thomasfosterau/effect-xml` (with its peer `@thomasfosterau/effect-parse`) is one too, needed only by `./WebDav`, `./WebDavClient`, `./WebDavServer`, `./CalDav` and `./CardDav`. Node.js 22 or newer.

## Example

A consumer sends through a channel's service and provides one provider's layer at the edge.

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

## Entry points

The entry point `.` exports each module as a namespace (`import { EmailService } from "@thomasfosterau/effect-connect"`, then `EmailService.send`), and each module is also a subpath of its own, such as `./EmailTemplate`.

| Export | Purpose |
| --- | --- |
| `EmailService` (`EmailService`, `send`, `sendBatch`), `Email` (`EmailMessage`, `decodeEmailMessage`) | The email contract, accessors, message model and validation. |
| `EmailTemplate`, `EmailHtml`, `EmailText` | Typed, localised email templates rendering accessible HTML and matching plain text. |
| `SmsService` (`SmsService`, `sendSms`), `Sms` (`SmsMessage`, `decodeSmsMessage`) | The SMS contract, accessors, message model and validation. |
| `WhatsAppService` (`WhatsAppService`, `sendWhatsApp`), `WhatsApp` (`WhatsAppMessage`, `decodeWhatsAppMessage`) | The WhatsApp contract, accessors, message model (text or template) and validation. |
| `PushService` (`PushService`, `sendPush`), `Push` (`PushSubscription`, `PushMessage`, `decodePushMessage`) | The Web Push contract, accessors, subscription and message model, and validation. |
| `Errors` (`*SendError`, `*ValidationError`) | Each channel's errors (`Schema.TaggedError`). |
| `Http` (the transport rules), `Transport` (`boundSecret`, `selectTransport`, `droppingSender`) | Shared helpers every provider applies. |
| `EmailService.EmailService.layerRecording()` and `EmailService.Recording.sent`, and the same on each `*Service` | Test doubles that record what was sent, with the messages read as an Effect. |
| `Delivery` (`DeliveryEvent`, `WebhookVerificationError`, `WebhookRequest`) | The provider-neutral delivery report each provider's webhook verifier decodes into. |
| `Suppression` (`SuppressionList`, `fromDelivery`), `Unsubscribe` (`UnsubscribeKey`, `headers`, `handler`) | A suppression list `Dispatch` honours, and RFC 8058 one-click unsubscribe headers and endpoint. |
| `Mime` (`serialize`, `make`), `Preview` (`layerFiles`) | A message as RFC 5322 / MIME bytes, and a development `EmailService` that writes each message to an `.eml` file. |
| `./Message` (`Messages`, `email` / `sms` / `whatsApp`), `./Dispatch` (`make`, `messageId`, `recordDelivery`), subpaths only | Sending from the effect-domain outbox: a `Message` aggregate recording each send's status, and the consumer that sends what an application's events ask for. Needs `@thomasfosterau/effect-domain`. |
| `./WebDav` (`parseMultistatus`, `propfindBody`, `syncCollectionBody`, `resolveHref`, …), subpath only | WebDAV and collection sync on the wire: request bodies and headers, and total parsers for what a server answers. Needs `@thomasfosterau/effect-xml`. |
| `./WebDavClient` (`WebDavClient`, `basic`, `bearer`, `WebDavError`), subpath only | A WebDAV client for one collection over `effect/http`: files, collections, copy, move, locks and collection sync. Needs `@thomasfosterau/effect-xml`. |
| `./WebDavServer` (`layer`, `makeHandler`, `DavAccessDenied`), subpath only | A WebDAV server over a `DavStore` as `HttpRouter` routes: class 1, locks (class 2) and collection sync when the store keeps them, and an authorization hook. Needs `@thomasfosterau/effect-xml`. |
| `./DavStore` (`DavStore`, `makeMemory`, `DavStoreError`, `normalizePath`), subpath only | The filesystem-shaped storage a WebDAV server serves: files, collections, dead properties, and optional locks and change log; an in-memory store. |
| `./ICalendar` (`parse`, `print`, `ComponentFromString`, `text`, `timeOf`, `event`, …), subpath only | iCalendar (RFC 5545) as a component tree, with a total codec and typed TEXT and DATE / DATE-TIME readers. Needs only `effect`. |
| `./CalDav` (`discover`, `calendars`, `query`, `multiget`, `makeCalendar`, `freeBusy`, …), subpath only | CalDAV over a `WebDavClient`: principal and calendar-home discovery, calendar listing, `calendar-query` (time ranges, server-side expansion) and `calendar-multiget` reports, free-busy, and calendar objects as `ICalendar` components. Needs `@thomasfosterau/effect-xml`. |
| `./Jmap` (`makeClient`, `JmapClient`, `invocation`, `ref`, `response`, `events`, `bearer`, …), subpath only | The JMAP core (RFC 8620): the session, batched method calls with result references, blob upload and download, and pushed changes as a stream, with the credential kept on the session's origin. Needs only `effect`. |
| `./JmapMail` (`mailboxes`, `query`, `getEmails`, `getBodies`, `changes`, `layerEmailService`, …), subpath only | JMAP for Mail (RFC 8621) over a `Jmap` client: mailboxes, email queries, bodies and changes, and an `EmailService` that submits the core's MIME. Needs only `effect`. |
| `./JmapContacts` (`addressBooks`, `query`, `get`, `changes`, `set`, …), subpath only | JMAP for Contacts (RFC 9610) over a `Jmap` client: address books, and contact cards as a JSContact subset. Needs only `effect`. |
| `./VCard` (`parse`, `parseCard`, `print`, `CardFromString`, `text`, `structured`, `card`, …), subpath only | vCard (RFC 6350, and 3.0) as a list of properties with groups, with a total codec and TEXT and structured (`N`, `ADR`) readers. Needs only `effect`. |
| `./TcpConnector` (`TcpConnector`, `layerTest`, `isLoopback`), subpath only | The port SMTP and IMAP open TCP connections through, over `effect/socket`; `effect-connect-node` and `effect-connect-cloudflare` implement it. Needs only `effect`. |
| `./Smtp` (`send`, `layerEmailService`, `dotStuff`, `SmtpError`), subpath only | An SMTP submission client (RFC 5321, STARTTLS, `AUTH PLAIN` / `LOGIN` / `XOAUTH2`) over a `TcpConnector`, and an `EmailService` that submits the core's MIME. Needs only `effect`. |
| `./Imap` (`connect`, `ImapError`), subpath only | An IMAP client (RFC 3501, STARTTLS, `LOGIN` / `AUTHENTICATE PLAIN` / `XOAUTH2`) over a `TcpConnector`: mailboxes, search, fetch, flags, filing, append and `IDLE`. Needs only `effect`. |
| `./CardDav` (`discover`, `addressBooks`, `query`, `multiget`, `makeAddressBook`, …), subpath only | CardDAV over a `WebDavClient`: principal and address-book-home discovery, address book listing, `addressbook-query` (property text matches) and `addressbook-multiget` reports, and contacts as `VCard` cards. Needs `@thomasfosterau/effect-xml`. |

## Documentation

- [Core reference](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/core.md): usage per channel, the full API tables, testing a consumer, errors, effect-auth.
- [Repository README](https://github.com/thomasfosterau/effect-connect/blob/trunk/README.md)
- [Changelog](https://github.com/thomasfosterau/effect-connect/blob/trunk/packages/core/CHANGELOG.md)

## License

[MIT](https://github.com/thomasfosterau/effect-connect/blob/trunk/LICENSE.md)
