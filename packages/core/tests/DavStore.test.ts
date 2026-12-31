// The in-memory DavStore: paths, guarded writes, recursive copy, move and remove, dead properties, lock overlap and expiry, and change pages.

import { describe, expect, it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as DavStore from "../src/DavStore.ts";

const bytes = (text: string) => Stream.make(new TextEncoder().encode(text));

const text = (store: DavStore.Store, path: string) =>
  Effect.flatMap(store.read(path), ({ body }) =>
    Effect.map(Stream.mkUint8Array(body), (right) => new TextDecoder().decode(right)),
  );

const reasonOf = <A>(effect: Effect.Effect<A, DavStore.DavStoreError>) =>
  Effect.map(Effect.flip(effect), (error) => error.reason);

const paths = (entries: ReadonlyArray<{ readonly path: string }>) =>
  Array.map(entries, (entry) => entry.path);

const optionalLocks = (store: DavStore.Store) => Effect.fromOption(store.locks);

const optionalChanges = (store: DavStore.Store) => Effect.fromOption(store.changes);

describe("normalizePath", () => {
  it("drops empty segments and refuses dot segments", () => {
    expect(DavStore.normalizePath("notes//a.txt/")).toEqual(Option.some("/notes/a.txt"));
    expect(DavStore.normalizePath("")).toEqual(Option.some("/"));
    expect(DavStore.normalizePath("/a/../b")).toEqual(Option.none());
    expect(DavStore.parentOf("/a")).toEqual(Option.some("/"));
    expect(DavStore.parentOf("/")).toEqual(Option.none());
    expect(DavStore.isWithin("/ab", "/a")).toBe(false);
    expect(DavStore.isWithin("/a/b", "/a")).toBe(true);
  });
});

describe("makeMemory", () => {
  it.effect("writes, reads, lists and stats", () =>
    Effect.gen(function* () {
      const store = yield* DavStore.makeMemory();
      yield* store.makeCollection("notes");
      const first = yield* store.write("notes/b.txt", bytes("bee"), { contentType: "text/plain" });
      expect(first.created).toBe(true);
      const second = yield* store.write("notes/b.txt", bytes("buzz"));
      expect(second.created).toBe(false);
      expect(second.entry.etag).not.toBe(first.entry.etag);
      expect(second.entry.contentType).toEqual(Option.some("text/plain"));
      yield* store.write("/notes/a.txt", bytes("ant"));
      expect(yield* text(store, "notes/b.txt")).toBe("buzz");
      expect(paths(yield* store.list("notes"))).toEqual(["/notes/a.txt", "/notes/b.txt"]);
      expect(paths(yield* store.list("/"))).toEqual(["/notes"]);
      expect(yield* store.stat("notes/b.txt")).toMatchObject({
        collection: false,
        contentLength: 4,
      });
      expect(yield* reasonOf(store.list("notes/a.txt"))).toBe("NotACollection");
      expect(yield* reasonOf(store.read("notes"))).toBe("IsACollection");
      expect(yield* reasonOf(store.write("notes", bytes("x")))).toBe("IsACollection");
      expect(yield* reasonOf(store.write("missing/a.txt", bytes("x")))).toBe("Conflict");
      expect(yield* reasonOf(store.write("notes/a.txt/x", bytes("x")))).toBe("Conflict");
      expect(yield* reasonOf(store.stat("../etc"))).toBe("InvalidPath");
      expect(yield* reasonOf(store.makeCollection("notes"))).toBe("AlreadyExists");
    }),
  );

  it.effect("guards writes and removes by entity tag", () =>
    Effect.gen(function* () {
      const store = yield* DavStore.makeMemory();
      const { entry } = yield* store.write("a.txt", bytes("one"));
      expect(yield* reasonOf(store.write("a.txt", bytes("two"), { createOnly: true }))).toBe(
        "PreconditionFailed",
      );
      expect(yield* reasonOf(store.write("b.txt", bytes("two"), { ifMatch: entry.etag }))).toBe(
        "PreconditionFailed",
      );
      expect(yield* reasonOf(store.remove("a.txt", { ifMatch: '"nope"' }))).toBe(
        "PreconditionFailed",
      );
      const bare = entry.etag.replaceAll('"', "");
      yield* store.write("a.txt", bytes("two"), { ifMatch: bare });
      yield* store.remove("a.txt", { ifMatch: (yield* store.stat("a.txt")).etag });
      expect(yield* reasonOf(store.stat("a.txt"))).toBe("NotFound");
      expect(yield* reasonOf(store.remove("/"))).toBe("Conflict");
    }),
  );

  it.effect("copies, moves and removes collections whole", () =>
    Effect.gen(function* () {
      const store = yield* DavStore.makeMemory();
      yield* store.makeCollection("a");
      yield* store.makeCollection("a/b");
      yield* store.write("a/b/c.txt", bytes("sea"));
      yield* store.updateProperties("a/b/c.txt", {
        set: [{ namespace: "urn:x", name: "colour", value: "blue" }],
      });
      const copied = yield* store.copy("a", "z");
      expect(copied.created).toBe(true);
      expect(yield* text(store, "z/b/c.txt")).toBe("sea");
      expect(yield* store.properties("z/b/c.txt")).toEqual([
        { namespace: "urn:x", name: "colour", value: "blue" },
      ]);
      yield* store.copy("a", "shallow", { depth: "0" });
      expect(yield* store.list("shallow")).toEqual([]);
      expect(yield* reasonOf(store.copy("a", "z"))).toBe("PreconditionFailed");
      expect(yield* reasonOf(store.copy("a", "a/b/inside"))).toBe("Conflict");
      expect(yield* reasonOf(store.copy("a", "nowhere/x"))).toBe("Conflict");

      const before = yield* store.stat("a/b/c.txt");
      const moved = yield* store.move("a", "z", { overwrite: true });
      expect(moved.created).toBe(false);
      expect((yield* store.stat("z/b/c.txt")).etag).toBe(before.etag);
      expect(yield* reasonOf(store.stat("a"))).toBe("NotFound");

      yield* store.remove("z");
      expect(paths(yield* store.list("/"))).toEqual(["/shallow"]);
    }),
  );

  it.effect("sets and removes dead properties together", () =>
    Effect.gen(function* () {
      const store = yield* DavStore.makeMemory();
      yield* store.write("a.txt", bytes("a"));
      yield* store.updateProperties("a.txt", {
        set: [
          { namespace: "urn:y", name: "b", value: "1" },
          { namespace: "urn:x", name: "a", value: "<i>2</i>" },
        ],
      });
      yield* store.updateProperties("a.txt", {
        remove: [{ namespace: "urn:y", name: "b" }],
        set: [{ namespace: "urn:x", name: "a", value: "3" }],
      });
      expect(yield* store.properties("a.txt")).toEqual([
        { namespace: "urn:x", name: "a", value: "3" },
      ]);
      expect(yield* reasonOf(store.updateProperties("missing", { set: [] }))).toBe("NotFound");
    }),
  );

  it.effect("locks by overlap, scope and expiry", () =>
    Effect.gen(function* () {
      const store = yield* DavStore.makeMemory();
      const locks = yield* optionalLocks(store);
      yield* store.makeCollection("dir");
      const deep = yield* locks.lock("dir", {
        scope: "exclusive",
        depth: "infinity",
        timeout: "1 minute",
      });
      expect(
        yield* reasonOf(
          locks.lock("dir/new.txt", { scope: "shared", depth: "0", timeout: "1 minute" }),
        ),
      ).toBe("LockConflict");
      expect(
        paths(Array.map(yield* locks.covering("dir/x/y"), (lock) => ({ path: lock.root }))),
      ).toEqual(["/dir"]);
      expect(yield* locks.covering("other")).toEqual([]);
      expect(yield* reasonOf(locks.unlock("other", deep.token))).toBe("NotFound");
      yield* locks.unlock("dir/inside", deep.token);
      expect(yield* locks.within("/")).toEqual([]);

      const one = yield* locks.lock("new.txt", {
        scope: "shared",
        depth: "0",
        owner: "<href>ada</href>",
        timeout: "1 minute",
      });
      expect((yield* store.stat("new.txt")).contentLength).toBe(0);
      expect(one.owner).toEqual(Option.some("<href>ada</href>"));
      yield* locks.lock("new.txt", { scope: "shared", depth: "0", timeout: "1 minute" });
      expect(
        yield* reasonOf(
          locks.lock("/", { scope: "exclusive", depth: "infinity", timeout: "1 minute" }),
        ),
      ).toBe("LockConflict");
      expect((yield* locks.within("/")).length).toBe(2);
      expect(
        yield* reasonOf(locks.lock("gone/x", { scope: "shared", depth: "0", timeout: "1 minute" })),
      ).toBe("Conflict");

      yield* TestClock.adjust("50 seconds");
      yield* locks.refresh("new.txt", one.token, "1 minute");
      yield* TestClock.adjust("30 seconds");
      expect(
        paths(Array.map(yield* locks.covering("new.txt"), (lock) => ({ path: lock.token }))),
      ).toEqual([one.token]);
      yield* TestClock.adjust("1 minute");
      expect(yield* locks.covering("new.txt")).toEqual([]);
      expect(yield* reasonOf(locks.refresh("new.txt", one.token, "1 minute"))).toBe("NotFound");

      const again = yield* locks.lock("new.txt", {
        scope: "exclusive",
        depth: "0",
        timeout: "1 minute",
      });
      yield* store.move("new.txt", "moved.txt");
      expect(yield* locks.within("/")).toEqual([]);
      expect(again.root).toBe("/new.txt");
    }),
  );

  it.effect("pages a collection's changes since a token", () =>
    Effect.gen(function* () {
      const store = yield* DavStore.makeMemory();
      const changes = yield* optionalChanges(store);
      yield* store.makeCollection("c");
      yield* store.write("c/a.txt", bytes("a"));
      yield* store.write("c/b.txt", bytes("b"));
      yield* store.makeCollection("c/deep");
      yield* store.write("c/deep/d.txt", bytes("d"));
      yield* store.write("outside.txt", bytes("o"));

      const all = yield* changes.since("c", Option.none());
      expect(paths(all.changed)).toEqual(["/c/a.txt", "/c/b.txt", "/c/deep"]);
      expect(all.removed).toEqual([]);
      expect(all.token).toBe(yield* changes.token("c"));
      const infinite = yield* changes.since("c", Option.none(), { depth: "infinity" });
      expect(paths(infinite.changed)).toContain("/c/deep/d.txt");

      yield* store.write("c/a.txt", bytes("a2"));
      yield* store.remove("c/b.txt");
      yield* store.write("c/e.txt", bytes("e"));
      yield* store.write("c/a.txt", bytes("a3"));
      const next = yield* changes.since("c", Option.some(all.token));
      expect(paths(next.changed)).toEqual(["/c/e.txt", "/c/a.txt"]);
      expect(next.removed).toEqual(["/c/b.txt"]);

      const first = yield* changes.since("c", Option.some(all.token), { limit: 2 });
      expect(first.truncated).toBe(true);
      expect(first.removed).toEqual(["/c/b.txt"]);
      const rest = yield* changes.since("c", Option.some(first.token), { limit: 2 });
      expect(rest.truncated).toBe(false);
      expect(paths(Array.appendAll(first.changed, rest.changed))).toEqual(["/c/e.txt", "/c/a.txt"]);
      expect(rest.token).toBe(next.token);

      expect(yield* reasonOf(changes.since("c", Option.some("urn:effect-connect:sync:999")))).toBe(
        "InvalidSyncToken",
      );
      expect(yield* reasonOf(changes.since("c", Option.some("elsewhere")))).toBe(
        "InvalidSyncToken",
      );
      expect(yield* reasonOf(changes.since("c/a.txt", Option.none()))).toBe("NotACollection");
      expect(yield* reasonOf(changes.token("c/a.txt"))).toBe("NotACollection");
    }),
  );
});
