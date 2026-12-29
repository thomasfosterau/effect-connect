# @thomasfosterau/effect-ical

iCalendar (RFC 5545) and vCard (RFC 6350): a typed object model, parsers and encoders, dates and recurrence, scheduling messages, and WebDAV, CalDAV and CardDAV clients and a server. Peers: `effect`, `@thomasfosterau/effect-parse`, and `@thomasfosterau/effect-xml` (optional) for the WebDAV modules.

## Boundary

Imports nothing from this workspace. The core's own `ICalendar`, `VCard`, `WebDav*`, `CalDav`, `CardDav` and `DavStore` are separate modules with separate types: neither package builds on the other.

## Invariants

- **`index.ts` re-exports modules as namespaces**, and also the plain object model, parser, encoder and builders by name. `CalendarFeed` and the WebDAV modules (`DavXml`, `WebDav`, `CalDav`, `CardDav`, `DavSync`, `DavLock`, `DavAuth`, `DavDiscovery`, `DavServer`, `DavStorage`) are only subpaths: they need effect-xml, load `effect/http`, or are only for a module that does.
- **The golden file is the behaviour contract.** `tests/characterisation.test.ts` pins behaviour against `tests/fixtures/corpus.golden.json`. A failure there is a behaviour change: fix the code, or edit that entry by hand for a deliberate change. Never regenerate the whole file.
- **The parser's quirks are deliberate.** A failed (e.g. unclosed) child component is skipped and its lines re-scanned as the parent's own; an `END:X` that does not match the open component is kept as a property; non-integer numeric properties stay text.
- **No loops or recursion over lines.** The line scanner is `Arr.unfold` (linear, stack-safe); recursion happens only per nesting level, so very large calendars still parse.
- **Parsing and encoding are pure `Result` functions**; the Effect API wraps them. No encoder lets a value add a content line.
- **`sideEffects: false`**: no top-level statements in `src/`.
- **`internal/` is not public**: not a subpath, excluded from docgen.

## Tests

- Tests run Effects through `tests/helpers/effect.ts`.
- `tests/fuzz.test.ts` feeds the parsers seeded mutations of valid input. A failure lists the seeds; `mutate(samples, seed)` gives the text back. After changing a parser or encoder, run it for longer: `FUZZ_RUNS=100000 vp test run tests/fuzz.test.ts`.
- `tests/fixtures/producers/` has files that look like the exports of common programs, written by hand. When a real file breaks something, add what broke to the file of that program, never the file itself: it holds someone's data.
- `tests/integration/servers.test.ts` holds for any server. With the unit tests it asks `DavServer`; `vp run test:integration` runs it against Radicale and SabreDAV, which it starts (needs uv or pipx, PHP and Composer).
