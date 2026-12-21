# @thomasfosterau/effect-connect-node

Node.js transports for the core: `NodeTcpConnector.layer()` is the core's `TcpConnector` over `node:net` and `node:tls` (through `@effect/platform-node-shared`'s `NodeSocket`), which SMTP needs. Bun and Deno provide the same modules. Peers: `effect`.

## Boundary

Imports the core's `TcpConnector` and `@effect/platform-node-shared` only; never a provider. Protocols (SMTP, IMAP) stay in the core, over the port: this package only opens connections.

## Invariants

- **TLS is verified**: implicit TLS and STARTTLS check the server's certificate against the system's trust store and its host name (`servername` is the host). There is no option to turn verification off.
- **Node only**: nothing here runs on Workers; a Worker's connector is `cloudflare:sockets`, in its own package.
