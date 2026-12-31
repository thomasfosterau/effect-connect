---
"@thomasfosterau/effect-connect-alchemy-cloudflare": patch
"@thomasfosterau/effect-connect-cloudflare-email": patch
"@thomasfosterau/effect-connect-cloudflare": patch
"@thomasfosterau/effect-connect": patch
"@thomasfosterau/effect-ical": patch
"@thomasfosterau/effect-connect-l10n": patch
"@thomasfosterau/effect-connect-microsoft-graph": patch
"@thomasfosterau/effect-connect-mjml": patch
"@thomasfosterau/effect-connect-node": patch
"@thomasfosterau/effect-connect-react-email": patch
"@thomasfosterau/effect-connect-resend": patch
"@thomasfosterau/effect-connect-twilio": patch
"@thomasfosterau/effect-connect-webpush": patch
---

Bundlers now drop the parts of the library an app doesn't use: `dist/` has one file per module, and the calls each makes while loading are marked pure.
