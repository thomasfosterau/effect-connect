# `@thomasfosterau/effect-connect-node`

Detail for the [package README](../packages/node/README.md). This package implements the [core](./core.md)'s `TcpConnector` port on Node's `node:net` and `node:tls`, through `@effect/platform-node-shared`'s `NodeSocket`. Bun and Deno provide the same modules.

## The connector

`NodeTcpConnector.layer(options?)` is a `Layer<TcpConnector>`. A connection with `tls` is `tls.connect`, verified against the system's trust store with the host as `servername`; one without is `net.connect`, which the reader's `upgrade` turns into TLS in place (STARTTLS), verified the same way. `openTimeout` bounds the connection and its handshake (30 seconds by default). There is no option to skip certificate verification.

The core's `./Smtp` and `./Imap` run over it: see [Mail over SMTP](./core.md#mail-over-smtp) and [Reading mail over IMAP](./core.md#reading-mail-over-imap).
