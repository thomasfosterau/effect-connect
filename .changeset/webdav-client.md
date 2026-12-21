---
"@thomasfosterau/effect-connect": minor
---

Add `./WebDavClient`: a WebDAV client for one collection over `effect/http`, with guarded writes, copy, move, locks and collection sync (`sync`, and `changes` as a stream), failing with a `WebDavError` whose `reason` says what went wrong.
