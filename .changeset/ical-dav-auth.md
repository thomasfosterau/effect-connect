---
"@thomasfosterau/effect-ical": minor
---

Add `DavAuth`, sign-in for WebDAV servers as transforms of the `HttpClient` of `effect/http`: `basic`, `bearer` (with a refresh after a 401) and `digest`. Each signs in only to the hosts you name, over HTTPS unless you name an `http://` origin. It is only at its own subpath, `@thomasfosterau/effect-ical/DavAuth`.
