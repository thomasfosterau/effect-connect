---
"@thomasfosterau/effect-ical": minor
---

Add scheduling to `CalDav` (RFC 6638): `availability` asks the server when people are busy, `updateParticipation` stores an attendee's answer unless the organizer has changed the event, and `deliveries` and `setDelivery` read and set who sends the messages. Objects have their `scheduleTag`. `DavXml` has `scheduleTag` and `parseScheduleResponse`.
