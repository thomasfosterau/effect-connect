---
"@thomasfosterau/effect-connect": patch
"@thomasfosterau/effect-connect-resend": patch
"@thomasfosterau/effect-connect-twilio": patch
---

Apply Effect v4 idioms across the core and the providers. No public signature or serialised shape changes.

- `truncateUpstreamBody` counts code points, so a vendor body cut at `UPSTREAM_BODY_LIMIT` never ends in half a surrogate pair.
- Every channel's send and validation errors are built from one shared field set; their tags and encoded JSON are unchanged.
- Resend redacts its API key from a rejection body that echoes it, as Twilio already does for its token.
- Resend's and Twilio's request spans carry `effect_connect.provider` and `http.response.status_code`, never a recipient, subject or body.
