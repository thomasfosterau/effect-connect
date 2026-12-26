---
"@thomasfosterau/effect-ical": minor
---

Stop a line break in a value from adding content lines to the output. Before, a `summary`, `url` or `organizer` taken from user input could add attendees or whole events to an invite.

- `Calendar.encode`, `Event.encode` and `Todo.encode` escape TEXT values and fold long lines, as the root `encode` does. They also write every property that is set: `Event.encode` left out `RDATE` and `EXDATE`, and `Calendar.encode` wrote only a few properties of each event and to-do. `Calendar.encode` now writes them in the root encoder's order.
- Every encoder refuses a line break in a value that is not TEXT (`URL`, `ORGANIZER`, `TEL`, dates, `extra` lines), and a line break or delimiter in a property, parameter, group or component name. `encode`, `encodeResult` and `encodeSync` report an `EncodeError`, `VCard.encode` a `VCardEncodeError`. The pipeable encoders declare no error, so there it is a defect, and `ContentLine.format` throws a `ContentLineError`.
- `ContentLine.formatResult` is new: `format`, returning a `Result`.
- `CRLF` and a lone `CR` in a TEXT or parameter value are written as one escaped newline. Before, the `CR` was written raw.
- Folding is much faster on long lines; its output is unchanged.

If you escaped values yourself before passing them to the pipeable encoders, stop: they would now be escaped twice.
