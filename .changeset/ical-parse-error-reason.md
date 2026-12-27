---
"@thomasfosterau/effect-ical": minor
---

Give `ParseError` a `reason`, so that code can tell a missing `VERSION` from a line that is not a content line without reading the message. It is one of `NoCalendar`, `UnclosedCalendar`, `InvalidLine`, `TooDeep`, `MissingVersion`, `UnsupportedVersion`, `MissingProdid`, `UnsupportedCalscale` and `InvalidJson`.

**Breaking** only for code that makes a `ParseError` itself: `reason` is required.
