---
"@thomasfosterau/effect-ical": minor
---

**Breaking:** effect-ical's root entry exports only namespaces, as Effect itself does. The object model, parser, encoder and builders, which it exported by name, are now four modules, each also a subpath of its own:

- `Parser`: `parse`, `parseResult`, `ParseError`, `parseStream`, `CalendarPart`
- `Encoder`: `encode`, `encodeResult`, `encodeSync`, `EncodeError`
- `Builder`: `createCalendar`, `createEvent`, `createTodo`, `CalendarBuilder`, `EventBuilder`, `TodoBuilder`, `BuildError`, `BuiltEvent`
- `Model`: the types, such as `VCalendar` and `VEvent`

To migrate, replace `import { parse, type VCalendar } from "@thomasfosterau/effect-ical"` with `import { Parser, type Model } from "@thomasfosterau/effect-ical"`, and write `Parser.parse` and `Model.VCalendar`.
