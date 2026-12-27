---
"@thomasfosterau/effect-ical": minor
---

**Breaking (types only):** make the properties optional that `parse` does not check. The types promised them, but a file may lack them, so code that trusted the types could crash.

- `VEvent.dtstart`
- `VFreeBusy.dtstart` and `VFreeBusy.dtend`
- `VTimezone.tzid`, and the `dtstart`, `tzoffsetfrom` and `tzoffsetto` of an `Observance`
- `VAlarm.action` and `VAlarm.trigger`

They also promised that `status`, `class`, `transp` and the `action` of an alarm are one of the values of RFC 5545. These can now be any string, and editors still suggest the known ones.

What the parser returns and the encoder writes is unchanged. `TimeZone.fromVTimezone` now fails for a definition without a `TZID`.

To migrate, handle `undefined` where you read one of the optional properties, and any other string where you pass one of those values on as its narrow type. `Conformance` says what a calendar lacks.
