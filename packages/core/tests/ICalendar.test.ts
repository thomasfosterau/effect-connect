import { assert, describe, expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ICalendar from "../src/ICalendar.ts";

const CRLF = "\r\n";

const time = (value: string, parameters: ReadonlyArray<ICalendar.Parameter> = []) =>
  ICalendar.timeOf({ name: "DTSTART", parameters, value });

const epoch = (at: ICalendar.Time, zone?: DateTime.TimeZone) =>
  Option.map(ICalendar.toDateTime(at, zone), DateTime.toEpochMillis);

const normalise = (componentTree: ICalendar.Component): ICalendar.Component => ({
  name: componentTree.name,
  properties: componentTree.properties.map((part) => ({
    name: part.name,
    parameters: part.parameters,
    value: part.value.replace(/\r\n|\r|\n/g, "\\n"),
  })),
  components: componentTree.components.map(normalise),
});
const lines = (...rows: ReadonlyArray<string>) => `${rows.join(CRLF)}${CRLF}`;

const sample = lines(
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Example//Test//EN",
  "BEGIN:VEVENT",
  "UID:1@example.com",
  "DTSTAMP:20260101T090000Z",
  "DTSTART;TZID=Australia/Melbourne:20260310T093000",
  "DTEND;TZID=Australia/Melbourne:20260310T103000",
  "SUMMARY:Planting\\, then tea\\; bring gloves\\nand seeds",
  "CATEGORIES:garden,tea\\, green",
  'ATTENDEE;CN="Doe, Jane";ROLE=REQ-PARTICIPANT:mailto:jane@example.com',
  "END:VEVENT",
  "END:VCALENDAR",
);

const errorOf = (text: string) =>
  Effect.match(ICalendar.parse(text), {
    onFailure: (error) => ({ message: error.message, line: error.line }),
    onSuccess: () => ({ message: "succeeded", line: 0 }),
  });

describe("ICalendar", () => {
  it.effect("reads components, parameters and escaped text", () =>
    Effect.gen(function* () {
      const calendar = yield* ICalendar.parse(sample);
      expect(calendar.name).toBe("VCALENDAR");
      const [event] = ICalendar.components(calendar, "vevent");
      assert(event !== undefined);
      expect(ICalendar.text(event, "summary")).toEqual(
        Option.some("Planting, then tea; bring gloves\nand seeds"),
      );
      expect(ICalendar.textList(event, "CATEGORIES")).toEqual(["garden", "tea, green"]);
      const attendee = ICalendar.property(event, "ATTENDEE");
      expect(Option.flatMap(attendee, (part) => ICalendar.parameter(part, "cn"))).toEqual(
        Option.some("Doe, Jane"),
      );
      expect(Option.map(attendee, (part) => part.value)).toEqual(
        Option.some("mailto:jane@example.com"),
      );
    }),
  );

  it.effect("unfolds lines and reads LF-only text", () =>
    Effect.gen(function* () {
      const calendar = yield* ICalendar.parse(
        "BEGIN:VCALENDAR\nDESCRIPTION:a long\n  line\n\tcontinued\nEND:VCALENDAR",
      );
      expect(ICalendar.text(calendar, "DESCRIPTION")).toEqual(Option.some("a long linecontinued"));
    }),
  );

  it.effect("writes folded lines of at most 75 octets without splitting a character", () =>
    Effect.gen(function* () {
      const summary = "é🌱 garden ".repeat(30);
      const written = ICalendar.print(
        ICalendar.calendar("-//Example//Test//EN", [
          {
            name: "VEVENT",
            properties: [ICalendar.textProperty("SUMMARY", summary)],
            components: [],
          },
        ]),
      );
      const encoder = new TextEncoder();
      expect(written.split(CRLF).every((physical) => encoder.encode(physical).length <= 75)).toBe(
        true,
      );
      expect(written).not.toContain("\uFFFD");
      const back = yield* ICalendar.parse(written);
      expect(
        Option.flatMap(Array.head(ICalendar.components(back, "VEVENT")), (componentTree) =>
          ICalendar.text(componentTree, "SUMMARY"),
        ),
      ).toEqual(Option.some(summary));
    }),
  );

  it.effect("quotes parameter values and keeps quotes and newlines with caret escapes", () =>
    Effect.gen(function* () {
      const attendee = {
        name: "ATTENDEE",
        parameters: [{ name: "CN", values: ['Ada "the Countess"\nLovelace', "a:b;c"] }],
        value: "mailto:ada@example.com",
      };
      const written = ICalendar.print({
        name: "VCALENDAR",
        properties: [attendee],
        components: [],
      });
      expect(written).toContain(`CN=Ada ^'the Countess^'^nLovelace,"a:b;c"`);
      const back = yield* ICalendar.parse(written);
      expect(back.properties).toEqual([attendee]);
    }),
  );

  it.effect("fails on text that is not one well-formed VCALENDAR", () =>
    Effect.gen(function* () {
      expect(yield* errorOf("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR\r\n")).toEqual({
        message: "An END line does not close the open component",
        line: 3,
      });
      expect((yield* errorOf("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).message).toBe(
        "A component is not closed",
      );
      expect((yield* errorOf("VERSION:2.0\r\n")).message).toBe(
        "A content line is outside every component",
      );
      expect((yield* errorOf("BEGIN:VCALENDAR\r\nNO VALUE\r\nEND:VCALENDAR")).message).toBe(
        "A content line has no valid name",
      );
      expect((yield* errorOf('BEGIN:VCALENDAR\r\nX;P="open:1\r\nEND:VCALENDAR')).message).toBe(
        "A quoted parameter value is not closed",
      );
      expect((yield* errorOf("BEGIN:VCALENDAR\r\nX;=a:1\r\nEND:VCALENDAR")).message).toBe(
        "A parameter has no valid name",
      );
      expect((yield* errorOf("BEGIN:VCALENDAR\r\nX;P=a\r\nEND:VCALENDAR")).message).toBe(
        "A parameter value is malformed",
      );
      expect((yield* errorOf('BEGIN:VCALENDAR\r\nX;P=a"b:1\r\nEND:VCALENDAR')).message).toBe(
        "A parameter value is malformed",
      );
      expect((yield* errorOf('BEGIN:VCALENDAR\r\nX;P="a"b:1\r\nEND:VCALENDAR')).message).toBe(
        "A content line has no value",
      );
      expect((yield* errorOf("BEGIN:\r\nEND:\r\n")).message).toBe(
        "A BEGIN line names no component",
      );
      expect((yield* errorOf("BEGIN:VCARD\r\nEND:VCARD\r\n")).message).toBe(
        "Expected one VCALENDAR",
      );
      expect((yield* errorOf("BEGIN:VCALENDAR\r\nitem1.X:1\r\nEND:VCALENDAR\r\n")).message).toBe(
        "iCalendar properties have no groups",
      );
    }),
  );

  it.effect("decodes and encodes through ComponentFromString", () =>
    Effect.gen(function* () {
      const component = yield* Schema.decodeEffect(ICalendar.ComponentFromString)(sample);
      expect(yield* Schema.encodeEffect(ICalendar.ComponentFromString)(component)).toBe(sample);
      const failed = yield* Effect.flip(
        Schema.decodeEffect(ICalendar.ComponentFromString)("nonsense"),
      );
      expect(failed.message).toContain("A content line has no value");
    }),
  );

  it("reads each kind of DATE and DATE-TIME", () => {
    expect(time("20260229")).toEqual(Option.none());
    expect(time("20240229")).toEqual(
      Option.some({ _tag: "Date", date: { year: 2024, month: 2, day: 29 } }),
    );
    expect(time("20261131")).toEqual(Option.none());
    expect(time("20260310T250000")).toEqual(Option.none());
    expect(time("tomorrow")).toEqual(Option.none());
    const local = { year: 2026, month: 3, day: 10, hour: 9, minute: 30, second: 0 };
    expect(time("20260310T093000")).toEqual(Option.some({ _tag: "Floating", local }));
    expect(time("20260310T093000", [{ name: "TZID", values: ["Europe/Paris"] }])).toEqual(
      Option.some({ _tag: "Zoned", local, tzid: "Europe/Paris" }),
    );
    expect(
      Option.map(
        Option.flatMap(time("20260310T093000Z"), (target) => ICalendar.toDateTime(target)),
        DateTime.formatIso,
      ),
    ).toEqual(Option.some("2026-03-10T09:30:00.000Z"));
  });

  it("writes every kind of time and converts them to DateTimes", () => {
    const local = { year: 2026, month: 3, day: 10, hour: 9, minute: 30, second: 0 };
    const instant = DateTime.makeUnsafe("2026-03-09T22:30:00Z");
    const zoned: ICalendar.Time = { _tag: "Zoned", local, tzid: "Australia/Melbourne" };
    expect(ICalendar.timeProperty("dtstart", zoned)).toEqual({
      name: "DTSTART",
      parameters: [{ name: "TZID", values: ["Australia/Melbourne"] }],
      value: "20260310T093000",
    });
    expect(ICalendar.timeProperty("DTSTART", { _tag: "Utc", instant }).value).toBe(
      "20260309T223000Z",
    );
    expect(ICalendar.timeProperty("DUE", { _tag: "Date", date: local })).toEqual({
      name: "DUE",
      parameters: [{ name: "VALUE", values: ["DATE"] }],
      value: "20260310",
    });
    expect(ICalendar.timeProperty("X", { _tag: "Floating", local }).value).toBe("20260310T093000");

    expect(epoch(zoned)).toEqual(Option.some(DateTime.toEpochMillis(instant)));
    expect(epoch({ _tag: "Zoned", local, tzid: "Not/AZone" })).toEqual(Option.none());
    expect(epoch({ _tag: "Floating", local })).toEqual(Option.none());
    expect(epoch({ _tag: "Utc", instant })).toEqual(Option.some(DateTime.toEpochMillis(instant)));
    const utcZone = DateTime.zoneMakeOffset(0);
    expect(epoch({ _tag: "Floating", local }, utcZone)).toEqual(
      Option.some(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-03-10T09:30:00Z"))),
    );
    expect(epoch({ _tag: "Date", date: local }, utcZone)).toEqual(
      Option.some(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-03-10T00:00:00Z"))),
    );
    expect(epoch({ _tag: "Date", date: local })).toEqual(Option.none());
  });

  it("builds an event", () => {
    const stamp = DateTime.makeUnsafe("2026-01-01T09:00:00Z");
    const event = ICalendar.event({
      uid: "2@example.com",
      stamp,
      start: { _tag: "Date", date: { year: 2026, month: 3, day: 10 } },
      end: { _tag: "Date", date: { year: 2026, month: 3, day: 11 } },
      summary: "Sow, water",
      location: "Bed 3",
    });
    expect(event.properties.map((part) => `${part.name}:${part.value}`)).toEqual([
      "UID:2@example.com",
      "DTSTAMP:20260101T090000Z",
      "DTSTART:20260310",
      "DTEND:20260311",
      "SUMMARY:Sow\\, water",
      "LOCATION:Bed 3",
    ]);
  });
});

const NAMES = Arbitrary.schema(Schema.Literals(["SUMMARY", "X-FOO", "DESCRIPTION", "ATTENDEE"]));
const anyText = Arbitrary.schema(Schema.String);

const property = Arbitrary.map(
  Arbitrary.all([
    NAMES,
    Arbitrary.array(
      Arbitrary.map(
        Arbitrary.all([NAMES, Arbitrary.array(anyText, { minLength: 1, maxLength: 3 })]),
        ([name, values]) => ({
          name,
          values: values.map((value) => value.replace(/\r/g, "")),
        }),
      ),
      { maxLength: 2 },
    ),
    anyText,
  ]),
  ([name, parameters, value]) => ICalendar.textProperty(name, value, parameters),
);

const event = Arbitrary.map(Arbitrary.array(property, { maxLength: 4 }), (properties) => ({
  name: "VEVENT",
  properties,
  components: [],
}));

describe("ICalendar properties", () => {
  it.effect.prop(
    "print, then parse, gives back the calendar",
    [Arbitrary.array(event, { maxLength: 3 }), Arbitrary.array(property, { maxLength: 3 })],
    ([events, properties]) =>
      Effect.gen(function* () {
        const calendar = { name: "VCALENDAR", properties, components: events };
        const back = yield* ICalendar.parse(ICalendar.print(calendar));
        assert.deepStrictEqual(back, normalise(calendar));
      }),
  );

  it.effect.prop("parse never dies on arbitrary text", [anyText], ([text]) =>
    Effect.map(Effect.exit(ICalendar.parse(text)), (exit) => {
      assert.isTrue(Exit.isSuccess(exit) || !Cause.hasDies(exit.cause));
    }),
  );

  it.prop("text survives escaping", [anyText], ([value]) => {
    const component = {
      name: "VEVENT",
      properties: [ICalendar.textProperty("SUMMARY", value)],
      components: [],
    };
    return Option.getOrElse(ICalendar.text(component, "SUMMARY"), () => "") === value;
  });
});
