---
"@thomasfosterau/effect-connect": patch
---

`EmailText.fromHtml`, `VCard.parse` and `ICalendar.parse` take time in proportion to their input, however malformed it is. In `fromHtml`, an unclosed comment now runs to the end of the markup, a link opened inside another closes it, an unquoted `<` ends a tag, and list indentation stops at 16 levels.
