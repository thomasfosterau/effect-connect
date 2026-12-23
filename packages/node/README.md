# @thomasfosterau/effect-connect-node

Node.js transports for [`@thomasfosterau/effect-connect`](https://github.com/thomasfosterau/effect-connect): the `TcpConnector` the core's SMTP and IMAP clients open connections through, over `node:net` and `node:tls`. Bun and Deno work too.

> [!WARNING]
> Experimental and pre-1.0, largely written with Claude Code; the API may change without notice.

## Install

```bash
pnpm add @thomasfosterau/effect-connect @thomasfosterau/effect-connect-node effect
```

## Usage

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

| Entry | What it is |
| --- | --- |
| `.` / `./NodeTcpConnector` (`layer`) | The core's `TcpConnector` over `node:net` and `node:tls`, with verified TLS and STARTTLS. |

See the [SMTP guide](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/core.md#mail-over-smtp) and the [IMAP guide](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/core.md#reading-mail-over-imap).

## License

[MIT](https://github.com/thomasfosterau/effect-connect/blob/trunk/LICENSE.md)
