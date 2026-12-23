# `@thomasfosterau/effect-connect-cloudflare`

Detail for the [package README](../packages/cloudflare/README.md). This package implements the [core](./core.md)'s `TcpConnector` port on Cloudflare Workers, over the runtime's `cloudflare:sockets`. On Node, use [`effect-connect-node`](./node.md).

## The connector

`CloudflareTcpConnector.layer(options?)` is a `Layer<TcpConnector>`. A connection with `tls` is TLS from its first byte; one without is plain TCP, which the reader's `upgrade` turns into TLS (STARTTLS). `openTimeout` bounds the connection and its handshake (30 seconds by default).

- **TLS**: Workers verifies the certificate against public certificate authorities and the host connected to, and has no option to change that. An upgrade that names another server, or brings its own certificates, fails instead of ignoring them. A server with a private certificate authority can't be reached.
- **Ports**: Workers can't connect to port 25. Submit mail on 465 or 587.
- **Requests**: a socket belongs to the request that opened it. `Smtp` opens one per message, so its layer can be built anywhere; open an `Imap` session inside the handler that uses it.
- **Loading**: `cloudflare:sockets` is imported when a connection is opened, so the package loads outside Workers, where connecting fails.

The core's `./Smtp` and `./Imap` run over it: see [Mail over SMTP](./core.md#mail-over-smtp) and [Reading mail over IMAP](./core.md#reading-mail-over-imap).
