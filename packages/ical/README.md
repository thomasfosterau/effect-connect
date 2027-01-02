# `@thomasfosterau/effect-ical`

iCalendar ([RFC 5545](https://datatracker.ietf.org/doc/html/rfc5545)) and vCard ([RFC 6350](https://datatracker.ietf.org/doc/html/rfc6350)) for [Effect](https://effect.website): a typed object model, a parser and encoder, fluent builders and pipeable `Calendar` / `Event` / `Todo` modules, recurrence, time zones, scheduling messages, and CalDAV and CardDAV clients and a server. Created using Claude Code; the API is in flux, so expect breaking changes.

## Install

```bash
pnpm add @thomasfosterau/effect-ical @thomasfosterau/effect-parse effect
```

`effect` (`^4.1.0`) and `@thomasfosterau/effect-parse` (0.6.2 to 0.11) are required peer dependencies. The WebDAV modules also need `@thomasfosterau/effect-xml` (0.8 or 0.9), an optional peer; 0.9 needs effect-parse 0.7 or newer. Node.js 22 or newer. ESM only.

## Example

```ts
import { Encoder, Parser } from "@thomasfosterau/effect-ical";
import * as Effect from "effect/Effect";

const text = Encoder.encodeSync({
  component: "VCALENDAR",
  version: "2.0",
  prodid: { value: "-//Example Corp//Example App//EN" },
  events: [
    {
      component: "VEVENT",
      dtstart: { value: "20240115T100000Z" },
      summary: { value: "Team standup" },
    },
  ],
});

const summary = Parser.parse(text).pipe(
  Effect.map((calendar) => calendar.events?.[0]?.summary?.value),
);
```

## Entry points

The entry point `.` exports these namespaces, each also a subpath of its own (`./Event`, …).

| Export | Purpose |
| --- | --- |
| `Model`, `Parser`, `Encoder` | The plain object model, and text to and from it, all at once or as a stream. |
| `Builder` | Chainable builders for the object model. |
| `Calendar`, `Event`, `Todo` | Pipeable constructors and setters. |
| `VCard` | vCard 4.0, and reading and writing older versions. |
| `Value`, `Recurrence`, `TimeZone`, `FreeBusy` | Typed dates, durations and rules; when events happen; what a `TZID` means; when someone is busy. |
| `Itip` | Invitations and their answers (RFC 5546). |
| `JCal`, `JCard` | Both formats as JSON. |
| `Conformance`, `ContentLine` | Opt-in checks, and the line syntax both formats share. |

These are only subpaths:

| Subpath | Purpose |
| --- | --- |
| `./WebDav`, `./DavXml`, `./DavAuth`, `./DavDiscovery` | A WebDAV client, its XML bodies, sign-in, and finding a user's account. |
| `./CalDav`, `./CardDav`, `./DavSync`, `./DavLock` | Calendars and address books on a server, keeping a copy of one, and locks. |
| `./DavServer`, `./DavStorage` | A CalDAV and CardDAV server for `effect/http`, and where it keeps what it serves. |
| `./CalendarFeed` | Serves a calendar to subscribe to. |

The [core](https://github.com/thomasfosterau/effect-connect/tree/trunk/packages/core#readme) has smaller `ICalendar`, `VCard`, `WebDavClient`, `CalDav` and `CardDav` modules of its own. The types of the two packages are not interchangeable.

## Documentation

- [Calendar and contacts reference](https://github.com/thomasfosterau/effect-connect/blob/trunk/docs/ical.md)
- [Repository README](https://github.com/thomasfosterau/effect-connect/blob/trunk/README.md)

## License

MIT
