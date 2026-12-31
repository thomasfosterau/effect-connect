/**
 * Unit tests for `Itip`: the messages each side makes, and what a received one
 * does to the stored object, in and out of order and from the wrong sender.
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";
import { encodeResult } from "../src/Encoder.ts";
import * as Itip from "../src/Itip.ts";
import { parse } from "../src/Parser.ts";
import type { VCalendar } from "../src/Model.ts";
import * as Value from "../src/Value.ts";
import { failureTag, runResult, runTest } from "./helpers/effect.ts";

const boss = "boss@example.com";
const ann = "ann@example.com";
const bob = "bob@example.com";

const calendar = (...lines: ReadonlyArray<string>): VCalendar =>
  Result.getOrElse(
    runResult(
      parse(
        Array.join(
          ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:x", ...lines, "END:VCALENDAR", ""],
          "\r\n",
        ),
      ),
    ),
    ({ message }) => expect.fail(message),
  );

const alarm = ["BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT5M", "DESCRIPTION:d", "END:VALARM"];

const event = (...lines: ReadonlyArray<string>) => [
  "BEGIN:VEVENT",
  "UID:meeting",
  "DTSTAMP:20240101T000000Z",
  "ORGANIZER:mailto:boss@example.com",
  "ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:Ann@example.com",
  "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bob@example.com",
  ...lines,
  "END:VEVENT",
];

const daily = ["DTSTART:20240115T100000Z", "DTEND:20240115T110000Z", "RRULE:FREQ=DAILY;COUNT=5"];

const zone = [
  "BEGIN:VTIMEZONE",
  "TZID:Office",
  "BEGIN:STANDARD",
  "DTSTART:19700101T000000",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0100",
  "END:STANDARD",
  "END:VTIMEZONE",
];

const third = Value.fromDateTime(DateTime.makeUnsafe("2024-01-17T10:00:00Z"));

const text = (value: VCalendar) =>
  Result.getOrElse(encodeResult(value), ({ message }) => expect.fail(message));

/** An invitation as the organizer's program could have written it. */
const invite = (...object: ReadonlyArray<string>): VCalendar => ({
  ...calendar(...object),
  method: { value: "REQUEST" },
});

const todo = (...own: ReadonlyArray<string>) =>
  calendar(
    "BEGIN:VTODO",
    "UID:task",
    "DTSTAMP:20240101T000000Z",
    "ORGANIZER:mailto:boss@example.com",
    "ATTENDEE:mailto:ann@example.com",
    ...own,
    "END:VTODO",
  );

/** The lines of one property, in the order of the components. */
const lines = (value: VCalendar, name: string) =>
  Array.filter(
    text(value).replaceAll("\r\n ", "").split("\r\n"),
    (line) => line.startsWith(`${name}:`) || line.startsWith(`${name};`),
  );

const updated = (outcome: Itip.Outcome): VCalendar =>
  Itip.Outcome.$is("Updated")(outcome) ? outcome.calendar : expect.fail(outcome._tag);

const from = (sender: string, user: string, stored?: VCalendar): Itip.ApplyOptions => ({
  sender,
  user,
  ...(stored !== undefined && { stored }),
});

/** A message with another `DTSTAMP`, as if it was made then. */
const stamped = (message: VCalendar, dtstamp: string): VCalendar => ({
  ...message,
  events: Array.map(message.events ?? [], (each) => ({ ...each, dtstamp: { value: dtstamp } })),
});

const accept = (invitation: VCalendar, attendee: string, answer: Itip.Answer = "ACCEPTED") =>
  Itip.reply(invitation, { attendee, answer });

describe("messages the organizer makes", () => {
  it("invites with the time zone and without the organizer's alarms", async () => {
    const message = await runTest(
      Itip.request(
        calendar(...zone, ...event("DTSTART;TZID=Office:20240115T100000", "SEQUENCE:2", ...alarm)),
      ),
    );
    expect(message.method?.value).toBe("REQUEST");
    expect(message.timezones?.[0]?.tzid?.value).toBe("Office");
    expect(message.events?.[0]).toMatchObject({ sequence: { value: 2 } });
    expect(text(message)).not.toContain("VALARM");
    expect(lines(message, "DTSTAMP")).not.toEqual(["DTSTAMP:20240101T000000Z"]);
  });

  it("publishes without the attendees", async () => {
    const message = await runTest(Itip.publish(calendar(...event(...daily))));
    expect(message.method?.value).toBe("PUBLISH");
    expect(lines(message, "ATTENDEE")).toEqual([]);
  });

  it("adds an occurrence, which has no RECURRENCE-ID", async () => {
    const added = event("DTSTART:20240201T100000Z", "SEQUENCE:1");
    expect((await runTest(Itip.add(calendar(...added)))).method?.value).toBe("ADD");
    expect(
      failureTag(Itip.add(calendar(...event("DTSTART:20240201", "RECURRENCE-ID:20240201")))),
    ).toEqual(Option.some("ItipError"));
  });

  it("cancels everything with a higher sequence than any component has", async () => {
    const { message, calendar: own } = await runTest(
      Itip.cancel(
        calendar(
          ...event(...daily, "SEQUENCE:1"),
          ...event("RECURRENCE-ID:20240116T100000Z", "DTSTART:20240116T120000Z", "SEQUENCE:4"),
        ),
      ),
    );
    expect(lines(message, "SEQUENCE")).toEqual(["SEQUENCE:5"]);
    expect(lines(message, "STATUS")).toEqual(["STATUS:CANCELLED"]);
    expect(lines(message, "ATTENDEE")).toHaveLength(2);
    expect(lines(own, "STATUS")).toEqual(["STATUS:CANCELLED", "STATUS:CANCELLED"]);
    expect(lines(own, "RRULE")).toHaveLength(1);
  });

  it("cancels one occurrence with a component of its own", async () => {
    const { message, calendar: own } = await runTest(
      Itip.cancel(calendar(...event(...daily)), { recurrenceId: third }),
    );
    expect(lines(message, "RECURRENCE-ID")).toEqual(["RECURRENCE-ID:20240117T100000Z"]);
    expect(lines(message, "RRULE")).toEqual([]);
    expect(lines(own, "STATUS")).toEqual(["STATUS:CANCELLED"]);
    expect(lines(own, "DTEND")).toEqual(["DTEND:20240115T110000Z", "DTEND:20240117T110000Z"]);
  });

  it.each([
    ["no organizer", ["BEGIN:VEVENT", "UID:a", "DTSTART:20240115", "END:VEVENT"]],
    ["no component", []],
    [
      "no attendee",
      ["BEGIN:VEVENT", "UID:a", "ORGANIZER:mailto:a@b.c", "DTSTART:20240115", "END:VEVENT"],
    ],
    [
      "two objects",
      [
        ...event("DTSTART:20240115"),
        "BEGIN:VEVENT",
        "UID:other",
        "ORGANIZER:mailto:boss@example.com",
        "DTSTART:20240115",
        "END:VEVENT",
      ],
    ],
  ])("refuses to invite to an object with %s", (_, object) => {
    expect(failureTag(Itip.request(calendar(...object)))).toEqual(Option.some("ItipError"));
  });

  it("refuses to cancel an occurrence that does not happen", () => {
    const recurrenceId = Value.fromDateTime(DateTime.makeUnsafe("2024-01-17T10:30:00Z"));
    expect(failureTag(Itip.cancel(calendar(...event(...daily)), { recurrenceId }))).toEqual(
      Option.some("ItipError"),
    );
  });
});

describe("messages an attendee makes", () => {
  it("answers with only the attendee, and notes it in the own copy", async () => {
    const { message, calendar: own } = await runTest(
      Itip.reply(calendar(...event(...daily, "SEQUENCE:3", ...alarm)), {
        attendee: ann,
        answer: "TENTATIVE",
        comment: "Maybe",
      }),
    );
    expect(message.method?.value).toBe("REPLY");
    expect(lines(message, "ATTENDEE")).toEqual([
      "ATTENDEE;PARTSTAT=TENTATIVE:mailto:Ann@example.com",
    ]);
    expect(lines(message, "SEQUENCE")).toEqual(["SEQUENCE:3"]);
    expect(lines(message, "COMMENT")).toEqual(["COMMENT:Maybe"]);
    expect(own.method).toBeUndefined();
    expect(lines(own, "ATTENDEE")).toEqual([
      "ATTENDEE;PARTSTAT=TENTATIVE:mailto:Ann@example.com",
      "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bob@example.com",
    ]);
    expect(text(own)).toContain("VALARM");
  });

  it("answers for one occurrence that is written in a time zone", async () => {
    const { message } = await runTest(
      Itip.reply(
        calendar(...zone, ...event("DTSTART;TZID=Office:20240115T110000", "RRULE:FREQ=DAILY")),
        { attendee: ann, answer: "DECLINED", recurrenceId: third },
      ),
    );
    expect(lines(message, "RECURRENCE-ID")).toEqual(["RECURRENCE-ID;TZID=Office:20240117T110000"]);
  });

  it("delegates", async () => {
    const { message } = await runTest(
      Itip.reply(calendar(...event(...daily)), {
        attendee: ann,
        answer: "DELEGATED",
        delegateTo: "mailto:cat@example.com",
      }),
    );
    expect(lines(message, "ATTENDEE")).toEqual([
      'ATTENDEE;PARTSTAT=DELEGATED;DELEGATED-TO="mailto:cat@example.com":mailto:Ann@example.com',
    ]);
  });

  it("refuses an answer from someone not invited, and a delegation to nobody", () => {
    const invitation = calendar(...event(...daily));
    expect(failureTag(accept(invitation, "cat@example.com"))).toEqual(Option.some("ItipError"));
    expect(failureTag(accept(invitation, ann, "DELEGATED"))).toEqual(Option.some("ItipError"));
  });

  it("asks for the latest version, and proposes and declines changes", async () => {
    const stored = calendar(...event(...daily));
    const refresh = await runTest(Itip.refresh(stored, { attendee: ann }));
    expect(refresh.method?.value).toBe("REFRESH");
    expect(lines(refresh, "ATTENDEE")).toHaveLength(1);
    const counter = await runTest(Itip.counter(stored));
    expect(counter.method?.value).toBe("COUNTER");
    const declined = await runTest(Itip.declineCounter(stored, { attendee: ann, comment: "No" }));
    expect(declined.method?.value).toBe("DECLINECOUNTER");
    const outcomes = await runTest(
      Effect.all(
        [
          Itip.apply(refresh, from(ann, boss, stored)),
          Itip.apply(counter, from(ann, boss, stored)),
          Itip.apply(declined, from(boss, ann, stored)),
          Effect.flatMap(Itip.add(stored), (added) => Itip.apply(added, from(boss, ann, stored))),
        ],
        { concurrency: 1 },
      ),
    );
    expect(outcomes).toEqual([
      Itip.Outcome.Asked({ method: "REFRESH" }),
      Itip.Outcome.Asked({ method: "COUNTER" }),
      Itip.Outcome.Asked({ method: "DECLINECOUNTER" }),
      Itip.Outcome.NeedsRefresh(),
    ]);
  });
});

describe("applying an invitation", () => {
  it("stores a new one without its method and alarms", async () => {
    const own = updated(
      await runTest(Itip.apply(invite(...event(...daily, ...alarm)), from(boss, ann))),
    );
    expect(own.method).toBeUndefined();
    expect(text(own)).not.toContain("VALARM");
  });

  it("keeps the user's alarms, and the answer unless the sequence is raised", async () => {
    const { calendar: stored } = await runTest(accept(calendar(...event(...daily, ...alarm)), ann));
    const edited = stamped(invite(...event(...daily, "SUMMARY:Edited")), "20240102T000000Z");
    const same = updated(await runTest(Itip.apply(edited, from(boss, ann, stored))));
    expect(lines(same, "SUMMARY")).toEqual(["SUMMARY:Edited"]);
    expect(lines(same, "ATTENDEE")[0]).toContain("PARTSTAT=ACCEPTED");
    expect(text(same)).toContain("VALARM");
    const moved = updated(
      await runTest(Itip.apply(invite(...event(...daily, "SEQUENCE:1")), from(boss, ann, stored))),
    );
    expect(lines(moved, "ATTENDEE")[0]).toContain("PARTSTAT=NEEDS-ACTION");
    expect(text(moved)).toContain("VALARM");
  });

  it("ignores the same message again and an older one", async () => {
    const stored = calendar(...event(...daily, "SEQUENCE:2"));
    const outcomes = await runTest(
      Effect.all(
        [
          Itip.apply(invite(...event(...daily, "SEQUENCE:2")), from(boss, ann, stored)),
          Itip.apply(
            stamped(invite(...event(...daily, "SEQUENCE:1")), "20250101T000000Z"),
            from(boss, ann, stored),
          ),
        ],
        { concurrency: 1 },
      ),
    );
    expect(outcomes).toEqual([Itip.Outcome.Outdated(), Itip.Outcome.Outdated()]);
  });

  it("adds a changed occurrence, and takes off one that a later version no longer has", async () => {
    const override = event(
      "RECURRENCE-ID:20240116T100000Z",
      "DTSTART:20240116T120000Z",
      "SUMMARY:Later",
    );
    const stored = calendar(...event(...daily));
    const changed = updated(
      await runTest(
        Itip.apply(stamped(invite(...override), "20240102T000000Z"), from(boss, ann, stored)),
      ),
    );
    expect(lines(changed, "RRULE")).toHaveLength(1);
    expect(lines(changed, "RECURRENCE-ID")).toHaveLength(1);
    const whole = (dtstamp: string) =>
      Itip.apply(stamped(invite(...event(...daily)), dtstamp), from(boss, ann, changed));
    const later = updated(await runTest(whole("20240103T000000Z")));
    expect(lines(later, "RECURRENCE-ID")).toEqual([]);
    // One made before the occurrence was changed says nothing about it.
    const between = updated(await runTest(whole("20240101T120000Z")));
    expect(lines(between, "RECURRENCE-ID")).toHaveLength(1);
    // And the change of the occurrence, when it comes after the later version.
    const late = await runTest(
      Itip.apply(stamped(invite(...override), "20240102T000000Z"), from(boss, ann, later)),
    );
    expect(late).toEqual(Itip.Outcome.Outdated());
  });

  it("refuses another sender, another organizer and another object", () => {
    const stored = calendar(...event(...daily));
    const message = invite(...event(...daily, "SEQUENCE:1"));
    const others: VCalendar = {
      ...message,
      events: Array.map(message.events ?? [], (each) => ({
        ...each,
        organizer: { value: "mailto:thief@example.com" },
      })),
    };
    const another: VCalendar = {
      ...message,
      events: Array.map(message.events ?? [], (each) => ({ ...each, uid: { value: "other" } })),
    };
    expect(
      Array.map(
        [
          Itip.apply(message, from("thief@example.com", ann, stored)),
          Itip.apply(message, from("unverified", ann, stored)),
          Itip.apply(others, from("thief@example.com", ann, stored)),
          Itip.apply(others, { sender: { unverified: true }, user: ann, stored }),
          Itip.apply(another, from(boss, ann, stored)),
          Itip.apply({ ...message, method: { value: "NONSENSE" } }, from(boss, ann, stored)),
        ],
        failureTag,
      ),
    ).toEqual(Array.makeBy(6, () => Option.some("ItipError")));
    expect(
      failureTag(Itip.apply(message, { sender: { unverified: true }, user: ann, stored })),
    ).toEqual(Option.none());
  });
});

describe("applying a cancellation", () => {
  it("cancels an occurrence, also when the copy writes it in another way", async () => {
    const organizers = calendar(...event(...daily));
    const { message } = await runTest(Itip.cancel(organizers, { recurrenceId: third }));
    const stored = calendar(
      ...zone,
      ...event("DTSTART;TZID=Office:20240115T110000", "RRULE:FREQ=DAILY;COUNT=5", ...alarm),
    );
    const own = updated(await runTest(Itip.apply(message, from(boss, ann, stored))));
    expect(lines(own, "RECURRENCE-ID")).toEqual(["RECURRENCE-ID;TZID=Office:20240117T110000"]);
    expect(lines(own, "STATUS")).toEqual(["STATUS:CANCELLED"]);
    expect(await runTest(Itip.apply(message, from(boss, ann, own)))).toEqual(
      Itip.Outcome.Outdated(),
    );
  });

  it("cancels the whole object, and an older invitation does not bring it back", async () => {
    const organizers = calendar(...event(...daily));
    const { message } = await runTest(Itip.cancel(organizers));
    const own = updated(await runTest(Itip.apply(message, from(boss, ann, organizers))));
    expect(lines(own, "STATUS")).toEqual(["STATUS:CANCELLED"]);
    const outcome = await runTest(
      Itip.request(organizers).pipe(
        Effect.flatMap((late) => Itip.apply(late, from(boss, ann, own))),
      ),
    );
    expect(outcome).toEqual(Itip.Outcome.Outdated());
  });

  it("does nothing about an object or an occurrence that is not there", async () => {
    const { message } = await runTest(
      Itip.cancel(calendar(...event(...daily)), { recurrenceId: third }),
    );
    const single = calendar(...event("DTSTART:20240115T100000Z"));
    const outcomes = await runTest(
      Effect.all(
        [Itip.apply(message, from(boss, ann)), Itip.apply(message, from(boss, ann, single))],
        { concurrency: 1 },
      ),
    );
    expect(outcomes).toEqual([Itip.Outcome.Unknown(), Itip.Outcome.Unknown()]);
  });
});

describe("applying an answer", () => {
  const stored = calendar(...event(...daily, "SEQUENCE:1", ...alarm));

  it("changes only that attendee, whatever order the answers come in", async () => {
    const { message } = await runTest(accept(stored, ann));
    const first = stamped(message, "20240102T000000Z");
    const second = stamped(
      (await runTest(accept(stored, ann, "DECLINED"))).message,
      "20240103T000000Z",
    );
    const own = updated(await runTest(Itip.apply(second, from(ann, boss, stored))));
    expect(lines(own, "ATTENDEE")[0]).toContain("PARTSTAT=DECLINED");
    expect(lines(own, "ATTENDEE")[1]).toBe("ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bob@example.com");
    expect(text(own)).toContain("VALARM");
    expect(await runTest(Itip.apply(first, from(ann, boss, own)))).toEqual(Itip.Outcome.Outdated());
    // When it was answered is the organizer's note, not for the others.
    expect(text(await runTest(Itip.request(own)))).not.toContain("X-EFFECT-ICAL");
  });

  it("notes an answer for one occurrence on that one", async () => {
    const { message } = await runTest(
      Itip.reply(stored, { attendee: ann, answer: "DECLINED", recurrenceId: third }),
    );
    const own = updated(await runTest(Itip.apply(message, from(ann, boss, stored))));
    expect(lines(own, "RECURRENCE-ID")).toEqual(["RECURRENCE-ID:20240117T100000Z"]);
    const [whole, , one] = lines(own, "ATTENDEE");
    expect(whole).toContain("PARTSTAT=NEEDS-ACTION");
    expect(one).toContain("PARTSTAT=DECLINED");
  });

  it("ignores an answer to an older revision", async () => {
    const { message } = await runTest(accept(calendar(...event(...daily)), ann));
    expect(await runTest(Itip.apply(message, from(ann, boss, stored)))).toEqual(
      Itip.Outcome.Outdated(),
    );
  });

  it("says who answered without an invitation", async () => {
    const theirs = calendar(...event(...daily, "SEQUENCE:1", "ATTENDEE:mailto:cat@example.com"));
    const { message } = await runTest(accept(theirs, "cat@example.com"));
    expect(await runTest(Itip.apply(message, from("cat@example.com", boss, stored)))).toEqual(
      Itip.Outcome.Uninvited({ attendee: "mailto:cat@example.com" }),
    );
  });

  it("refuses an answer for someone else, one to an attendee, and one for two", async () => {
    const { message } = await runTest(accept(stored, ann));
    const both = { ...calendar(...event(...daily, "SEQUENCE:1")), method: { value: "REPLY" } };
    expect(
      Array.map(
        [
          Itip.apply(message, from(bob, boss, stored)),
          Itip.apply(message, from(ann, bob, stored)),
          Itip.apply(both, from(ann, boss, stored)),
        ],
        failureTag,
      ),
    ).toEqual(Array.makeBy(3, () => Option.some("ItipError")));
  });
});

describe("other components", () => {
  it("schedules a to-do", async () => {
    const stored = todo("DTSTART:20240115T100000Z", "DUE:20240115T120000Z", "RRULE:FREQ=DAILY");
    const { message, calendar: own } = await runTest(
      Itip.reply(stored, { attendee: ann, answer: "IN-PROCESS", recurrenceId: third }),
    );
    expect(lines(own, "DUE")).toEqual(["DUE:20240115T120000Z", "DUE:20240117T120000Z"]);
    expect(updated(await runTest(Itip.apply(message, from(ann, boss, stored)))).todos).toHaveLength(
      2,
    );
    const undated = await runTest(accept(todo("SUMMARY:Any time"), ann, "COMPLETED"));
    expect(lines(undated.message, "DTSTART")).toEqual([]);
  });
});

describe("toMime", () => {
  it("names the method and the component", async () => {
    const message = await runTest(Itip.request(calendar(...event(...daily))));
    const part = await runTest(Itip.toMime(message));
    expect(part.contentType).toBe("text/calendar; charset=utf-8; method=REQUEST; component=VEVENT");
    expect(part.body).toContain("METHOD:REQUEST\r\n");
  });

  it.each([undefined, "", "REQUEST\r\nBcc: x@example.com"])("refuses the method %j", (method) => {
    const plain = calendar(...event(...daily));
    expect(
      failureTag(
        Itip.toMime({ ...plain, ...(method !== undefined && { method: { value: method } }) }),
      ),
    ).toEqual(Option.some("ItipError"));
  });
});
