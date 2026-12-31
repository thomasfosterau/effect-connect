/**
 * End-to-end tests of the WebDAV clients against the server that `DAV_URL` names
 * (see docs/CONTRIBUTING.md), or this package's own if it names none. They hold for any server, make what they
 * need under names of their own, and delete it afterwards.
 */

import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Random from "effect/Random";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { assert, describe, expect, it } from "vite-plus/test";
import * as CalDav from "../../src/CalDav.ts";
import * as CardDav from "../../src/CardDav.ts";
import * as DavAuth from "../../src/DavAuth.ts";
import * as DavDiscovery from "../../src/DavDiscovery.ts";
import * as DavLock from "../../src/DavLock.ts";
import * as DavXml from "../../src/DavXml.ts";
import * as DavSync from "../../src/DavSync.ts";
import * as FreeBusy from "../../src/FreeBusy.ts";
import * as Itip from "../../src/Itip.ts";
import * as TimeZone from "../../src/TimeZone.ts";
import type { VCalendar, VEvent } from "../../src/Model.ts";
import * as VCard from "../../src/VCard.ts";
import * as WebDav from "../../src/WebDav.ts";
import { runTest } from "../helpers/effect.ts";
import * as OwnServer from "./own-server.ts";

const fetchClient = Effect.scoped(
  Effect.map(Layer.build(FetchHttpClient.layer), Context.get(HttpClient.HttpClient)),
);

const givenUrl = Config.option(Config.String("DAV_URL"));

const serverUrl = Effect.map(
  givenUrl,
  Option.getOrElse(() => "http://localhost/"),
);

const httpClient = Effect.flatMap(
  givenUrl,
  Option.match({
    onNone: () => Effect.succeed(OwnServer.client),
    onSome: () => fetchClient,
  }),
);

/** Signs a program in as one of the users that `run.sh` gives the servers. */
const as =
  (username: "me" | "you", password = "secret") =>
  <A, E>(program: Effect.Effect<A, E, WebDav.WebDav>) =>
    Effect.gen(function* () {
      const baseUrl = yield* serverUrl;
      const signIn = DavAuth.basic({
        username,
        password: Redacted.make(password),
        hosts: [new URL(baseUrl).origin],
      });
      return yield* program.pipe(
        Effect.provideServiceEffect(WebDav.WebDav, WebDav.make({ baseUrl })),
        Effect.provideServiceEffect(
          HttpClient.HttpClient,
          Effect.map(HttpClient.HttpClient, signIn),
        ),
        Effect.provideServiceEffect(HttpClient.HttpClient, httpClient),
      );
    });

const live = <A, E>(program: Effect.Effect<A, E, WebDav.WebDav>, password?: string) =>
  runTest(as("me", password)(program));

const discover = (service: DavDiscovery.Account["service"]) =>
  Effect.flatMap(serverUrl, (url) => DavDiscovery.discover(url, { service }));

/** The URL of a collection that does not exist yet, in the user's home. */
const fresh = (service: DavDiscovery.Account["service"]) =>
  Effect.gen(function* () {
    const { homes } = yield* discover(service);
    const home = homes[0] ?? "";
    const id = yield* Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER);

    return { home, url: `${home}test-${id}/` };
  });

const deleting = ({ url: collection }: { readonly url: string }) =>
  Effect.flatMap(WebDav.WebDav, (dav) => Effect.ignore(dav.delete(collection)));

const inCalendar = <A, E, S>(use: (calendar: string) => Effect.Effect<A, E, WebDav.WebDav | S>) =>
  Effect.acquireUseRelease(
    Effect.tap(fresh("caldav"), (made) =>
      CalDav.makeCalendar(made.url, { displayName: "Test", components: ["VEVENT", "VTODO"] }),
    ),
    (made) => use(made.url),
    deleting,
  );

const withCalendar = <A, E>(
  use: (calendar: string) => Effect.Effect<A, E, WebDav.WebDav>,
): Promise<A> => live(inCalendar(use));

const withAddressBook = <A, E>(
  use: (book: CardDav.AddressBook) => Effect.Effect<A, E, WebDav.WebDav>,
): Promise<A> =>
  live(
    Effect.acquireUseRelease(
      Effect.tap(fresh("carddav"), (made) =>
        CardDav.makeAddressBook(made.url, { displayName: "Test" }),
      ),
      (made) =>
        Effect.flatMap(CardDav.listAddressBooks(made.home), (books) => {
          const book = books.find((each) => WebDav.isSameUrl(each.url, made.url));
          assert(book !== undefined, "the new address book is not listed");
          return use(book);
        }),
      deleting,
    ),
  );

const event = (uid: string, more: Partial<VEvent> = {}): VEvent => ({
  component: "VEVENT",
  uid: { value: uid },
  dtstamp: { value: "20240101T000000Z" },
  dtstart: { value: "20240115T100000Z" },
  dtend: { value: "20240115T110000Z" },
  summary: { value: uid },
  ...more,
});

const holding = (...events: Array<VEvent>): VCalendar => ({
  component: "VCALENDAR",
  version: "2.0",
  prodid: { value: "-//effect-ical//Integration//EN" },
  events,
});

const january = { start: "20240101T000000Z", end: "20240201T000000Z" };

const summaries = ({ objects }: CalDav.CalendarObjects) =>
  Array.sort(
    Array.flatMap(objects, ({ calendar }) =>
      Array.map(calendar.events ?? [], ({ summary }) => summary?.value ?? ""),
    ),
    Order.String,
  );

/** The ETag of a write, or of the object as the server now has it. */
const etagOf = (written: { readonly url: string; readonly etag?: string }) =>
  written.etag === undefined
    ? Effect.map(CalDav.getObject(written.url), ({ etag = "" }) => etag)
    : Effect.succeed(written.etag);

const collect = (collection: string, state: DavSync.SyncState, data: "calendar" | "addressBook") =>
  DavSync.sync(collection, state, { data, batchSize: 1 }).pipe(
    Stream.runCollect,
    Effect.map((batches) => ({
      changed: Array.flatMap(batches, (batch) => batch.changed),
      deleted: Array.flatMap(batches, (batch) => batch.deleted),
      failed: Array.flatMap(batches, (batch) => batch.failed),
      state: batches.at(-1)?.state ?? state,
    })),
  );

describe("discovery and sign-in", () => {
  it.each(["caldav", "carddav"] as const)("finds the %s account", async (service) => {
    const account = await live(discover(service));
    expect(account.principal).toContain("/me");
    expect(account.homes).toHaveLength(1);
  });

  it("says that a wrong password was refused", async () => {
    const error = await live(Effect.flip(discover("caldav")), "wrong");
    assert(Predicate.isTagged(error, "DiscoveryError"));
    expect(Array.map(error.attempts, ({ status }) => status)).toContain(401);
  });
});

describe("principals", () => {
  it("finds a person by a part of their name, and says who owns a calendar", async () => {
    await live(
      Effect.gen(function* () {
        const { principal, homes } = yield* discover("caldav");
        const dav = yield* WebDav.WebDav;
        const { compliance, allow } = yield* dav.options(principal);
        const { responses } = yield* dav.propfind(homes[0] ?? "", {
          prop: [DavXml.owner, DavXml.acl],
        });
        const [home] = responses;
        assert(home !== undefined, "there is nothing about the calendar home");
        const owner = yield* Effect.fromResult(DavXml.readProperty(home, DavXml.owner));
        expect(
          Option.map(Option.flatten(owner), (href) => WebDav.resolveUrl(href, principal)),
        ).toEqual(Option.some(principal));

        const people = Array.contains(allow, "REPORT")
          ? yield* CalDav.searchPrincipals(principal, { displayName: "me" })
          : [];
        // Radicale answers every search with nobody, and this package's own server has no search.
        expect(Array.map(people, ({ displayName }) => displayName)).toEqual(
          Array.contains(compliance, "calendarserver-principal-property-search") ? ["Me"] : [],
        );
      }),
    );
  });
});

describe("calendars", () => {
  it("makes, changes and lists a calendar", async () => {
    const listed = await live(
      Effect.acquireUseRelease(
        fresh("caldav"),
        (made) =>
          Effect.gen(function* () {
            yield* CalDav.makeCalendar(made.url, {
              displayName: "Wörk & play",
              color: "#FF0000FF",
              components: ["VEVENT"],
            });
            const again = yield* Effect.flip(CalDav.makeCalendar(made.url));
            expect(again._tag).toMatch(/^Dav/);
            yield* CalDav.updateCalendar(made.url, { description: "Both" });
            const calendars = yield* CalDav.listCalendars(made.home);

            return calendars.find((each) => WebDav.isSameUrl(each.url, made.url));
          }),
        deleting,
      ),
    );
    expect(listed).toMatchObject({
      displayName: "Wörk & play",
      description: "Both",
      color: "#FF0000FF",
      components: ["VEVENT"],
      canWrite: true,
    });
  });

  it("stores events, and finds them by time", async () => {
    const found = await withCalendar((calendar) =>
      Effect.gen(function* () {
        yield* CalDav.createObject(
          calendar,
          holding(
            event("weekly", { rrule: { value: "FREQ=WEEKLY;COUNT=3" } }),
            event("weekly", {
              recurid: { value: "20240122T100000Z" },
              dtstart: { value: "20240122T120000Z" },
              dtend: { value: "20240122T130000Z" },
              summary: { value: "moved" },
            }),
          ),
        );
        yield* CalDav.createObject(calendar, holding(event("./a\\ü 1")));
        yield* CalDav.createObject(
          calendar,
          holding(
            event("later", {
              dtstart: { value: "20250115T100000Z" },
              dtend: { value: "20250115T110000Z" },
            }),
          ),
        );

        return {
          inJanuary: yield* CalDav.queryObjects(calendar, {
            filter: { name: "VEVENT", timeRange: january },
          }),
          instances: yield* CalDav.queryObjects(calendar, {
            filter: { name: "VEVENT", timeRange: january },
            expand: january,
          }),
          all: yield* CalDav.queryObjects(calendar),
        };
      }),
    );
    expect(summaries(found.inJanuary)).toEqual(["./a\\ü 1", "moved", "weekly"]);
    expect(summaries(found.instances)).toEqual(["./a\\ü 1", "moved", "weekly", "weekly"]);
    expect(found.all.objects).toHaveLength(3);
  });

  it("replaces an object only as it was read, and only its own", async () => {
    await withCalendar((calendar) =>
      Effect.gen(function* () {
        const written = yield* CalDav.createObject(calendar, holding(event("one")));
        const etag = yield* etagOf(written);
        const taken = yield* Effect.flip(CalDav.createObject(calendar, holding(event("one"))));
        expect(taken._tag).toMatch(/^(DavPreconditionFailed|CalendarUidConflict)$/);

        const changed = holding(event("one", { location: { value: "Here" } }));
        yield* CalDav.updateObject({ url: written.url, etag, calendar: changed });
        const read = yield* CalDav.getObject(written.url);
        expect(read.calendar.events?.[0]?.location?.value).toBe("Here");

        const stale = yield* Effect.flip(
          CalDav.updateObject({ url: written.url, etag, calendar: changed }),
        );
        expect(stale._tag).toBe("DavPreconditionFailed");

        const { objects, failed } = yield* CalDav.getObjects(calendar, [
          written.url,
          `${calendar}none.ics`,
        ]);
        expect(objects).toHaveLength(1);
        expect(Array.map(failed, ({ url: missing }) => missing)).toEqual([`${calendar}none.ics`]);
      }),
    );
  });

  it("gives the changes since the last sync", async () => {
    await withCalendar((calendar) =>
      Effect.gen(function* () {
        const one = yield* CalDav.createObject(calendar, holding(event("one")));
        const two = yield* CalDav.createObject(calendar, holding(event("two")));
        const first = yield* collect(calendar, DavSync.empty, "calendar");
        expect(first.changed).toHaveLength(2);
        expect(first.failed).toEqual([]);
        expect((yield* collect(calendar, first.state, "calendar")).changed).toEqual([]);

        yield* CalDav.updateObject({
          url: one.url,
          etag: yield* etagOf(one),
          calendar: holding(event("one", { summary: { value: "changed" } })),
        });
        const dav = yield* WebDav.WebDav;
        yield* dav.delete(two.url);
        const second = yield* collect(calendar, first.state, "calendar");
        expect(Array.map(second.changed, ({ data }) => data)).toEqual([
          expect.stringContaining("SUMMARY:changed"),
        ]);
        expect(second.deleted).toHaveLength(1);

        const expired = yield* collect(
          calendar,
          { ...second.state, syncToken: "http://example.com/no-such-token" },
          "calendar",
        );
        expect(expired.changed).toEqual([]);
        expect(expired.deleted).toEqual([]);
      }),
    );
  });

  it("finds the same busy times as the server", async () => {
    const { theirs, ours } = await withCalendar((calendar) =>
      Effect.gen(function* () {
        const events = [
          event("weekly", { rrule: { value: "FREQ=WEEKLY;COUNT=5" } }),
          event("maybe", {
            dtstart: { value: "20240116T100000Z" },
            dtend: { value: "20240116T110000Z" },
            status: { value: "TENTATIVE" },
          }),
          event("off", {
            dtstart: { value: "20240117T100000Z" },
            dtend: { value: "20240117T110000Z" },
            status: { value: "CANCELLED" },
          }),
          event("free", {
            dtstart: { value: "20240118T100000Z" },
            dtend: { value: "20240118T110000Z" },
            transp: { value: "TRANSPARENT" },
          }),
        ];
        yield* Effect.forEach(events, (each) => CalDav.createObject(calendar, holding(each)), {
          concurrency: 1,
        });
        const components = yield* CalDav.freeBusy(calendar, january);
        const answers = yield* Effect.forEach(components, (each) => FreeBusy.read(each), {
          concurrency: 1,
        });

        return {
          theirs: FreeBusy.merge(Array.flatten(answers)),
          ours: yield* FreeBusy.fromCalendar(holding(...events), {
            from: DateTime.makeUnsafe("2024-01-01T00:00:00Z"),
            to: DateTime.makeUnsafe("2024-02-01T00:00:00Z"),
            local: TimeZone.fromZone(DateTime.zoneMakeOffset(0)),
          }),
        };
      }),
    );
    expect(ours).toHaveLength(4);
    expect(theirs).toEqual(ours);
  });
});

describe("scheduling", () => {
  const me = "mailto:me@example.com";
  const you = "mailto:you@example.com";
  const span = {
    from: DateTime.makeUnsafe("2024-01-15T00:00:00Z"),
    to: DateTime.makeUnsafe("2024-01-16T00:00:00Z"),
  };

  const invitation = holding(
    event("invited", {
      organizer: { value: me },
      attendee: [{ value: you }, { value: "mailto:nobody@example.com" }],
    }),
  );

  /** What the organizer and the attendee do on a server that sends the messages itself. */
  const meet = (outbox: string) =>
    inCalendar((mine) =>
      Effect.gen(function* () {
        const written = yield* as("you")(
          inCalendar((yours) =>
            Effect.gen(function* () {
              const created = yield* as("me")(CalDav.createObject(mine, invitation));

              const { scheduleInbox: inbox = "" } = yield* discover("caldav");
              const { objects: messages } = yield* CalDav.queryObjects(inbox);
              expect(Array.map(messages, ({ calendar }) => calendar.method)).toEqual([
                { value: "REQUEST" },
              ]);
              const dav = yield* WebDav.WebDav;
              yield* dav.delete(messages[0]?.url ?? "");

              const { objects } = yield* CalDav.queryObjects(yours);
              assert(
                Array.isReadonlyArrayNonEmpty(objects),
                "the invitation is not in the calendar",
              );
              const [{ url, calendar, etag = "" }] = objects;
              const accepted = yield* Itip.reply(calendar, { attendee: you, answer: "ACCEPTED" });
              yield* CalDav.updateObject({ url, etag, calendar: accepted.calendar });

              return created;
            }),
          ),
        );

        const { calendar } = yield* CalDav.getObject(written.url);
        const [meeting = event("none")] = calendar.events ?? [];
        expect(meeting.attendee?.[0]?.parameters).toContainEqual({
          name: "PARTSTAT",
          values: ["ACCEPTED"],
        });
        expect(CalDav.deliveries(meeting)).toMatchObject([
          { address: me },
          { address: you, agent: "SERVER", statuses: [expect.stringMatching(/^[12]\./)] },
          { address: "mailto:nobody@example.com", statuses: [expect.stringMatching(/^3\.7/)] },
        ]);

        // SabreDAV lets a user ask only about themselves without more set-up.
        const answers = yield* CalDav.availability(outbox, {
          organizer: me,
          attendees: [me, "mailto:nobody@example.com"],
          ...span,
        });
        expect(Array.map(answers, ({ requestStatus }) => requestStatus.slice(0, 3))).toEqual([
          "2.0",
          "3.7",
        ]);
        const busy = yield* Effect.forEach(
          Array.getSomes(Array.map(answers, ({ freebusy }) => freebusy)),
          (each) => FreeBusy.read(each),
          { concurrency: 1 },
        );
        expect(Array.map(Array.flatten(busy), ({ start }) => DateTime.formatIso(start))).toEqual([
          "2024-01-15T10:00:00.000Z",
        ]);
      }),
    );

  it("invites, answers and finds a time, where the server has scheduling", async () => {
    const { scheduleInbox, scheduleOutbox } = await live(discover("caldav"));
    // Radicale has neither, and must not look as if it had.
    expect(scheduleInbox === undefined).toBe(scheduleOutbox === undefined);
    await live(scheduleOutbox === undefined ? Effect.void : meet(scheduleOutbox));
  });
});

describe("locks", () => {
  it("keeps others out, where the server has locks", async () => {
    await withCalendar((calendar) =>
      Effect.gen(function* () {
        const dav = yield* WebDav.WebDav;
        const { allow } = yield* dav.options(calendar);
        const { url } = yield* CalDav.createObject(calendar, holding(event("one")));
        const attempt = Effect.gen(function* () {
          const inside = yield* CalDav.createObject(calendar, holding(event("two")));
          const other = yield* dav
            .delete(url)
            .pipe(Effect.provideService(WebDav.HeldLocks, []), Effect.flip);
          const second = yield* Effect.flip(Effect.void.pipe(DavLock.withLock(calendar)));
          yield* dav.delete(inside.url);

          return [other._tag, second._tag];
        }).pipe(
          DavLock.withLock(calendar, { owner: "me" }),
          Effect.catchIf(
            (error) =>
              Predicate.hasProperty(error, "status") &&
              (error.status === 405 || error.status === 501),
            () => Effect.succeed(["no locks"]),
          ),
        );
        expect(yield* attempt).toEqual(
          Array.contains(allow, "LOCK") ? ["DavLocked", "DavLocked"] : ["no locks"],
        );
        // And the lock is gone.
        yield* dav.delete(url);
      }),
    );
  });
});

describe("address books", () => {
  const jane = {
    ...VCard.make("Zoë Döe"),
    uid: { value: "urn:uuid:café 1" },
    email: [{ value: "zoe@example.com" }],
  };

  it("stores cards, finds them by name, and replaces them only as they were read", async () => {
    await withAddressBook((book) =>
      Effect.gen(function* () {
        const { url: card } = yield* CardDav.createCard(book, jane);
        yield* CardDav.createCard(book, { ...VCard.make("Bob"), uid: { value: "bob" } });
        const found = yield* CardDav.queryCards(book, {
          filters: [{ name: "FN", textMatches: [{ text: "zo" }] }],
        });
        expect(Array.map(found.cards, (each) => each.card.fn[0].value)).toEqual(["Zoë Döe"]);

        const read = yield* CardDav.getCard(card);
        const update = {
          url: card,
          etag: read.etag ?? "",
          card: { ...read.card, note: [{ value: "hi" }] },
        };
        yield* CardDav.updateCard(book, update);
        expect((yield* CardDav.getCard(card)).card.note?.[0]?.value).toBe("hi");
        expect((yield* Effect.flip(CardDav.updateCard(book, update)))._tag).toBe(
          "DavPreconditionFailed",
        );

        const { cards, failed } = yield* CardDav.getCards(book, [card, `${book.url}none.vcf`]);
        expect(cards).toHaveLength(1);
        expect(Array.map(failed, ({ url: missing }) => missing)).toEqual([`${book.url}none.vcf`]);
      }),
    );
  });

  it("gives the changes since the last sync", async () => {
    await withAddressBook((book) =>
      Effect.gen(function* () {
        const { url: card } = yield* CardDav.createCard(book, jane);
        const first = yield* collect(book.url, DavSync.empty, "addressBook");
        expect(first.changed).toHaveLength(1);
        const dav = yield* WebDav.WebDav;
        yield* dav.delete(card);
        const second = yield* collect(book.url, first.state, "addressBook");
        expect(second.changed).toEqual([]);
        expect(second.deleted).toHaveLength(1);
      }),
    );
  });
});
