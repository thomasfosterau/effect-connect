---
"@thomasfosterau/effect-ical": minor
---

Read names in any case, and make `Calendar.decode` read what `parse` reads.

- Component names are case-insensitive, as RFC 5545 says. `BEGIN:vevent` … `END:VEVENT` is now an event; before, it was dropped or kept as an unknown component. The name of an unknown component is upper-cased, as property names are.
- `Calendar.decode` uses the root parser instead of its own line reader. It now handles folded lines, parameters (`NAME;LANGUAGE=en:Team`), escaped text and lower-case names, and no longer takes an event's `DESCRIPTION` for the calendar's.
- `Calendar.decode` now fails where `parse` does: on a missing `VERSION`, a line without a `:`, or a calendar that is never closed. Error messages are the parser's. A `CALSCALE` other than `GREGORIAN` is a `ParseError` instead of a defect, and `gregorian` in any case is accepted.
- Parsing is a little faster: looking up a property name no longer scans a list.
