---
"@thomasfosterau/effect-ical": minor
---

Add `Value`, the value types of RFC 5545 §3.3 as Effect Schemas: dates, date-times, durations, periods, UTC offsets, recurrence rules, booleans, integers and floats. It is also at its own subpath, `@thomasfosterau/effect-ical/Value`.

- `Value.readDates(event, "DTSTART")` reads a date property with its `TZID` and `VALUE`, and `Value.read` any other property with a schema. A `ValueError` names the property and the text that failed.
- `Value.formatDate` gives the text and parameters to write a date with.
- `Value.DateAndOrTimeFromString`, `Value.TimestampFromString` and `Value.LanguageTag` cover the types that only vCard has, such as a `BDAY` of `--0412`.
- The object model does not change: it keeps every value as text.

`Conformance.validate` now also reports a date that does not exist, such as 30 February.
