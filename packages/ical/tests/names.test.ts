/**
 * Names are case-insensitive (RFC 5545 §2), and `Calendar.decode` reads the
 * same lines as the root parser.
 */

import * as Array from "effect/Array";
import * as Result from "effect/Result";
import { assert, describe, expect, it } from "vite-plus/test";
import * as Calendar from "../src/Calendar.ts";
import { parseResult } from "../src/Parser.ts";
import { runOutcome, runTest } from "./helpers/effect.ts";

const calendarText = (...lines: ReadonlyArray<string>) =>
  Array.join(
    ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", ...lines, "END:VCALENDAR", ""],
    "\r\n",
  );

const parsed = (text: string) => {
  const result = parseResult(text);
  assert(Result.isSuccess(result));
  return result.success;
};

describe("component names", () => {
  it("match whatever their case, and between BEGIN and END", () => {
    const text = calendarText(
      "BEGIN:vevent",
      "UID:a",
      "BEGIN:VAlarm",
      "ACTION:DISPLAY",
      "END:VALARM ",
      "END:VEvent",
      "BEGIN:x-custom",
      "END:X-Custom",
    ).replace("BEGIN:VCALENDAR", "BEGIN:vcalendar");
    expect(parsed(text)).toEqual({
      component: "VCALENDAR",
      version: "2.0",
      prodid: { value: "-//Test//EN" },
      events: [
        {
          component: "VEVENT",
          uid: { value: "a" },
          alarms: [{ component: "VALARM", action: { value: "DISPLAY" } }],
        },
      ],
      components: [{ component: "X-CUSTOM", properties: [] }],
    });
  });

  it("keep an END that closes nothing as a property, as written", () => {
    expect(parsed(calendarText("END:vevent")).extra).toEqual([
      { name: "END", parameters: [], value: "vevent" },
    ]);
  });
});

describe("Calendar.decode", () => {
  it("reads parameters, folds, escapes and names in any case, and only the calendar's own", async () => {
    const calendar = await runTest(
      Calendar.decode(
        calendarText(
          "NAME;LANGUAGE=en:Team",
          "description:Standup\\, wee",
          " kly",
          "calscale:gregorian",
          "METHOD:PUBLISH",
          "BEGIN:VEVENT",
          "DESCRIPTION:The event's",
          "END:VEVENT",
        ),
      ),
    );
    expect(calendar).toBeInstanceOf(Calendar.Calendar);
    expect(calendar).toMatchObject({
      prodid: "-//Test//EN",
      name: "Team",
      description: "Standup, weekly",
      calscale: "GREGORIAN",
      method: "PUBLISH",
    });
    expect(calendar.events).toBeUndefined();
  });

  it("fails with a ParseError on another CALSCALE", () => {
    expect(runOutcome(Calendar.decode(calendarText("CALSCALE:JULIAN")))).toEqual({
      err: { tag: "ParseError", message: 'CALSCALE must be GREGORIAN, got "JULIAN"' },
    });
  });
});
