---
"@thomasfosterau/effect-ical": minor
---

Reading and writing vCard 3.0 understands `X-APPLE-OMIT-YEAR`: a birthday without a year is `BDAY:--0502` in the model, not one in 1604, and is written to 3.0 as Apple does. `TimeZone.named` knows `tzone://Microsoft/Utc`, which Exchange writes for UTC.
