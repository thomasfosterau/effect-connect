---
"@thomasfosterau/effect-connect": minor
---

Add `./ICalendar`, an iCalendar (RFC 5545) codec with typed TEXT and DATE / DATE-TIME readers, and `./CalDav`, a CalDAV client over `WebDavClient`: discovery, calendar listing, `calendar-query` and `calendar-multiget` reports, free-busy, new calendars by extended `MKCOL` (or `MKCALENDAR`), and calendar objects as iCalendar. `WebDavClient`'s `Client` gains `report`, `resolve` and `url`, and `mkcol` takes a body and a method.
