// SMTP against a scripted server behind a fake socket: the session, STARTTLS, each AUTH mechanism, refusals, dot-stuffing and the EmailService.

import { describe, expect, it as test, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";
import * as Fiber from "effect/Fiber";
import { EmailService } from "../src/EmailService.ts";
import * as Smtp from "../src/Smtp.ts";
import * as TcpConnector from "../src/TcpConnector.ts";
import { email } from "./support/messages.ts";

interface Script {
  readonly greeting: string;
  readonly extensions: ReadonlyArray<string>;
  readonly rejectRecipients: ReadonlyArray<string>;
  readonly credentials: string;
  readonly replies: Readonly<Record<string, string>>;
  readonly afterStartTls: string;
}

interface Seen {
  connects: Array<TcpConnector.ConnectOptions>;
  lines: Array<string>;
  data: string;
  upgraded: Array<string>;
}

const defaults: Script = {
  greeting: "220 mail.example ESMTP",
  extensions: ["STARTTLS", "AUTH PLAIN LOGIN XOAUTH2", "SMTPUTF8"],
  rejectRecipients: [],
  credentials: "ada:secret",
  replies: {},
  afterStartTls: "",
};

const decode = (text: string) =>
  Option.getOrElse(
    Option.map(Option.getSuccess(Base64.decode(text)), (bytes) => new TextDecoder().decode(bytes)),
    () => "<not base64>",
  );

/** The server's reply to one client line, given what it has seen so far. */
const respond = (script: Script, seen: Seen, line: string): string => {
  const verb = (line.split(" ")[0] ?? "").toUpperCase();
  const scripted = script.replies[verb];
  if (scripted !== undefined) return scripted;
  const [user, password] = script.credentials.split(":");
  const previous = seen.lines.at(-2) ?? "";
  if (previous === "AUTH LOGIN") return "334 UGFzc3dvcmQ6";
  if (seen.lines.at(-3) === "AUTH LOGIN") {
    return decode(previous) === user && decode(line) === password ? "235 ok" : "535 no";
  }
  if (line === "" && previous.startsWith("AUTH XOAUTH2")) return "535 no";
  const ehlo = () =>
    Arr.join(
      Arr.map(["mail.example", ...script.extensions], (ext, i) =>
        i === script.extensions.length ? `250 ${ext}` : `250-${ext}`,
      ),
      "\r\n",
    );
  const rcpt = () =>
    Arr.some(script.rejectRecipients, (r) => line.includes(r))
      ? "550 5.1.1 no such user"
      : "250 ok";
  const handlers = HashMap.make(
    ["EHLO", ehlo],
    ["STARTTLS", () => `220 go ahead${script.afterStartTls}`],
    ["AUTH", () => auth(line, user ?? "", password ?? "")],
    ["MAIL", () => "250 ok"],
    ["RCPT", rcpt],
    ["DATA", () => "354 go"],
    ["QUIT", () => "221 bye"],
  );
  return Option.match(HashMap.get(handlers, verb), {
    onNone: () => "500 unknown",
    onSome: (handler) => handler(),
  });
};

const auth = (line: string, user: string, password: string): string => {
  const [, mechanism, payload = ""] = line.split(" ");
  if (mechanism === "PLAIN") {
    return decode(payload) === `\u0000${user}\u0000${password}` ? "235 ok" : "535 5.7.8 no";
  }
  if (mechanism === "LOGIN") return "334 VXNlcm5hbWU6";
  return decode(payload) === `user=${user}\u0001auth=Bearer ${password}\u0001\u0001`
    ? "235 ok"
    : "334 eyJzdGF0dXMiOiI0MDEifQ==";
};

/** A socket whose far end is `script`, recording what it sees in `seen`. */
const fakeSocket = Effect.fnUntraced(function* (
  script: Script,
  seen: Seen,
  options: TcpConnector.ConnectOptions,
) {
  seen.connects.push(options);
  const inbox = yield* Queue.unbounded<Uint8Array>();
  const say = (text: string) => Queue.offerUnsafe(inbox, new TextEncoder().encode(`${text}\r\n`));
  const pending = { text: "", data: false };
  const hear = (chunk: string) => {
    pending.text += chunk;
    const lines = pending.text.split("\r\n");
    pending.text = lines.pop() ?? "";
    Arr.forEach(lines, (line) => {
      if (pending.data) {
        if (line === ".") {
          pending.data = false;
          say("250 2.0.0 queued as Q1");
        } else {
          seen.data += `${line}\r\n`;
        }
        return;
      }
      seen.lines.push(line);
      const reply = respond(script, seen, line);
      if (reply.startsWith("354")) pending.data = true;
      say(reply);
    });
  };
  say(script.greeting);
  return Socket.make({
    reader: Effect.succeed({
      pull: Effect.map(Queue.take(inbox), (chunk) => Arr.of(chunk)),
      upgrade: (upgrade) =>
        Effect.sync(() => {
          seen.upgraded.push(upgrade?.servername ?? "");
        }),
    }),
    writer: Effect.succeed({
      write: (chunk) =>
        Effect.sync(() => {
          if (P.isString(chunk)) hear(chunk);
          else if (chunk instanceof Uint8Array) hear(new TextDecoder().decode(chunk));
        }),
      writeAll: (chunks) =>
        Effect.sync(() =>
          Arr.forEach(chunks, (chunk) =>
            hear(P.isString(chunk) ? chunk : new TextDecoder().decode(chunk)),
          ),
        ),
    }),
  });
});

const harness = (overrides: Partial<Script> = {}) => {
  const script = { ...defaults, ...overrides };
  const seen: Seen = { connects: [], lines: [], data: "", upgraded: [] };
  const connect = (options: TcpConnector.ConnectOptions) => fakeSocket(script, seen, options);
  const connector = TcpConnector.layerTest(connect);
  const provide = <A, E>(effect: Effect.Effect<A, E, TcpConnector.TcpConnector>) =>
    Effect.provideService(effect, TcpConnector.TcpConnector, { connect });
  return { seen, connector, provide };
};

const password: Smtp.Auth = {
  mechanism: "plain",
  username: "ada",
  password: Redacted.make("secret"),
};

const envelope: Smtp.Envelope = { from: "ada@example.com", to: ["grace@example.com"] };
const data = new TextEncoder().encode("Subject: Hi\r\n\r\n.leading dot\r\nbody");

/** Runs `effect` while the test clock passes the reply timeout. */
const withClockRunning = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect);
    yield* TestClock.adjust("1 minute");
    return yield* Fiber.join(fiber);
  });

const failureOf = <A>(effect: Effect.Effect<A, Smtp.SmtpError>) =>
  Effect.match(effect, {
    onFailure: (error) => `${error.reason} ${Option.getOrElse(error.code, () => 0)}`,
    onSuccess: () => "succeeded",
  });

/** Sends to one good and one bad recipient, and says how it failed. */
const run = (overrides: Partial<Script>, options: Smtp.Options = { host: "smtp.example" }) =>
  failureOf(
    Smtp.send(options, { ...envelope, to: ["grace@example.com", "gone@example.com"] }, data).pipe(
      harness(overrides).provide,
    ),
  );

describe("Smtp.send", () => {
  layer(Layer.empty)((it) => {
    it.effect("upgrades with STARTTLS, authenticates and submits the dot-stuffed message", () =>
      Effect.gen(function* () {
        const { seen, provide } = harness();
        const reply = yield* Smtp.send(
          { host: "smtp.example", auth: password, clientName: "app.example" },
          envelope,
          data,
        ).pipe(provide);
        expect(reply.code).toBe(250);
        expect(seen.connects).toEqual([{ host: "smtp.example", port: 587, tls: false }]);
        expect(seen.upgraded).toEqual(["smtp.example"]);
        expect(Arr.map(seen.lines, (line) => line.split(" ")[0])).toEqual([
          "EHLO",
          "STARTTLS",
          "EHLO",
          "AUTH",
          "MAIL",
          "RCPT",
          "DATA",
          "QUIT",
        ]);
        expect(seen.lines[0]).toBe("EHLO app.example");
        expect(seen.data).toBe("Subject: Hi\r\n\r\n..leading dot\r\nbody\r\n");
      }),
    );

    it.effect("uses implicit TLS on port 465 and every AUTH mechanism", () =>
      Effect.gen(function* () {
        const { seen, provide } = harness();
        yield* Smtp.send({ host: "smtp.example", port: 465, auth: password }, envelope, data).pipe(
          provide,
        );
        expect(seen.connects[0]).toEqual({ host: "smtp.example", port: 465, tls: true });
        expect(seen.upgraded).toEqual([]);

        const login = harness();
        yield* Smtp.send(
          { host: "smtp.example", auth: { ...password, mechanism: "login" } },
          envelope,
          data,
        ).pipe(login.provide);
        expect(login.seen.lines).toContain("AUTH LOGIN");

        const oauth = harness();
        const xoauth2: Smtp.Auth = {
          mechanism: "xoauth2",
          username: "ada",
          token: Effect.succeed(Redacted.make("secret")),
        };
        yield* Smtp.send({ host: "smtp.example", auth: xoauth2 }, envelope, data).pipe(
          oauth.provide,
        );
        const bad = harness({ credentials: "ada:other" });
        expect(
          yield* failureOf(
            Smtp.send({ host: "smtp.example", auth: xoauth2 }, envelope, data).pipe(bad.provide),
          ),
        ).toBe("Unauthorized 535");
        expect(bad.seen.lines.at(-1)).toBe("");
      }),
    );

    it.effect("refuses what it can't do safely, before sending anything", () =>
      Effect.gen(function* () {
        const noTls = harness({ extensions: ["AUTH PLAIN"] });
        expect(
          yield* failureOf(Smtp.send({ host: "smtp.example" }, envelope, data).pipe(noTls.provide)),
        ).toBe("Refused 0");
        expect(noTls.seen.lines).not.toContain("AUTH");

        const plain = harness();
        expect(
          yield* failureOf(
            Smtp.send({ host: "smtp.example", security: "none" }, envelope, data).pipe(
              plain.provide,
            ),
          ),
        ).toBe("Refused 0");
        expect(plain.seen.connects).toEqual([]);
        yield* Smtp.send({ host: "127.0.0.1", port: 2525, security: "none" }, envelope, data).pipe(
          plain.provide,
        );

        const injected = harness();
        expect(
          yield* failureOf(
            Smtp.send(
              { host: "smtp.example" },
              { from: "ada@example.com>\r\nRCPT TO:<x@y", to: ["grace@example.com"] },
              data,
            ).pipe(injected.provide),
          ),
        ).toBe("Refused 0");

        const noMechanism = harness({ extensions: ["STARTTLS", "AUTH LOGIN"] });
        expect(
          yield* failureOf(
            Smtp.send({ host: "smtp.example", auth: password }, envelope, data).pipe(
              noMechanism.provide,
            ),
          ),
        ).toBe("Refused 0");

        const ascii = harness({ extensions: ["STARTTLS"] });
        expect(
          yield* failureOf(
            Smtp.send(
              { host: "smtp.example" },
              { from: "ada@example.com", to: ["grâce@example.com"] },
              data,
            ).pipe(ascii.provide),
          ),
        ).toBe("Refused 0");
        const utf8 = harness();
        yield* Smtp.send(
          { host: "smtp.example" },
          { from: "ada@example.com", to: ["grâce@example.com"] },
          data,
        ).pipe(utf8.provide);
        expect(utf8.seen.lines).toContain("MAIL FROM:<ada@example.com> SMTPUTF8");
      }),
    );

    it.effect("fails on refusals, bad credentials and answers that aren't SMTP", () =>
      Effect.gen(function* () {
        expect(yield* run({ rejectRecipients: ["gone@"] })).toBe("Rejected 550");
        expect(yield* run({ greeting: "554 go away" })).toBe("Rejected 554");
        expect(yield* run({ replies: { MAIL: "451 4.7.1 slow down" } })).toBe("Rejected 451");
        expect(
          yield* run({ credentials: "ada:other" }, { host: "smtp.example", auth: password }),
        ).toBe("Unauthorized 535");
        expect(
          yield* run(
            { credentials: "ada:other" },
            { host: "smtp.example", auth: { ...password, mechanism: "login" } },
          ),
        ).toBe("Unauthorized 535");
        expect(yield* run({ greeting: "hello there" })).toBe("Protocol 0");
        expect(yield* run({ replies: { MAIL: "250-ok\r\n251 changed" } })).toBe("Protocol 0");
        expect(yield* run({ afterStartTls: "\r\n250 injected" })).toBe("Protocol 0");
      }),
    );

    it.effect("gives up on a server that stops answering", () =>
      Effect.gen(function* () {
        const { provide } = harness({ greeting: "220-still going" });
        expect(
          yield* failureOf(
            withClockRunning(
              Smtp.send({ host: "smtp.example", timeout: "10 millis" }, envelope, data).pipe(
                provide,
              ),
            ),
          ),
        ).toBe("Unreachable 0");
      }),
    );
  });
});

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const encode = (value: string) => new TextEncoder().encode(value);

describe("Smtp.dotStuff", () => {
  test("doubles a leading dot on every line and ends the section", () => {
    expect(text(Smtp.dotStuff(encode(".a\r\nb\r\n.\r\n")))).toBe("..a\r\nb\r\n..\r\n.\r\n");
    expect(text(Smtp.dotStuff(encode("no end")))).toBe("no end\r\n.\r\n");
    expect(Arr.fromIterable(Smtp.dotStuff(Uint8Array.of(0xc3, 0xa9)))).toEqual([
      0xc3, 0xa9, 13, 10, 46, 13, 10,
    ]);
  });
});

const message = email({
  from: { email: "ada@example.com", name: "Ada" },
  to: [{ email: "grace@example.com" }],
  cc: [{ email: "carol@example.com" }],
  bcc: [{ email: "hidden@example.com" }],
  subject: "Hello",
  text: "Hi Grace",
});

const using = <A, E>(
  connector: Layer.Layer<TcpConnector.TcpConnector>,
  options: Smtp.EmailServiceOptions,
  f: (mailer: EmailService["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.flatMap(
      Layer.build(Smtp.layerEmailService(options).pipe(Layer.provide(connector))),
      (context) => Effect.provide(EmailService.use(f), context),
    ),
  );

describe("Smtp.layerEmailService", () => {
  layer(Layer.empty)((it) => {
    it.effect("submits the MIME to every recipient, with Bcc only in the envelope", () =>
      Effect.gen(function* () {
        const { seen, connector } = harness();
        const result = yield* using(connector, { host: "smtp.example", auth: password }, (mailer) =>
          mailer.send(message),
        );
        expect(Option.getOrUndefined(result.id)).toMatch(/@example\.com>$/u);
        expect(Arr.filter(seen.lines, (line) => line.startsWith("RCPT"))).toEqual([
          "RCPT TO:<grace@example.com>",
          "RCPT TO:<carol@example.com>",
          "RCPT TO:<hidden@example.com>",
        ]);
        expect(seen.data).toContain("Subject: Hello");
        expect(seen.data).not.toContain("hidden@example.com");

        const batch = harness();
        yield* using(
          batch.connector,
          { host: "smtp.example", messageIdDomain: "mail.example" },
          (mailer) => mailer.sendBatch([message, message]),
        );
        expect(batch.seen.connects).toHaveLength(2);
      }),
    );

    it.effect("says why a send failed", () =>
      Effect.gen(function* () {
        const reason = (
          overrides: Partial<Script>,
          options: Smtp.Options = { host: "smtp.example" },
        ) =>
          Effect.map(
            Effect.flip(
              withClockRunning(
                using(harness(overrides).connector, options, (mailer) => mailer.send(message)),
              ),
            ),
            (error) => error.reason,
          );
        expect(yield* reason({ replies: { MAIL: "451 4.7.1 slow down" } })).toMatchObject({
          _tag: "Rejected",
          rateLimited: true,
        });
        expect(yield* reason({ rejectRecipients: ["carol@"] })).toMatchObject({
          _tag: "Rejected",
          rateLimited: false,
        });
        expect((yield* reason({ extensions: [] }))._tag).toBe("Refused");
        expect((yield* reason({ greeting: "nonsense" }))._tag).toBe("UnexpectedResponse");
        expect(
          (yield* reason({ greeting: "220-more" }, { host: "smtp.example", timeout: "10 millis" }))
            ._tag,
        ).toBe("TransportFailure");
        const invalid = yield* Effect.flip(
          using(harness().connector, { host: "smtp.example" }, (mailer) =>
            mailer.send(
              email({
                from: message.from,
                to: message.to,
                subject: "Hello",
                template: { id: "welcome" },
              }),
            ),
          ),
        );
        expect(invalid.reason._tag).toBe("EncodeFailure");
      }),
    );
  });
});
