# @thomasfosterau/effect-connect-cloudflare

Cloudflare Workers transports for the core: `CloudflareTcpConnector.layer()` is the core's `TcpConnector` over `cloudflare:sockets`, which SMTP and IMAP need. Peers: `effect`.

## Boundary

Imports the core's `TcpConnector` only; never a provider. Protocols (SMTP, IMAP) stay in the core, over the port: this package only opens connections. The email provider over a `send_email` binding is `effect-connect-cloudflare-email`.

## Invariants

- **TLS is verified by the runtime** against the host dialled, and an upgrade option Workers would ignore (`servername` other than the host, `ca`, `rejectUnauthorized`, …) fails the upgrade.
- **Nothing is written in plain after an upgrade starts**: the plain connection is dropped first, so a failed handshake leaves no connection to write to.
- **`cloudflare:sockets` is imported when dialling**, never at the top of a module, so docgen and Node tests can load the package. `internal/cloudflareSockets.d.ts` declares the part used; there is no dependency on `@cloudflare/workers-types`.
- **A change here is done only when `tests/workerd` passes**: its `smtp` Worker sends over real STARTTLS and implicit TLS, and is refused by a wrong certificate name.
