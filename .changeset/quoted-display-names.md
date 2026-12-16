---
"@thomasfosterau/effect-connect": minor
"@thomasfosterau/effect-connect-resend": patch
---

Display names can no longer add a recipient. The Resend provider now writes a display name that isn't a plain phrase (one holding `,`, `<`, `;`, `"`, `.` and the like) as an RFC 5322 quoted-string, escaping `\` and `"`, so `a, b <c@d.e>` stays one address; control characters in a name become spaces, and an empty name gives the bare address. The core's `Recipient.name` is now the new `DisplayName` schema, which rejects control characters (CR, LF, tab, the rest of Unicode `Cc`) and U+2028 / U+2029: a message whose decoded recipient name holds one now fails with `EmailValidationError` instead of decoding.
