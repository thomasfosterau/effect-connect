---
"@thomasfosterau/effect-connect": minor
"@thomasfosterau/effect-connect-resend": patch
---

`Email.EmailAddress` is stricter: the local part must be an unquoted dot-string (`atext` words joined by single dots, non-ASCII allowed) and the domain dotted labels of letters, digits and inner hyphens (IDN labels in Unicode allowed). Addresses holding whitespace, control characters or an address-list special (`<`, `>`, `,`, `;`, `:`, `"`, `(`, `)`, `[`, `]`, `\`), quoted local parts, domain literals (`a@[192.0.2.1]`), and leading, trailing or doubled dots now fail to decode, so an address can't smuggle a second recipient into a provider's header.

Migration: an address that decoded before and now fails is one no supported provider accepts as a single mailbox. If you decode user input, surface the `EmailValidationError` as before; if you build messages from stored addresses, re-validate them with `Schema.decodeUnknownEffect(Email.EmailAddress)` before relying on them.

The core gains `Email.formatAddress`, the `Name <address>` writer that quotes a display name that isn't a plain phrase; Resend's `formatAddress` is now that function, unchanged in behaviour.
