---
"@thomasfosterau/effect-ical": minor
---

Add `TimeZone`, which finds what a `TZID` means: `TimeZone.toUtc` gives the instant of a `Value.DateTime` and `TimeZone.fromUtc` the wall-clock time of an instant. A `TZID` is looked up in the calendar's own `VTIMEZONE`s (`TimeZone.withCalendar`), then by its IANA or Windows name.
