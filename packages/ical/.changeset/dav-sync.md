---
"@thomasfosterau/effect-ical": minor
---

Add `DavSync`, which keeps a copy of a calendar or address book up to date. `sync` gives a stream of batches, each with what changed, what is gone and the state to store. It uses `sync-collection` (RFC 6578) and falls back to a full list when the token has expired, or to comparing ETags where the server does not have it. `WebDav` gains `normalizeUrl`, a key for URLs, and `resolveUrl`.

It is only at its own subpath, `@thomasfosterau/effect-ical/DavSync`, and needs the optional peer `@thomasfosterau/effect-xml`.
