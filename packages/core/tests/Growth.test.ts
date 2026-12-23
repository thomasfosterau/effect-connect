import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as EmailText from "../src/EmailText.ts";
import * as ICalendar from "../src/ICalendar.ts";
import * as VCard from "../src/VCard.ts";
import { growth, MAX_GROWTH, repeated } from "./support/growth.ts";

const parseCards = (source: string) => Effect.runSyncExit(VCard.parse(source));
const parseCalendar = (source: string) => Effect.runSyncExit(ICalendar.parse(source));

describe("time on malformed input grows with its length, not its square", () => {
  it.each([
    ["tags never closed", repeated("<a a")],
    ["tags broken off by a quote", repeated("<a a", "", '">')],
    ["attribute values never closed", repeated('<a x=" b')],
    ["comments never closed", repeated("<!--")],
    ["declarations never closed", repeated("<!")],
    ["spaces inside preformatted text", repeated(" ", "<pre>a", "b<br>c</pre>")],
    [
      "end tags that match nothing",
      (size: number) => repeated("<p>")(size / 2) + repeated("</b>")(size / 2),
    ],
    [
      "links inside links",
      (size: number) => repeated("<a href=x>y")(size / 2) + repeated("</a>")(size / 2),
    ],
    ["lists inside lists", repeated("<ul><li>x")],
  ])("EmailText.fromHtml: %s", (_, input) => {
    expect(growth(EmailText.fromHtml, input)).toBeLessThan(MAX_GROWTH);
  });

  it.each([
    ["lines without a name", repeated("\r\n:", "BEGIN:VCARD")],
    ["folded lines", repeated("\r\n a", "BEGIN:VCARD\r\nFN:")],
  ])("VCard.parse: %s", (_, input) => {
    expect(growth(parseCards, input)).toBeLessThan(MAX_GROWTH);
  });

  it("ICalendar.parse: many lines", () => {
    expect(
      growth(parseCalendar, repeated("\r\nA:b", "BEGIN:VCALENDAR", "\r\nEND:VCALENDAR")),
    ).toBeLessThan(MAX_GROWTH);
  });
});
