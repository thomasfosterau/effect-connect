---
"@thomasfosterau/effect-ical": minor
---

Add `DavXml`, the XML bodies of WebDAV, CalDAV, CardDAV and collection sync: `parseMultistatus` and `parseError` read responses, `propfind`, `propertyUpdate`, `mkcol`, `mkcalendar` and the `REPORT` writers write requests, and `readProperty` decodes common properties (`getEtag`, `resourceType`, `calendarHomeSet`, …). It does no I/O.

It is only at its own subpath, `@thomasfosterau/effect-ical/DavXml`, and needs `@thomasfosterau/effect-xml`, a new **optional** peer dependency. If you do not import it, you need not install anything.
