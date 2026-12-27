---
"@thomasfosterau/effect-ical": minor
---

Add `DavServer`, a CalDAV and CardDAV server for a route of `effect/http`, and `DavStorage`, the service where it keeps calendars and address books, with one in memory (`DavStorage.layerMemory`). It makes and changes collections, stores objects with ETags after checking them, and answers searches, busy times, multigets and `sync-collection`. They are only at their own subpaths, `@thomasfosterau/effect-ical/DavServer` and `@thomasfosterau/effect-ical/DavStorage`, and need the optional peer `@thomasfosterau/effect-xml`.
