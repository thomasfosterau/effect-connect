---
"@thomasfosterau/effect-ical": minor
---

**Breaking:** every typed field of the iCalendar model is a `Model.Property`, `{ value, parameters? }`, as in `VCard`. A component no longer has a separate `parameters` map, and `Model.FieldParameters` is gone.

| Before | Now |
| --- | --- |
| `event.summary` | `event.summary?.value` |
| `event.parameters?.dtstart?.[0]` | `event.dtstart?.parameters` |
| `event.attendee?.[0]`, `event.parameters?.attendee?.[0]` | `event.attendee?.[0]?.value`, `event.attendee?.[0]?.parameters` |
| `event.categories` | `event.categories?.flatMap(({ value }) => value)`: one list for each line |
| `{ component: "VEVENT", dtstart: "20240115" }` | `{ component: "VEVENT", dtstart: { value: "20240115" } }` |
| `event["x-custom"]` | the line in `event.extra` |

- `component` and the calendar's `version` stay plain. Parameters of a `VERSION` line are not kept.
- The builders take a `Property` wherever they take a text, for a line with parameters such as `TZID`. Their own setters, and the pipeable `Event`, `Todo` and `Calendar`, otherwise work as before.
- The `organizer`, `attendee` and `url` of `FreeBusy.make` are properties too, without a `parameters` option.
- Several `CATEGORIES` or `RESOURCES` lines are written back as several lines, each with its parameters.
- An empty TEXT property, such as `LOCATION:`, is written back instead of left out.

The new `Attendee` module reads an `ATTENDEE` or `ORGANIZER` as an object with `cn`, `role`, `partstat`, `rsvp` and the other parameters as fields, and makes the property from one.
