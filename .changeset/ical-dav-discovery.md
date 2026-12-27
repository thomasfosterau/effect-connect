---
"@thomasfosterau/effect-ical": minor
---

Add `DavDiscovery`: `discover("me@example.com", { service: "caldav" })` finds a user's calendars or address books through DNS and `/.well-known/` (RFC 6764), the user's principal and its home sets. DNS lookups need a `DnsResolver` (`nodeResolver` makes one from `node:dns/promises`); a host outside the domain is refused unless you trust it.

It is only at its own subpath, `@thomasfosterau/effect-ical/DavDiscovery`, and needs the optional peer `@thomasfosterau/effect-xml`. `WebDav` also has `resolveUrl`, and `DavXml` has the properties `calendarUserAddresses`, `scheduleInbox` and `scheduleOutbox`.
