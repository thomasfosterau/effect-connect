/**
 * Unit tests for `FreeBusy`: which events count, how overlapping periods go
 * together, and `VFREEBUSY` components made and read.
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";
import { encodeResult } from "../src/Encoder.ts";
import * as FreeBusy from "../src/FreeBusy.ts";
import { parse } from "../src/Parser.ts";
import type { VFreeBusy } from "../src/Model.ts";
import * as TimeZone from "../src/TimeZone.ts";
import { failureTag, runTest } from "./helpers/effect.ts";

const local = TimeZone.fromZone(DateTime.zoneMakeOffset(60 * 60 * 1000));

const range = {
  from: DateTime.makeUnsafe("2024-01-15T00:00:00Z"),
  to: DateTime.makeUnsafe("2024-01-17T00:00:00Z"),
};

const calendar = (...lines: ReadonlyArray<string>) =>
  parse(
    Array.join(
      ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:x", ...lines, "END:VCALENDAR", ""],
      "\r\n",
    ),
  );

const event = (...lines: ReadonlyArray<string>) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"];

/** `T` without the date's year and month, to read the expectations easily. */
const short = (instant: DateTime.DateTime) => DateTime.formatIso(instant).slice(8, 16);

const shown = Array.map(
  ({ type, start, end }: FreeBusy.Period) => `${type} ${short(start)} ${short(end)}`,
);

const busy = (...lines: ReadonlyArray<string>) =>
  runTest(
    calendar(...lines).pipe(
      Effect.flatMap((read) => FreeBusy.fromCalendar(read, { ...range, local })),
      Effect.map(shown),
    ),
  );

const period = (type: FreeBusy.BusyType, start: number, end: number): FreeBusy.Period => ({
  type,
  start: DateTime.addDuration(range.from, `${start} hours`),
  end: DateTime.addDuration(range.from, `${end} hours`),
});

describe("merge", () => {
  it.each<readonly [string, ReadonlyArray<FreeBusy.Period>, ReadonlyArray<string>]>([
    [
      "joins those that overlap or touch, in any order",
      [period("BUSY", 3, 4), period("BUSY", 1, 2), period("BUSY", 2, 3), period("BUSY", 6, 7)],
      ["BUSY 15T01:00 15T04:00", "BUSY 15T06:00 15T07:00"],
    ],
    [
      "keeps one that goes on after a shorter one inside it",
      [period("BUSY", 1, 9), period("BUSY", 2, 3)],
      ["BUSY 15T01:00 15T09:00"],
    ],
    [
      "gives time to the strongest type",
      [
        period("BUSY-TENTATIVE", 1, 9),
        period("BUSY", 2, 5),
        period("BUSY-UNAVAILABLE", 3, 4),
        period("BUSY", 9, 10),
      ],
      [
        "BUSY-TENTATIVE 15T01:00 15T02:00",
        "BUSY 15T02:00 15T03:00",
        "BUSY-UNAVAILABLE 15T03:00 15T04:00",
        "BUSY 15T04:00 15T05:00",
        "BUSY-TENTATIVE 15T05:00 15T09:00",
        "BUSY 15T09:00 15T10:00",
      ],
    ],
    ["leaves out those without a length", [period("BUSY", 1, 1), period("BUSY", 3, 2)], []],
  ])("%s", (_, periods, expected) => {
    expect(shown(FreeBusy.merge(periods))).toEqual(expected);
  });
});

describe("fromCalendar", () => {
  it("counts each event by its status, and leaves out those that leave the time free", async () => {
    expect(
      await busy(
        ...event("UID:1", "DTSTART:20240115T080000Z", "DURATION:PT1H"),
        ...event("UID:2", "DTSTART:20240115T100000Z", "DURATION:PT1H", "STATUS:TENTATIVE"),
        ...event("UID:3", "DTSTART:20240115T120000Z", "DURATION:PT1H", "STATUS:CANCELLED"),
        ...event("UID:4", "DTSTART:20240115T140000Z", "DURATION:PT1H", "TRANSP:TRANSPARENT"),
        ...event("UID:5", "DTSTART:20240115T160000Z", "DURATION:PT1H", "STATUS:CONFIRMED"),
        "BEGIN:VTODO",
        "UID:6",
        "DTSTART:20240115T180000Z",
        "DURATION:PT1H",
        "END:VTODO",
      ),
    ).toEqual([
      "BUSY 15T08:00 15T09:00",
      "BUSY-TENTATIVE 15T10:00 15T11:00",
      "BUSY 15T16:00 15T17:00",
    ]);
  });

  it("has every occurrence, the changed and cancelled ones as they are, within the range", async () => {
    expect(
      await busy(
        ...event("UID:1", "DTSTART:20240110T230000Z", "DURATION:PT2H", "RRULE:FREQ=DAILY;COUNT=9"),
        ...event(
          "UID:1",
          "RECURRENCE-ID:20240115T230000Z",
          "DTSTART:20240115T120000Z",
          "DURATION:PT1H",
        ),
        ...event("UID:2", "DTSTART:20240115T150000Z", "DURATION:PT1H", "RRULE:FREQ=DAILY"),
        ...event(
          "UID:2",
          "RECURRENCE-ID:20240116T150000Z",
          "DTSTART:20240116T150000Z",
          "STATUS:CANCELLED",
        ),
      ),
    ).toEqual([
      "BUSY 15T00:00 15T01:00",
      "BUSY 15T12:00 15T13:00",
      "BUSY 15T15:00 15T16:00",
      "BUSY 16T23:00 17T00:00",
    ]);
  });

  it("reads an all-day event in the user's own zone", async () => {
    expect(await busy(...event("UID:1", "DTSTART;VALUE=DATE:20240116"))).toEqual([
      "BUSY 15T23:00 16T23:00",
    ]);
  });

  it("counts the calendar's own free/busy times", async () => {
    expect(
      await busy(
        "BEGIN:VFREEBUSY",
        "DTSTART:20240101T000000Z",
        "DTEND:20240201T000000Z",
        "FREEBUSY;FBTYPE=BUSY-UNAVAILABLE:20240115T010000Z/PT1H,20240301T000000Z/PT1H",
        "END:VFREEBUSY",
        ...event("UID:1", "DTSTART:20240115T010000Z", "DURATION:PT2H"),
      ),
    ).toEqual(["BUSY-UNAVAILABLE 15T01:00 15T02:00", "BUSY 15T02:00 15T03:00"]);
  });
});

const empty: VFreeBusy = { component: "VFREEBUSY" };

/** The free/busy component of a calendar that holds these lines in one. */
const component = (...lines: ReadonlyArray<string>) =>
  Effect.map(
    calendar(
      "BEGIN:VFREEBUSY",
      "DTSTART:20240115T000000Z",
      "DTEND:20240117T000000Z",
      ...lines,
      "END:VFREEBUSY",
    ),
    ({ freebusys: [first = empty] = [] }) => first,
  );

describe("read", () => {
  it("reads every way to write a period, and leaves out the free ones", async () => {
    const read = await runTest(
      component(
        "FREEBUSY:20240115T010000Z/20240115T020000Z,20240115T030000Z/P1DT1H",
        "FREEBUSY;FBTYPE=FREE:20240116T100000Z/PT1H",
        "FREEBUSY;FBTYPE=X-LUNCH:20240116T110000Z/PT1H",
        "FREEBUSY;FBTYPE=BUSY-TENTATIVE:20240116T130000Z/PT1H",
      ).pipe(Effect.flatMap((one) => FreeBusy.read(one))),
    );
    expect(shown(read)).toEqual([
      "BUSY 15T01:00 15T02:00",
      "BUSY 15T03:00 16T04:00",
      "BUSY 16T11:00 16T12:00",
      "BUSY-TENTATIVE 16T13:00 16T14:00",
    ]);
  });

  it.each([
    ["not a period", "FREEBUSY:soon", "ValueError"],
    ["a time without a zone", "FREEBUSY:20240115T010000/PT1H", "TimeZoneError"],
  ])("fails for %s", (_, line, tag) => {
    expect(failureTag(Effect.flatMap(component(line), (one) => FreeBusy.read(one)))).toEqual(
      Option.some(tag),
    );
  });
});

describe("make", () => {
  it("writes a component that reads back the same", async () => {
    const periods = [period("BUSY", 1, 2), period("BUSY-TENTATIVE", 4, 5), period("BUSY", 6, 7)];
    const made = await runTest(
      FreeBusy.make(periods, {
        ...range,
        uid: "1",
        attendee: [{ value: "mailto:me@example.com" }],
      }),
    );
    expect(made).toMatchObject({
      uid: { value: "1" },
      dtstart: { value: "20240115T000000Z" },
      dtend: { value: "20240117T000000Z" },
      attendee: [{ value: "mailto:me@example.com" }],
    });
    const text = encodeResult({
      component: "VCALENDAR",
      version: "2.0",
      prodid: { value: "x" },
      freebusys: [made],
    });
    expect(Result.getOrElse(text, () => "").split("\r\n")).toEqual(
      expect.arrayContaining([
        "FREEBUSY;FBTYPE=BUSY-TENTATIVE:20240115T040000Z/20240115T050000Z",
        "FREEBUSY;FBTYPE=BUSY:20240115T010000Z/20240115T020000Z,20240115T060000Z/20240115T070000Z".slice(
          0,
          75,
        ),
      ]),
    );
    expect(await runTest(FreeBusy.read(made))).toEqual(periods);
  });

  it("fails for a time that iCalendar cannot write", () => {
    const to = DateTime.makeUnsafe("+012024-01-01T00:00:00Z");
    expect(failureTag(FreeBusy.make([], { ...range, to, uid: "1" }))).toEqual(
      Option.some("ValueError"),
    );
  });
});
