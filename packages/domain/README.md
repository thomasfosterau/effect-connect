# `@thomasfosterau/effect-connect-domain`

[`@thomasfosterau/effect-connect`](https://github.com/thomasfosterau/effect-connect/tree/trunk/packages/core#readme) on [`@thomasfosterau/effect-domain`](https://github.com/thomasfosterau/effect-domain): sends triggered by a command leave the outbox, not the request. A `Message` aggregate records each email, SMS or WhatsApp message and its delivery status, and an outbox consumer sends what an application's events ask for, once per message. Not yet published.

> [!WARNING]
> Experimental and pre-1.0, largely written with Claude Code; the API may change without notice. Not production-ready.

## Install

```bash
pnpm add @thomasfosterau/effect-connect-domain @thomasfosterau/effect-connect @thomasfosterau/effect-domain effect
```

`effect` (`^4.0.0`) and `@thomasfosterau/effect-domain` are required peers. Node.js 22 or newer.

## Example

```ts
import * as Effect from "effect/Effect";
import { Dispatch, Message } from "@thomasfosterau/effect-connect-domain";

const dispatcher = Dispatch.make((event) =>
  Effect.succeed(
    event._tag === "OrderShipped"
      ? [Message.sms({ to: "+61412345678", body: "Your order has shipped." })]
      : [],
  ),
);

// For each outbox entry the backend drains: send what it asks for, at most once per message.
// Provide the Message repository, Transaction and Outbox, and each channel's provider layer.
const onEntry = dispatcher.handle;
```

A provider's delivery callback records `delivered` or `failed` with `Message.RecordDelivery` on the message id.

## Entry points

The entry point `.` exports two namespaces, `Message` and `Dispatch`, each also a subpath of its own (`./Message`, `./Dispatch`).

| Export | Purpose |
| --- | --- |
| `Message.Messages` | The aggregate, declared on the `Message` root type: `Queue`, `RecordSent`, `RecordSendFailed`, `RecordDelivery`. |
| `Message.email` / `sms` / `whatsApp` | The `Content` a route returns. |
| `Dispatch.make(route)` | The outbox consumer: `handle(entry)` queues, sends and records every message the entry's events ask for. |
| `Dispatch.messageId` | The stable id of a message queued for an event. |

## License

[MIT](https://github.com/thomasfosterau/effect-connect/blob/trunk/LICENSE.md)
