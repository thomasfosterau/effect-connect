---
"@thomasfosterau/effect-ical": minor
---

Add `WebDav`, a WebDAV client as an Effect service: `propfind`, `proppatch`, `report`, `mkcol`, `get`, `put`, `delete`, `copy`, `move`, `options`, and `execute` for any other method. It sends its requests with the `HttpClient` you provide, fails with an error for each kind of refusal (`DavNotFound`, `DavPreconditionFailed`, …), and has `isSameUrl` to compare URLs however they are percent-encoded.

It is only at its own subpath, `@thomasfosterau/effect-ical/WebDav`, and needs the optional peer `@thomasfosterau/effect-xml`.
