import { assert, describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { createCalendar, createEvent, createTodo, CalendarBuilder } from "../src/Builder.ts";
import { parseResult } from "../src/Parser.ts";
import { failureTag } from "./helpers/effect.ts";

/** The message of the error, or nothing for a success. */
const messageOf = <A>(result: Result.Result<A, { readonly message: string }>) =>
  Result.match(result, { onSuccess: () => "", onFailure: ({ message }) => message });

describe("Builder API", () => {
  describe("CalendarBuilder", () => {
    it("should create a simple calendar", () => {
      const calendar = createCalendar("-//Test//Test//EN")
        .name("My Calendar")
        .description("Test calendar")
        .buildUnsafe();

      expect(calendar.component).toBe("VCALENDAR");
      expect(calendar.version).toBe("2.0");
      expect(calendar.prodid.value).toBe("-//Test//Test//EN");
      expect(calendar.name?.value).toBe("My Calendar");
      expect(calendar.description?.value).toBe("Test calendar");
    });

    it("should create a calendar with events", () => {
      const calendar = createCalendar("-//Test//Test//EN")
        .event((eventBuilder) =>
          eventBuilder
            .uid("event1")
            .dtstart("20240101T120000Z")
            .dtend("20240101T130000Z")
            .summary("Meeting"),
        )
        .event((eventBuilder) =>
          eventBuilder.uid("event2").dtstart("20240102T140000Z").summary("Another Meeting"),
        )
        .buildUnsafe();

      expect(calendar.events?.length).toBe(2);
      expect(calendar.events?.[0]?.uid?.value).toBe("event1");
      expect(calendar.events?.[1]?.uid?.value).toBe("event2");
    });

    it("should create a calendar with todos", () => {
      const calendar = createCalendar("-//Test//Test//EN")
        .todo((todoBuilder) =>
          todoBuilder.uid("todo1").summary("Complete task").status("NEEDS-ACTION").priority(1),
        )
        .buildUnsafe();

      expect(calendar.todos?.length).toBe(1);
      expect(calendar.todos?.[0]?.uid?.value).toBe("todo1");
      expect(calendar.todos?.[0]?.status?.value).toBe("NEEDS-ACTION");
    });

    it("should encode calendar to iCal string", () => {
      const icalString = createCalendar("-//Test//Test//EN")
        .name("My Calendar")
        .event((eventBuilder) =>
          eventBuilder.uid("test-event").dtstart("20240101T120000Z").summary("Test Event"),
        )
        .toICalString();

      expect(icalString).toContain("BEGIN:VCALENDAR");
      expect(icalString).toContain("VERSION:2.0");
      expect(icalString).toContain("PRODID:-//Test//Test//EN");
      expect(icalString).toContain("NAME:My Calendar");
      expect(icalString).toContain("BEGIN:VEVENT");
      expect(icalString).toContain("UID:test-event");
      expect(icalString).toContain("SUMMARY:Test Event");
    });

    it("fails without a prodid", () => {
      const builder = new CalendarBuilder();
      expect(messageOf(builder.build())).toBe("Calendar requires prodid");
      expect(() => builder.buildUnsafe()).toThrow("Calendar requires prodid");
    });

    it("reports the first incomplete event it was given when it is built", () => {
      const builder = createCalendar("-//Test//Test//EN")
        .event((eventBuilder) => eventBuilder.summary("No start"))
        .event((eventBuilder) => eventBuilder.dtstart("20240101T120000Z"));
      expect(messageOf(builder.build())).toBe("Event requires dtstart");
      expect(() => builder.buildUnsafe()).toThrow("Event requires dtstart");
    });

    it("encodes, or fails with the error of build()", () => {
      const builder = createCalendar("-//Test//Test//EN");
      expect(failureTag(builder.toICalEffect())).toEqual(Option.none());
      builder.event((eventBuilder) => eventBuilder.summary("No start"));
      expect(failureTag(builder.toICalEffect())).toEqual(Option.some("BuildError"));
      expect(() => builder.toICalString()).toThrow("Event requires dtstart");
    });
  });

  describe("EventBuilder", () => {
    it("should create a simple event", () => {
      const event = createEvent()
        .uid("test-event")
        .dtstart("20240101T120000Z")
        .dtend("20240101T130000Z")
        .summary("Test Event")
        .description("Event description")
        .location("Test Location")
        .buildUnsafe();

      expect(event.component).toBe("VEVENT");
      expect(event.uid?.value).toBe("test-event");
      expect(event.dtstart.value).toBe("20240101T120000Z");
      expect(event.dtend?.value).toBe("20240101T130000Z");
      expect(event.summary?.value).toBe("Test Event");
      expect(event.description?.value).toBe("Event description");
      expect(event.location?.value).toBe("Test Location");
    });

    it("should add attendees to event", () => {
      const event = createEvent()
        .dtstart("20240101T120000Z")
        .addAttendee("mailto:user1@example.com")
        .addAttendee("mailto:user2@example.com")
        .buildUnsafe();

      expect(event.attendee?.length).toBe(2);
      expect(event.attendee?.[0]?.value).toBe("mailto:user1@example.com");
      expect(event.attendee?.[1]?.value).toBe("mailto:user2@example.com");
    });

    it("should set event properties", () => {
      const event = createEvent()
        .dtstart("20240101T120000Z")
        .status("CONFIRMED")
        .priority(5)
        .classification("PRIVATE")
        .categories(["Work", "Meeting"])
        .geo(40.7128, -74.006)
        .url("https://example.com")
        .buildUnsafe();

      expect(event.status?.value).toBe("CONFIRMED");
      expect(event.priority?.value).toBe(5);
      expect(event.class?.value).toBe("PRIVATE");
      expect(event.categories).toEqual([{ value: ["Work", "Meeting"] }]);
      expect(event.geo?.value).toEqual({ lat: 40.7128, lon: -74.006 });
      expect(event.url?.value).toBe("https://example.com");
    });

    it("should add alarms to event", () => {
      const event = createEvent()
        .dtstart("20240101T120000Z")
        .addDisplayAlarm("-PT15M", "15 minutes before")
        .addDisplayAlarm("-PT1H", "1 hour before")
        .buildUnsafe();

      expect(event.alarms?.length).toBe(2);
      expect(event.alarms?.[0]?.action?.value).toBe("DISPLAY");
      expect(event.alarms?.[0]?.trigger?.value).toBe("-PT15M");
      expect(event.alarms?.[1]?.trigger?.value).toBe("-PT1H");
    });

    it.each([createEvent(), createEvent().dtstart("")])("fails without a dtstart", (builder) => {
      expect(messageOf(builder.build())).toBe("Event requires dtstart");
      expect(() => builder.buildUnsafe()).toThrow("Event requires dtstart");
    });
  });

  describe("TodoBuilder", () => {
    it("should create a simple todo", () => {
      const todo = createTodo()
        .uid("test-todo")
        .summary("Complete task")
        .description("Task description")
        .status("NEEDS-ACTION")
        .priority(1)
        .build();

      expect(todo.component).toBe("VTODO");
      expect(todo.uid?.value).toBe("test-todo");
      expect(todo.summary?.value).toBe("Complete task");
      expect(todo.description?.value).toBe("Task description");
      expect(todo.status?.value).toBe("NEEDS-ACTION");
      expect(todo.priority?.value).toBe(1);
    });

    it("should set percent complete", () => {
      const todo = createTodo().summary("Task").percentComplete(50).build();

      expect(todo.percent?.value).toBe(50);
    });

    it("should clamp percent complete to 0-100", () => {
      const todo1 = createTodo().percentComplete(-10).build();
      const todo2 = createTodo().percentComplete(150).build();

      expect(todo1.percent?.value).toBe(0);
      expect(todo2.percent?.value).toBe(100);
    });

    it("should set due date and completed date", () => {
      const todo = createTodo()
        .summary("Task")
        .dtstart("20240101T090000Z")
        .due("20240105T170000Z")
        .completed("20240104T160000Z")
        .build();

      expect(todo.dtstart?.value).toBe("20240101T090000Z");
      expect(todo.due?.value).toBe("20240105T170000Z");
      expect(todo.completed?.value).toBe("20240104T160000Z");
    });
  });

  describe("Integration with parser", () => {
    it("should round-trip calendar built with builder", () => {
      const icalString = createCalendar("-//Test//Test//EN")
        .name("Test Calendar")
        .calscale("GREGORIAN")
        .event((eventBuilder) =>
          eventBuilder
            .uid("event-123")
            .dtstart("20240115T100000Z")
            .dtend("20240115T110000Z")
            .summary("Team Meeting")
            .description("Weekly sync")
            .location("Office")
            .status("CONFIRMED")
            .priority(5),
        )
        .todo((todoBuilder) =>
          todoBuilder.uid("todo-456").summary("Review PR").status("IN-PROCESS").percentComplete(75),
        )
        .toICalString();

      const result = parseResult(icalString);
      assert(Result.isSuccess(result));
      const calendar = result.success;
      expect(calendar.prodid.value).toBe("-//Test//Test//EN");
      expect(calendar.name?.value).toBe("Test Calendar");
      expect(calendar.calscale?.value).toBe("GREGORIAN");

      expect(calendar.events).toMatchObject([
        {
          uid: { value: "event-123" },
          summary: { value: "Team Meeting" },
          description: { value: "Weekly sync" },
          status: { value: "CONFIRMED" },
        },
      ]);
      expect(calendar.todos).toMatchObject([
        {
          uid: { value: "todo-456" },
          summary: { value: "Review PR" },
          status: { value: "IN-PROCESS" },
          percent: { value: 75 },
        },
      ]);
    });
  });
});
