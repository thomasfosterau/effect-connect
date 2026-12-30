/**
 * The plain object model: encode a `VCalendar` with `encodeSync`, parse text
 * back with `parse`, and round-trip a calendar.
 *
 * `tests/examples.test.ts` runs it (with `vp run test:unit`), so it is proved
 * to run against the current API.
 */

import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { Encoder, Parser } from "../src/index.ts";
import type { Model } from "../src/index.ts";

/** Runs this example, logging through the `Console` service. */
export const main = Effect.fn("examples/basic")(function* () {
  yield* Console.log("=== Example 1: Creating a simple event ===\n");

  // Create a simple calendar with an event
  const calendar: Model.VCalendar = {
    component: "VCALENDAR",
    version: "2.0",
    prodid: { value: "-//Example Corp//Example App//EN" },
    calscale: { value: "GREGORIAN" },
    events: [
      {
        component: "VEVENT",
        uid: { value: "event-001@example.com" },
        dtstamp: { value: "20240101T000000Z" },
        dtstart: { value: "20240115T100000Z" },
        dtend: { value: "20240115T110000Z" },
        summary: { value: "Team Standup" },
        description: { value: "Daily team standup meeting" },
        location: { value: "Conference Room A" },
        status: { value: "CONFIRMED" },
      },
    ],
  };

  // Encode to iCal format
  const icalString = Encoder.encodeSync(calendar);
  yield* Console.log("Encoded iCalendar:");
  yield* Console.log(icalString);

  yield* Console.log("\n=== Example 2: Parsing an iCalendar string ===\n");

  // Parse the iCal string back
  const parsed = yield* Parser.parse(icalString);
  yield* Console.log("Successfully parsed calendar!");
  yield* Console.log(`Product ID: ${parsed.prodid.value}`);
  yield* Console.log(`Version: ${parsed.version}`);
  yield* Console.log(`Number of events: ${parsed.events?.length ?? 0}`);

  const [first] = parsed.events ?? [];
  if (first) {
    yield* Console.log(`\nFirst event:`);
    yield* Console.log(`  UID: ${first.uid?.value}`);
    yield* Console.log(`  Summary: ${first.summary?.value}`);
    yield* Console.log(`  Start: ${first.dtstart?.value}`);
    yield* Console.log(`  Location: ${first.location?.value}`);
  }

  yield* Console.log("\n=== Example 3: Creating an event with an alarm ===\n");

  const eventWithAlarm: Model.VEvent = {
    component: "VEVENT",
    uid: { value: "event-002@example.com" },
    dtstamp: { value: "20240101T000000Z" },
    dtstart: { value: "20240120T143000Z" },
    dtend: { value: "20240120T153000Z" },
    summary: { value: "Doctor Appointment" },
    location: { value: "City Medical Center" },
    description: { value: "Annual checkup" },
    status: { value: "CONFIRMED" },
    alarms: [
      {
        component: "VALARM",
        action: { value: "DISPLAY" },
        trigger: { value: "-PT15M" }, // 15 minutes before
        description: { value: "Reminder: Doctor appointment in 15 minutes" },
      },
      {
        component: "VALARM",
        action: { value: "DISPLAY" },
        trigger: { value: "-P1D" }, // 1 day before
        description: { value: "Reminder: Doctor appointment tomorrow" },
      },
    ],
  };

  const calendarWithAlarm: Model.VCalendar = {
    component: "VCALENDAR",
    version: "2.0",
    prodid: { value: "-//Example Corp//Example App//EN" },
    events: [eventWithAlarm],
  };

  const icalWithAlarm = Encoder.encodeSync(calendarWithAlarm);
  yield* Console.log("Event with alarms:");
  yield* Console.log(icalWithAlarm);

  yield* Console.log("\n=== Example 4: Creating a todo list ===\n");

  const todoCalendar: Model.VCalendar = {
    component: "VCALENDAR",
    version: "2.0",
    prodid: { value: "-//Example Corp//Example App//EN" },
    todos: [
      {
        component: "VTODO",
        uid: { value: "todo-001@example.com" },
        dtstamp: { value: "20240101T000000Z" },
        dtstart: { value: "20240110T090000Z" },
        due: { value: "20240115T170000Z" },
        summary: { value: "Complete project proposal" },
        description: { value: "Draft and submit Q1 project proposal" },
        status: { value: "IN-PROCESS" },
        percent: { value: 60 },
        priority: { value: 1 },
      },
      {
        component: "VTODO",
        uid: { value: "todo-002@example.com" },
        dtstamp: { value: "20240101T000000Z" },
        due: { value: "20240112T170000Z" },
        summary: { value: "Review pull requests" },
        status: { value: "NEEDS-ACTION" },
        priority: { value: 2 },
      },
    ],
  };

  const todoIcal = Encoder.encodeSync(todoCalendar);
  yield* Console.log("Todo list:");
  yield* Console.log(todoIcal);

  yield* Console.log("\n=== Example 5: Round-trip conversion ===\n");

  const originalCal: Model.VCalendar = {
    component: "VCALENDAR",
    version: "2.0",
    prodid: { value: "-//Example Corp//Example App//EN" },
    name: { value: "My Calendar" },
    description: { value: "Personal calendar" },
    events: [
      {
        component: "VEVENT",
        uid: { value: "unique-123" },
        dtstart: { value: "20240201T120000Z" },
        dtend: { value: "20240201T130000Z" },
        summary: { value: "Lunch Meeting" },
        categories: [{ value: ["Work", "Meeting"] }],
        priority: { value: 5 },
      },
    ],
  };

  // Encode
  const encoded = Encoder.encodeSync(originalCal);
  yield* Console.log("Original calendar encoded to:");
  yield* Console.log(encoded.substring(0, 200) + "...\n");

  // Parse back
  const decoded = yield* Parser.parse(encoded);
  yield* Console.log("Round-trip successful!");
  yield* Console.log("Verification:");
  yield* Console.log(`  Name preserved: ${decoded.name?.value === originalCal.name?.value}`);
  yield* Console.log(
    `  Description preserved: ${decoded.description?.value === originalCal.description?.value}`,
  );
  yield* Console.log(
    `  Event UID preserved: ${decoded.events?.[0]?.uid?.value === originalCal.events?.[0]?.uid?.value}`,
  );
  yield* Console.log(
    `  Event summary preserved: ${decoded.events?.[0]?.summary?.value === originalCal.events?.[0]?.summary?.value}`,
  );
});
