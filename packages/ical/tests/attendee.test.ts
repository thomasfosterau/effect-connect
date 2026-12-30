/**
 * Which parameters of an attendee become fields, and that none is lost. Unit
 * tests.
 */

import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import * as Attendee from "../src/Attendee.ts";
import type { Property } from "../src/Model.ts";
import { encode } from "../src/Encoder.ts";
import { parse } from "../src/Parser.ts";
import { runTest } from "./helpers/effect.ts";

/** What a line reads as, after the encoder and the parser have had it. */
const throughText = (property: Property) =>
  runTest(
    encode({
      component: "VCALENDAR",
      version: "2.0",
      prodid: { value: "x" },
      events: [{ component: "VEVENT", attendee: [property] }],
    }).pipe(
      Effect.flatMap(parse),
      Effect.map(({ events }) => events?.[0]?.attendee?.[0]),
    ),
  );

const everything: Attendee.Attendee = {
  address: "mailto:ann@example.com",
  cn: "Doe, Ann",
  cutype: "INDIVIDUAL",
  member: ["mailto:a@example.com", "mailto:b@example.com"],
  role: "CHAIR",
  partstat: "DELEGATED",
  rsvp: false,
  delegatedTo: ["mailto:bob@example.com"],
  delegatedFrom: ["mailto:cat@example.com"],
  sentBy: "mailto:dan@example.com",
  dir: "https://example.com/ann",
  language: "en",
  parameters: [{ name: "SCHEDULE-AGENT", values: ["CLIENT"] }],
};

describe("an attendee", () => {
  it("is the same after it was written and read", async () => {
    const property = Attendee.toProperty(everything);
    expect(Attendee.fromProperty(property)).toEqual(everything);
    expect(await throughText(property)).toEqual(property);
  });

  it("has only an address without parameters", () => {
    const bare = { value: "mailto:ann@example.com" };
    expect(Attendee.fromProperty(bare)).toEqual({ address: bare.value });
    expect(Attendee.toProperty({ address: bare.value, member: [] })).toEqual(bare);
  });

  it("has keywords in upper case", () => {
    expect(
      Attendee.fromProperty({
        value: "x",
        parameters: [
          { name: "PARTSTAT", values: ["accepted"] },
          { name: "RSVP", values: ["true"] },
        ],
      }),
    ).toEqual({ address: "x", partstat: "ACCEPTED", rsvp: true });
  });

  it("keeps a parameter that does not fit its field, and one that repeats", () => {
    const parameters = [
      { name: "CN", values: ["Doe", "Ann"] },
      { name: "RSVP", values: ["MAYBE"] },
      { name: "ROLE", values: ["CHAIR"] },
      { name: "ROLE", values: ["NON-PARTICIPANT"] },
    ];
    expect(Attendee.fromProperty({ value: "x", parameters })).toEqual({
      address: "x",
      role: "CHAIR",
      parameters: [parameters[0], parameters[1], parameters[3]],
    });
  });
});
