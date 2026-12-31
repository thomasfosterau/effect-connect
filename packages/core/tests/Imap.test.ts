// IMAP against a scripted server behind a fake socket: securing and logging in, each command's text, answers as typed values, changes and IDLE, and answers that aren't IMAP.

import { describe, expect, layer } from "@effect/vitest";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";
import * as Imap from "../src/Imap.ts";
import * as TcpConnector from "../src/TcpConnector.ts";
import { scriptedSocket } from "./support/socket.ts";

/** What the server says to a command, by its text: untagged lines, then the tagged status after `=`. */
type Replies = Readonly<Record<string, string>>;

interface Script {
  readonly greeting?: string;
  readonly capabilities?: string;
  /** Replies by the start of the command, before the defaults. */
  readonly replies?: Replies;
  /** What the server says once the client is idle. */
  readonly whileIdle?: string;
}

interface Seen {
  readonly connects: Array<TcpConnector.ConnectOptions>;
  /** Each command without its tag, literals in place. */
  readonly commands: Array<string>;
  readonly upgraded: Array<string>;
  say: (text: string) => void;
}

const CAPABILITIES = "IMAP4rev1 STARTTLS AUTH=PLAIN AUTH=XOAUTH2 SASL-IR IDLE UIDPLUS MOVE";

/** The untagged lines, then the tagged one, that `reply` stands for. */
const answer = (reply: string, tag: string): string => {
  const at = reply.lastIndexOf("=OK");
  const no = Math.max(reply.lastIndexOf("=NO"), reply.lastIndexOf("=BAD"));
  const split = Math.max(at, no);
  return split < 0
    ? `${reply}${tag} OK done\r\n`
    : `${reply.slice(0, split)}${tag} ${reply.slice(split + 1)}\r\n`;
};

const server = (script: Script, seen: Seen) =>
  scriptedSocket((say) => {
    seen.say = say;
    const state = { text: "", command: "", literal: 0, idleTag: "", sasl: "" };
    const replies = {
      ...script.replies,
      CAPABILITY: `* CAPABILITY ${script.capabilities ?? CAPABILITIES}\r\n`,
    } satisfies Replies;
    const finish = (line: string) => {
      const tag = line.split(" ")[0] ?? "";
      const command = line.slice(tag.length + 1);
      seen.commands.push(command);
      if (command === "IDLE") {
        state.idleTag = tag;
        say(`+ idling\r\n${script.whileIdle ?? ""}`);
        return;
      }
      const reply =
        Record.toEntries(replies).find(([start]) => command.startsWith(start))?.[1] ?? "";
      if (reply.startsWith("+")) {
        state.sasl = tag;
        say(`${reply}\r\n`);
        return;
      }
      say(answer(reply, tag));
    };
    const line = (text: string) => {
      if (state.idleTag !== "" && text === "DONE") {
        seen.commands.push("DONE");
        say(`${state.idleTag} OK idled\r\n`);
        state.idleTag = "";
        return;
      }
      if (state.sasl !== "") {
        seen.commands.push(`> ${text}`);
        say(`${state.sasl} ${text === "" ? "NO [AUTHENTICATIONFAILED] no" : "OK in"}\r\n`);
        state.sasl = "";
        return;
      }
      state.command += text;
      const literal = /\{(\d+)\}$/.exec(text);
      if (literal === null) {
        const command = state.command;
        state.command = "";
        finish(command);
      } else {
        state.literal = Number(literal[1]);
        say("+ go\r\n");
      }
    };
    const drain = (): void => {
      if (state.literal > 0) {
        const bytes = new TextEncoder().encode(state.text);
        if (bytes.length < state.literal) return;
        state.command += new TextDecoder().decode(bytes.slice(0, state.literal));
        state.text = new TextDecoder().decode(bytes.slice(state.literal));
        state.literal = 0;
      }
      const end = state.text.indexOf("\r\n");
      if (end < 0) return;
      const text = state.text.slice(0, end);
      state.text = state.text.slice(end + 2);
      line(text);
      drain();
    };
    say(`${script.greeting ?? "* OK ready"}\r\n`);
    return {
      upgraded: (name) => {
        seen.upgraded.push(name);
      },
      hear: (text) => {
        state.text += text;
        drain();
      },
    };
  });

const login = {
  mechanism: "login",
  username: "ada",
  password: Redacted.make('se"cret'),
} as const satisfies Imap.Auth;
const xoauth2: Imap.Auth = {
  mechanism: "xoauth2",
  username: "ada",
  token: Effect.succeed(Redacted.make("token")),
};

const harness = (script: Script = {}, options: Partial<Imap.Options> = {}) => {
  const seen: Seen = { connects: [], commands: [], upgraded: [], say: () => {} };
  const using = <A, E>(transform: (session: Imap.Session) => Effect.Effect<A, E>) =>
    Effect.scoped(
      Effect.flatMap(Imap.connect({ host: "imap.example", auth: login, ...options }), transform),
    ).pipe(
      Effect.provideService(TcpConnector.TcpConnector, {
        connect: (to) => {
          seen.connects.push(to);
          return server(script, seen);
        },
      }),
    );
  /** The commands `transform` sends, between login and logout. */
  const commandsOf = <A, E>(transform: (session: Imap.Session) => Effect.Effect<A, E>) =>
    Effect.map(using(transform), () => seen.commands.slice(3, -1));
  return { seen, using, commandsOf };
};

const reasonOf = <A>(effect: Effect.Effect<A, Imap.ImapError>) =>
  Effect.map(Effect.flip(effect), (error) => error.reason);

/** How connecting fails. */
const connecting = (script: Script, options: Partial<Imap.Options> = {}) =>
  Effect.flip(harness(script, options).using(() => Effect.void));

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const starttls = { port: 143 } as const;

describe("Imap.connect", () => {
  layer(Layer.empty)((it) => {
    it.effect("logs in over implicit TLS, and out when the scope closes", () =>
      Effect.gen(function* () {
        const { seen, using } = harness();
        yield* using(() => Effect.void);
        expect(seen.connects).toEqual([{ host: "imap.example", port: 993, tls: true }]);
        expect(seen.commands).toEqual([
          "CAPABILITY",
          'LOGIN "ada" "se\\"cret"',
          "CAPABILITY",
          "LOGOUT",
        ]);
      }),
    );

    it.effect("upgrades with STARTTLS before it sends a credential", () =>
      Effect.gen(function* () {
        const { seen, using } = harness({}, starttls);
        yield* using(() => Effect.void);
        expect(seen.connects[0]).toEqual({ host: "imap.example", port: 143, tls: false });
        expect(seen.upgraded).toEqual(["imap.example"]);
        expect(Array.map(seen.commands, (command) => command.split(" ")[0])).toEqual([
          "CAPABILITY",
          "STARTTLS",
          "CAPABILITY",
          "LOGIN",
          "CAPABILITY",
          "LOGOUT",
        ]);
      }),
    );

    it.effect("authenticates with SASL, with or without an initial response", () =>
      Effect.gen(function* () {
        const plain: Imap.Auth = { ...login, mechanism: "plain" };
        const inline = harness({}, { auth: plain });
        yield* inline.using(() => Effect.void);
        expect(inline.seen.commands[1]).toBe("AUTHENTICATE PLAIN AGFkYQBzZSJjcmV0");

        const asked = harness(
          { capabilities: "IMAP4rev1 AUTH=PLAIN", replies: { AUTHENTICATE: "+" } },
          { auth: plain },
        );
        yield* asked.using(() => Effect.void);
        expect(asked.seen.commands.slice(1, 3)).toEqual([
          "AUTHENTICATE PLAIN",
          "> AGFkYQBzZSJjcmV0",
        ]);

        const refused = harness({ replies: { AUTHENTICATE: "+ eyJ9" } }, { auth: xoauth2 });
        expect(yield* reasonOf(refused.using(() => Effect.void))).toBe("Unauthorized");
        expect(refused.seen.commands.at(-2)).toBe("> ");
      }),
    );

    it.effect("sends a credential that isn't printable ASCII as a literal", () =>
      Effect.gen(function* () {
        const { seen, using } = harness(
          {},
          { auth: { ...login, password: Redacted.make("pâss\r\nA9 LOGOUT") } },
        );
        yield* using(() => Effect.void);
        expect(seen.commands[1]).toBe('LOGIN "ada" {16}pâss\r\nA9 LOGOUT');
      }),
    );

    it.effect("refuses what it can't do safely", () =>
      Effect.gen(function* () {
        const plain = harness({}, { security: "none" });
        expect(yield* reasonOf(plain.using(() => Effect.void))).toBe("Refused");
        expect(plain.seen.connects).toEqual([]);

        expect((yield* connecting({ capabilities: "IMAP4rev1" }, starttls)).reason).toBe("Refused");
        expect((yield* connecting({ greeting: "* PREAUTH hi" }, starttls)).reason).toBe("Refused");
        expect((yield* connecting({ capabilities: "LOGINDISABLED" })).reason).toBe("Refused");
        expect((yield* connecting({ capabilities: "AUTH=PLAIN" }, { auth: xoauth2 })).reason).toBe(
          "Refused",
        );
        const injected = { replies: { STARTTLS: "=OK go\r\n* CAPABILITY AUTH=PLAIN" } };
        expect((yield* connecting(injected, starttls)).reason).toBe("Protocol");
      }),
    );

    it.effect("skips the login on a connection that has one", () =>
      Effect.gen(function* () {
        const { seen, using } = harness(
          { greeting: "* PREAUTH welcome" },
          { host: "127.0.0.1", port: 1143, security: "none" },
        );
        yield* using(() => Effect.void);
        expect(seen.commands).toEqual(["CAPABILITY", "LOGOUT"]);
      }),
    );

    it.effect("says why a login failed, without what the server echoed", () =>
      Effect.gen(function* () {
        const failing = (reply: string) => connecting({ replies: { LOGIN: reply } });
        const refused = yield* failing('=NO [AUTHENTICATIONFAILED] not "se\\"cret" nor se"cret');
        expect(refused.reason).toBe("Unauthorized");
        expect(refused.code).toEqual(Option.some("AUTHENTICATIONFAILED"));
        expect(refused.message).not.toContain("cret");
        expect((yield* failing("=NO [UNAVAILABLE] later")).reason).toBe("Rejected");
        expect((yield* failing("=BAD what")).reason).toBe("Rejected");
        expect((yield* connecting({ greeting: "* BYE busy" })).reason).toBe("Rejected");
        expect((yield* connecting({ greeting: "220 smtp.example" })).reason).toBe("Protocol");
        expect((yield* connecting({ greeting: "* 3 EXISTS" })).reason).toBe("Protocol");
      }),
    );
  });
});

describe("mailboxes", () => {
  layer(Layer.empty)((it) => {
    it.effect("lists them with decoded names and roles", () =>
      Effect.gen(function* () {
        const { seen, using } = harness({
          capabilities: "IMAP4rev1 SPECIAL-USE LIST-EXTENDED",
          replies: {
            LIST: '* LIST () "/" INBOX\r\n* LIST (\\HasNoChildren \\Sent) "/" "Entw&APw-rfe &- x"\r\n* LIST (\\Noselect) NIL {3}\r\na"b\r\n',
          },
        });
        const boxes = yield* using((session) => session.mailboxes);
        expect(seen.commands[3]).toBe('LIST "" "*" RETURN (SPECIAL-USE)');
        expect(boxes).toEqual([
          {
            name: "INBOX",
            delimiter: Option.some("/"),
            role: Option.some("inbox"),
            selectable: true,
            attributes: [],
          },
          {
            name: "Entwürfe & x",
            delimiter: Option.some("/"),
            role: Option.some("sent"),
            selectable: true,
            attributes: ["\\hasnochildren", "\\sent"],
          },
          {
            name: 'a"b',
            delimiter: Option.none(),
            role: Option.none(),
            selectable: false,
            attributes: ["\\noselect"],
          },
        ]);
      }),
    );

    it.effect("reads a mailbox's counts, and creates one", () =>
      Effect.gen(function* () {
        const { seen, using } = harness({
          replies: {
            'STATUS "A': "* STATUS A (MESSAGES 4 UNSEEN 1 UIDNEXT 9 UIDVALIDITY 7)\r\n",
            'STATUS "B': "* STATUS B (MESSAGES 4)\r\n",
            CREATE: "=NO [ALREADYEXISTS] there",
          },
        });
        yield* using((session) =>
          Effect.gen(function* () {
            expect(yield* session.status("A😊\r\nx")).toEqual({
              messages: 4,
              unseen: 1,
              uidNext: 9,
              uidValidity: 7,
            });
            expect(seen.commands.at(-1)).toBe(
              'STATUS "A&2D3eCgANAAo-x" (MESSAGES UNSEEN UIDNEXT UIDVALIDITY)',
            );
            expect(yield* reasonOf(session.status("B"))).toBe("Rejected");
            const error = yield* Effect.flip(session.createMailbox("C"));
            expect(error.code).toEqual(Option.some("ALREADYEXISTS"));
          }),
        );
      }),
    );

    it.effect("selects one, read-only or not", () =>
      Effect.gen(function* () {
        const { seen, using } = harness({
          replies: {
            SELECT:
              "* 3 EXISTS\r\n* FLAGS (\\Seen $X)\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT 9] ok\r\n* OK [PERMANENTFLAGS (\\Seen \\*)] ok\r\n=OK [READ-ONLY] done",
            'EXAMINE "A': "* 0 EXISTS\r\n* FLAGS (\\Seen)\r\n* OK [UIDVALIDITY 7] ok\r\n",
          },
        });
        yield* using((session) =>
          Effect.gen(function* () {
            expect(yield* session.select("INBOX")).toEqual({
              exists: 3,
              uidValidity: 7,
              uidNext: Option.some(9),
              flags: ["\\Seen", "$X"],
              permanentFlags: ["\\Seen", "\\*"],
              readOnly: true,
            });
            expect(yield* session.select("A", { readOnly: true })).toMatchObject({
              uidNext: Option.none(),
              permanentFlags: ["\\Seen"],
              readOnly: true,
            });
            expect(seen.commands.at(-1)).toBe('EXAMINE "A"');
            expect(yield* reasonOf(session.select("B", { readOnly: true }))).toBe("Rejected");
          }),
        );
      }),
    );
  });
});

const day = DateTime.makeUnsafe("2026-02-03T23:30:00Z");

describe("messages", () => {
  layer(Layer.empty)((it) => {
    it.effect("writes search criteria", () =>
      Effect.gen(function* () {
        const { commandsOf } = harness();
        const criteria: ReadonlyArray<Imap.Criteria> = [
          {},
          { seen: false, flagged: true, keyword: "$X", larger: 10, uid: { from: 5 } },
          { from: 'a "b" \\', since: day, sentBefore: day, header: { name: "List-Id", value: "" } },
          { subject: "é", uid: { from: 1, to: 4 } },
          {
            operator: "OR",
            conditions: [
              { seen: true },
              { operator: "NOT", conditions: [{ draft: true }, { to: "x", cc: "y" }] },
              { answered: true },
            ],
          },
          { operator: "OR", conditions: [] },
          { operator: "AND", conditions: [{ deleted: true }, {}] },
        ];
        const commands = yield* commandsOf((session) =>
          Effect.forEach(criteria, session.search, { concurrency: 1 }),
        );
        expect(Array.map(commands, (command) => command.replace("UID SEARCH ", ""))).toEqual([
          "ALL",
          "UNSEEN FLAGGED KEYWORD $X LARGER 10 UID 5:4294967295",
          'FROM "a \\"b\\" \\\\" HEADER "List-Id" "" SINCE 03-Feb-2026 SENTBEFORE 03-Feb-2026',
          "CHARSET UTF-8 SUBJECT {2}é UID 1:4",
          'OR (OR (SEEN) (NOT (DRAFT) NOT (TO "x" CC "y"))) (ANSWERED)',
          "NOT ALL",
          "DELETED ALL",
        ]);
      }),
    );

    it.effect("answers a search's UIDs in order, once each", () =>
      Effect.gen(function* () {
        const { using } = harness({
          replies: { "UID SEARCH": "* SEARCH 9 2\r\n* SEARCH 2 11\r\n" },
        });
        expect(yield* using((session) => session.search({}))).toEqual([2, 9, 11]);
      }),
    );

    it.effect("reads metadata, whatever order and pieces it comes in", () =>
      Effect.gen(function* () {
        const { seen, using } = harness({
          replies: {
            "UID FETCH": [
              '* 2 FETCH (UID 8 RFC822.SIZE 5 ENVELOPE (NIL NIL NIL NIL NIL NIL NIL NIL NIL NIL) BODYSTRUCTURE ("text"))',
              '* 1 FETCH (UID 7 FLAGS (\\Seen) INTERNALDATE " 5-Dec-2026 04:38:25 +1100" RFC822.SIZE 590)',
              '* 1 FETCH (UID 7 ENVELOPE ("Sat" "=?utf-8?B?w6k=?= =?ISO-8859-1*fr?Q?_=E9?= x" (("=?utf-8?q?Gr=C3?= =?utf-8?q?=A2ce?=" NIL "grace" "example.com")) NIL NIL ((NIL NIL "team" NIL)(NIL NIL "a" "b.c")(NIL NIL NIL NIL)) NIL NIL {5}',
              '<i@j> "<m@n>") BODYSTRUCTURE ((("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 10 1 NIL ("inline" NIL) NIL)("text" "html" NIL "<cid>" NIL "quoted-printable" 9 1) "ALTERNATIVE")("message" "rfc822" ("name" "=?utf-8?q?=C3=A9?=.eml") NIL NIL "7bit" 30 (NIL NIL NIL NIL NIL NIL NIL NIL NIL NIL) ("text" "plain" NIL NIL NIL "7bit" 1 1) 3 NIL ("attachment" NIL))("application" "pdf" NIL NIL NIL "base64" 4 NIL ("attachment" ("filename*1" "b.pdf" "filename*0*" "iso-8859-1\'\'%E9"))) "mixed"))',
              "* 9 FETCH (UID 99 FLAGS ())",
              "",
            ].join("\r\n"),
          },
        });
        const messages = yield* using((session) => session.fetch([8, 7, 99, 7]));
        expect(seen.commands[3]).toMatch(/^UID FETCH 7:8,99 \(/u);
        expect(Array.map(messages, (message) => message.uid)).toEqual([7, 8]);
        const [first, second] = messages;
        expect(first).toMatchObject({
          flags: ["\\Seen"],
          internalDate: Option.some(DateTime.makeUnsafe("2026-12-04T17:38:25Z")),
          size: 590,
          envelope: {
            date: Option.some("Sat"),
            subject: Option.some("é é x"),
            from: [{ name: Option.some("Grâce"), email: "grace@example.com" }],
            to: [{ name: Option.none(), email: "a@b.c" }],
            inReplyTo: Option.some("<i@j>"),
            messageId: Option.some("<m@n>"),
          },
        });
        expect(Option.getOrUndefined(first?.structure ?? Option.none())).toMatchObject({
          type: "multipart/mixed",
          parts: [
            {
              type: "multipart/alternative",
              parts: [
                {
                  section: "1.1",
                  type: "text/plain",
                  parameters: { charset: "utf-8" },
                  encoding: "7bit",
                  disposition: Option.some("inline"),
                  filename: Option.none(),
                },
                { section: "1.2", contentId: Option.some("<cid>"), size: 9 },
              ],
            },
            {
              section: "2",
              type: "message/rfc822",
              disposition: Option.some("attachment"),
              filename: Option.some("é.eml"),
            },
            { section: "3", filename: Option.some("éb.pdf") },
          ],
        });
        expect(second?.internalDate).toEqual(Option.none());
        expect(second?.structure).toEqual(Option.none());
      }),
    );

    it.effect("fetches a body's exact bytes, unseen", () =>
      Effect.gen(function* () {
        const { seen, using } = harness({
          replies: {
            "UID FETCH 1 (UID BODY.PEEK[])":
              "* 1 FETCH (UID 1 BODY[] {16}\r\né) {3}\r\nA5 OK\r\n)\r\n",
            "UID FETCH 1 (UID BODY.PEEK[1.header])": '* 1 FETCH (BODY[1.HEADER] "h\\"" UID 1)\r\n',
            "UID FETCH 2": "* 2 FETCH (UID 2 BODY[] NIL)\r\n",
          },
        });
        yield* using((session) =>
          Effect.gen(function* () {
            const body = (uid: number, section?: string) =>
              Effect.map(session.body(uid, section), Option.map(text));
            expect(yield* body(1)).toEqual(Option.some("é) {3}\r\nA5 OK\r\n"));
            expect(yield* body(1, "1.header")).toEqual(Option.some('h"'));
            expect(yield* body(2)).toEqual(Option.none());
            expect(yield* body(3)).toEqual(Option.none());
            const sent = seen.commands.length;
            expect(yield* reasonOf(session.body(1, "1] BODY[2"))).toBe("Refused");
            expect(yield* reasonOf(session.body(0))).toBe("Refused");
            expect(seen.commands).toHaveLength(sent);
          }),
        );
      }),
    );

    it.effect("changes flags, copies, moves, expunges and appends", () =>
      Effect.gen(function* () {
        const { commandsOf } = harness();
        const commands = yield* commandsOf((session) =>
          Effect.gen(function* () {
            yield* session.store([3, 1, 2], "add", ["\\Seen", "$X"]);
            yield* session.store([1], "remove", ["\\Seen"]);
            yield* session.store([1], "set", []);
            yield* session.store([], "add", ["\\Seen"]);
            yield* session.copy([1], "A");
            yield* session.move([1], "A");
            yield* session.expunge([1]);
            yield* session.append("A", new TextEncoder().encode("Subject: é\r\n\r\n"));
            yield* session.append("A", new TextEncoder().encode("x"), {
              flags: ["\\Seen"],
              internalDate: day,
            });
            expect(yield* reasonOf(session.store([1], "add", ["\\Seen) X"]))).toBe("Refused");
            expect(yield* reasonOf(session.search({ keyword: "a b" }))).toBe("Refused");
            expect(
              yield* reasonOf(
                session.search({ operator: "NOT", conditions: [{ uid: { from: 0 } }] }),
              ),
            ).toBe("Refused");
            expect(yield* reasonOf(session.search({ larger: 1.5 }))).toBe("Refused");
          }),
        );
        expect(commands).toEqual([
          "UID STORE 1:3 +FLAGS.SILENT (\\Seen $X)",
          "UID STORE 1 -FLAGS.SILENT (\\Seen)",
          "UID STORE 1 FLAGS.SILENT ()",
          'UID COPY 1 "A"',
          'UID MOVE 1 "A"',
          "UID STORE 1 +FLAGS.SILENT (\\Deleted)",
          "UID EXPUNGE 1",
          'APPEND "A" () {15}Subject: é\r\n\r\n',
          'APPEND "A" (\\Seen) "03-Feb-2026 23:30:00 +0000" {1}x',
        ]);
      }),
    );

    it.effect("answers where an appended message is", () =>
      Effect.gen(function* () {
        const { using } = harness({ replies: { APPEND: "=OK [APPENDUID 7 12] done" } });
        expect(yield* using((session) => session.append("A", Uint8Array.of(1)))).toEqual(
          Option.some({ uidValidity: 7, uid: 12 }),
        );
      }),
    );

    it.effect("never expunges more than it was asked to", () =>
      Effect.gen(function* () {
        const copied = harness({ capabilities: "IMAP4rev1 UIDPLUS" });
        expect(yield* copied.commandsOf((session) => session.move([1], "A"))).toEqual([
          'UID COPY 1 "A"',
          "UID STORE 1 +FLAGS.SILENT (\\Deleted)",
          "UID EXPUNGE 1",
        ]);
        const bare = harness({ capabilities: "IMAP4rev1" });
        const sent = yield* bare.commandsOf((session) =>
          Effect.gen(function* () {
            expect(yield* reasonOf(session.move([1], "A"))).toBe("Refused");
            expect(yield* reasonOf(session.expunge([1]))).toBe("Refused");
          }),
        );
        expect(sent).toEqual([]);
      }),
    );

    it.effect("splits a long UID set over several commands", () =>
      Effect.gen(function* () {
        const { commandsOf } = harness();
        const odd = Array.makeBy(700, (index) => 4_000_000_001 + 2 * index);
        const commands = yield* commandsOf((session) => session.copy(odd, "A"));
        expect(commands).toHaveLength(3);
        expect(Array.every(commands, (command) => command.length < 8000)).toBe(true);
      }),
    );
  });
});

const selected = "* 3 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n";
const none = { arrived: 0, expunged: 0, flagged: 0 };

describe("changes", () => {
  layer(Layer.empty)((it) => {
    it.effect("keeps what the server reports during another command", () =>
      Effect.gen(function* () {
        const { seen, using } = harness({
          replies: {
            SELECT: selected,
            "UID FETCH":
              "* 1 EXPUNGE\r\n* 4 EXISTS\r\n* 1 FETCH (UID 1 RFC822.SIZE 1)\r\n* 2 FETCH (FLAGS (\\Seen))\r\n",
          },
        });
        yield* using((session) =>
          Effect.gen(function* () {
            yield* session.select("INBOX");
            yield* session.fetch([1]);
            expect(yield* session.idle).toEqual({ exists: 4, arrived: 2, expunged: 1, flagged: 1 });
            expect(seen.commands).not.toContain("IDLE");
            expect(yield* session.poll).toEqual({ exists: 4, ...none });
          }),
        );
      }),
    );

    it.effect("waits idle until something changes, renewing the wait", () =>
      Effect.gen(function* () {
        const { seen, using } = harness({
          replies: { SELECT: selected },
          whileIdle: "* OK Still here\r\n",
        });
        yield* using((session) =>
          Effect.gen(function* () {
            yield* session.select("INBOX");
            const waiting = yield* Effect.forkChild(session.idle);
            yield* TestClock.adjust("10 minutes");
            expect(seen.commands.slice(-3)).toEqual(["IDLE", "DONE", "IDLE"]);
            seen.say("* 4 EXISTS\r\n");
            expect(yield* Fiber.join(waiting)).toEqual({ exists: 4, ...none, arrived: 1 });
            expect(seen.commands.at(-1)).toBe("DONE");
          }),
        );
      }),
    );

    it.effect("leaves the session usable when idling is interrupted", () =>
      Effect.gen(function* () {
        const { seen, using } = harness({ replies: { SELECT: selected } });
        yield* using((session) =>
          Effect.gen(function* () {
            yield* session.select("INBOX");
            const waiting = yield* Effect.forkChild(session.idle);
            yield* TestClock.adjust("1 second");
            seen.say("* 4 EX");
            yield* TestClock.adjust("1 second");
            seen.say("ISTS\r\n* 5 EXISTS\r\n");
            yield* Fiber.interrupt(waiting);
            expect((yield* session.poll).exists).toBe(5);
          }),
        );
      }),
    );

    it.effect("fails when the server can't idle, or ends it", () =>
      Effect.gen(function* () {
        const cannot = harness({ capabilities: "IMAP4rev1" });
        expect(yield* cannot.using((session) => reasonOf(session.idle))).toBe("Refused");
        const ends = harness({ whileIdle: "* BYE\r\n" });
        yield* ends.using((session) =>
          Effect.gen(function* () {
            expect(yield* reasonOf(session.idle)).toBe("Unreachable");
            expect(yield* reasonOf(session.poll)).toBe("Unreachable");
          }),
        );
      }),
    );
  });
});

/** How a `NOOP` answered with `reply` fails, and the command after it. */
const after = (reply: string, options: Partial<Imap.Options> = {}) =>
  harness({ replies: { NOOP: reply } }, options).using((session) =>
    Effect.gen(function* () {
      const failing = yield* Effect.forkChild(reasonOf(session.poll));
      yield* TestClock.adjust("2 minutes");

      return [yield* Fiber.join(failing), yield* Effect.result(session.search({}))] as const;
    }),
  );

describe("a session that breaks", () => {
  layer(Layer.empty)((it) => {
    it.effect("ends on an answer that isn't IMAP, and says so once more after", () =>
      Effect.gen(function* () {
        const reasons = yield* Effect.forEach(
          [
            "garbage\r\n",
            "* (\r\n",
            "* LIST )\r\n",
            '* LIST "open\r\n',
            "* 1 FETCH (BODY[TEXT 1)\r\n",
            `* LIST ${"(".repeat(200)}\r\n`,
            "A999 OK other\r\n",
            "+ more\r\n",
          ],
          (reply) => after(reply),
          { concurrency: 1 },
        );
        expect(Array.map(reasons, ([reason]) => reason)).toEqual(
          Array.makeBy(reasons.length, () => "Protocol"),
        );
        expect(Array.every(reasons, ([, next]) => Result.isFailure(next))).toBe(true);
      }),
    );

    it.effect("ends on a response over the limit, before reading it", () =>
      Effect.gen(function* () {
        const huge = "* 1 FETCH (UID 1 BODY[] {99999999999}\r\n";
        expect((yield* after(huge, { maxResponseSize: 1000 }))[0]).toBe("Protocol");
      }),
    );

    it.effect("ends when the server hangs up or stops answering", () =>
      Effect.gen(function* () {
        expect((yield* after("* BYE autologout\r\n"))[0]).toBe("Unreachable");
        expect((yield* after("* 1 FETCH (UID 1 BODY[] {999}\r\n"))[0]).toBe("Unreachable");
      }),
    );

    it.effect("goes on after a refused command", () =>
      Effect.gen(function* () {
        const [reason, next] = yield* after("=NO [LIMIT] slow down");
        expect(reason).toBe("Rejected");
        expect(Result.isSuccess(next)).toBe(true);
      }),
    );

    it.effect("goes on when the server refuses a literal it was offered", () =>
      Effect.gen(function* () {
        const seen: Array<string> = [];
        const socket = scriptedSocket((say) => {
          say("* PREAUTH hi\r\n");
          return {
            upgraded: () => {},
            hear: (chunk) => {
              seen.push(chunk);
              const tag = chunk.split(" ")[0] ?? "";
              say(chunk.includes("APPEND") ? `${tag} NO [OVERQUOTA] full\r\n` : `${tag} OK\r\n`);
            },
          };
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* Imap.connect({ host: "imap.example", auth: login });
            const error = yield* Effect.flip(session.append("A", Uint8Array.of(1, 2)));
            expect(error.code).toEqual(Option.some("OVERQUOTA"));
            yield* session.poll;
          }),
        ).pipe(Effect.provideService(TcpConnector.TcpConnector, { connect: () => socket }));
        expect(seen).not.toContain("\u0001\u0002");
      }),
    );
  });
});
