---
"@thomasfosterau/effect-ical": minor
---

Add `parseStream` and `VCard.parseStream`, which parse a `Stream` of text and emit each component or card as soon as it is complete.

Only the component or card being read is held in memory, so a feed or an address book of any size can be read.

- `parseStream` emits `CalendarPart`s: the calendar's own properties (`Calendar`), a component of a type the model has a list for (`Component`), or any other component (`Unknown`). They hold what `parse` returns for the same text, except that `VERSION` and `PRODID` must come before the first component.
- `VCard.parseStream` emits the cards that `VCard.parse` returns.
