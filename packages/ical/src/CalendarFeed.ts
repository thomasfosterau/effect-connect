/**
 * A calendar that others can subscribe to, answered by a route of
 * `effect/http`: a read-only `.ics` feed.
 *
 * Import it from `@thomasfosterau/effect-ical/CalendarFeed`; the package root
 * does not export it, because it loads `effect/http`.
 *
 * @module
 */

import * as Arr from "effect/Array";
import type { CryptoError } from "effect/crypto/CryptoError";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { encode, type EncodeError } from "./encoder.js";
import * as TimeZone from "./TimeZone.js";
import type { VCalendar } from "./types.js";
import type { ValueError } from "./Value.js";

/**
 * How to answer with a calendar.
 *
 * @category models
 */
export interface FeedOptions {
  /** The name of the file for someone who downloads it, such as `team.ics`. */
  readonly filename?: string;
  /**
   * The `Cache-Control` header. The default, `private, no-cache`, keeps the
   * feed out of shared caches and has each program ask whether it has changed.
   * For a feed that anyone may read, `public, max-age=3600` saves requests.
   */
  readonly cacheControl?: string;
}

/** An ETag without the mark that a proxy adds when it compresses the body. */
const strongTag = (tag: string): string => {
  const text = Str.trim(tag);
  return Str.startsWith("W/")(text) ? text.slice(2) : text;
};

const hasTag = (headers: Headers.Headers, etag: string): boolean =>
  Option.exists(Headers.get(headers, "if-none-match"), (tags) =>
    Arr.some(Arr.map(Str.split(tags, ","), strongTag), (tag) => tag === "*" || tag === etag),
  );

/** What a quoted name in a header cannot hold. */
const unsafeInQuotes = /[^\x20-\x7e]|["\\%]/g;

/** The name for old programs, then the exact one (RFC 6266). */
const disposition = (filename: string): string =>
  `inline; filename="${filename.replace(unsafeInQuotes, "_")}"; filename*=UTF-8''${encodeURIComponent(
    filename.toWellFormed(),
  ).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16)}`)}`;

/**
 * Answer a request with a calendar, or with `304 Not Modified` when the
 * program that asks already has it. Time zones that the calendar uses and does
 * not define are added.
 *
 * It answers whoever asks. Programs that subscribe to a calendar often cannot
 * sign in, so a private feed usually has a long random part in its URL.
 *
 * The answer is new whenever the text of the calendar is, so give each event a
 * `DTSTAMP` of when it changed, and not of now.
 *
 * It needs a `Digest`: `Digest.layerWebCrypto` works everywhere.
 *
 * @example
 * ```ts
 * import type { VCalendar } from "@thomasfosterau/effect-ical"
 * import * as CalendarFeed from "@thomasfosterau/effect-ical/CalendarFeed"
 * import * as Digest from "effect/crypto/Digest"
 * import * as Effect from "effect/Effect"
 * import * as HttpRouter from "effect/http/HttpRouter"
 * import * as Layer from "effect/Layer"
 *
 * const feed = (load: Effect.Effect<VCalendar>) =>
 *   HttpRouter.add(
 *     "GET",
 *     "/team.ics",
 *     Effect.flatMap(load, (calendar) =>
 *       CalendarFeed.respond(calendar, { filename: "team.ics" }),
 *     ),
 *   ).pipe(Layer.provide(Digest.layerWebCrypto))
 * ```
 *
 * @category responses
 */
export const respond = Effect.fn("CalendarFeed.respond")(function* (
  calendar: VCalendar,
  { filename, cacheControl = "private, no-cache" }: FeedOptions = {},
): Effect.fn.Return<
  HttpServerResponse.HttpServerResponse,
  CryptoError | EncodeError | TimeZone.TimeZoneError | ValueError,
  Digest.Digest | HttpServerRequest.HttpServerRequest
> {
  const { digestHex } = yield* Digest.Digest;
  const { headers } = yield* HttpServerRequest.HttpServerRequest;
  const body = yield* Effect.flatMap(TimeZone.addVTimezones(calendar), encode);
  const etag = `"${yield* digestHex(Digest.sha256, HttpBody.text(body).body)}"`;
  const shared = { etag, "cache-control": cacheControl };
  return hasTag(headers, etag)
    ? HttpServerResponse.empty({ status: 304, headers: shared })
    : HttpServerResponse.text(body, {
        contentType: "text/calendar; charset=utf-8",
        headers: {
          ...shared,
          ...(filename !== undefined && { "content-disposition": disposition(filename) }),
        },
      });
});
