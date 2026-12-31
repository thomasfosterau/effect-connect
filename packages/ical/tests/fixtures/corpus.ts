/**
 * Characterisation corpus: inputs covering every documented behaviour of the
 * parser, the encoder, the builders and the pipeable modules, edge cases
 * included. `tests/characterisation.test.ts` checks each against
 * `corpus.golden.json`. Add a case only together with its golden output;
 * record a deliberate behaviour change by editing that entry by hand.
 *
 * @module
 */

import type * as Effect from "effect/Effect";
import { pipe } from "effect/Function";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import { Builder, Calendar, Encoder, Event, Parser, Todo } from "../../src/index.ts";
import type { Model } from "../../src/index.ts";

/** Calendar texts fed to the parser (and to `Calendar.decode`). */
export const parseInputs: Record.ReadonlyRecord<string, string> = {
  simple: "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//Test//EN\nEND:VCALENDAR\n",
  crlf: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20240101T120000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
  folded:
    "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nBEGIN:VEVENT\nUID:e\nDTSTART:20240101T120000Z\nSUMMARY:This is a very long summary that has been folded according to RFC 5\n 545 line folding rules\nDESCRIPTION:tab\n\tcontinued\nEND:VEVENT\nEND:VCALENDAR\n",
  everyComponent: [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Test//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "NAME:Work",
    "DESCRIPTION:Work calendar",
    "X-WR-CALNAME:Custom",
    "BEGIN:VTIMEZONE",
    "TZID:Europe/London",
    "LAST-MODIFIED:20240101T000000Z",
    "TZURL:http://tz.example/london",
    "BEGIN:STANDARD",
    "DTSTART:19701025T020000",
    "TZOFFSETFROM:+0100",
    "TZOFFSETTO:+0000",
    "TZNAME:GMT",
    "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
    "END:STANDARD",
    "BEGIN:DAYLIGHT",
    "DTSTART:19700329T010000",
    "TZOFFSETFROM:+0000",
    "TZOFFSETTO:+0100",
    "TZNAME:BST",
    "END:DAYLIGHT",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "UID:event1",
    "DTSTAMP:20240101T000000Z",
    "DTSTART;TZID=Europe/London:20240101T120000",
    "DTEND:20240101T130000Z",
    "SUMMARY:Event\\, escaped",
    'ATTENDEE;CN="Doe, John";ROLE=REQ-PARTICIPANT:mailto:john@example.com',
    "ATTENDEE:mailto:jane@example.com",
    "CATEGORIES:WORK,MEETING",
    "CATEGORIES:EXTRA",
    "RDATE:20240201T120000Z",
    "EXDATE:20240301T120000Z",
    "EXDATE:20240401T120000Z",
    "PRIORITY:5",
    "SEQUENCE:2",
    "GEO:37.386013;-122.082932",
    "STATUS:CONFIRMED",
    "CLASS:PRIVATE",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "TRIGGER:-PT15M",
    "REPEAT:3",
    "DURATION:PT5M",
    "END:VALARM",
    "BEGIN:VALARM",
    "ACTION:AUDIO",
    "TRIGGER:-PT5M",
    "END:VALARM",
    "END:VEVENT",
    "BEGIN:VTODO",
    "UID:todo1",
    "PERCENT-COMPLETE:40",
    "PRIORITY:high",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "TRIGGER:-PT1H",
    "END:VALARM",
    "END:VTODO",
    "BEGIN:VJOURNAL",
    "UID:journal1",
    "SUMMARY:Notes",
    "END:VJOURNAL",
    "BEGIN:VFREEBUSY",
    "UID:fb1",
    "DTSTART:20240101T000000Z",
    "DTEND:20240102T000000Z",
    "FREEBUSY;FBTYPE=BUSY:20240101T090000Z/20240101T100000Z",
    "END:VFREEBUSY",
    "BEGIN:X-CUSTOM",
    "FOO:bar",
    "END:X-CUSTOM",
    "END:VCALENDAR",
    "",
  ].join("\n"),
  lowercaseNames:
    "begin:VCALENDAR\nversion:2.0\nprodid:-//Test//EN\nbegin:VEVENT\nsummary:lower\ndtstart:20240101\nend:VEVENT\nend:VCALENDAR\n",
  junkAround:
    "garbage line\nX-BEFORE:1\nBEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nEND:VCALENDAR\nmore garbage\n",
  noCalendar: "BEGIN:VEVENT\nDTSTART:20240101\nEND:VEVENT\n",
  empty: "",
  missingVersion: "BEGIN:VCALENDAR\nPRODID:-//Test//EN\nEND:VCALENDAR\n",
  wrongVersion: "BEGIN:VCALENDAR\nVERSION:1.0\nPRODID:-//Test//EN\nEND:VCALENDAR\n",
  missingProdid: "BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR\n",
  invalidLineInCalendar:
    "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nnot a content line\nEND:VCALENDAR\n",
  invalidLineInEvent:
    "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nBEGIN:VEVENT\nDTSTART:20240101\nbroken\nEND:VEVENT\nEND:VCALENDAR\n",
  invalidLineInAlarm:
    "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nBEGIN:VEVENT\nDTSTART:20240101\nBEGIN:VALARM\nACTION:DISPLAY\nbroken\nEND:VALARM\nEND:VEVENT\nEND:VCALENDAR\n",
  unclosedEvent:
    "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nBEGIN:VEVENT\nSUMMARY:leaks\nDTSTART:20240101\nEND:VCALENDAR\n",
  unclosedCalendar: "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\n",
  mismatchedEnd:
    "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nBEGIN:VEVENT\nDTSTART:20240101\nEND:VCALENDAR\nEND:VEVENT\nEND:VCALENDAR\n",
  unclosedEventThenInvalid:
    "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nBEGIN:VEVENT\nDTSTART:20240101\nEND:VCALENDAR\nbroken\n",
  leadingContinuation: " orphan\nBEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nEND:VCALENDAR\n",
  whitespaceOnlyLine: "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test\n \n//EN\nEND:VCALENDAR\n",
  duplicateProperty:
    "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//First//EN\nPRODID:-//Second//EN\nBEGIN:VEVENT\nDTSTART:1\nDTSTART:2\nSUMMARY:a\nSUMMARY:b\nEND:VEVENT\nEND:VCALENDAR\n",
  oddParameters:
    'BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nBEGIN:VEVENT\nDTSTART;VALUE;X="q";Y="unterminated:20240101\nURL:https://example.com/a:b\nEND:VEVENT\nEND:VCALENDAR\n',
  emptyBegin: "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nBEGIN:\nEND:\nEND:VCALENDAR\n",
  descriptionAfterEvent:
    "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nBEGIN:VEVENT\nDTSTART:20240101\nDESCRIPTION:event description\nEND:VEVENT\nDESCRIPTION:calendar description\nEND:VCALENDAR\n",
  nestedCalendar:
    "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Outer//EN\nBEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Inner//EN\nEND:VCALENDAR\nEND:VCALENDAR\n",
  calendarValuesWithColons:
    "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:urn:example:prodid\nMETHOD:REQUEST\nEND:VCALENDAR\n",
  escapedIdentifiers: [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Example\\, Inc.//App//EN",
    "BEGIN:VTIMEZONE",
    "TZID:(UTC+10:00) Canberra\\, Melbourne\\, Sydney",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "UID:a\\,b\\;c",
    'DTSTART;TZID="(UTC+10:00) Canberra, Melbourne, Sydney":20240115T100000',
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\n"),
  everyProperty: [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Test//EN",
    "UID:cal",
    "URL:https://example.com/",
    "LAST-MODIFIED:20240101T000000Z",
    "CATEGORIES:Team,Public",
    "REFRESH-INTERVAL;VALUE=DURATION:PT12H",
    "SOURCE;VALUE=URI:https://example.com/c.ics",
    "COLOR:navy",
    "IMAGE;VALUE=URI:https://example.com/c.png",
    "X-WR-CALNAME:Kept in extra",
    "BEGIN:VTIMEZONE",
    "TZID:A",
    "BEGIN:STANDARD",
    "DTSTART:19701025T020000",
    "TZOFFSETFROM:+0100",
    "TZOFFSETTO:+0000",
    "RDATE:19711031T020000",
    "RDATE:19721029T020000",
    "COMMENT:Winter",
    "END:STANDARD",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "UID:e",
    "DTSTART:20240115T100000Z",
    "ORGANIZER;CN=Ann:mailto:ann@example.com",
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:bob@example.com",
    "CATEGORIES;LANGUAGE=en:Work,Plan\\, B",
    "CLASS:PRIVATE",
    "URL:https://example.com/1",
    "RRULE:FREQ=DAILY;COUNT=3",
    "RDATE;VALUE=DATE:20240201,20240202",
    "EXDATE;TZID=Europe/Paris:20240203T090000",
    "SEQUENCE:2",
    "CREATED:20240101T080000Z",
    "LAST-MODIFIED:20240102T080000Z",
    "RECURRENCE-ID;RANGE=THISANDFUTURE:20240115T100000Z",
    "RELATED-TO;RELTYPE=SIBLING:a\\,b",
    "RELATED-TO:c",
    "ATTACH;FMTTYPE=text/plain:https://example.com/a.txt",
    "ATTACH;VALUE=BINARY;ENCODING=BASE64:AAEC",
    "COMMENT;LANGUAGE=en:One\\, two",
    "COMMENT:Three",
    "CONTACT:Jim\\, 555-1234",
    "REQUEST-STATUS:2.0;Success",
    "REQUEST-STATUS:3.1;Invalid property value;DTSTART:96-Apr-01",
    "COLOR:turquoise",
    "IMAGE;VALUE=URI;DISPLAY=BADGE:https://example.com/i.png",
    "GEO:-42.88;147.33",
    "RESOURCES:Projector,Room 1",
    "CONFERENCE;VALUE=URI;FEATURE=AUDIO,VIDEO:https://meet.example.com/a",
    "CONFERENCE;VALUE=URI:tel:+1-555",
    "TRANSP:TRANSPARENT",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "TRIGGER:-PT5M",
    "UID:alarm",
    "ACKNOWLEDGED:20240115T095500Z",
    "RELATED-TO;RELTYPE=SNOOZE:other",
    "END:VALARM",
    "END:VEVENT",
    "BEGIN:VTODO",
    "UID:t",
    "ORGANIZER;CN=Ann:mailto:ann@example.com",
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:bob@example.com",
    "CATEGORIES;LANGUAGE=en:Work,Plan\\, B",
    "CLASS:PRIVATE",
    "URL:https://example.com/1",
    "RRULE:FREQ=DAILY;COUNT=3",
    "RDATE;VALUE=DATE:20240201,20240202",
    "EXDATE;TZID=Europe/Paris:20240203T090000",
    "SEQUENCE:2",
    "CREATED:20240101T080000Z",
    "LAST-MODIFIED:20240102T080000Z",
    "RECURRENCE-ID;RANGE=THISANDFUTURE:20240115T100000Z",
    "RELATED-TO;RELTYPE=SIBLING:a\\,b",
    "RELATED-TO:c",
    "ATTACH;FMTTYPE=text/plain:https://example.com/a.txt",
    "ATTACH;VALUE=BINARY;ENCODING=BASE64:AAEC",
    "COMMENT;LANGUAGE=en:One\\, two",
    "COMMENT:Three",
    "CONTACT:Jim\\, 555-1234",
    "REQUEST-STATUS:2.0;Success",
    "REQUEST-STATUS:3.1;Invalid property value;DTSTART:96-Apr-01",
    "COLOR:turquoise",
    "IMAGE;VALUE=URI;DISPLAY=BADGE:https://example.com/i.png",
    "GEO:-42.88;147.33",
    "RESOURCES:Projector,Room 1",
    "CONFERENCE;VALUE=URI;FEATURE=AUDIO,VIDEO:https://meet.example.com/a",
    "CONFERENCE;VALUE=URI:tel:+1-555",
    "END:VTODO",
    "BEGIN:VJOURNAL",
    "UID:j",
    "ORGANIZER;CN=Ann:mailto:ann@example.com",
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:bob@example.com",
    "CATEGORIES;LANGUAGE=en:Work,Plan\\, B",
    "CLASS:PRIVATE",
    "URL:https://example.com/1",
    "RRULE:FREQ=DAILY;COUNT=3",
    "RDATE;VALUE=DATE:20240201,20240202",
    "EXDATE;TZID=Europe/Paris:20240203T090000",
    "SEQUENCE:2",
    "CREATED:20240101T080000Z",
    "LAST-MODIFIED:20240102T080000Z",
    "RECURRENCE-ID;RANGE=THISANDFUTURE:20240115T100000Z",
    "RELATED-TO;RELTYPE=SIBLING:a\\,b",
    "RELATED-TO:c",
    "ATTACH;FMTTYPE=text/plain:https://example.com/a.txt",
    "ATTACH;VALUE=BINARY;ENCODING=BASE64:AAEC",
    "COMMENT;LANGUAGE=en:One\\, two",
    "COMMENT:Three",
    "CONTACT:Jim\\, 555-1234",
    "REQUEST-STATUS:2.0;Success",
    "REQUEST-STATUS:3.1;Invalid property value;DTSTART:96-Apr-01",
    "COLOR:turquoise",
    "IMAGE;VALUE=URI;DISPLAY=BADGE:https://example.com/i.png",
    "END:VJOURNAL",
    "BEGIN:VFREEBUSY",
    "UID:f",
    "DTSTART:20240115T000000Z",
    "DTEND:20240116T000000Z",
    "FREEBUSY;FBTYPE=BUSY-TENTATIVE:20240115T090000Z/PT1H,20240115T140000Z/20240115T150000Z",
    "FREEBUSY:20240115T160000Z/PT1H",
    "CONTACT:Jim",
    "COMMENT:One",
    "COMMENT:Two",
    "REQUEST-STATUS:2.0;Success",
    "END:VFREEBUSY",
    "END:VCALENDAR",
    "",
  ].join("\n"),
  // An iTIP message need not have a DTSTART, and nothing makes a file complete.
  lackingProperties: [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Test//EN",
    "METHOD:CANCEL",
    "BEGIN:VTIMEZONE",
    "BEGIN:STANDARD",
    "TZNAME:X",
    "END:STANDARD",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "UID:e",
    "BEGIN:VALARM",
    "DESCRIPTION:Soon",
    "END:VALARM",
    "END:VEVENT",
    "BEGIN:VFREEBUSY",
    "UID:f",
    "END:VFREEBUSY",
    "END:VCALENDAR",
    "",
  ].join("\n"),
};

/** `calendar` with a required field unset at runtime, as a caller that bypassed the types (plain JS, a JSON payload) could pass it. */
const erase = (calendar: Model.VCalendar, field: "version" | "prodid"): Model.VCalendar =>
  Object.assign({ ...calendar }, { [field]: undefined });

const longText =
  "This is a very long summary that should be folded according to RFC 5545 line folding rules to ensure proper formatting";
const multiByteText = "Café ☕ réunion — 東京 meeting with 🎉 emoji and ümlauts ".repeat(4);

/** Calendar values fed to the encoder. */
export const encodeInputs: Record.ReadonlyRecord<string, Model.VCalendar> = {
  minimal: { component: "VCALENDAR", version: "2.0", prodid: { value: "-//Test//EN" } },
  // Deliberately invalid input, to exercise the encoder's own required-property
  // checks for callers that bypass the types.
  missingVersion: erase(
    { component: "VCALENDAR", version: "2.0", prodid: { value: "-//Test//EN" } },
    "version",
  ),
  missingProdid: erase(
    { component: "VCALENDAR", version: "2.0", prodid: { value: "-//Test//EN" } },
    "prodid",
  ),
  escapedIdentifiers: {
    component: "VCALENDAR",
    version: "2.0",
    prodid: { value: "-//Example, Inc.//App//EN" },
    timezones: [
      { component: "VTIMEZONE", tzid: { value: "(UTC+10:00) Canberra, Melbourne, Sydney" } },
    ],
    events: [
      { component: "VEVENT", uid: { value: "a,b;c" }, dtstart: { value: "20240115T100000" } },
    ],
  },
  emptyProdid: { component: "VCALENDAR", version: "2.0", prodid: { value: "" } },
  everything: {
    component: "VCALENDAR",
    version: "2.0",
    prodid: { value: "-//Test//EN" },
    calscale: { value: "GREGORIAN" },
    method: { value: "PUBLISH" },
    name: { value: "Name; with, specials\\" },
    description: { value: "Line one\nLine two" },
    timezones: [
      {
        component: "VTIMEZONE",
        tzid: { value: "Europe/London" },
        lastmod: { value: "20240101T000000Z" },
        tzurl: { value: "http://tz.example/london" },
        standard: [
          {
            dtstart: { value: "19701025T020000" },
            tzoffsetfrom: { value: "+0100" },
            tzoffsetto: { value: "+0000" },
            rrule: { value: "FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU" },
            tzname: { value: "GMT" },
          },
        ],
        daylight: [
          {
            dtstart: { value: "19700329T010000" },
            tzoffsetfrom: { value: "+0000" },
            tzoffsetto: { value: "+0100" },
          },
        ],
      },
      { component: "VTIMEZONE", tzid: { value: "UTC" } },
    ],
    events: [
      {
        component: "VEVENT",
        uid: { value: "event1" },
        dtstamp: { value: "20240101T000000Z" },
        dtstart: { value: "20240101T120000Z" },
        dtend: { value: "20240101T130000Z" },
        duration: { value: "PT1H" },
        summary: { value: "Summary; with, specials" },
        description: { value: "Description\nwith newline" },
        location: { value: "Room, 1" },
        organizer: { value: "mailto:org@example.com" },
        attendee: [{ value: "mailto:a@example.com" }, { value: "mailto:b@example.com" }],
        categories: [{ value: ["WORK", "MEETING"] }],
        status: { value: "CONFIRMED" },
        rrule: { value: "FREQ=WEEKLY;COUNT=4" },
        rdate: [{ value: "20240201T120000Z" }],
        exdate: [{ value: "20240301T120000Z" }, { value: "20240401T120000Z" }],
        url: { value: "https://example.com/event" },
        geo: { value: { lat: 37.386013, lon: -122.082932 } },
        priority: { value: 0 },
        class: { value: "PUBLIC" },
        alarms: [
          {
            component: "VALARM",
            action: { value: "EMAIL" },
            trigger: { value: "-PT15M" },
            duration: { value: "PT5M" },
            repeat: { value: 0 },
            description: { value: "Alarm; description" },
            summary: { value: "Alarm, summary" },
            attendee: [{ value: "mailto:a@example.com" }],
            attach: { value: "https://example.com/sound.wav" },
          },
        ],
      },
      {
        component: "VEVENT",
        dtstart: { value: "20240102" },
        summary: { value: "" },
        uid: { value: "" },
      },
      { component: "VEVENT", dtstart: { value: "20240103" }, summary: { value: longText } },
      {
        component: "VEVENT",
        dtstart: { value: "20240104" },
        description: { value: multiByteText },
      },
    ],
    todos: [
      {
        component: "VTODO",
        uid: { value: "todo1" },
        dtstamp: { value: "20240101T000000Z" },
        dtstart: { value: "20240101T090000Z" },
        due: { value: "20240105T170000Z" },
        duration: { value: "P1D" },
        summary: { value: "Todo; summary" },
        description: { value: "Todo, description" },
        location: { value: "Desk" },
        status: { value: "IN-PROCESS" },
        percent: { value: 0 },
        completed: { value: "20240104T170000Z" },
        priority: { value: 9 },
        rrule: { value: "FREQ=DAILY" },
        alarms: [
          { component: "VALARM", action: { value: "DISPLAY" }, trigger: { value: "-PT1H" } },
        ],
      },
      { component: "VTODO" },
    ],
    journals: [
      {
        component: "VJOURNAL",
        uid: { value: "journal1" },
        dtstamp: { value: "20240101T000000Z" },
        dtstart: { value: "20240101" },
        summary: { value: "Journal; summary" },
        description: { value: "Journal, description" },
        status: { value: "FINAL" },
        class: { value: "CONFIDENTIAL" },
      },
      { component: "VJOURNAL" },
    ],
    freebusys: [
      {
        component: "VFREEBUSY",
        uid: { value: "fb1" },
        dtstamp: { value: "20240101T000000Z" },
        dtstart: { value: "20240101T000000Z" },
        dtend: { value: "20240102T000000Z" },
        organizer: { value: "mailto:org@example.com" },
        url: { value: "https://example.com/fb" },
        attendee: [{ value: "mailto:a@example.com" }],
        freebusy: [
          {
            value: {
              type: "BUSY",
              periods: [
                { start: "20240101T090000Z", end: "20240101T100000Z" },
                { start: "20240101T110000Z", end: "20240101T120000Z" },
              ],
            },
          },
          { value: { periods: [{ start: "20240101T130000Z", end: "PT1H" }] } },
        ],
      },
      { component: "VFREEBUSY", dtstart: { value: "20240101" }, dtend: { value: "20240102" } },
    ],
  },
  exactly75: { component: "VCALENDAR", version: "2.0", prodid: { value: "X".repeat(68) } },
  exactly76: { component: "VCALENDAR", version: "2.0", prodid: { value: "X".repeat(69) } },
  veryLong: { component: "VCALENDAR", version: "2.0", prodid: { value: "Y".repeat(400) } },
};

/** A failure as recorded: the error's tag and message. */
export interface Failure {
  readonly tag: string;
  readonly message: string;
}

/** A thrown builder error as recorded: its message. */
interface Thrown {
  readonly thrown: string;
}

/** An Effect's result as recorded: its success value or its failure. */
export type Outcome = { readonly ok: Observed } | { readonly err: Failure };

/** What a scenario yields: a built component, encoded text, an outcome, or a record of those. */
export type Observed =
  | string
  | ReadonlyArray<string>
  | Model.VCalendar
  | Model.VEvent
  | Model.VTodo
  | Calendar.Calendar
  | Event.Event
  | Todo.Todo
  | Thrown
  | Outcome
  | { readonly [field: string]: Observed };

/** Runs an Effect synchronously into its recorded {@link Outcome}. */
export type Run = <
  A extends Observed,
  E extends { readonly _tag: string; readonly message: string },
>(
  effect: Effect.Effect<A, E>,
) => Outcome;

/** Builds a component, recording a thrown builder error as `{ thrown }`. */
const attempt = (build: () => Observed): Observed =>
  Result.merge(
    Result.try({
      try: build,
      catch: (error): Thrown => ({
        thrown: error instanceof Builder.BuildError ? error.message : String(error),
      }),
    }),
  );

/** The fluent builders; each scenario returns built components or encoded text. */
const builderScenarios: Record.ReadonlyRecord<string, () => Observed> = {
  calendarWithEverything: () =>
    Builder.createCalendar("-//Test//EN")
      .calscale("GREGORIAN")
      .method("PUBLISH")
      .name("Name")
      .description("Description")
      .event((eventBuilder) =>
        eventBuilder
          .uid("e1")
          .dtstart("20240101T120000Z")
          .dtend("20240101T130000Z")
          .duration("PT1H")
          .summary("Summary")
          .description("Description")
          .location("Location")
          .organizer("mailto:org@example.com")
          .addAttendee("mailto:a@example.com")
          .addAttendee("mailto:b@example.com")
          .categories(["A", "B"])
          .status("TENTATIVE")
          .rrule("FREQ=DAILY")
          .url("https://example.com")
          .geo(1.5, -2.25)
          .priority(3)
          .classification("PRIVATE")
          .dtstamp("20240101T000000Z")
          .addDisplayAlarm("-PT15M", "Reminder")
          .addDisplayAlarm("-PT5M")
          .addAlarm({
            component: "VALARM",
            action: { value: "AUDIO" },
            trigger: { value: "-PT1M" },
          }),
      )
      .todo((todoBuilder) =>
        todoBuilder
          .uid("t1")
          .dtstart("20240101")
          .due("20240102")
          .duration("P1D")
          .summary("Todo")
          .description("Todo description")
          .location("Desk")
          .status("COMPLETED")
          .percentComplete(150)
          .completed("20240102")
          .priority(2)
          .dtstamp("20240101T000000Z")
          .rrule("FREQ=WEEKLY")
          .addAlarm({
            component: "VALARM",
            action: { value: "DISPLAY" },
            trigger: { value: "-PT1H" },
          }),
      )
      .addJournal({ component: "VJOURNAL", uid: { value: "j1" }, summary: { value: "Journal" } })
      .addTimezone({ component: "VTIMEZONE", tzid: { value: "UTC" } })
      .addEvent({ component: "VEVENT", dtstart: { value: "20240105" } })
      .addTodo({ component: "VTODO", uid: { value: "t2" } })
      .buildUnsafe(),
  toICalString: () =>
    Builder.createCalendar("-//Test//EN")
      .name("Calendar")
      .event((eventBuilder) => eventBuilder.uid("e").dtstart("20240101T120000Z").summary("Meeting"))
      .toICalString(),
  revisionProperties: () =>
    Builder.createCalendar("-//Test//EN")
      .uid("cal")
      .url("https://example.com/")
      .lastModified("20240101T000000Z")
      .categories(["Team"])
      .refreshInterval("PT12H")
      .source("https://example.com/c.ics")
      .color("navy")
      .addImage("https://example.com/c.png")
      .event((eventBuilder) =>
        eventBuilder
          .dtstart("20240115T100000Z")
          .rdates([{ value: "20240201T100000Z" }])
          .exdates([{ value: "20240202T100000Z" }])
          .geo(-42.88, 147.33)
          .resources(["Projector", "Room 1"])
          .sequence(1)
          .created("20240101T080000Z")
          .lastModified("20240102T080000Z")
          .recurrenceId("20240115T100000Z")
          .addRelatedTo("a")
          .addRelatedTo("b")
          .addAttachment("https://example.com/a.txt")
          .addComment("One, two")
          .addContact("Jim")
          .addRequestStatus("2.0;Success")
          .addConference("https://meet.example.com/a")
          .color("turquoise")
          .addImage("https://example.com/i.png")
          .transparency("TRANSPARENT"),
      )
      .todo((todoBuilder) =>
        todoBuilder
          .dtstart("20240115T100000Z")
          .rdates([{ value: "20240201T100000Z" }])
          .exdates([{ value: "20240202T100000Z" }])
          .geo(-42.88, 147.33)
          .resources(["Projector", "Room 1"])
          .sequence(1)
          .created("20240101T080000Z")
          .lastModified("20240102T080000Z")
          .recurrenceId("20240115T100000Z")
          .addRelatedTo("a")
          .addRelatedTo("b")
          .addAttachment("https://example.com/a.txt")
          .addComment("One, two")
          .addContact("Jim")
          .addRequestStatus("2.0;Success")
          .addConference("https://meet.example.com/a")
          .color("turquoise")
          .addImage("https://example.com/i.png")
          .organizer("mailto:org@example.com")
          .addAttendee("mailto:a@example.com")
          .categories(["A"])
          .url("https://example.com")
          .classification("PUBLIC")
          .addDisplayAlarm("-PT5M"),
      )
      .addFreeBusy({
        component: "VFREEBUSY",
        dtstart: { value: "20240115T000000Z" },
        dtend: { value: "20240116T000000Z" },
        freebusy: [
          { value: { type: "FREE", periods: [{ start: "20240115T090000Z", end: "PT1H" }] } },
        ],
      })
      .toICalString(),
  attendeesReplace: () =>
    Builder.createEvent()
      .addAttendee("mailto:a@example.com")
      .attendees([{ value: "mailto:b@example.com" }])
      .dtstart("1")
      .buildUnsafe(),
  negativePercent: () => Builder.createTodo().percentComplete(-20).build(),
  emptyTodo: () => Builder.createTodo().build(),
  eventWithoutStart: () => attempt(() => Builder.createEvent().summary("No start").buildUnsafe()),
  calendarWithoutProdid: () => attempt(() => Builder.createCalendar("").buildUnsafe()),
  eventBuilderWithoutStartInCalendar: () =>
    attempt(() =>
      Builder.createCalendar("-//Test//EN")
        .event((eventBuilder) => eventBuilder.summary("x"))
        .buildUnsafe(),
    ),
};

/** The pipeable `Calendar`, `Event` and `Todo` modules. */
const moduleScenarios = (run: Run): Record.ReadonlyRecord<string, () => Observed> => ({
  eventEverything: () => {
    const event = Event.withClassification("CONFIDENTIAL")(
      Event.withPriority(0)(
        Event.withUrl("https://example.com")(
          Event.withRrule("FREQ=DAILY")(
            Event.withStatus("CANCELLED")(
              Event.withCategories(["A", "B"])(
                Event.withAttendee("mailto:b@example.com")(
                  Event.withAttendee("mailto:a@example.com")(
                    Event.withOrganizer("mailto:org@example.com")(
                      Event.withLocation("Location")(
                        Event.withDescription("Description")(
                          Event.withSummary("Summary")(
                            Event.withDuration("PT1H")(
                              Event.withDtend("20240101T130000Z")(
                                Event.withUid("e1")(Event.make("20240101T120000Z")),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    return { event, encoded: run(Event.encode(event)) };
  },
  revisionProperties: () =>
    run(
      Calendar.encode(
        pipe(
          Calendar.builder(),
          Calendar.withUid("cal"),
          Calendar.withUrl("https://example.com/"),
          Calendar.withLastModified("20240101T000000Z"),
          Calendar.withCategories(["Team"]),
          Calendar.withRefreshInterval("PT12H"),
          Calendar.withSource("https://example.com/c.ics"),
          Calendar.withColor("navy"),
          Calendar.withImage("https://example.com/c.png"),
          Calendar.withEvent(
            pipe(
              Event.make("20240115T100000Z"),
              Event.withDtstamp("20240101T000000Z"),
              Event.withRdate(["20240201T100000Z"]),
              Event.withExdate(["20240202T100000Z"]),
              Event.withGeo(-42.88, 147.33),
              Event.withResources(["Projector", "Room 1"]),
              Event.withSequence(1),
              Event.withCreated("20240101T080000Z"),
              Event.withLastModified("20240102T080000Z"),
              Event.withRecurrenceId("20240115T100000Z"),
              Event.withRelatedTo("a"),
              Event.withRelatedTo("b"),
              Event.withAttachment("https://example.com/a.txt"),
              Event.withComment("One, two"),
              Event.withContact("Jim"),
              Event.withRequestStatus("2.0;Success"),
              Event.withConference("https://meet.example.com/a"),
              Event.withColor("turquoise"),
              Event.withImage("https://example.com/i.png"),
              Event.withTransparency("TRANSPARENT"),
            ),
          ),
          Calendar.withTodo(
            pipe(
              pipe(
                Todo.make(),
                Todo.withDuration("P1D"),
                Todo.withOrganizer("mailto:org@example.com"),
                Todo.withAttendee("mailto:a@example.com"),
                Todo.withCategories(["A"]),
                Todo.withUrl("https://example.com"),
                Todo.withClassification("PUBLIC"),
              ),
              Todo.withDtstamp("20240101T000000Z"),
              Todo.withRdate(["20240201T100000Z"]),
              Todo.withExdate(["20240202T100000Z"]),
              Todo.withGeo(-42.88, 147.33),
              Todo.withResources(["Projector", "Room 1"]),
              Todo.withSequence(1),
              Todo.withCreated("20240101T080000Z"),
              Todo.withLastModified("20240102T080000Z"),
              Todo.withRecurrenceId("20240115T100000Z"),
              Todo.withRelatedTo("a"),
              Todo.withRelatedTo("b"),
              Todo.withAttachment("https://example.com/a.txt"),
              Todo.withComment("One, two"),
              Todo.withContact("Jim"),
              Todo.withRequestStatus("2.0;Success"),
              Todo.withConference("https://meet.example.com/a"),
              Todo.withColor("turquoise"),
              Todo.withImage("https://example.com/i.png"),
            ),
          ),
          Calendar.build,
        ),
      ),
    ),
  eventMinimal: () => run(Event.encode(Event.make("20240101"))),
  todoEverything: () => {
    const todo = Todo.withRrule("FREQ=WEEKLY")(
      Todo.withPriority(0)(
        Todo.withCompleted("20240102")(
          Todo.withPercent(250)(
            Todo.withStatus("NEEDS-ACTION")(
              Todo.withLocation("Desk")(
                Todo.withDescription("Description")(
                  Todo.withSummary("Todo")(
                    Todo.withDue("20240102")(
                      Todo.withDtstart("20240101")(Todo.withUid("t1")(Todo.make())),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    return { todo, encoded: run(Todo.encode(todo)) };
  },
  todoNegativePercent: () => Todo.withPercent(-5)(Todo.make()),
  calendarDefaults: () => ({
    made: Calendar.make("-//Made//EN"),
    built: Calendar.build(Calendar.builder()),
  }),
  calendarEverything: () => {
    const event = Event.withStatus("CONFIRMED")(
      Event.withLocation("Room")(
        Event.withDescription("Desc")(
          Event.withDtend("20240101T130000Z")(
            Event.withSummary("Summary")(Event.withUid("e1")(Event.make("20240101T120000Z"))),
          ),
        ),
      ),
    );
    const todo = Todo.withPercent(0)(
      Todo.withStatus("IN-PROCESS")(
        Todo.withDue("20240103")(
          Todo.withDtstart("20240102")(Todo.withSummary("Todo")(Todo.withUid("t1")(Todo.make()))),
        ),
      ),
    );
    const calendar = Calendar.build(
      Calendar.withTodo(Todo.make())(
        Calendar.withTodo(todo)(
          Calendar.withEvent(Event.make("20240102"))(
            Calendar.withEvent(event)(
              Calendar.withMethod("REQUEST")(
                Calendar.withCalscale("GREGORIAN")(
                  Calendar.withDescription("Description")(
                    Calendar.withName("Name")(
                      Calendar.withProdid("-//Piped//EN")(Calendar.builder()),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    return run(Calendar.encode(calendar));
  },
});

/** Runs the whole corpus, running each Effect with `run`. */
export const characterise = (run: Run) => ({
  parse: Record.map(parseInputs, (text) => run(Parser.parse(text))),
  decode: Record.map(parseInputs, (text) => run(Calendar.decode(text))),
  encode: Record.map(encodeInputs, (calendar) => run(Encoder.encode(calendar))),
  builder: Record.map(builderScenarios, (scenario) => scenario()),
  modules: Record.map(moduleScenarios(run), (scenario) => scenario()),
});
