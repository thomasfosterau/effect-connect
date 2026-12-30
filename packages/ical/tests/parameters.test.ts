/**
 * Every typed field keeps the parameters of its line next to its value, and
 * the encoder writes them back.
 */

import * as Result from "effect/Result";
import { assert, describe, expect, it } from "vite-plus/test";
import { encodeSync } from "../src/Encoder.ts";
import { parseResult } from "../src/Parser.ts";
import type { VCalendar } from "../src/Model.ts";

const calendar = (...lines: ReadonlyArray<string>): string =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", ...lines, "END:VCALENDAR", ""].join(
    "\r\n",
  );

const parsed = (text: string): VCalendar => {
  const result = parseResult(text);
  assert(Result.isSuccess(result));
  return result.success;
};

const text = calendar(
  "BEGIN:VEVENT",
  "UID:a",
  "DTSTART;TZID=Europe/Paris:20240115T100000",
  "DTEND;VALUE=DATE:20240116",
  'ATTENDEE;CN="Doe, Jane";PARTSTAT=ACCEPTED;RSVP=TRUE:mailto:jane@example.com',
  "ATTENDEE:mailto:bob@example.com",
  'ORGANIZER;CN="Room: 4":mailto:room@example.com',
  "EXDATE;TZID=Europe/Paris:20240122T100000",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "TRIGGER;RELATED=END:-PT5M",
  "END:VALARM",
  "END:VEVENT",
);

describe("parameters", () => {
  it("keeps each typed field's parameters with its value", () => {
    const event = parsed(text).events?.[0];
    const paris = [{ name: "TZID", values: ["Europe/Paris"] }];
    expect(event).toEqual({
      component: "VEVENT",
      uid: { value: "a" },
      dtstart: { value: "20240115T100000", parameters: paris },
      dtend: { value: "20240116", parameters: [{ name: "VALUE", values: ["DATE"] }] },
      attendee: [
        {
          value: "mailto:jane@example.com",
          parameters: [
            { name: "CN", values: ["Doe, Jane"] },
            { name: "PARTSTAT", values: ["ACCEPTED"] },
            { name: "RSVP", values: ["TRUE"] },
          ],
        },
        { value: "mailto:bob@example.com" },
      ],
      organizer: {
        value: "mailto:room@example.com",
        parameters: [{ name: "CN", values: ["Room: 4"] }],
      },
      exdate: [{ value: "20240122T100000", parameters: paris }],
      alarms: [
        {
          component: "VALARM",
          action: { value: "DISPLAY" },
          trigger: { value: "-PT5M", parameters: [{ name: "RELATED", values: ["END"] }] },
        },
      ],
    });
  });

  it("keeps a quoted `:` inside the parameter, not the value", () => {
    expect(parsed(text).events?.[0]?.organizer?.value).toBe("mailto:room@example.com");
  });

  it("keeps the parameters of the line the field holds", () => {
    const event = parsed(calendar("BEGIN:VEVENT", "DTSTART:1", "DTSTART;TZID=A:2", "END:VEVENT"))
      .events?.[0];
    expect(event?.dtstart).toEqual({ value: "1" });
  });

  it("keeps calendar-level and observance parameters", () => {
    const value = parsed(
      calendar(
        "NAME;LANGUAGE=en:Work",
        "BEGIN:VTIMEZONE",
        "TZID:Europe/Paris",
        "BEGIN:STANDARD",
        "DTSTART:19701025T030000",
        "TZOFFSETFROM:+0200",
        "TZOFFSETTO:+0100",
        "TZNAME;LANGUAGE=fr:CET",
        "END:STANDARD",
        "END:VTIMEZONE",
      ),
    );
    expect(value.name).toEqual({
      value: "Work",
      parameters: [{ name: "LANGUAGE", values: ["en"] }],
    });
    expect(value.timezones?.[0]?.standard?.[0]?.tzname).toEqual({
      value: "CET",
      parameters: [{ name: "LANGUAGE", values: ["fr"] }],
    });
  });

  it("reads a line `ContentLine.parse` rejects as before, without parameters", () => {
    const event = parsed(calendar("BEGIN:VEVENT", 'DTSTART;X="unterminated:20240101', "END:VEVENT"))
      .events?.[0];
    expect(event?.dtstart).toEqual({ value: "20240101" });
  });

  it("encodes the parameters back, so encode → parse keeps them", () => {
    const encoded = encodeSync(parsed(text));
    expect(encoded).toContain("DTSTART;TZID=Europe/Paris:20240115T100000\r\n");
    expect(encoded).toContain("DTEND;VALUE=DATE:20240116\r\n");
    expect(encoded).toContain(
      'ATTENDEE;CN="Doe, Jane";PARTSTAT=ACCEPTED;RSVP=TRUE:mailto:jane@example.com\r\n',
    );
    expect(encoded).toContain("ATTENDEE:mailto:bob@example.com\r\n");
    expect(encoded).toContain('ORGANIZER;CN="Room: 4":mailto:room@example.com\r\n');
    expect(encoded).toContain("TRIGGER;RELATED=END:-PT5M\r\n");
    expect(parsed(encoded)).toEqual(parsed(text));
  });

  it("writes parameters set by hand, and one line for each list of categories", () => {
    const encoded = encodeSync({
      component: "VCALENDAR",
      version: "2.0",
      prodid: { value: "-//Test//EN", parameters: [{ name: "X-A", values: ["1"] }] },
      events: [
        {
          component: "VEVENT",
          dtstart: { value: "20240101", parameters: [{ name: "VALUE", values: ["DATE"] }] },
          categories: [
            { value: ["A", "B"], parameters: [{ name: "LANGUAGE", values: ["en"] }] },
            { value: [] },
            { value: ["C"] },
          ],
          rdate: [
            { value: "20240102" },
            { value: "20240103", parameters: [{ name: "VALUE", values: ["DATE"] }] },
          ],
        },
      ],
    });
    expect(encoded).toContain("PRODID;X-A=1:-//Test//EN\r\n");
    expect(encoded).toContain("DTSTART;VALUE=DATE:20240101\r\n");
    expect(encoded).toContain("CATEGORIES;LANGUAGE=en:A,B\r\nCATEGORIES:C\r\n");
    expect(encoded).toContain("RDATE:20240102\r\nRDATE;VALUE=DATE:20240103\r\n");
  });

  it("writes an empty text, as a parsed calendar may have one, but no other empty value", () => {
    const empty = calendar("BEGIN:VEVENT", "DTSTART:20240101", "SUMMARY:", "URL:", "END:VEVENT");
    expect(encodeSync(parsed(empty))).toBe(empty.replace("URL:\r\n", ""));
  });
});
