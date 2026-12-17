---
"@thomasfosterau/effect-connect": minor
"@thomasfosterau/effect-connect-resend": minor
---

Add `Mime`, which serialises an `EmailMessage` as RFC 5322 / MIME bytes (alternative, related and mixed parts, quoted-printable bodies, RFC 2047 and RFC 2231 encoding, CRLF line ends, no `Bcc`), and `Preview.layerFiles(directory)`, a development `EmailService` that writes each message to `<message-id>.eml`. An attachment can now carry a `contentId`, which makes it inline; Resend sends it as `content_id`.
