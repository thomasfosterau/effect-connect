/**
 * `CalendarFeed`: what a program that subscribes gets, and that it is not sent
 * twice. Integration tests through a router of `effect/http`.
 */

import * as Digest from "effect/crypto/Digest";
import * as HttpRouter from "effect/http/HttpRouter";
import { describe, expect, it } from "vite-plus/test";
import * as CalendarFeed from "../src/CalendarFeed.ts";
import { parse } from "../src/Parser.ts";
import type { VCalendar } from "../src/Model.ts";
import { runTest } from "./helpers/effect.ts";

const calendar: VCalendar = {
  component: "VCALENDAR",
  version: "2.0",
  prodid: { value: "-//Test//EN" },
  events: [
    {
      component: "VEVENT",
      uid: { value: "a" },
      dtstamp: { value: "20240101T000000Z" },
      dtstart: {
        value: "20240115T100000",
        parameters: [{ name: "TZID", values: ["Europe/Paris"] }],
      },
      summary: { value: "Stand-up" },
    },
  ],
};

const request = (
  { headers, method = "GET" }: { headers?: Record<string, string>; method?: string } = {},
  options?: CalendarFeed.FeedOptions,
) => {
  const { handler } = HttpRouter.toWebHandler(
    HttpRouter.add("GET", "/team.ics", CalendarFeed.respond(calendar, options)).pipe(
      HttpRouter.provideRequest(Digest.layerWebCrypto),
    ),
    { disableLogger: true },
  );
  return handler(
    new Request("https://example.com/team.ics", { method, ...(headers && { headers }) }),
  );
};

describe("respond", () => {
  it("sends the calendar with the time zones it uses", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.has("content-disposition")).toBe(false);
    const sent = await response.text().then((text) => runTest(parse(text)));
    expect(sent.events?.[0]?.summary?.value).toBe("Stand-up");
    expect(sent.timezones?.[0]?.tzid?.value).toBe("Europe/Paris");
  });

  it("sends nothing to a program that has it already", async () => {
    const etag = (await request()).headers.get("etag") ?? "";
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    const statuses = await Promise.all(
      [etag, `"other", W/${etag}`, "*", '"other"', etag.slice(1, -1)].map(async (tag) => {
        const response = await request({ headers: { "if-none-match": tag } });
        return [response.status, response.headers.get("etag") === etag];
      }),
    );
    expect(statuses).toEqual([
      [304, true],
      [304, true],
      [304, true],
      [200, true],
      [200, true],
    ]);
  });

  it("answers HEAD without the calendar", async () => {
    const response = await request({ method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.has("etag")).toBe(true);
    expect(await response.text()).toBe("");
  });

  it("names the file, whatever is in the name", async () => {
    const response = await request(
      {},
      { filename: 'é"\r\nX: (1)\ud800.ics', cacheControl: "public, max-age=60" },
    );
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    expect(response.headers.get("content-disposition")).toBe(
      `inline; filename="____X: (1)_.ics"; filename*=UTF-8''%C3%A9%22%0D%0AX%3A%20%281%29%EF%BF%BD.ics`,
    );
  });
});
