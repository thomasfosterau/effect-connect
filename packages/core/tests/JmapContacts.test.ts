// Unit tests of JMAP for Contacts at the `fetch` seam: what each call asks, and how cards and partial failures read.

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as JmapContacts from "../src/JmapContacts.ts";
import { clientOver, methods } from "./support/jmap.ts";

const joe = {
  "@type": "Card",
  version: "1.0",
  id: "3",
  uid: "urn:uuid:1",
  addressBookIds: { b1: true },
  name: {
    components: [
      { kind: "given", value: "Joe" },
      { "@type": "NameComponent", kind: "surname", value: "Bloggs" },
    ],
    isOrdered: true,
  },
  emails: { e1: { address: "joe@example.com", contexts: { work: true }, pref: 1 } },
  anniversaries: {
    a1: { kind: "birth", date: { "@type": "PartialDate", month: 4, day: 15 } },
    a2: { kind: "wedding", date: { "@type": "Timestamp", utc: "2020-01-01T00:00:00Z" } },
  },
  media: { m1: { kind: "photo", blobId: "blob1", mediaType: "image/png" } },
  "example.com:custom": 1,
};

const card = (id: string) => ({ id, uid: `uid-${id}`, addressBookIds: { b1: true } });

describe("JmapContacts", () => {
  it.effect("lists address books", () =>
    Effect.gen(function* () {
      const book = {
        id: "b1",
        name: "Personal",
        description: null,
        sortOrder: 0,
        isDefault: true,
        isSubscribed: true,
        myRights: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: false },
      };
      const { asked, handler } = methods({ "AddressBook/get": { state: "a", list: [book] } });
      expect(yield* JmapContacts.addressBooks(yield* clientOver(handler))).toEqual([book]);
      expect(asked).toEqual([["AddressBook/get", { accountId: "u1", ids: null }, "a"]]);
    }),
  );

  it.effect("queries cards in the query's order, with the state to follow changes from", () =>
    Effect.gen(function* () {
      const { asked, handler } = methods({
        "ContactCard/query": { queryState: "q1", position: 0, ids: ["2", "gone", "1"] },
        "ContactCard/get": { state: "c1", list: [card("1"), card("2")] },
      });
      const page = yield* JmapContacts.query(yield* clientOver(handler), {
        filter: { "name/given": "Joe", inAddressBook: "b1" },
        sort: [{ property: "name/surname" }],
      });
      expect(page).toEqual({
        cards: [card("2"), card("1")],
        queryState: "q1",
        state: "c1",
        position: 0,
        total: Option.none(),
      });
      expect(asked[0]?.[1]).toEqual({
        accountId: "u1",
        filter: { "name/given": "Joe", inAddressBook: "b1" },
        sort: [{ property: "name/surname" }],
      });
    }),
  );

  it.effect("reads a JSContact card, telling its two kinds of date apart", () =>
    Effect.gen(function* () {
      const { handler } = methods({ "ContactCard/get": { state: "c1", list: [joe] } });
      const { cards, state } = yield* JmapContacts.get(yield* clientOver(handler), ["3"]);
      expect(state).toBe("c1");
      expect(cards).toEqual([
        {
          id: "3",
          uid: "urn:uuid:1",
          addressBookIds: { b1: true },
          name: {
            components: [
              { kind: "given", value: "Joe" },
              { kind: "surname", value: "Bloggs" },
            ],
            isOrdered: true,
          },
          emails: joe.emails,
          anniversaries: {
            a1: { kind: "birth", date: { month: 4, day: 15 } },
            a2: joe.anniversaries.a2,
          },
          media: joe.media,
        },
      ]);
    }),
  );

  it.effect("asks for changes in the account named", () =>
    Effect.gen(function* () {
      const changed = {
        oldState: "c1",
        newState: "c2",
        hasMoreChanges: false,
        created: ["4"],
        updated: [],
        destroyed: ["3"],
      };
      const { asked, handler } = methods({ "ContactCard/changes": changed });
      const client = yield* clientOver(handler);
      expect(
        yield* JmapContacts.changes(client, "c1", { accountId: "shared", maxChanges: 50 }),
      ).toEqual(changed);
      expect(asked[0]?.[1]).toEqual({ accountId: "shared", sinceState: "c1", maxChanges: 50 });
    }),
  );

  it.effect("sets cards, and reports each change the server refused", () =>
    Effect.gen(function* () {
      const { asked, handler } = methods({
        "ContactCard/set": {
          oldState: "c1",
          newState: "c2",
          created: { ada: { id: "9" } },
          updated: { "3": null },
          destroyed: null,
          notCreated: { bad: { type: "invalidProperties", properties: ["uid"] } },
          notDestroyed: { "7": { type: "notFound", description: null } },
        },
      });
      const ada = { uid: "urn:uuid:2", addressBookIds: { b1: true }, name: { full: "Ada" } };
      const patch = { "emails/e1/address": "joe@new.example", "phones/p1": null };
      const result = yield* JmapContacts.set(yield* clientOver(handler), {
        create: { ada, bad: { ...ada, uid: "" } },
        update: { "3": patch },
        destroy: ["7"],
        ifInState: "c1",
      });
      expect(result).toEqual({
        state: "c2",
        created: { ada: "9" },
        updated: ["3"],
        destroyed: [],
        notCreated: { bad: { type: "invalidProperties", properties: ["uid"] } },
        notUpdated: {},
        notDestroyed: { "7": { type: "notFound" } },
      });
      expect(asked[0]?.[1]).toMatchObject({
        create: { ada: { "@type": "Card", version: "1.0", ...ada } },
        update: { "3": patch },
        destroy: ["7"],
        ifInState: "c1",
      });
    }),
  );
});
