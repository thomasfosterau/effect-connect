/**
 * Locks on a WebDAV server (RFC 4918 §6-7), on top of `WebDav`: others cannot
 * change a resource while a program works on it.
 *
 * Calendars and address books do not need them: use the `etag` of an object.
 *
 * This module needs `@thomasfosterau/effect-xml`, an optional peer dependency.
 * Import it from `@thomasfosterau/effect-ical/DavLock`; the package root does
 * not export it.
 *
 * @module
 * @since 0.16.0
 */

import * as Array from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as Option from "effect/Option";
import * as String from "effect/String";
import * as DavXml from "./DavXml.ts";
import * as WebDav from "./WebDav.ts";

/**
 * What kind of lock to get.
 *
 * @since 0.16.0
 */
export interface LockOptions {
  /** Whether nobody else can have a lock at the same time. The default is `true`. */
  readonly isExclusive?: boolean;
  /** Whether to lock also everything below a collection. The default is `true`. */
  readonly isDeep?: boolean;
  /** Tells others who has the lock, such as an email address. */
  readonly owner?: string;
  /**
   * How long the lock lasts if the program stops without giving it back. The
   * default is 5 minutes. While the program runs, the lock is refreshed.
   */
  readonly timeout?: Duration.Input;
}

/**
 * The failures of getting a lock: `WebDav.DavLocked` when someone else has one.
 *
 * @since 0.16.0
 */
export type LockError = WebDav.DavError | WebDav.DavMalformedResponse | DavXml.DavXmlError;

interface Acquired extends WebDav.HeldLock {
  /** `None` for a lock that does not end. */
  readonly lasts: Option.Option<Duration.Duration>;
}

const timeoutHeader = (timeout: Duration.Input) => ({
  timeout: `Second-${Math.max(1, Math.ceil(Duration.toSeconds(timeout)))}`,
});

/** A `Lock-Token` header has the token in angle brackets. */
const tokenOf = (header: string): Option.Option<string> => {
  const text = String.trim(header);
  return String.startsWith("<")(text) && String.endsWith(">")(text)
    ? Option.liftPredicate(text.slice(1, -1), String.isNonEmpty)
    : Option.none();
};

const acquire = Effect.fn(function* (
  href: string,
  { isExclusive, isDeep = true, owner, timeout = "5 minutes" }: LockOptions,
) {
  const dav = yield* WebDav.WebDav;
  const response = yield* dav.execute("LOCK", href, {
    headers: { ...timeoutHeader(timeout), depth: isDeep ? "infinity" : "0" },
    body: yield* DavXml.lockInfo({
      ...(isExclusive !== undefined && { isExclusive }),
      ...(owner !== undefined && { owner }),
    }),
  });
  // After any redirect.
  const url = String.isNonEmpty(response.url) ? response.url : response.request.url;
  const body = yield* response.text;
  const token = Option.flatMap(Headers.get(response.headers, "lock-token"), tokenOf);
  if (Option.isNone(token)) {
    return yield* new WebDav.DavMalformedResponse({
      message: `The server did not say what lock it gave (status ${response.status})`,
      method: "LOCK",
      url,
      body,
    });
  }
  // The lock is there, so a body that cannot be read must not lose it.
  const locks = yield* Effect.orElseSucceed(DavXml.parseLocks(body), () => []);

  const granted = Array.findFirst(locks, (lock) => lock.token === token.value);
  const lock: Acquired = {
    url,
    token: token.value,
    lasts: Option.match(granted, {
      onNone: () => Option.some(Duration.fromInputUnsafe(timeout)),
      onSome: (active) =>
        Option.map(Option.fromUndefinedOr(active.timeout), (seconds) => Duration.seconds(seconds)),
    }),
  };
  return lock;
});

const release = ({ url, token }: Acquired) =>
  Effect.flatMap(WebDav.WebDav, (dav) =>
    // A lock that is not given back ends by itself.
    Effect.ignore(dav.execute("UNLOCK", url, { headers: { "lock-token": `<${token}>` } })),
  );

/** Refreshes a lock well before it ends, again and again. */
const keep = ({ url, token, lasts }: Acquired, { timeout = "5 minutes" }: LockOptions) =>
  Option.match(lasts, {
    onNone: () => Effect.never,
    onSome: (duration) =>
      Effect.flatMap(WebDav.WebDav, (dav) =>
        dav
          .execute("LOCK", url, {
            headers: { ...timeoutHeader(timeout), if: `(<${token}>)` },
          })
          .pipe(
            // The next one may succeed, and if the lock has ended, writes fail.
            Effect.ignore,
            Effect.delay(Duration.max(Duration.divideUnsafe(duration, 3), Duration.millis(100))),
            Effect.forever,
          ),
      ),
  });

/**
 * Run a program while it has a lock on a resource, and give the lock back at
 * the end, also when the program fails or is interrupted. What the program
 * changes with `WebDav` is allowed by the lock.
 *
 * It fails with `WebDav.DavLocked` when someone else has a lock. If the server
 * ends the lock early, the program's next change fails with
 * `WebDav.DavPreconditionFailed`, so it never overwrites what someone else did
 * after that.
 *
 * On most servers a lock on a URL where there is nothing makes an empty
 * resource there. Many calendar servers have no locks: the request then fails
 * with status 405 or 501.
 *
 * @example
 * ```ts
 * import * as DavLock from "@thomasfosterau/effect-ical/DavLock"
 * import * as WebDav from "@thomasfosterau/effect-ical/WebDav"
 * import * as Effect from "effect/Effect"
 *
 * const append = Effect.fn(function* (url: string, line: string) {
 *   const dav = yield* WebDav.WebDav
 *   const { text } = yield* dav.get(url)
 *   yield* dav.put(url, `${text}${line}\n`, { contentType: "text/plain" })
 * })
 *
 * const program = append("/files/log.txt", "Done").pipe(DavLock.withLock("/files/log.txt"))
 * ```
 *
 * @since 0.16.0
 */
export const withLock =
  (href: string, options: LockOptions = {}) =>
  <A, E, R>(program: Effect.Effect<A, E, R>): Effect.Effect<A, E | LockError, R | WebDav.WebDav> =>
    Effect.acquireUseRelease(
      acquire(href, options),
      (lock) =>
        Effect.flatMap(WebDav.HeldLocks, (held) =>
          program.pipe(
            Effect.provideService(WebDav.HeldLocks, [...held, lock]),
            Effect.raceFirst(keep(lock, options)),
          ),
        ),
      release,
    );
