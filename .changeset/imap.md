---
"@thomasfosterau/effect-connect": minor
---

Add `./Imap`, an IMAP client (RFC 3501, implicit TLS or STARTTLS, `LOGIN` / `AUTHENTICATE PLAIN` / `XOAUTH2`) over a `TcpConnector`: mailboxes with their roles, typed search, message metadata and bodies by UID, flags, copy, move, expunge, append, and `idle` to wait for new mail.
