---
"@thomasfosterau/effect-connect": patch
---

**Security:** `Smtp.send` and `Smtp.dotStuff` write a bare CR or LF in the message as CRLF. They passed it through, so on a server that ends a message at `\n.\r\n`, the author of a message you forward could have sent another one from your account. `Smtp.layerEmailService` was not affected.
