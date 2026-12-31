/**
 * How the parser and the encoder decide what a typed property's field holds:
 * lists, structures, names that clash with the model's own, and the `VALUE`
 * parameters RFC 7986 requires. Unit tests.
 */

import * as Array from "effect/Array";
import * as Result from "effect/Result";
import * as String from "effect/String";
import { assert, describe, expect, it } from "vite-plus/test";
import { encodeResult, encodeSync } from "../src/Encoder.ts";
import { parseResult } from "../src/Parser.ts";
import type { VEvent, VFreeBusy } from "../src/Model.ts";
import * as Value from "../src/Value.ts";

const parsed = (component: string, lines: ReadonlyArray<string>) => {
  const result = parseResult(
    Array.join(
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Test//EN",
        `BEGIN:${component}`,
        ...lines,
        `END:${component}`,
        "END:VCALENDAR",
      ],
      "\r\n",
    ),
  );
  assert(Result.isSuccess(result));
  return result.success;
};

const event = (...lines: ReadonlyArray<string>): VEvent => {
  const [first] = parsed("VEVENT", ["DTSTART:20240101", ...lines]).events ?? [];
  assert(first !== undefined);
  return first;
};

const freeBusy = (...lines: ReadonlyArray<string>): VFreeBusy => {
  const [first] = parsed("VFREEBUSY", lines).freebusys ?? [];
  assert(first !== undefined);
  return first;
};

const calendarOf = (fields: Partial<VEvent>) => ({
  component: "VCALENDAR" as const,
  version: "2.0" as const,
  prodid: { value: "-//Test//EN" },
  events: [{ component: "VEVENT" as const, dtstart: { value: "20240101" }, ...fields }],
});

const linesOf = (text: string, name: string) =>
  Array.filter(text.split("\r\n"), (line) => line.startsWith(name));

describe("lists", () => {
  it("split at commas only where a line holds a list", () => {
    expect(
      event("COMMENT:a, b", "COMMENT:c\\, d", "RESOURCES:a,b\\, c", "RESOURCES:d"),
    ).toMatchObject({
      comment: [{ value: "a, b" }, { value: "c, d" }],
      resources: [{ value: ["a", "b, c"] }, { value: ["d"] }],
    });
  });

  it("escape TEXT values, and refuse a line break in any other", () => {
    expect(
      encodeSync(
        calendarOf({ comment: [{ value: "a,b\nATTENDEE:x" }], related: [{ value: "a;b" }] }),
      ),
    ).toContain("RELATED-TO:a\\;b\r\nCOMMENT:a\\,b\\nATTENDEE:x\r\n");
    expect(
      Result.isFailure(encodeResult(calendarOf({ rstatus: [{ value: "2.0;ok\r\nX:1" }] }))),
    ).toBe(true);
  });
});

describe("properties with known values", () => {
  it("keep a value that RFC 5545 does not name", () => {
    const read = event(
      "STATUS:x-held",
      "CLASS:X-SECRET",
      "TRANSP:maybe",
      "BEGIN:VALARM",
      "ACTION:PROCEDURE",
      "END:VALARM",
    );
    // The types have to allow any string here.
    const unknown: VEvent = {
      component: "VEVENT",
      dtstart: { value: "20240101" },
      status: { value: String.toLowerCase("X-HELD") },
      class: { value: String.toUpperCase("x-secret") },
      transp: { value: String.trim(" maybe") },
      alarms: [{ component: "VALARM", action: { value: String.toUpperCase("procedure") } }],
    };
    expect(read).toEqual(unknown);
  });
});

describe("GEO", () => {
  it.each([
    ["GEO:37.386013;-122.082932", { lat: 37.386013, lon: -122.082932 }],
    ["GEO:+1;-0", { lat: 1, lon: 0 }],
  ])("reads %s", (line, geo) => {
    expect(event(line).geo?.value).toEqual(geo);
  });

  it.each(["GEO:1", "GEO:1;2;3", "GEO:1,2", "GEO:1e3;2", "GEO:", "GEO:north;south"])(
    "keeps the malformed %s in `extra` only",
    (line) => {
      const value = event(line);
      expect(value.geo).toBeUndefined();
      expect(value.extra).toEqual([{ name: "GEO", parameters: [], value: line.slice(4) }]);
    },
  );

  it("reads the first well-formed line, and keeps the others", () => {
    expect(event("GEO:x", "GEO:1;2", "GEO:3;4")).toMatchObject({
      geo: { value: { lat: 1, lon: 2 } },
      extra: [{ value: "x" }, { value: "3;4" }],
    });
  });

  it("is written without an exponent", () => {
    const text = encodeSync(calendarOf({ geo: { value: { lat: 1e-7, lon: -2.5e-9 } } }));
    const [, line = ""] = /GEO:(.*)\r\n/.exec(text) ?? [];
    expect(line).not.toContain("e");
    expect(Array.map(line.split(";"), Number)).toEqual([1e-7, -2.5e-9]);
  });
});

describe("FREEBUSY", () => {
  it("reads the type in any case, and keeps one the model does not have as a parameter", () => {
    const component = freeBusy(
      "FREEBUSY;FBTYPE=busy-unavailable:20240101T000000Z/PT1H",
      "FREEBUSY;FBTYPE=X-MAYBE;X-A=1:20240102T000000Z/PT1H",
    );
    const periods = [{ start: "20240102T000000Z", end: "PT1H" }];
    expect(component.freebusy).toMatchObject([
      {
        value: { type: "BUSY-UNAVAILABLE", periods: [{ start: "20240101T000000Z", end: "PT1H" }] },
      },
      { value: { periods } },
    ]);
    const text = encodeSync({
      component: "VCALENDAR",
      version: "2.0",
      prodid: { value: "-//Test//EN" },
      freebusys: [
        component,
        {
          ...component,
          freebusy: [
            { value: { type: "FREE", periods } },
            {
              value: { type: "BUSY", periods },
              parameters: [
                { name: "FBTYPE", values: ["FREE"] },
                { name: "X-A", values: ["1"] },
              ],
            },
          ],
        },
      ],
    });
    expect(linesOf(text, "FREEBUSY")).toEqual([
      "FREEBUSY;FBTYPE=BUSY-UNAVAILABLE:20240101T000000Z/PT1H",
      "FREEBUSY;FBTYPE=X-MAYBE;X-A=1:20240102T000000Z/PT1H",
      "FREEBUSY;FBTYPE=FREE:20240102T000000Z/PT1H",
      "FREEBUSY;FBTYPE=BUSY;X-A=1:20240102T000000Z/PT1H",
    ]);
  });

  it.each(["a", "a/", "a/b,", "a/b/c", ""])("keeps the malformed %j in `extra` only", (value) => {
    const component = freeBusy(`FREEBUSY:${value}`);
    expect(component.freebusy).toBeUndefined();
    expect(component.extra).toEqual([{ name: "FREEBUSY", parameters: [], value }]);
  });

  it("can still be read as typed periods", () => {
    const component = freeBusy("FREEBUSY:20240101T000000Z/PT1H,20240102T000000Z/PT2H");
    expect(Value.readDates(component, "FREEBUSY")).toMatchObject({
      success: [{ _tag: "Period" }, { _tag: "Period" }],
    });
  });
});

describe("an untyped line named like a field of the model", () => {
  it("does not fill the field, and is kept", () => {
    const names = ["ALARMS", "RECURID", "COMPONENTS", "PARAMETERS", "RELATED"];
    const parsedEvent = event(...Array.map(names, (name) => `${name}:x`));
    expect(parsedEvent).toEqual({
      component: "VEVENT",
      dtstart: { value: "20240101" },
      extra: Array.map(names, (name) => ({ name, parameters: [], value: "x" })),
    });
    expect(encodeSync(calendarOf(parsedEvent)).match(/:x\r\n/g)).toHaveLength(names.length);
  });
});

describe("the VALUE that RFC 7986 requires", () => {
  it("is added when the parameters do not say the type", () => {
    const text = encodeSync(
      calendarOf({
        image: [
          { value: "https://example.com/a" },
          {
            value: "https://example.com/b",
            parameters: [{ name: "DISPLAY", values: ["BADGE"] }],
          },
          { value: "AAEC", parameters: [{ name: "VALUE", values: ["BINARY"] }] },
          { value: "AAEC", parameters: [{ name: "ENCODING", values: ["BASE64"] }] },
        ],
      }),
    );
    expect(linesOf(text, "IMAGE")).toEqual([
      "IMAGE;VALUE=URI:https://example.com/a",
      "IMAGE;VALUE=URI;DISPLAY=BADGE:https://example.com/b",
      "IMAGE;VALUE=BINARY:AAEC",
      "IMAGE;ENCODING=BASE64:AAEC",
    ]);
  });
});
