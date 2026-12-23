---
"@thomasfosterau/effect-connect": minor
---

Add JMAP push and JMAP for Contacts. `Jmap.events` is a stream of the changes a server pushes, reconnecting with backoff. The new `./JmapContacts` subpath lists address books, and queries, gets, follows and changes contact cards. `JmapMail.query` also returns the emails' `state`, to call `JmapMail.changes` with. A `Jmap.Client` written by hand now needs an `eventSource`.
