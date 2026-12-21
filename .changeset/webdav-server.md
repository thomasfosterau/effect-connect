---
"@thomasfosterau/effect-connect": minor
---

Add `./WebDavServer`: a WebDAV server over a `DavStore`, as `HttpRouter` routes or a request handler. It serves class 1, locks (class 2) and collection sync when the store keeps them, enforces lock tokens, and runs an authorization hook before every store call. `./WebDav` gains the server-side codecs (PROPFIND, PROPPATCH, LOCK and sync-collection bodies, multistatus and error bodies, the `If` and `Timeout` headers).
