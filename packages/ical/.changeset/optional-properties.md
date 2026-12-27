---
"@thomasfosterau/effect-ical": minor
---

**Breaking (types only):** make the properties optional that `parse` does not check. The types promised them, but a file may lack them, so code that trusted the types could crash.

- `VEvent.dtstart`
- `VFreeBusy.dtstart` and `VFreeBusy.dtend`
- `VTimezone.tzid`, and the `dtstart`, `tzoffsetfrom` and `tzoffsetto` of an `Observance`
- `VAlarm.action` and `VAlarm.trigger`

What the parser returns and the encoder writes is unchanged. `TimeZone.fromVTimezone` now fails for a definition without a `TZID`.

To migrate, handle `undefined` where you read one of these. `Conformance` says what a calendar lacks.
