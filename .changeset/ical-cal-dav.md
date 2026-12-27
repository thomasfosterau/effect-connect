---
"@thomasfosterau/effect-ical": minor
---

Add `CalDav`, a CalDAV client on top of `WebDav`: `listCalendars`, `makeCalendar` and `updateCalendar`; `getObject`, `getObjects`, `queryObjects` and `freeBusy`; `createObject` and `updateObject`, which never replace an object that has changed; and `splitByUid`, which splits an exported calendar into the objects a server stores. It is only at its own subpath, `@thomasfosterau/effect-ical/CalDav`, and needs the optional peer `@thomasfosterau/effect-xml`.

`DavXml` gains `calendarDescription`, `calendarOrder` and `calendarTimezone`.
