---
"@thomasfosterau/effect-ical": minor
---

Type the rest of RFC 5545 and RFC 7986: `SEQUENCE`, `CREATED`, `LAST-MODIFIED`, `RECURRENCE-ID`, `RELATED-TO`, `ATTACH`, `COMMENT`, `CONTACT`, `REQUEST-STATUS`, `COLOR` and `IMAGE` on events, to-dos and journal entries; `TRANSP`, `GEO`, `RESOURCES` and `CONFERENCE`; the properties to-dos, journal entries, free/busy, time zone observances and alarms lacked; and the RFC 7986 properties of a calendar. The builders and the `Event`, `Todo` and `Calendar` modules have setters for them.

**What the parser returns for these properties changes:**

- They leave `extra`. A property is in its field or in `extra`, never both.
- `event["recurrence-id"]`, `["related-to"]`, `["request-status"]` and `calendar.extra`'s `REFRESH-INTERVAL` are now `recurid`, `related`, `rstatus` and `refresh`.
- `attach` (but not an alarm's), `comment` (all but a time zone's), `contact` (but not free/busy's), `related`, `rstatus`, `image`, `conference` and `resources` are arrays.
- `geo` is `{ lat, lon }` and `freebusy` an array of `{ type, periods }`, as their types always said. A malformed one stays in `extra`.
- An untyped property named like a field of the model (`ALARMS`, `COMPONENTS`) no longer fills that field.

The encoder adds the `VALUE` parameter RFC 7986 requires on `IMAGE`, `CONFERENCE`, `SOURCE` and `REFRESH-INTERVAL` when a component's `parameters` do not give one.
