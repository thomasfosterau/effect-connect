---
"@thomasfosterau/effect-ical": minor
---

Add `parseStream`, which parses a calendar from a `Stream` of text and emits each component as soon as it is complete.

Only the component being read is held in memory, so a feed of any size can be read. Each `CalendarPart` is the calendar's own properties (`Calendar`), a component of a type the model has a list for (`Component`), or any other component (`Unknown`). They hold what `parse` returns for the same text, except that `VERSION` and `PRODID` must come before the first component.
