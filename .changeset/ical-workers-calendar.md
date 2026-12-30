---
"@thomasfosterau/effect-ical": patch
---

`CalDav.makeCalendar` works from Cloudflare Workers. Their `fetch` refuses the `MKCALENDAR` method, so the request failed before any server saw it; it is now made again with an extended `MKCOL`, as for a server without `MKCALENDAR`.
