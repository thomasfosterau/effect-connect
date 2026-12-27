---
"@thomasfosterau/effect-ical": minor
---

Add `DavLock`, at its own subpath: `withLock` runs a program while it has a lock on a WebDAV resource, refreshes the lock, and gives it back. `WebDav` fails with `DavLocked` for status 423. `CalDav.searchPrincipals` finds people on the server. `DavXml` reads `owner`, `acl`, `principalCollections` and `lockDiscovery`.
