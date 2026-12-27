---
"@thomasfosterau/effect-ical": minor
---

Read and write every TEXT property as TEXT.

`UID`, `PRODID`, `TZID`, `VERSION`, `CALSCALE`, `METHOD`, `ACTION`, `STATUS` and `CLASS` are now unescaped when read and escaped when written, as `SUMMARY` and the others already were.

- A `VTIMEZONE` with `TZID:Canberra\, Melbourne` now has the `tzid` `Canberra, Melbourne`, the same text as the `TZID` parameter that refers to it.
- A `UID` that holds a comma or a semicolon reads as the application wrote it.
- Pass these values without escapes: a value that you escaped yourself is now escaped twice.
- A line break in one of them is written as `\n` instead of failing with an `EncodeError`.
