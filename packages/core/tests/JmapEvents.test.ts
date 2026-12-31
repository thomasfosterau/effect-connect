// Unit tests of JMAP push at the `fetch` seam: framing, resuming, backoff, liveness, and what ends the stream.

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import * as Jmap from "../src/Jmap.ts";
import { clientOver } from "./support/jmap.ts";

const HEADERS = { "content-type": "text/event-stream; charset=utf-8" };

const stateEvent = (state: string, id: string) =>
  `event: state\r\nid: ${id}\r\ndata: {"@type":"StateChange","changed":{"u1":{"Email":"${state}"}}}\r\n\r\n`;

const eventStream = (text: string) => new Response(text, { headers: HEADERS });

/** An event stream that sends `text`, then stays open and says nothing more. */
const openStream = (text: string) =>
  new Response(
    new ReadableStream({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode(text));
      },
    }),
    { headers: HEADERS },
  );

const change = (state: string) => ({ changed: { u1: { Email: state } } });

/** Lets the fetches in flight, which the test clock doesn't drive, settle. */
const settle = TestClock.withLive(Effect.sleep("10 millis"));

/** A client answered by each response in turn, then by the last one again. */
const answering = (...answers: ReadonlyArray<() => Response>) => {
  const seen: Array<Request> = [];
  const client = clientOver((request) => {
    const answer = answers[Math.min(seen.length, answers.length - 1)];
    seen.push(request);
    return answer?.() ?? Response.error();
  });
  return { seen, client };
};

const failureOf = <A>(stream: Stream.Stream<A, Jmap.JmapError>) =>
  Effect.map(Effect.flip(Stream.runDrain(stream)), (error) => ({
    reason: error.reason,
    status: Option.getOrUndefined(error.status),
  }));

describe("Jmap.events", () => {
  it.effect("reads state changes, and skips pings, comments and other events", () =>
    Effect.gen(function* () {
      const { client, seen } = answering(() =>
        openStream(
          `: hello\n\nretry: 5000\n\nevent: ping\ndata: {"interval":60}\n\nevent: other\ndata: x\n\n${stateEvent("s1", "1")}${stateEvent("s2", "2")}`,
        ),
      );
      const events = Jmap.events(yield* client, {
        types: ["Email", "ContactCard"],
        closeAfter: "state",
        ping: "90 seconds",
      });
      expect(yield* Stream.runCollect(Stream.take(events, 2))).toEqual([
        change("s1"),
        change("s2"),
      ]);
      expect(seen).toHaveLength(1);
      const { searchParams } = new URL(seen[0]?.url ?? "");
      expect(Record.fromEntries(searchParams)).toEqual({
        types: "Email,ContactCard",
        closeafter: "state",
        ping: "90",
      });
      expect(seen[0]?.headers.get("accept")).toBe("text/event-stream");
      expect(seen[0]?.headers.get("authorization")).toBe("Bearer token-1");
    }),
  );

  it.effect("reconnects from the last event, after the delay the server asks for", () =>
    Effect.gen(function* () {
      const { client, seen } = answering(
        () => eventStream(`retry: 20000\n\n${stateEvent("s1", "one")}`),
        () => openStream(stateEvent("s2", "two")),
      );
      const fiber = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(Jmap.events(yield* client), 2)),
      );
      yield* settle;
      yield* TestClock.adjust("19 seconds");
      yield* settle;
      expect(seen).toHaveLength(1);
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(fiber)).toEqual([change("s1"), change("s2")]);
      expect(seen[0]?.headers.has("last-event-id")).toBe(false);
      expect(seen[1]?.headers.get("last-event-id")).toBe("one");
    }),
  );

  it.effect("backs off while the server is down", () =>
    Effect.gen(function* () {
      const { client, seen } = answering(() => new Response(null, { status: 503 }));
      const fiber = yield* Effect.forkChild(Stream.runDrain(Jmap.events(yield* client)));
      yield* settle;
      // The delays are 1, 2, 4 and 8 seconds, each up to a fifth longer or shorter.
      const requests = yield* Effect.forEach(
        ["1200 millis", "2400 millis", "1900 millis", "2900 millis"] as const,
        (delay) =>
          TestClock.adjust(delay).pipe(
            Effect.andThen(settle),
            Effect.map(() => seen.length),
          ),
        { concurrency: 1 },
      );
      expect(requests).toEqual([2, 3, 3, 4]);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect("replaces a connection that has gone silent", () =>
    Effect.gen(function* () {
      const { client, seen } = answering(
        () => openStream(stateEvent("s1", "1")),
        () => openStream(stateEvent("s2", "2")),
      );
      const fiber = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(Jmap.events(yield* client, { ping: "1 minute" }), 2)),
      );
      yield* settle;
      yield* TestClock.adjust("119 seconds");
      yield* settle;
      expect(seen).toHaveLength(1);
      yield* TestClock.adjust("1 second");
      yield* settle;
      yield* TestClock.adjust("1200 millis");
      expect(yield* Fiber.join(fiber)).toEqual([change("s1"), change("s2")]);
    }),
  );

  it.effect("fails at once when connecting again would not help", () =>
    Effect.gen(function* () {
      const failures = yield* Effect.forEach(
        [
          () => new Response(null, { status: 401 }),
          () => new Response(null, { status: 400 }),
          () => new Response(null, { status: 302, headers: { location: "https://evil.example" } }),
          () => new Response("<html>"),
          () => eventStream("event: state\ndata: {}\n\n"),
        ],
        (answer) =>
          Effect.gen(function* () {
            const { client, seen } = answering(answer);
            const failure = yield* failureOf(Jmap.events(yield* client));

            return { ...failure, requests: seen.length };
          }),
        { concurrency: 1 },
      );
      expect(failures).toEqual([
        { reason: "Unauthorized", status: 401, requests: 1 },
        { reason: "Rejected", status: 400, requests: 1 },
        { reason: "Unreachable", status: 302, requests: 1 },
        { reason: "Protocol", status: 200, requests: 1 },
        { reason: "Protocol", status: undefined, requests: 1 },
      ]);
    }),
  );

  it.effect("never sends the credential to an event source off the session's origin", () =>
    Effect.gen(function* () {
      const seen: Array<Request> = [];
      const client = yield* clientOver(
        (request) => {
          seen.push(request);
          return eventStream("");
        },
        { eventSourceUrl: "https://elsewhere.example/{types}{closeafter}{ping}" },
      );
      expect(yield* failureOf(Jmap.events(client))).toMatchObject({ reason: "Protocol" });
      expect(seen).toHaveLength(0);
    }),
  );
});
