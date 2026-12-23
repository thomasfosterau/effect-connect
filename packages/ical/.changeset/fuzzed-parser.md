---
"@thomasfosterau/effect-ical": patch
---

Fix three parser and encoder bugs found by fuzzing:

- Parsing takes linear time when components are not closed. A calendar of a few hundred bytes with nested unclosed components could take minutes.
- Components nested more than 100 levels deep fail with a `ParseError` instead of overflowing the stack.
- Encoding a parsed component that lacks a required property (an event without `DTSTART`) leaves the property out instead of writing `DTSTART:undefined`.
