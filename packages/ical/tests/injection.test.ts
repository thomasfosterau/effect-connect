/**
 * A line break in a value from user input never becomes a content line:
 * escaped in a TEXT value, refused in any other, by every encoder.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { pipe } from "effect/Function";
import { assert, describe, expect, it } from "vite-plus/test";
import * as Calendar from "../src/Calendar.ts";
import { encodeResult } from "../src/Encoder.ts";
import * as Event from "../src/Event.ts";
import * as Todo from "../src/Todo.ts";
import type * as Model from "../src/Model.ts";
import * as VCard from "../src/VCard.ts";
import { failureTag, runTest } from "./helpers/effect.ts";

const uri = { name: "VALUE", values: ["uri"] };

const breaks = [
  ["CRLF", "\r\n"],
  ["LF", "\n"],
  ["CR", "\r"],
] as const;

const calendar = (fields: Partial<Model.VCalendar>): Model.VCalendar => ({
  component: "VCALENDAR",
  version: "2.0",
  prodid: { value: "-//Test//EN" },
  ...fields,
});

const withEvent = (fields: Partial<Model.VEvent>) =>
  calendar({ events: [{ component: "VEVENT", dtstart: { value: "20240101" }, ...fields }] });

describe.each(breaks)("a %s in a value", (_, eol) => {
  const attack = `x${eol}ATTENDEE:mailto:mallory@example.com`;

  it.each<[string, Model.VCalendar]>([
    ["url", withEvent({ url: { value: attack } })],
    ["organizer", withEvent({ organizer: { value: attack } })],
    ["attendee", withEvent({ attendee: [{ value: "mailto:a@example.com" }, { value: attack }] })],
    ["dtstart", withEvent({ dtstart: { value: attack } })],
    ["extra", withEvent({ extra: [{ name: "X-A", parameters: [], value: attack }] })],
    ["component name", calendar({ components: [{ component: attack, properties: [] }] })],
    [
      "lastmod",
      calendar({
        timezones: [{ component: "VTIMEZONE", tzid: { value: "A" }, lastmod: { value: attack } }],
      }),
    ],
    [
      "tzurl",
      calendar({
        timezones: [{ component: "VTIMEZONE", tzid: { value: "A" }, tzurl: { value: attack } }],
      }),
    ],
  ])("fails the root encoder: %s", (_field, value) => {
    const result = encodeResult(value);
    assert(Result.isFailure(result));
    expect(result.failure._tag).toBe("EncodeError");
  });

  it("is escaped by the root encoder in every TEXT value", () => {
    const written = calendar({
      prodid: { value: attack },
      method: { value: attack },
      timezones: [{ component: "VTIMEZONE", tzid: { value: attack } }],
      events: [
        {
          component: "VEVENT",
          dtstart: { value: "20240101" },
          uid: { value: attack },
        },
      ],
    });
    const lines = encodeResult(written).pipe(Result.map((text) => text.split("\r\n")));
    assert(Result.isSuccess(lines));
    expect(lines.success.filter((line) => line.startsWith("ATTENDEE"))).toEqual([]);
    expect(
      lines.success.filter((line) => line.endsWith(":x\\nATTENDEE:mailto:mallory@example.com")),
    ).toHaveLength(4);
  });

  it.each<[string, VCard.VCard]>([
    ["tel", { ...VCard.make("Jane"), tel: [{ value: attack }] }],
    ["email uri", { ...VCard.make("Jane"), email: [{ value: attack, parameters: [uri] }] }],
    ["group", { ...VCard.make("Jane"), note: [{ value: "x", group: attack }] }],
    ["extra", { ...VCard.make("Jane"), extra: [{ name: "X-A", parameters: [], value: attack }] }],
  ])("fails the vCard encoder: %s", (_field, card) => {
    const result = VCard.encodeResult([VCard.make("John"), card]);
    assert(Result.isFailure(result));
    expect(result.failure._tag).toBe("VCardEncodeError");
  });

  it("fails the pipeable encoders", () => {
    const event = pipe(Event.make("20240101"), Event.withUrl(attack));
    const todo = pipe(Todo.make(), Todo.withDue(attack));
    const both = pipe(Calendar.builder(), Calendar.withEvent(event), Calendar.build);
    expect([
      failureTag(Event.encode(event)),
      failureTag(Todo.encode(todo)),
      failureTag(Calendar.encode(both)),
    ]).toEqual(Array.replicate(Option.some("EncodeError"), 3));
  });

  it("is escaped in the pipeable encoders' TEXT values", async () => {
    const summary = `a;b,c\\d${eol}END:VEVENT`;
    const written = "SUMMARY:a\\;b\\,c\\\\d\\nEND:VEVENT";
    const event = pipe(Event.make("20240101"), Event.withSummary(summary));
    const todo = pipe(Todo.make(), Todo.withSummary(summary));
    const both = pipe(
      Calendar.builder(),
      Calendar.withName(summary),
      Calendar.withEvent(event),
      Calendar.withTodo(todo),
      Calendar.build,
    );
    expect(await runTest(Event.encode(event))).toEqual([
      "BEGIN:VEVENT",
      "DTSTART:20240101",
      written,
      "END:VEVENT",
    ]);
    expect(await runTest(Todo.encode(todo))).toEqual(["BEGIN:VTODO", written, "END:VTODO"]);
    expect((await runTest(Calendar.encode(both))).split("\r\n")).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//effect-ical//EN",
      written.replace("SUMMARY", "NAME"),
      "BEGIN:VEVENT",
      "DTSTART:20240101",
      written,
      "END:VEVENT",
      "BEGIN:VTODO",
      written,
      "END:VTODO",
      "END:VCALENDAR",
      "",
    ]);
  });
});
