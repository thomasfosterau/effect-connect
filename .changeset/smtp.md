---
"@thomasfosterau/effect-connect": minor
"@thomasfosterau/effect-connect-node": minor
---

Add `./TcpConnector`, the port the core's TCP protocols open connections through, and `./Smtp`, an SMTP submission client (RFC 5321, STARTTLS, `AUTH PLAIN` / `LOGIN` / `XOAUTH2`) with `layerEmailService`, an `EmailService` that submits the core's MIME. Add `@thomasfosterau/effect-connect-node`, whose `NodeTcpConnector.layer()` implements the port over `node:net` and `node:tls`.
