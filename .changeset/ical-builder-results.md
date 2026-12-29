---
"@thomasfosterau/effect-ical": minor
---

**Breaking:** the builders report a missing property in their types instead of throwing.

- `build()` of an event or a calendar returns a `Result` with a `BuildError`. The new `buildUnsafe()` returns the value and throws, as `build()` did.
- `CalendarBuilder.event(fn)` no longer throws for an event without a `dtstart`. The calendar's `build()` fails with that error.
- `toICalEffect()` can fail with a `BuildError`. Before, it threw.
- An event from a builder has the type `BuiltEvent`, in which `dtstart` is always there.
- `build()` of a to-do is unchanged, because it cannot fail.

To migrate, handle the `Result` (for example with `Effect.fromResult(builder.build())`), or call `buildUnsafe()` where you know that the value is complete.
