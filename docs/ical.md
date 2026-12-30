# `@thomasfosterau/effect-ical`

Detail for the [package README](../packages/ical/README.md): iCalendar and vCard, and the servers that keep them.

The package root exports each module as a namespace, and each is also a subpath of its own (`@thomasfosterau/effect-ical/Parser`). These are only subpaths: [`DavXml`](#webdav-xml-davxml), [`WebDav`](#webdav-client-webdav), [`CalDav`](#calendars-on-a-server-caldav), [`CardDav`](#address-books-carddav), [`DavSync`](#keeping-a-copy-davsync), [`DavLock`](#locks-on-a-server-davlock), [`DavAuth`](#webdav-sign-in-davauth), [`CalendarFeed`](#a-feed-to-subscribe-to-calendarfeed), [`DavDiscovery`](#server-discovery-davdiscovery), and [`DavServer` and `DavStorage`](#a-server-davserver-and-davstorage).

- Components: `VEVENT`, `VTODO`, `VJOURNAL`, `VFREEBUSY`, `VTIMEZONE` (with `STANDARD` / `DAYLIGHT`) and `VALARM`.
- The encoder escapes TEXT values, folds lines at 75 octets (UTF-8, never splitting a character) and writes CRLF; the parser unfolds lines and collects repeatable properties (`ATTENDEE`, `CATEGORIES`, `RDATE`, `EXDATE`) into arrays.
- TEXT values round-trip through `Encoder` and `Parser`. Other values stay verbatim strings: dates, durations and recurrence rules are decoded only by [`Value`](#typed-values-value).
- Only what `Parser` checks is required in the types: `VERSION` and `PRODID`. Any other property may be missing from a file, also the `DTSTART` of an event, which a message such as a `CANCEL` need not have. [`Conformance`](#conformance-checks-conformance) says what is missing. `status`, `class`, `transp` and the `action` of an alarm may be a value that RFC 5545 does not name.
- Failures are tagged errors (`Parser.ParseError`, `Encoder.EncodeError`, `Builder.BuildError`).

## Parsing

| Export | Signature | Notes |
| --- | --- | --- |
| `Parser.parse` | `(text: string) => Effect<VCalendar, ParseError>` | Runs when the Effect runs. |
| `Parser.parseResult` | `(text: string) => Result<VCalendar, ParseError>` | The same parse, synchronously. |
| `Parser.ParseError` | tagged error, `_tag: "ParseError"`, `reason`, `message`, optional `line` / `column` | No `VCALENDAR`, an unclosed calendar, a line without `:`, a missing or non-`2.0` `VERSION`, or a missing `PRODID`. For a line without `:` or an unclosed component, `line` and `column` (1-based) locate the offending line or the component's `BEGIN` line. `reason` says which it is for code: `NoCalendar`, `UnclosedCalendar`, `InvalidLine`, `TooDeep`, `MissingVersion`, `UnsupportedVersion`, `MissingProdid`, `UnsupportedCalscale` (`Calendar.decode`) or `InvalidJson` (`JCal`). |

Text before the first `BEGIN:VCALENDAR` and after its `END:VCALENDAR` is ignored. Nothing inside it is lost: every component keeps the properties it does not type (`X-` and other IANA properties) in `extra`, as `ContentLine` values in their original order with raw values and parameters, and the sub-components of a type it does not hold (`VAVAILABILITY`, an `X-` component, a `VALARM` in a `VJOURNAL`) in `components`, verbatim as `UnknownComponent`s. Component names match whatever their case (`BEGIN:vevent`), and an unknown component's name is upper-cased. Property names become lower-cased fields (`PERCENT-COMPLETE` → `percent`, `LAST-MODIFIED` → `lastmod`, `RECURRENCE-ID` → `recurid`, `RELATED-TO` → `related`, `REQUEST-STATUS` → `rstatus`, `REFRESH-INTERVAL` → `refresh`), each a `Property`: `{ value, parameters? }`. `PRIORITY`, `PERCENT-COMPLETE`, `REPEAT` and `SEQUENCE` become numbers when they are integers. `GEO` becomes `{ lat, lon }`, and each `FREEBUSY` line `{ type, periods }`; one that is malformed stays in `extra`. TEXT values (`UID`, `SUMMARY`, `DESCRIPTION`, `LOCATION`, `STATUS`, `CLASS`, `ACTION`, `COMMENT`, `CONTACT`, `RELATED-TO`, `TRANSP`, `COLOR`, `TZID`, `TZNAME`, `PRODID`, `VERSION`, `CALSCALE`, `METHOD`, `NAME`, `X-WR-CALNAME`, `X-WR-CALDESC`) are unescaped (`\\`, `\;`, `\,`, `\n` / `\N`; other backslash sequences are kept), and each `CATEGORIES` or `RESOURCES` line is a list, split at its unescaped commas. When a component repeats a property that the model holds once (a second `DESCRIPTION` in a `VJOURNAL`, `TZNAME` or `ATTACH`), the field holds the first line with a value, and the others are in `extra`. The parameters of a line (`DTSTART;TZID=…`, `ATTENDEE;CN=…`) are in the `parameters` of its property, which is missing when there are none. Those of a `VERSION` line are not kept. Lines are read with `ContentLine.parse`, so a quoted `:` in a parameter value stays in the parameter; a line it rejects (an unterminated quote) is still read, without parameters.

```ts
import { Parser } from "@thomasfosterau/effect-ical";
import * as Result from "effect/Result";

const result = Parser.parseResult(
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\nEND:VCALENDAR\r\n",
);
if (Result.isSuccess(result)) {
  console.log(result.success.prodid.value); // "-//Example//EN"
} else {
  console.log(result.failure.message);
}
```

### Streaming

| Export | Signature | Notes |
| --- | --- | --- |
| `Parser.parseStream` | `(text: Stream<string, E, R>) => Stream<CalendarPart, ParseError \| E, R>` | Emits each component as soon as its `END` line arrives. Chunks may split the text anywhere. |
| `Parser.CalendarPart` | `Calendar { calendar }`, `Component { component }` or `Unknown { component }` | A tagged union, with `$is` and `$match`. |

Use `Parser.parseStream` for a feed too large to hold in memory. It holds only the component it is reading.

- The first part is always `Calendar`: the calendar's own properties, without its components. If any property comes after a component, a last `Calendar` part has them all.
- `Component` holds a `VTIMEZONE`, `VEVENT`, `VTODO`, `VJOURNAL` or `VFREEBUSY`, as `Parser.parse` would return it, and `Unknown` any other component, verbatim.
- `VERSION` and `PRODID` must come before the first component, as RFC 5545 says; `Parser.parse` accepts them anywhere.
- An error comes after the parts that were read before it.
- A component that is never closed is held to the end of the input, because only then is it known that its lines belong to the calendar.

```ts
import { Parser } from "@thomasfosterau/effect-ical";
import * as Console from "effect/Console";
import * as Stream from "effect/Stream";

const printSummaries = (bytes: Stream.Stream<Uint8Array>) =>
  bytes.pipe(
    Stream.decodeText,
    Parser.parseStream,
    Stream.filter(Parser.CalendarPart.$is("Component")),
    Stream.runForEach(({ component }) =>
      component.component === "VEVENT"
        ? Console.log(component.summary?.value)
        : Console.log("other"),
    ),
  );
```

## Encoding

| Export | Signature | Notes |
| --- | --- | --- |
| `Encoder.encode` | `(calendar: VCalendar) => Effect<string, EncodeError>` | Runs when the Effect runs. |
| `Encoder.encodeResult` | `(calendar: VCalendar) => Result<string, EncodeError>` | Synchronous. |
| `Encoder.encodeSync` | `(calendar: VCalendar) => string` | Throws the `EncodeError`. |
| `Encoder.EncodeError` | tagged error, `_tag: "EncodeError"`, `message` | `version` or `prodid` missing or empty (only possible for a value that bypassed the types), or a line that is not safe to write: a line break in a value that is not TEXT, or a delimiter in a name. |

Components are written in a fixed order: timezones, events, to-dos, journals, free/busy. An optional property with an empty value is omitted, unless it is TEXT: a parsed `LOCATION:` is written back. Numbers are written whenever set, `0` included. The same TEXT values, and each `CATEGORIES` or `RESOURCES` item, are escaped (`\`, `;`, `,`, and a line break as `\n`); every other value is written as given, and one that contains a line break fails with an `EncodeError`, because it would add content lines of its own (an attendee or a whole event, say, from a pasted URL). Each line carries the `parameters` of its property, so `encode(parse(text))` keeps `TZID`, `VALUE=DATE`, `CN`, `PARTSTAT` and the rest. A component's `extra` lines follow its typed fields, and its unknown `components` follow its typed sub-components, so `encode(parse(text))` writes back every line `text` held, possibly in another order. `IMAGE`, `CONFERENCE`, `SOURCE` and `REFRESH-INTERVAL` lines get the `VALUE` parameter RFC 7986 requires (`URI`, or `DURATION` for the last) when their `parameters` have no `VALUE` or `ENCODING`; for a base64 image, set those.

## The object model

`Model` has `VCalendar`, `VEvent`, `VTodo`, `VJournal`, `VFreeBusy`, `VTimezone` and `VAlarm`: plain TypeScript interfaces, one per component, each with a `component` discriminant (`"VEVENT"`, …). `VCalendar` holds the components in `timezones`, `events`, `todos`, `journals` and `freebusys`; events and to-dos hold their alarms in `alarms`. Every component (and each `STANDARD` / `DAYLIGHT` `Observance`) may also carry `extra`, its untyped property lines, and `components`, its unknown sub-components (`Preserved`).

| Component | Typed properties, by field |
| --- | --- |
| Events, to-dos and journal entries | `uid`, `dtstamp`, `dtstart`, `summary`, `description`, `organizer`, `attendee[]`, `categories[]`, `class`, `url`, `status`, `rrule`, `rdate[]`, `exdate[]`, `sequence`, `created`, `lastmod`, `recurid`, `related[]`, `attach[]`, `comment[]`, `contact[]`, `rstatus[]`, `color`, `image[]` |
| Events and to-dos, also | `duration`, `location`, `geo`, `priority`, `resources[]`, `conference[]` |
| `VEVENT`, also | `dtend`, `transp` |
| `VTODO`, also | `due`, `percent`, `completed` |
| `VFREEBUSY` | `uid`, `dtstamp`, `dtstart`, `dtend`, `organizer`, `url`, `attendee[]`, `freebusy[]`, `contact`, `comment[]`, `rstatus[]` |
| `VTIMEZONE` | `tzid`, `lastmod`, `tzurl` |
| `STANDARD`, `DAYLIGHT` | `dtstart`, `tzoffsetfrom`, `tzoffsetto`, `rrule`, `tzname`, `rdate[]`, `comment[]` |
| `VALARM` | `action`, `trigger`, `duration`, `repeat`, `description`, `summary`, `attendee[]`, `attach`, `uid`, `acknowledged`, `related[]` |
| `VCALENDAR` | `version`, `prodid`, `calscale`, `method`, `name`, `description`, `uid`, `url`, `lastmod`, `categories[]`, `refresh`, `source`, `color`, `image[]` |

Every field but `component` and the calendar's `version` is a `Model.Property<A>`: `{ value, parameters? }`, as in `VCard`. `A` is a string, but a number for `priority`, `percent`, `repeat` and `sequence`, `{ lat, lon }` for `geo`, `{ type?, periods }` for `freebusy`, and a list of texts for `categories` and `resources`. A field with `[]` is a list with one property for each line. A type that `freebusy` has in its value is written as `FBTYPE`, whatever its parameters say.

```ts
import { Encoder, type Model } from "@thomasfosterau/effect-ical";

const calendar: Model.VCalendar = {
  component: "VCALENDAR",
  version: "2.0",
  prodid: { value: "-//Example Corp//Example App//EN" },
  todos: [
    {
      component: "VTODO",
      uid: { value: "proposal@example.com" },
      due: {
        value: "20240205T170000",
        parameters: [{ name: "TZID", values: ["Europe/Paris"] }],
      },
      summary: { value: "Write the proposal" },
      status: { value: "IN-PROCESS" },
      percent: { value: 50 },
      alarms: [
        {
          component: "VALARM",
          action: { value: "DISPLAY" },
          trigger: { value: "-PT1H" },
          description: { value: "Due soon" },
        },
      ],
    },
  ],
};

const text = Encoder.encodeSync(calendar);
```

`Value.readDates(component, property)` reads a date with its time zone, and `Value.formatDate(date)` makes the property for one: see [dates](#typed-values-value).

### Attendees: `Attendee`

`Attendee.fromProperty` reads a property of `attendee`, or an `organizer`, into an `Attendee`: its `address`, and `cn`, `cutype`, `member`, `role`, `partstat`, `rsvp`, `delegatedTo`, `delegatedFrom`, `sentBy`, `dir` and `language`. A parameter that none of these holds, or that does not fit, is in `parameters`. `Attendee.toProperty` makes the property again.

```ts
import { Attendee, Builder, type Model } from "@thomasfosterau/effect-ical";

const whoComes = (event: Model.VEvent) =>
  (event.attendee ?? [])
    .map(Attendee.fromProperty)
    .filter(({ partstat }) => partstat === "ACCEPTED")
    .map(({ address, cn }) => cn ?? address);

const event = Builder.createEvent()
  .dtstart("20240115T100000Z")
  .addAttendee(
    Attendee.toProperty({
      address: "mailto:ann@example.com",
      cn: "Ann",
      role: "CHAIR",
      rsvp: true,
    }),
  );
```

To change someone's answer, use [`Itip.reply`](#invitations-itip).

## Fluent builders

`Builder.createCalendar(prodid)`, `Builder.createEvent()` and `Builder.createTodo()` return mutable builders (`CalendarBuilder`, `EventBuilder`, `TodoBuilder`) whose setters return the builder, so calls chain. `build()` returns a `Result` with the object model value, or with a `BuildError` when an event has no `dtstart` or a calendar no `prodid`. `buildUnsafe()` returns the value itself and throws that error, for when you know the value is complete. A built event has the type `BuiltEvent`: a `VEvent` whose `dtstart` is not optional. A to-do has no required property, so its `build()` returns the value and cannot fail.

`event(fn)` with an incomplete event keeps the chain going, and the calendar's `build()` then fails with the error of the first one. `CalendarBuilder` also has `toICalString()`, which throws, and `toICalEffect()`, which fails with a `BuildError` or an `EncodeError`.

```ts
import { Builder } from "@thomasfosterau/effect-ical";

const text = Builder.createCalendar("-//Example Corp//Example App//EN")
  .name("Work")
  .event((e) =>
    e
      .uid("review@example.com")
      .dtstart("20240115T140000Z")
      .dtend("20240115T150000Z")
      .summary("Code review")
      .addAttendee("mailto:alice@example.com")
      .addDisplayAlarm("-PT15M", "Review in 15 minutes"),
  )
  .todo((t) => t.uid("notes@example.com").summary("Send notes").priority(1))
  .toICalString();

const event = Builder.createEvent()
  .uid("solo@example.com")
  .dtstart("20240301T090000Z")
  .summary("Focus time")
  .build(); // Result<BuiltEvent, BuildError>
```

A setter for a text or a date takes a string, or a `Property` when the line needs parameters:

```ts
import { Builder } from "@thomasfosterau/effect-ical";

const event = Builder.createEvent().dtstart({
  value: "20240301T090000",
  parameters: [{ name: "TZID", values: ["Europe/Paris"] }],
});
```

Both events and to-dos have the setters `uid`, `dtstamp`, `dtstart`, `duration`, `summary`, `description`, `location`, `organizer`, `addAttendee`, `attendees`, `categories`, `classification`, `url`, `rrule`, `rdates`, `exdates`, `geo(lat, lon)`, `priority`, `resources`, `sequence`, `created`, `lastModified`, `recurrenceId`, `addRelatedTo`, `addAttachment`, `addComment`, `addContact`, `addRequestStatus`, `addConference`, `color`, `addImage`, `addAlarm` and `addDisplayAlarm(trigger, description?)`. An event also has `dtend`, `status` and `transparency`; a to-do has `due`, `status`, `percentComplete` (clamped to 0–100) and `completed`. Calendar setters: `prodid`, `calscale`, `method`, `name`, `description`, `uid`, `url`, `lastModified`, `categories`, `refreshInterval`, `source`, `color`, `addImage`, `addEvent`, `event(fn)`, `addTodo`, `todo(fn)`, `addJournal`, `addFreeBusy`, `addTimezone`.

## Pipeable modules: `Calendar`, `Event`, `Todo`

Each module defines an Effect Schema class of the same name plus a `make` constructor and pipeable `with*` setters that return a new instance of the class (built with its constructor, so `instanceof` holds and Schema encoding works; properties the class does not declare are not carried over).

```ts
import { Calendar, Event, Todo } from "@thomasfosterau/effect-ical";
import * as Effect from "effect/Effect";
import { pipe } from "effect/Function";

const standup = pipe(
  Event.make("20240115T100000Z"),
  Event.withUid("standup@example.com"),
  Event.withSummary("Team standup"),
  Event.withStatus("CONFIRMED"),
);

const proposal = pipe(Todo.make(), Todo.withSummary("Write the proposal"), Todo.withPercent(60));

const calendar = pipe(
  Calendar.builder(),
  Calendar.withProdid("-//Example Corp//Example App//EN"),
  Calendar.withName("Work"),
  Calendar.withEvent(standup),
  Calendar.withTodo(proposal),
  Calendar.build,
);

const text = await Effect.runPromise(Calendar.encode(calendar));
```

- `Event`: `make(dtstart)`, `withUid`, `withDtend`, `withDuration`, `withSummary`, `withDescription`, `withLocation`, `withOrganizer`, `withAttendee`, `withCategories`, `withStatus`, `withRrule`, `withUrl`, `withPriority`, `withClassification`, `withTransparency`, and `encode(event): Effect<Array<string>, EncodeError>` (the event's content lines, escaped and folded as `Encoder.encode` writes them; a folded line is one element).
- `Todo`: `make()`, `withUid`, `withDtstart`, `withDue`, `withDuration`, `withOrganizer`, `withAttendee`, `withCategories`, `withUrl`, `withClassification`, `withSummary`, `withDescription`, `withLocation`, `withStatus`, `withPercent` (clamped to 0–100), `withCompleted`, `withPriority`, `withRrule`, and `encode(todo): Effect<Array<string>, EncodeError>`.
- `Event` and `Todo` also both have `withDtstamp`, `withRdate`, `withExdate`, `withGeo(lat, lon)`, `withResources`, `withSequence`, `withCreated`, `withLastModified`, `withRecurrenceId`, `withColor`, and `withRelatedTo`, `withAttachment`, `withComment`, `withContact`, `withRequestStatus`, `withConference` and `withImage`, which each append one.
- `Calendar`: `make(prodid)`, `builder()`, `withProdid`, `withName`, `withDescription`, `withCalscale`, `withMethod`, `withUid`, `withUrl`, `withLastModified`, `withCategories`, `withRefreshInterval`, `withSource`, `withColor`, `withImage`, `withEvent`, `withTodo`, `build`, and:
  - `encode(calendar): Effect<string, EncodeError>`: the calendar's properties, events and to-dos, written as `Encoder.encode` writes them. Its `journals`, `freebusys` and `timezones` are untyped and are not written; use `Encoder.encode` on a `VCalendar` for those.
  - `decode(text): Effect<Calendar, ParseError>`: the calendar's own properties (`PRODID`, `NAME`, `COLOR`, …), read as `Parser.parse` reads them. It fails where that fails, and on a `CALSCALE` other than `GREGORIAN` (in any case). It leaves out events, to-dos and other components: use the root `parse` for those.

The three `encode` functions fail with an `EncodeError` when a value that is not TEXT contains a line break.

## Content lines: `ContentLine`

`ContentLine` is the line syntax iCalendar shares with vCard (RFC 5545 §3.1, RFC 6350 §3.3): `[group "."] name *(";" param) ":" value`, folded at 75 octets. It knows nothing about components; the iCalendar parser and encoder are built on it, and so can other formats.

| Export | Signature | Notes |
| --- | --- | --- |
| `ContentLine.unfold` | `(text) => ReadonlyArray<{ text, offset }>` | Unfolds continuation lines; splits at `\r\n` or `\n`; drops empty lines. |
| `ContentLine.parse` | `(line) => Result<ContentLine, ContentLineError>` | One unfolded line. The value starts at the first `:` outside a quoted parameter value; names and parameter names are upper-cased; parameter values are unquoted and RFC 6868 caret-decoded (`^n`, `^'`, `^^`); the value is verbatim. |
| `ContentLine.parseAll` | `(text) => Result<ReadonlyArray<ContentLine>, ContentLineError>` | Unfolds and parses every line; the error carries the failing line's 1-based `line` / `column`. |
| `ContentLine.format` | `(line) => Result<string, ContentLineError>` | Writes and folds a line, quoting parameter values that contain `:`, `;` or `,` and caret-encoding them. The value is written as given. Fails when the line would not read back as one line: a line break in the value (escape TEXT first), or a line break or delimiter in a name. |
| `ContentLine.getParameter` | `(line, name) => Option<ReadonlyArray<string>>` | The first parameter's values, by case-insensitive name. |
| `ContentLine.escapeText` / `unescapeText` | `(value) => string` | TEXT escaping (`\\`, `\;`, `\,`, and `\n` for `CRLF`, `LF` or a lone `CR`); unescaping also reads `\N` and keeps unknown escapes. |
| `ContentLine.splitValue` | `(value, ";" \| ",") => ReadonlyArray<string>` | Splits at unescaped separators only, for structured values such as vCard `N` and `ADR`. |
| `ContentLine.fold` | `(line) => string` | Folds a formatted line at 75 octets (UTF-8) without splitting a code point. |

```ts
import { ContentLine } from "@thomasfosterau/effect-ical";
import * as Result from "effect/Result";

const line = Result.getOrThrow(
  ContentLine.parse('ATTENDEE;CN="Doe, Jane";PARTSTAT=ACCEPTED:mailto:jane@example.com'),
);
line.parameters; // [{ name: "CN", values: ["Doe, Jane"] }, { name: "PARTSTAT", values: ["ACCEPTED"] }]
line.value; // "mailto:jane@example.com"

Result.getOrThrow(ContentLine.format(line)); // 'ATTENDEE;CN="Doe, Jane";PARTSTAT=ACCEPTED:mailto:jane@example.com'
```

`Parser` reads every line with `ContentLine.parse`, falling back to its earlier split at the first `:` (without parameters) for a line `ContentLine.parse` rejects.

## vCard 4.0: `VCard`

`VCard` reads and writes vCard 4.0 ([RFC 6350](https://datatracker.ietf.org/doc/html/rfc6350)) contact cards on the same content-line layer. A `.vcf` input may hold any number of cards.

| Export | Signature | Notes |
| --- | --- | --- |
| `VCard.parse` | `(text) => Effect<ReadonlyArray<VCard>, VCardParseError>` | Runs when the Effect runs. |
| `VCard.parseStream` | `(text: Stream<string, E, R>) => Stream<VCard, VCardParseError \| E, R>` | Emits each card as soon as its `END` line arrives, and holds only the card it is reading. Chunks may split the text anywhere. An error comes after the cards read before it. |
| `VCard.parseResult` | `(text) => Result<ReadonlyArray<VCard>, VCardParseError>` | Synchronous. Lines outside cards are ignored. Fails on a malformed line inside a card (with `line` / `column`), an unclosed card, a card nested in another (except a vCard 2.1 `AGENT`), and a card without a known `VERSION` or an `FN`. |
| `VCard.encode` / `encodeResult` | `(card \| cards, options?) => Effect<string, VCardEncodeError>` / `Result<…>` | Writes `BEGIN`, `VERSION:4.0`, the typed properties in a fixed order, then `extra` in its order; folds at 75 octets; CRLF. Fails when a value that is not TEXT contains a line break. `{ version: "3.0" }` writes vCard 3.0. |
| `VCard.make` | `(fn) => VCard` | A minimal card. |
| `VCard.types` | `(property) => ReadonlyArray<string>` | The `TYPE` values, lower-cased, with `TYPE="work,voice"` split. |
| `VCard.preferred` | `(properties) => Option<Property>` | The property with the lowest `PREF`. |

Every property instance is a `Property<A>`: `{ value, parameters?, group? }`. Fields are named after their properties (`fn`, `n`, `email`, `tel`, `adr`, `org`, …); `fn` is a non-empty list, the at-most-once properties (`n`, `bday`, `anniversary`, `gender`, `prodid`, `rev`, `uid`, `kind`) are single, and the rest are lists.

- TEXT values (`FN`, `NOTE`, `EMAIL`, `TITLE`, `ROLE`, …) are unescaped, unless the property says `VALUE=uri`; `NICKNAME` and `CATEGORIES` are comma lists.
- `N` (5 components), `ADR` (7) and `GENDER` (sex; identity) are structured, each `N` / `ADR` component a list; `ORG` is the organisation name then its units.
- URIs, dates and other values (`TEL`, `URL`, `PHOTO`, `BDAY`, `TZ`, `UID`, …) are verbatim strings.
- Nothing is lost: properties the model does not type (`X-…`, `item1.X-ABLabel`), a second `UID`, and an `N` or `ADR` with too many components are kept in `extra` in their order and written back.

### Reading vCard 3.0 and 2.1

A vCard 3.0 ([RFC 2426](https://datatracker.ietf.org/doc/html/rfc2426)) or 2.1 card is read as the 4.0 card that says the same, with `"3.0"` or `"2.1"` in `sourceVersion`.

- Types without a name (`TEL;HOME;FAX`) become `TYPE` values, and `TYPE=PREF` becomes `PREF=1`.
- An inline `PHOTO`, `LOGO`, `SOUND` or `KEY` becomes a `data:` URI; the format of a linked one becomes its `MEDIATYPE`.
- Quoted-printable values in UTF-8, US-ASCII or ISO-8859-1 are decoded. A value in another charset, or a malformed one, stays encoded with its `ENCODING` and `CHARSET`.
- `LABEL` becomes the `LABEL` parameter of the `ADR` with the same types and group, `SORT-STRING` the `SORT-AS` of `N`, and an `AGENT` link a `RELATED;TYPE=agent`.
- `BDAY`, `REV`, `GEO` and `TZ` take their 4.0 formats, and a `UID` that is not a URI says `VALUE=text`.
- A `BDAY` with a made-up year, which Apple marks with `X-APPLE-OMIT-YEAR=1604`, loses it (`--0502`).
- A missing `FN` is made from `N`, or else from `ORG`.
- In 2.1, `\;` is the only escape; commas and other backslashes are text.
- What 4.0 has no place for stays in `extra`: `CLASS`, `MAILER`, `NAME`, an unmatched `LABEL`, and an `AGENT` card, as text.

### Writing vCard 3.0

`{ version: "3.0" }` reverses these rewrites, for servers and clients that accept nothing newer. A card that was read from 3.0 is written as a 3.0 card that reads back the same, apart from two cases:

- 3.0 has one degree of preference: of the lines of one property, only those with the lowest `PREF` become `TYPE=pref`.
- 3.0 requires `N`: a card without one gets an empty `N`.

A property that 3.0 does not define (`KIND`, `GENDER`, `RELATED`, …) is written in its 4.0 form, which a 3.0 reader may ignore. 2.1 is not written.

```ts
import { VCard } from "@thomasfosterau/effect-ical";

const card: VCard.VCard = { ...VCard.make("Jane Doe"), tel: [{ value: "+61 400 000 000" }] };
const text = VCard.encodeResult(card, { version: "3.0" });
```

```ts
import { VCard } from "@thomasfosterau/effect-ical";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

const [jane] = Result.getOrThrow(
  VCard.parseResult(
    "BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Jane Doe\r\nN:Doe;Jane;;;\r\n" +
      "EMAIL;TYPE=work;PREF=1:jane@work.example\r\nEND:VCARD\r\n",
  ),
);
jane?.n?.value.givenNames; // ["Jane"]
Option.map(VCard.preferred(jane?.email ?? []), (email) => email.value); // Some("jane@work.example")

const text = Result.getOrThrow(VCard.encodeResult(VCard.make("John Doe")));
// "BEGIN:VCARD\r\nVERSION:4.0\r\nFN:John Doe\r\nEND:VCARD\r\n"
```

## Conformance checks: `Conformance`

The parsers accept what real files contain, so a value they return may break the specifications. `Conformance` says where. Nothing else in the package calls it.

| Export | Signature | Notes |
| --- | --- | --- |
| `Conformance.validate` | `(calendar: VCalendar, options?: Options) => ReadonlyArray<Issue>` | RFC 5545: required properties, properties that repeat or occur together when they must not, `DTEND` / `DUE` against `DTSTART`, and what an alarm's `ACTION` requires. `{ caldav: true }` adds the rules for a CalDAV resource (RFC 4791 §4.1): no `METHOD`, one type of component, one `UID`, one component without a `RECURRENCE-ID`, and a `VTIMEZONE` for every `TZID`. |
| `Conformance.validateCard` | `(card: VCard) => ReadonlyArray<Issue>` | RFC 6350: `FN`, properties that may occur once (instances that share an `ALTID` count as one), and `MEMBER` only on a group. |
| `Conformance.orFail` | `(issues: ReadonlyArray<Issue>) => Effect<ReadonlyArray<Issue>, ConformanceError>` | Fails when an issue is an error; otherwise succeeds with the warnings. |
| `Issue` | `severity` (`"error"` or `"warning"`), `path`, `property`, `section`, `message` | `path` leads to the component, such as `["events", 0, "alarms", 1]`. |
| `ConformanceError` | tagged error, `_tag: "ConformanceError"`, `message`, `issues` | `issues` holds the warnings too. |

Two times in different zones are not compared.

```ts
import { Conformance, Parser } from "@thomasfosterau/effect-ical";
import * as Effect from "effect/Effect";

const readForServer = (text: string) =>
  Parser.parse(text).pipe(
    Effect.tap((calendar) => Conformance.orFail(Conformance.validate(calendar, { caldav: true }))),
  );
```

## Typed values: `Value`

The object model keeps dates, durations and recurrence rules as text. `Value` reads that text into the value types of RFC 5545 §3.3, and writes it back. Each `*FromString` export is an Effect `Schema` from the text, for use with `Schema.decode…` and `Schema.encode…` or inside another schema.

| Schema | Text | Decoded to |
| --- | --- | --- |
| `Value.CalendarDateFromString` | `19970714` | `CalendarDate`: `{ _tag: "CalendarDate", year, month, day }` |
| `Value.DateTimeFromString` | `19970714T173000Z`, `19970714T173000` | `Utc` or `Floating`: the date's fields with `hour`, `minute`, `second` |
| `Value.IsoDurationFromString` | `P1DT2H`, `-PT15M`, `P7W` | `IsoDuration`: `negative`, `weeks`, `days`, `hours`, `minutes`, `seconds`. Weeks and days are nominal, so they are not converted to hours. |
| `Value.PeriodFromString` | `19970101T180000Z/PT1H` | `Period`: `{ _tag: "Period", start, end }`, where `end` is a date-time or an `IsoDuration` |
| `Value.UtcOffsetFromString` | `+1000`, `-0500` | Seconds, positive east of UTC |
| `Value.RecurrenceRuleFromString` | `FREQ=MONTHLY;BYDAY=-1FR` | `RecurrenceRule`: `frequency`, `until`, `count`, `interval`, `bySecond`, `byMinute`, `byHour`, `byDay`, `byMonthDay`, `byYearDay`, `byWeekNumber`, `byMonth`, `bySetPosition`, `weekStart` |
| `Value.BooleanFromString`, `Value.IntegerFromString`, `Value.FloatFromString` | `TRUE`, `5`, `37.386013` | `boolean`, `number` |

vCard has three more (RFC 6350 §4), for a value such as `card.bday?.value`:

| Schema | Text | Decoded to |
| --- | --- | --- |
| `Value.DateAndOrTimeFromString` | `19850412`, `--0412`, `T1022` | `DateAndOrTime`: any of `year`, `month`, `day`, `hour`, `minute`, `second`, and `offset` in seconds (`0` for `Z`) |
| `Value.TimestampFromString` | `19961022T140000Z` | `Timestamp`: the same fields, all present but `offset` |
| `Value.LanguageTag` | `zh-Hant-TW` | The text, checked against the grammar of RFC 5646 |

For `URI` and `CAL-ADDRESS`, use `Schema.URLFromString`. A recurrence rule with a part that RFC 5545 does not define (RFC 7529's `RSCALE`, for one) is an error, since ignoring the part would change what the rule means. Whether the parts of a rule make sense together is not checked.

A date's time zone is in the `TZID` parameter, not in its text, so these read a property of a component:

| Export | Signature | Notes |
| --- | --- | --- |
| `Value.readDates` | `(component, property) => Result<ReadonlyArray<DateValue>, ValueError>` | Every date of the property, those in a comma-separated list included. A time with a `TZID` is `Zoned` (`Floating` with a `tzid`). Fails when the text is not of the type its `VALUE` says. |
| `Value.read` | `(component, property, schema) => Result<ReadonlyArray<A>, ValueError>` | Every value of any other property that is not TEXT. |
| `Value.formatDate` | `(date: DateValue) => Result<{ value, parameters }, SchemaError>` | The text and the `TZID` / `VALUE` parameters `readDates` reads back. |
| `Value.toDateTime` / `fromDateTime` | `(utc: Utc) => DateTime.Utc` and back | Effect's `DateTime`. |
| `Value.toDuration` | `(duration: IsoDuration) => Option<Duration>` | Effect's `Duration`; `None` when it has weeks or days. |
| `ValueError` | tagged error, `_tag: "ValueError"`, `message`, `property`, `value` |  |

Both readers find properties the model does not type too (`RECURRENCE-ID`, `CREATED`), and return an empty array when the component lacks the property.

```ts
import { Parser, Value } from "@thomasfosterau/effect-ical";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const starts = (text: string) =>
  Parser.parse(text).pipe(
    Effect.flatMap((calendar) =>
      Effect.forEach(calendar.events ?? [], (event) =>
        Effect.fromResult(Value.readDates(event, "DTSTART")),
      ),
    ),
  );

// An alarm's TRIGGER is a duration, or a time.
const Trigger = Schema.Union([Value.IsoDurationFromString, Value.DateTimeFromString]);
```

## Recurring events: `Recurrence`

`Recurrence.occurrences(calendar, { from, to, local })` answers "what is on the calendar this week?". It is a stream of the occurrences of the calendar's events, to-dos and journal entries, in the order they start:

```ts
import { type Model, Recurrence, TimeZone } from "@thomasfosterau/effect-ical";
import * as DateTime from "effect/DateTime";
import * as Stream from "effect/Stream";

const thisWeek = (calendar: Model.VCalendar) =>
  Recurrence.occurrences(calendar, {
    from: DateTime.makeUnsafe("2024-01-15T00:00:00Z"),
    to: DateTime.makeUnsafe("2024-01-22T00:00:00Z"),
    local: TimeZone.fromZone(DateTime.zoneMakeLocal()),
  }).pipe(Stream.runCollect);
```

Each has its `component`, its `start` and `end` as written in the calendar, the same as instants (`startsAt`, `endsAt`), and the `recurrenceId` that names it.

- **Which ones:** all that overlap the time between `from` and `to`. Without `to`, an endless rule has no end: take what you need.
- **What counts:** `RRULE` and `RDATE`, without the `EXDATE`s. A component with a `RECURRENCE-ID` takes the place of the occurrence it changes, and with `RANGE=THISANDFUTURE` also moves the later ones. A cancelled occurrence is still there, with the `status` of its component.
- **Length:** with a `DTEND` or `DUE`, each occurrence takes exactly as long as the first (RFC 5545 §3.8.5.3). So a night shift from 22:00 to 06:00 ends at 07:00 or 05:00 when the clocks change in it. The days and weeks of a `DURATION` are from one wall-clock time to the same on another day.
- **`local`** is the reader's own zone: floating times are in it, and a date begins at its midnight. A `TZID` is looked up as [`TimeZone`](#time-zones-timezone) says, and `unknownAsFloating` reads one that nobody knows as floating.

### Dates of a rule

`Recurrence.dates(rule, start)` is a stream of the dates that a `Value.RecurrenceRule` gives from `start` (usually an event's `DTSTART`), in order and of the same type as `start`. They are worked out as you read them, so take what you need of a rule without an end; it stops with the year 9999.

```ts
import { Recurrence, Value } from "@thomasfosterau/effect-ical";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const paydays = Effect.gen(function* () {
  const rule = yield* Schema.decodeEffect(Value.RecurrenceRuleFromString)(
    "FREQ=MONTHLY;BYDAY=-1FR",
  );
  const start = yield* Schema.decodeEffect(Value.CalendarDateFromString)("20240126");
  return yield* Recurrence.dates(rule, start).pipe(Stream.take(3), Stream.runCollect);
  // 2024-01-26, 2024-02-23, 2024-03-29
});
```

- **The start** is always the first date and counts for `count`, whether or not the rule has it.
- **Times are wall-clock times.** An event at 09:00 in some zone stays at 09:00 when the clocks change, and may fall at a time that the clocks skip.
- **`until`** as a date takes in the whole of that day. In UTC with a `start` in a zone it is an error, because to compare them takes the rules of the zone: convert it first.
- **`RecurrenceError`** is also the failure for a rule whose parts do not fit together (`BYWEEKNO` in a `MONTHLY` rule), and for one that goes on without finding another date (30 February).
- `RDATE`, `EXDATE` and `RECURRENCE-ID` are not looked at: `Recurrence.occurrences` does that.

## Time zones: `TimeZone`

A `DTSTART;TZID=X:20240115T100000` is an instant only once you know what `X` means. `TimeZone.toUtc` finds out, and gives the instant of a `Value.DateTime`:

```ts
import { type Model, TimeZone, type Value } from "@thomasfosterau/effect-ical";

const startOf = (calendar: Model.VCalendar, start: Value.DateTime) =>
  TimeZone.toUtc(start).pipe(TimeZone.withCalendar(calendar));
```

A `TZID` is looked up in this order:

1. The calendar's own `VTIMEZONE`, inside `TimeZone.withCalendar(calendar)`. One that cannot be used is passed over.
2. The `TimeZone.Resolver` service. By default that is `TimeZone.named`: the IANA name (`Europe/Berlin`), the Windows name that Outlook writes (`W. Europe Standard Time`), or either after a prefix (`/citadel.org/20210210_1/Europe/Berlin`).

Otherwise the effect fails with a `TimeZoneError`. With `{ local, unknownAsFloating: true }` the time is read in the zone `local` instead, as a floating time is.

- **A floating time** needs `local`, and fails without it.
- **At a change of the clocks** (RFC 5545 §3.3.5): a time that is skipped has the offset from before the change, and one that is repeated is the first of the two.
- `TimeZone.fromUtc(instant, zone)` goes the other way, and `TimeZone.resolve(tzid)` gives the `TimeZone` itself.
- `TimeZone.addVTimezones(calendar)` adds a `VTIMEZONE` for each `TZID` that the calendar uses and does not define, which RFC 5545 asks for. Do it before you encode a calendar for others. `TimeZone.toVTimezone(zone, { from, to })` makes one. After `to` it goes on with the zone's yearly rule, so that endless events stay right.
- `TimeZone.fromVTimezone(definition)` reads one `VTIMEZONE`, and `TimeZone.fromZone(zone)` takes a zone of `effect/DateTime`.

## Free and busy: `FreeBusy`

When someone is busy, from their calendars, for example to find a time to meet:

```ts
import { FreeBusy, type Model, TimeZone } from "@thomasfosterau/effect-ical";
import * as DateTime from "effect/DateTime";

const thisWeek = (calendar: Model.VCalendar) =>
  FreeBusy.fromCalendar(calendar, {
    from: DateTime.makeUnsafe("2024-01-15T00:00:00Z"),
    to: DateTime.makeUnsafe("2024-01-22T00:00:00Z"),
    local: TimeZone.fromZone(DateTime.zoneMakeLocal()),
  });
```

| Export | Result |
| --- | --- |
| `fromCalendar(calendar, { from, to, local, unknownAsFloating? })` | The busy periods, `{ type, start, end }`, cut off at `from` and `to`. The options are those of `Recurrence.occurrences`. |
| `merge(periods)` | The periods in order, without overlaps: use it to join the calendars of one person. |
| `read(freebusy, options?)` | The periods in a `VFREEBUSY`, such as one from `CalDav.freeBusy` |
| `make(periods, { uid, from, to, organizer?, attendee?, url? })` | A `VFREEBUSY`, with a `DTSTAMP` of now |

- An event counts unless it is `TRANSPARENT` or cancelled, and a tentative one is `BUSY-TENTATIVE`. An all-day event counts too, from midnight to midnight in `local`. The calendar's own `VFREEBUSY`s count; to-dos and journal entries do not.
- An event that the user has declined still counts, because a calendar does not say whose it is. Leave such events out first.
- Where periods overlap, `BUSY-UNAVAILABLE` is stronger than `BUSY`, and that than `BUSY-TENTATIVE`.

## Invitations: `Itip`

`Itip` makes and applies scheduling messages (iTIP, [RFC 5546](https://datatracker.ietf.org/doc/html/rfc5546)). A message is a `VCalendar` with a `METHOD`, and it is about one object: the event, to-do or journal entry with one `UID`, and the occurrences of it that are different.

```ts
import { Itip, type Model } from "@thomasfosterau/effect-ical";
import * as Effect from "effect/Effect";

// The organizer invites, and an attendee accepts.
const invite = (meeting: Model.VCalendar) =>
  Itip.request(meeting).pipe(Effect.flatMap(Itip.toMime));

const accept = (invitation: Model.VCalendar) =>
  Itip.reply(invitation, { attendee: "me@example.com", answer: "ACCEPTED" });

// Either of them receives something.
const receive = (message: Model.VCalendar, stored: Model.VCalendar, sender: string) =>
  Itip.apply(message, { stored, user: "me@example.com", sender });
```

| Export | Sent by | Method |
| --- | --- | --- |
| `request(calendar)` | organizer | `REQUEST`: an invitation, or a change to one |
| `cancel(calendar, { recurrenceId? })` | organizer | `CANCEL`, with a raised `SEQUENCE` |
| `publish(calendar)`, `add(added)` | organizer | `PUBLISH`, `ADD` |
| `declineCounter(calendar, { attendee, recurrenceId?, comment? })` | organizer | `DECLINECOUNTER` |
| `reply(calendar, { attendee, answer, recurrenceId?, delegateTo?, comment? })` | attendee | `REPLY` |
| `counter(proposal)` | attendee | `COUNTER` |
| `refresh(calendar, { attendee, recurrenceId?, comment? })` | attendee | `REFRESH` |

- `cancel` and `reply` give `{ message, calendar }`: what to send, and the sender's own copy to store. The others give the message.
- With a `recurrenceId` (a `Value.CalendarDate` or `Value.DateTime`, such as the one of an occurrence from `Recurrence.occurrences`) a message is about that occurrence alone.
- Every message has a `DTSTAMP` of now and leaves out the sender's alarms. Raise the `sequence` yourself when you change the time of an object, before you call `request`.
- `toMime(message)` gives the `contentType` and `body` of the part to put in an email (iMIP, [RFC 6047](https://datatracker.ietf.org/doc/html/rfc6047)). Sending it is up to you.
- A message that cannot be made or used is an `ItipError`.

`apply(message, { stored?, user, sender })` gives an `Outcome`:

| Outcome | Meaning |
| --- | --- |
| `Updated { calendar }` | Store this |
| `Outdated` | A later revision or answer is already there |
| `Unknown` | There is no stored object, or not that occurrence |
| `Uninvited { attendee }` | An answer from someone who is not on the list |
| `NeedsRefresh` | An occurrence was added: send a `refresh` to get the whole object |
| `Asked { method }` | A `REFRESH`, `COUNTER` or `DECLINECOUNTER`, for you or the user to decide on |

- **`sender` is where the message really came from**, such as the `From` of an email whose signature was checked. Anyone can write any `ORGANIZER` or `ATTENDEE` in a message. It must be the organizer, or for an answer that attendee; otherwise `apply` fails. `{ unverified: true }` turns the check off, and then a stranger can cancel a meeting.
- Messages may come in any order: the later revision wins (`SEQUENCE`, then `DTSTAMP`), and for answers the later one of each attendee. For that, the organizer's copy keeps the time of an answer in an `X-EFFECT-ICAL-ANSWERED` parameter, which messages leave out.
- An invitation does not bring its alarms, and the user's own stay. The user's answer stays too, unless the organizer raised the `SEQUENCE`, which asks again.
- What is cancelled stays in the calendar with the status `CANCELLED`, so that an older invitation cannot bring it back.
- `VFREEBUSY` messages are not handled here.

## JSON: `JCal` and `JCard`

`JCal` writes and reads a calendar as jCal ([RFC 7265](https://datatracker.ietf.org/doc/html/rfc7265)), and `JCard` a card as jCard ([RFC 7095](https://datatracker.ietf.org/doc/html/rfc7095)):

```ts
import { JCal, Parser } from "@thomasfosterau/effect-ical";
import * as Effect from "effect/Effect";

const toJson = (text: string) => Parser.parse(text).pipe(Effect.flatMap(JCal.encode));
// ["vcalendar", [["version", {}, "text", "2.0"], …], [["vevent", [["dtstart", {}, "date", "2024-01-15"], …], []]]]
```

| Export | Signature | Notes |
| --- | --- | --- |
| `JCal.encode` / `encodeResult` | `(calendar) => Effect<Component, EncodeError>` / `Result<…>` | Fails when `Encoder.encode` would. The result goes to `JSON.stringify` as it is. |
| `JCal.parse` / `parseResult` | `(json) => Effect<VCalendar, ParseError>` / `Result<…>` | Takes what `JSON.parse` gives. Fails on JSON that is not jCal, and when `Parser.parse` would fail on the same calendar as text. |
| `JCard.encode` / `encodeResult` | `(card) => Effect<Card, VCardEncodeError>` / `Result<…>` | One card, as vCard 4.0. |
| `JCard.parse` / `parseResult` | `(json) => Effect<VCard, VCardParseError>` / `Result<…>` |  |
| `JCal.Component`, `JCard.Card`, `Property` | `Schema` | The JSON itself. |

- **Everything is kept**: unknown properties, parameters and components, and vCard groups (as a `group` parameter). Dates come back in the form text has (`1985-04-12` as `19850412`), and escapes and the case of a `VALUE` in their usual form.
- A property that is not known, and says no `VALUE`, has the type `unknown`, and its value is the text as it stands, escapes included.
- A value that does not fit its type, such as `DTSTART:20240115` without `VALUE=DATE`, is a string of the text it has.
- JSON cannot add a line, a property or a component of its own through a value, a name or a parameter.
- The XML forms, xCal and xCard, are not implemented.

## WebDAV XML: `DavXml`

The request and response bodies of WebDAV, CalDAV, CardDAV and collection sync. It does no I/O. Import it from its own path; it needs the optional peer `@thomasfosterau/effect-xml`:

```ts
import * as DavXml from "@thomasfosterau/effect-ical/DavXml";
import * as Effect from "effect/Effect";

const request = DavXml.propfind({ prop: [DavXml.displayName, DavXml.resourceType] });

const calendars = (body: string) =>
  DavXml.parseMultistatus(body).pipe(
    Effect.flatMap(({ responses }) =>
      Effect.filter(responses, (response) =>
        Effect.map(
          Effect.fromResult(DavXml.readProperty(response, DavXml.resourceType)),
          (type) => type._tag === "Some" && type.value.isCalendar,
        ),
      ),
    ),
  );
```

Names are compared by namespace, whatever the prefix. `DavXml.dav("getetag")` makes a name in `DAV:`; `caldav`, `carddav`, `calendarServer` and `appleIcal` do the same for theirs.

**Reading.** Every function that takes or gives a body returns an Effect that fails with a `DavXmlError`.

| Export | Notes |
| --- | --- |
| `parseMultistatus(xml)` | `{ responses, syncToken?, responseDescription? }`. A response has an `href` as the server wrote it, `propstats` (`{ props, status }`), and a `status` when it has one for the whole resource. Several `href`s in one response become a response each. Each of the `props` is an XML element, so an unknown property is not lost. |
| `parseScheduleResponse(xml)` | What a scheduling outbox answers: `{ recipient, requestStatus, calendarData?, responseDescription? }` for each. |
| `parseLocks(xml)` | The locks in the response of a `LOCK`: `{ isExclusive, isDeep, token?, owner?, timeout?, root? }` |
| `parseError(xml)`, `hasCondition(error, name)` | The conditions in a `DAV:error`, such as `dav("valid-sync-token")`. |
| `readProperty(response, property)` | `Result<Option<A>, DavXmlError>`: `None` unless the server returned the property with a 2xx status. |

Properties to read: `displayName`, `resourceType`, `getEtag`, `getContentType`, `getLastModified`, `currentUserPrincipal`, `calendarHomeSet`, `addressBookHomeSet`, `addressBookDescription`, `supportedAddressData`, `maxResourceSize`, `calendarUserAddresses`, `scheduleInbox`, `scheduleOutbox`, `scheduleTag`, `supportedComponents`, `calendarColor`, `calendarDescription`, `calendarOrder`, `calendarTimezone`, `getCtag`, `syncToken`, `currentUserPrivileges`, `owner`, `principalCollections`, `acl`, `lockDiscovery`, `quotaAvailableBytes`, `quotaUsedBytes`, `calendarData`, `addressData`. For another, write a `Property`: `{ name, decode }`.

**Writing.** A `prop` list holds names, `Property` values or elements.

| Export | Body |
| --- | --- |
| `propfind({ prop } \| "allprop" \| "propname")` | `PROPFIND` |
| `propertyUpdate(set, remove?)` | `PROPPATCH`. Make the elements to set with `propertyValue(name, value)`. |
| `mkcol(set)`, `mkcalendar(set)` | Extended `MKCOL`, `MKCALENDAR` |
| `calendarQuery({ prop, filter, timezone? })` | `REPORT` with component, property, parameter, text and time-range filters |
| `addressBookQuery({ prop, filters, test?, limit? })` | `REPORT` |
| `calendarMultiget({ prop, hrefs })`, `addressBookMultiget({ prop, hrefs })` | `REPORT` |
| `syncCollection({ prop, syncToken?, level?, limit? })` | `REPORT` |
| `principalPropertySearch({ match, prop })` | `REPORT`. `match` is a list of `{ prop, text }` that must all hold. |
| `lockInfo({ isExclusive?, owner? })` | `LOCK` |
| `freeBusyQuery({ start?, end? })` | `REPORT`; the response is iCalendar text |

## WebDAV client: `WebDav`

A client for WebDAV servers, as an Effect service. It sends its requests with the `HttpClient` of `effect/http`, which you provide: add authentication, retries, timeouts and tracing there. Import it from its own path; it needs the optional peer `@thomasfosterau/effect-xml`:

```ts
import * as DavXml from "@thomasfosterau/effect-ical/DavXml";
import * as WebDav from "@thomasfosterau/effect-ical/WebDav";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";

const signedIn = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(
    HttpClient.HttpClient,
    HttpClient.mapRequest(HttpClientRequest.basicAuth("user", "password")),
  ),
);

const layer = WebDav.layer({ baseUrl: "https://dav.example.com" }).pipe(
  Layer.provide(signedIn),
  Layer.provide(FetchHttpClient.layer),
);

const program = Effect.gen(function* () {
  const dav = yield* WebDav.WebDav;
  const members = yield* dav.propfind("/cal/", { prop: [DavXml.getEtag] }, { depth: 1 });
  yield* dav.put("/cal/a.ics", "BEGIN:VCALENDAR…", {
    contentType: "text/calendar; charset=utf-8",
    ifNoneMatch: "*",
  });
  return members.responses;
}).pipe(Effect.provide(layer));
```

Each `href` is resolved against `baseUrl`. One that names another server is sent there, with whatever credentials your `HttpClient` adds. Redirects keep the method and the body.

| Operation | Result |
| --- | --- |
| `propfind(href, request, { depth? })` | The multistatus. `depth` is `0` (the default), `1` or `"infinity"`. |
| `proppatch(href, set, remove?)` | The multistatus, with the status of each property |
| `report(href, body, { depth? })` | The multistatus. `body` is one of the `REPORT` bodies of `DavXml`. |
| `mkcol(href, set?)` |  |
| `get(href)` | `{ text, etag?, contentType? }` |
| `put(href, body, { contentType, ifMatch?, ifNoneMatch? })` | `Option` of the new ETag. When it is `None` the server may have changed what it stored, so read the resource again. |
| `delete(href, { ifMatch? })` |  |
| `copy(href, destination, { overwrite?, depth? })`, `move(href, destination, { overwrite? })` |  |
| `options(href)` | `{ compliance, allow }`: the `DAV` classes and the methods |
| `execute(method, href, { headers?, body?, contentType? })` | The response of any other request, such as `MKCALENDAR` or a `free-busy-query` |

In a multistatus each response also has a `url`, its `href` in full. Compare URLs with `isSameUrl(a, b)`, because servers differ in what they percent-encode. `resolveUrl(href, resource.url)` does the same for an `href` in a property. A property or resource that failed inside a multistatus is not an error.

**Errors.** `DavNotFound` (404), `DavPreconditionFailed` (412), `DavForbidden` (403), `DavConflict` (409), `DavLocked` (423), `DavInsufficientStorage` (507) and `DavUnexpectedStatus` (any other) have the `method`, `url`, `status` and `body`, and the `conditions` of a `DAV:error` body: `hasCondition(error, DavXml.dav("valid-sync-token"))`. `DavPartialFailure` is a `DELETE`, `COPY` or `MOVE` that failed for some members of a collection, listed in `failures`. `DavMalformedResponse` is a multistatus that cannot be read. When there is no response at all, the error is the `HttpClientError` of `effect/http`.

## Keeping a copy: `DavSync`

`sync` gives what changed in a calendar or address book since a `SyncState`, as a stream of batches. Store each batch with its `state`; the next sync starts there.

```ts
import * as DavSync from "@thomasfosterau/effect-ical/DavSync";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const pull = (
  calendar: string,
  state: DavSync.SyncState,
  store: (batch: DavSync.Batch) => Effect.Effect<void>,
) => DavSync.sync(calendar, state, { data: "calendar" }).pipe(Stream.runForEach(store));
```

- Start with `DavSync.empty`. `SyncState` is a schema, so you can store it as JSON.
- A batch has `changed` (URL, ETag and, with `data`, the iCalendar or vCard text), `deleted` (URLs), `failed` and `state`. It holds at most `batchSize` changes, 50 by default, and is fetched only when you take it.
- The state's sync token moves on only once everything before it is in a batch. If you stop in the middle, the next sync carries on from the last `state` you stored.
- `failed` lists members that the server listed but did not give. The sync carries on without them and keeps the old token, so the next one tries them again.
- It uses `sync-collection` (RFC 6578) and follows lists that the server cuts short. When the server no longer knows the token, it reads the whole list, still gives only the differences, and sets `hasExpiredToken`. Where the server has no `sync-collection`, it compares `getctag` and then every ETag.
- It leaves out collections inside the collection. For a single report of your own, use `WebDav.report` with `DavXml.syncCollection`.

## Locks on a server: `DavLock`

`DavLock.withLock(url, options?)` keeps others from changing a resource while a program works on it. Import it from its own path:

```ts
import * as DavLock from "@thomasfosterau/effect-ical/DavLock";
import * as WebDav from "@thomasfosterau/effect-ical/WebDav";
import * as Effect from "effect/Effect";

const append = Effect.fn(function* (url: string, line: string) {
  const dav = yield* WebDav.WebDav;
  const { text } = yield* dav.get(url);
  yield* dav.put(url, `${text}${line}\n`, { contentType: "text/plain" });
});

const program = append("/files/log.txt", "Done").pipe(DavLock.withLock("/files/log.txt"));
```

- The options are `isExclusive` and `isDeep` (whether it covers everything below a collection), both `true` by default, `owner`, which tells others who has it, and `timeout` (5 minutes), after which the lock ends if the program has stopped without giving it back. While the program runs, the lock is refreshed.
- The lock is given back at the end, also when the program fails or is interrupted.
- `WebDav.DavLocked` means that someone else has a lock. If the server ends yours early, the next change fails with `WebDav.DavPreconditionFailed`.
- Calendars and address books do not need locks: use the `etag` of an object. Many of their servers have none, and refuse with status 405 or 501.

## Calendars on a server: `CalDav`

A CalDAV client ([RFC 4791](https://datatracker.ietf.org/doc/html/rfc4791)). Each function returns an Effect that needs the `WebDav` service above. Import it from its own path; it needs the optional peer `@thomasfosterau/effect-xml`:

```ts
import * as CalDav from "@thomasfosterau/effect-ical/CalDav";
import * as Effect from "effect/Effect";

const january = { start: "20240101T000000Z", end: "20240201T000000Z" };

const program = Effect.gen(function* () {
  const [work] = yield* CalDav.listCalendars("/calendars/me/");
  if (work === undefined) {
    return [];
  }
  const { objects } = yield* CalDav.queryObjects(work.url, {
    filter: { name: "VEVENT", timeRange: january },
  });
  return objects.flatMap(({ calendar }) => calendar.events ?? []);
});
```

A server stores one object for each `UID`: an event with all its instances, a to-do and so on. An object is a `VCalendar`.

| Export | Result |
| --- | --- |
| `listCalendars(home)` | `{ url, components, canWrite, displayName?, description?, color?, order?, timezone?, ctag?, syncToken? }` for each |
| `searchPrincipals(principal, { displayName?, address? })` | `{ url, displayName?, addresses }` for each user, group or room whose name or address contains the text, such as to invite them. `principal` is the user's own. |
| `makeCalendar(url, { components?, displayName?, … })`, `updateCalendar(url, …)` |  |
| `getObject(url)` | `{ url, calendar, etag?, scheduleTag? }` |
| `queryObjects(calendarUrl, { filter?, expand?, limitInstances?, timezone? })` | `{ objects, failed, isTruncated }`. `filter` is a component filter of `DavXml.calendarQuery`. `expand` returns each instance in a span as an event of its own. |
| `getObjects(calendarUrl, urls)` | The same, in one request. An object that is gone is in `failed`, with `status` 404 if the server says so. |
| `freeBusy(calendarUrl, { start, end })` | The `VFREEBUSY` components |
| `splitByUid(calendar)` | The objects in a calendar with several, such as an exported file, without its `METHOD` |
| `createObject(calendarUrl, calendar)` | `{ url, etag? }`. The URL is made from the `UID`. It never replaces an object. |
| `updateObject({ url, calendar, etag })` | `{ url, etag? }`. Only if the object still has that `etag`. |

- To delete an object or a calendar, use `delete` of `WebDav`.
- `makeCalendar` sends `MKCALENDAR`, or an extended `MKCOL` where the server lacks it. The `fetch` of Cloudflare Workers refuses `MKCALENDAR`, so a calendar made from a Worker needs a server with extended `MKCOL`.
- Objects from a query with `expand` or `limitInstances` have no `etag`, because writing one back would lose instances. Read the object with `getObject` to change it.
- A write whose result has no `etag` may have been changed by the server, so read the object again before you update it.
- `DavPreconditionFailed` means that the object has changed since you read it, or that there is one at the new URL. `CalendarUidConflict` means that an object at another URL has the `UID`; `existing` is its URL if the server says. `CalDavError` is a refused property, or a calendar that cannot be stored as one object.

### Invitations through the server

Many servers send invitations and answers themselves ([RFC 6638](https://datatracker.ietf.org/doc/html/rfc6638)): storing an event with an `ORGANIZER` and `ATTENDEE`s invites them, and storing an attendee's answer sends it. `DavDiscovery` gives a `scheduleInbox` and `scheduleOutbox` for such a server.

```ts
import { Itip } from "@thomasfosterau/effect-ical";
import * as CalDav from "@thomasfosterau/effect-ical/CalDav";
import * as Effect from "effect/Effect";

const accept = Effect.fn(function* (url: string, attendee: string) {
  const { calendar, etag = "", scheduleTag } = yield* CalDav.getObject(url);
  const accepted = yield* Itip.reply(calendar, { attendee, answer: "ACCEPTED" });
  // The server tells the organizer, so `accepted.message` is not needed.
  return yield* scheduleTag === undefined
    ? CalDav.updateObject({ url, etag, calendar: accepted.calendar })
    : CalDav.updateParticipation({ url, scheduleTag, calendar: accepted.calendar });
});
```

| Export | Result |
| --- | --- |
| `updateParticipation({ url, calendar, scheduleTag })` | `{ url, etag?, scheduleTag? }`. Like `updateObject`, but it does not fail because another attendee answered. Use it only when nothing but the user's own answer and alarms has changed. |
| `availability(outbox, { organizer, attendees, from, to })` | `{ attendee, requestStatus, freebusy }` for each: when they are busy. No `freebusy` means that the server does not know, not that they are free. Read it with `FreeBusy.read`. |
| `deliveries(component)` | `{ address, agent, statuses }` for the organizer and each attendee: who sends their messages, and what became of the last one (`SCHEDULE-AGENT`, `SCHEDULE-STATUS`) |
| `setDelivery(component, { to?, agent?, forceSend? })` | The component with who sends its messages. Store imported events with `agent: "NONE"`, or the server invites everyone again. |

- `queryObjects(scheduleInbox)` reads the messages that came in. The server has usually put them in the calendar already, so show them and `delete` them. On a server that has not, use `Itip.apply`.
- Not every server gives a `scheduleTag`. SabreDAV, which Nextcloud and Baïkal use, does not.

## Address books: `CardDav`

A CardDAV client ([RFC 6352](https://datatracker.ietf.org/doc/html/rfc6352)). Each function returns an Effect that needs the `WebDav` service above. Import it from its own path; it needs the optional peer `@thomasfosterau/effect-xml`:

```ts
import * as VCard from "@thomasfosterau/effect-ical/VCard";
import * as CardDav from "@thomasfosterau/effect-ical/CardDav";
import * as Effect from "effect/Effect";

const program = Effect.gen(function* () {
  const [friends] = yield* CardDav.listAddressBooks("/addressbooks/me/");
  if (friends === undefined) {
    return [];
  }
  yield* CardDav.createCard(friends, { ...VCard.make("Jane Doe"), uid: { value: "jane-1" } });
  const { cards } = yield* CardDav.queryCards(friends, {
    filters: [{ name: "FN", textMatches: [{ text: "jane" }] }],
  });
  return cards;
});
```

| Export | Result |
| --- | --- |
| `listAddressBooks(home)` | `{ url, version, displayName?, description?, maxResourceSize?, ctag?, syncToken? }` for each. `version` is `"4.0"` if the server says that it takes vCard 4.0, otherwise `"3.0"`. |
| `makeAddressBook(url, { displayName?, description? })`, `updateAddressBook(url, …)` |  |
| `getCard(url)` | `{ url, card, etag? }` |
| `queryCards(addressBook, { filters?, test?, limit? })` | `{ cards, failed, isTruncated }`. The filters are those of `DavXml.addressBookQuery`. Some servers ignore `limit`. |
| `getCards(addressBook, urls)` | The same, in one request. A card that is gone is in `failed`, with `status` 404 if the server says so. |
| `createCard(addressBook, card)` | `{ url, etag? }`. The URL is made from the card's `uid`. It never replaces a card. |
| `updateCard(addressBook, { url, card, etag })` | `{ url, etag? }`. Only if the card still has that `etag`. |

- `addressBook` is one from `listAddressBooks`, or `{ url, version? }`. Cards are written in its `version`, 3.0 unless given.
- To delete a card or an address book, use `delete` of `WebDav`.
- A write whose result has no `etag` may have been changed by the server, so read the card again before you update it.
- `DavPreconditionFailed` means that the card has changed since you read it, or that there is one at the new URL. `CardUidConflict` means that a card at another URL has the `UID`; `existing` is its URL if the server says. `CardDavError` is a resource that does not hold one vCard, a refused property or a card without a `UID`.
- The groups of Apple's servers (`X-ADDRESSBOOKSERVER-KIND`, `X-ADDRESSBOOKSERVER-MEMBER`) stay in the card's `extra` and are written back.

## WebDAV sign-in: `DavAuth`

Each scheme gives a transform of the `HttpClient` of `effect/http`, to apply below [`WebDav`](#webdav-client-webdav) or any other client. Import it from its own path:

```ts
import * as DavAuth from "@thomasfosterau/effect-ical/DavAuth";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";

const signedIn = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const password = yield* Config.Redacted("DAV_PASSWORD");
    const signIn = DavAuth.basic({ username: "me", password, hosts: ["example.com"] });
    return signIn(yield* HttpClient.HttpClient);
  }),
);
```

| Scheme | Notes |
| --- | --- |
| `basic({ username, password, hosts, isPreemptive? })` | Sends the password with every request. With `isPreemptive: false` it waits for the server to ask, each time. |
| `bearer({ token, refresh, hosts })` | OAuth 2 access tokens. After a 401 it runs `refresh` and tries once more. |
| `digest({ username, password, hosts, allowMd5? })` | An Effect, because it remembers the server's challenge. It needs `Digest` and `SecureRandom` of `effect/crypto`. It answers SHA-256, and MD5, which is broken, only with `allowMd5: true`. |

**Hosts.** A server's responses can link to any other server, so each scheme signs in only to `hosts`. A domain (`"icloud.com"`) stands for itself and its subdomains, over HTTPS only. An origin (`"http://localhost:5232"`) stands for exactly that, and is the only way to sign in over plain HTTP.

After a 401, a request is sent again, so its body must not be a stream. `effect/http` redacts the `Authorization` header in traces and logs.

## A feed to subscribe to: `CalendarFeed`

`CalendarFeed.respond(calendar, options?)` answers a request of an `effect/http` server with a calendar, for programs that subscribe to a URL. Import it from its own path:

```ts
import type { Model } from "@thomasfosterau/effect-ical";
import * as CalendarFeed from "@thomasfosterau/effect-ical/CalendarFeed";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";

const feed = (load: Effect.Effect<Model.VCalendar>) =>
  HttpRouter.add(
    "GET",
    "/team.ics",
    Effect.flatMap(load, (calendar) => CalendarFeed.respond(calendar, { filename: "team.ics" })),
  ).pipe(HttpRouter.provideRequest(Digest.layerWebCrypto));
```

- A program that already has the calendar gets `304 Not Modified`. The answer is new whenever the text is, so give each event a `DTSTAMP` of when it changed, and not of now.
- The time zones that the calendar uses are added. One that is not known is a `TimeZoneError`, and a calendar that cannot be written an `EncodeError`.
- `cacheControl` is `private, no-cache` unless you say otherwise. For a feed that anyone may read, `public, max-age=3600` saves requests.
- It answers whoever asks. Programs that subscribe often cannot sign in, so a private feed usually has a long random part in its URL.

## Server discovery: `DavDiscovery`

From what a user types to their calendars or address books: DNS and `/.well-known/` (RFC 6764), then the user's principal and its home sets. Import it from its own path; it needs the optional peer `@thomasfosterau/effect-xml` and a [`WebDav`](#webdav-client-webdav) service whose `HttpClient` signs the user in, such as with [`DavAuth`](#webdav-sign-in-davauth).

```ts
import * as DavDiscovery from "@thomasfosterau/effect-ical/DavDiscovery";
import * as Effect from "effect/Effect";
import * as Dns from "node:dns/promises";

const account = DavDiscovery.discover("me@fastmail.com", { service: "caldav" }).pipe(
  Effect.provideService(DavDiscovery.DnsResolver, DavDiscovery.nodeResolver(Dns)),
);
```

`discover(server, { service, trustedHosts? })` takes a domain, an email address or a URL, and `"caldav"` or `"carddav"`. It gives an `Account`: `{ service, contextUrl, principal, homes, addresses, scheduleInbox?, scheduleOutbox? }`, with every URL in full. `Account` is a schema, so you can store it and skip discovery the next time.

DNS lookups go through `DnsResolver`. By default it finds nothing, so discovery starts at `/.well-known/`, as it must in a browser.

| Error | When |
| --- | --- |
| `DiscoveryError` | No account was found. `attempts` lists `{ url, reason, status? }` for each URL tried; a `status` of 401 means a wrong user name or password. |
| `DiscoveryUntrustedHost` | DNS points only to `hosts` outside the domain. DNS can be forged and the request may carry a password, so nothing was sent. Ask the user, then pass the host in `trustedHosts`. |

It uses HTTPS unless you give it an `http://` URL, and it rejects a server that leads from HTTPS to plain HTTP.

## A server: `DavServer` and `DavStorage`

A CalDAV and CardDAV server that answers one route of `effect/http`, so that calendar and contact programs can sync with your own data. Import both from their own paths; they need the optional peer `@thomasfosterau/effect-xml`.

```ts
import * as DavServer from "@thomasfosterau/effect-ical/DavServer";
import * as DavStorage from "@thomasfosterau/effect-ical/DavStorage";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

const askForPassword = HttpServerResponse.empty({
  status: 401,
  headers: { "www-authenticate": 'Basic realm="Calendars", charset="UTF-8"' },
});

const routes = (signIn: Effect.Effect<DavServer.User, "wrong", HttpServerRequest>) =>
  Layer.mergeAll(
    HttpRouter.add(
      "*",
      "/dav/*",
      Effect.matchEffect(signIn, {
        onFailure: () => Effect.succeed(askForPassword),
        onSuccess: (user) => DavServer.respond({ path: "/dav", user }),
      }),
    ),
    DavServer.wellKnown("/dav"),
  ).pipe(HttpRouter.provideRequest(DavStorage.layerMemory));
```

`DavServer.respond({ path, user, maxSize? })` answers a request of `user`, `{ id, displayName?, addresses? }`. **Sign the user in first: the server does not check who it is.** A user sees only their own calendars and address books, which are at `/dav/{id}/calendars/` and `/dav/{id}/addressbooks/`. `DavServer.wellKnown(path)` adds the routes that let a program find the server from a domain.

What it does:

- It makes, changes and deletes calendars and address books, and keeps properties that it does not know, such as a colour.
- It stores objects exactly as they were written, each with an ETag, and honours `If-Match` and `If-None-Match`, so a program that sends them never overwrites a change that it has not seen.
- It refuses an object that breaks a rule of [`Conformance`](#conformance-checks-conformance), and a `UID` that the collection already has. Why is in the log, at the level `Debug`.
- It gives several objects at once, and what has changed since the last sync.
- It finds events by time, text and parameters, and cards by any property, gives each occurrence of a recurring event as an event of its own (`expand`), and works out busy times.

Searches read every object of the collection, 100 at a time. An event whose dates make no sense counts as found and is given whole. A request that would give more than 10,000 occurrences of one event is refused.

It has no locks, scheduling, sharing, `COPY` or `MOVE`.

### Your own storage

`DavStorage.layerMemory` is for tests and prototypes: what it holds is gone when the program ends. For a database, provide a `DavStorage` of your own. It keeps text and does not need to understand it, but it must keep these promises:

| Operation | Promise |
| --- | --- |
| `write(id, object, replaces)` | Writes only if the object still has the version `replaces`, or with `None` does not exist. If not, it fails with `DavStorageConflict`, and the server reads again and decides anew. Fails with `DavStorageUidConflict` when another object in the collection has the `uid`. |
| `remove(id, name, version)` | Deletes only that version, or fails with `DavStorageConflict`. |
| `makeCollection(id, properties)` | Fails with `DavStorageConflict` when the collection exists. |
| `changes(id, since, limit?)` | What has changed since a `revision`, oldest first, or everything with `None`. Gives `None` for a revision that the collection never had or no longer knows, and the program then reads everything. |

A `version` and a `revision` must never come back, also not after something was deleted and made again: count up in one place, or use random ones. Any other failure is a `DavStorageError`, which `respond` fails with.

## Standards

Implements RFC 5545 content lines, components and escaping. `ContentLine` implements RFC 6868 parameter value encoding. `Itip` implements the scheduling messages of RFC 5546, except for `VFREEBUSY`. The properties of RFC 7986 are in the object model. RFC 7529 (non-Gregorian recurrence) is not implemented; its properties and rule parts pass through the parser as they are.
