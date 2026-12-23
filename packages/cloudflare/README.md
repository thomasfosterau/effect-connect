# @thomasfosterau/effect-connect-cloudflare

Cloudflare Workers transports for [`@thomasfosterau/effect-connect`](https://github.com/thomasfosterau/effect-connect): the `TcpConnector` the core's SMTP and IMAP clients open connections through, over `cloudflare:sockets`.

> [!WARNING]
> Experimental and pre-1.0, largely written with Claude Code; the API may change without notice.

## Install

```bash
pnpm add @thomasfosterau/effect-connect @thomasfosterau/effect-connect-cloudflare effect
```

## Usage

```ts
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Smtp from "@thomasfosterau/effect-connect/Smtp";
import { CloudflareTcpConnector } from "@thomasfosterau/effect-connect-cloudflare";

const EmailLive = Smtp.layerEmailService({
  host: "smtp.fastmail.com",
  auth: {
    mechanism: "plain",
    username: "ada@example.com",
    password: Redacted.make("app-password"),
  },
}).pipe(Layer.provide(CloudflareTcpConnector.layer()));
```

| Entry | What it is |
| --- | --- |
| `.` / `./CloudflareTcpConnector` (`layer`) | The core's `TcpConnector` over `cloudflare:sockets`, with verified TLS and STARTTLS. |

See the [package guide](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/cloudflare.md) and the guides to [SMTP](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/core.md#mail-over-smtp) and [IMAP](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/core.md#reading-mail-over-imap).

## License

[MIT](https://github.com/thomasfosterau/effect-connect/blob/trunk/LICENSE.md)
