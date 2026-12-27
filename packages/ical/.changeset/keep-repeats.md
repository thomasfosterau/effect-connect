---
"@thomasfosterau/effect-ical": minor
---

Keep every line of a property that repeats. When a component repeats a property that the model holds once, such as `DESCRIPTION` in a `VJOURNAL`, `TZNAME`, or `ATTACH` in an alarm, the field now holds the first line with a value, and the others are in `extra`. Before, the field held the last line and the others were lost.

`Conformance.validate` now reports a typed property that repeats when RFC 5545 forbids it.
