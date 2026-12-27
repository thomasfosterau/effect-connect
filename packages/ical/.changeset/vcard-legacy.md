---
"@thomasfosterau/effect-ical": minor
---

`VCard.parse` and `VCard.parseResult` read vCard 3.0 and 2.1 cards, which failed before, into the vCard 4.0 model. The new optional `sourceVersion` field says which version a card was read from.
