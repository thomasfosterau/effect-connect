---
"@thomasfosterau/effect-ical": minor
---

**Breaking:** report a value that is not safe to write as a typed error everywhere. A line break in a `url` or an `organizer` is what bad form input looks like, so it should be in the type.

- `Event.encode`, `Todo.encode` and `Calendar.encode` fail with an `EncodeError`. Before, their type had no error.
- `ContentLine.format` returns a `Result<string, ContentLineError>`. Before, it returned the string.

To migrate, handle `EncodeError` (for example with `Effect.catchTag("EncodeError", …)`, or `Effect.orDie` for values you trust), and read the text of `ContentLine.format(line)` with `Result.match`, or with `Result.getOrThrow` for a line you trust.
