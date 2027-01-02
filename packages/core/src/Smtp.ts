/**
 * An SMTP submission client (RFC 5321, with STARTTLS and SMTP AUTH) over the
 * {@link TcpConnector.TcpConnector} port, and an `EmailService` that submits
 * the core's MIME through it.
 *
 * @since 0.14.0
 */
import * as Array from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as Predicate from "effect/Predicate";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as String from "effect/String";
import type * as Socket from "effect/socket/Socket";
import type { EmailMessage, EmailSendResult } from "./Email.ts";
import { EmailService } from "./EmailService.ts";
import {
  EmailSendError,
  EncodeFailure,
  Refused,
  Rejected,
  type SendFailureReason,
  TransportFailure,
  truncateUpstreamBody,
  UnexpectedResponse,
} from "./Errors.ts";
import * as Mime from "./Mime.ts";
import * as TcpConnector from "./TcpConnector.ts";
import { recordSend, type SendOutcome } from "./Transport.ts";

/**
 * Why an SMTP session failed:
 *
 * - `Unreachable`: the connection failed, dropped or timed out.
 * - `Protocol`: the server answered with something that isn't SMTP, or sent
 *   data where none belonged (after `STARTTLS`).
 * - `Unauthorized`: the server refused the credentials.
 * - `Rejected`: the server refused a command; `code` is its reply code, 4xx
 *   for a refusal worth retrying later.
 * - `Refused`: the client refused before sending: the server lacks a feature
 *   the options need (`STARTTLS`, the AUTH mechanism, `SMTPUTF8`), an address
 *   is malformed, or a plain connection would leave the loopback host.
 *
 * @since 0.14.0
 */
export type SmtpFailure = "Unreachable" | "Protocol" | "Unauthorized" | "Rejected" | "Refused";

/**
 * An SMTP session failed. `message` names the step and quotes the server's
 * reply (truncated), never a credential; `code` is the reply code when the
 * server answered.
 *
 * @since 0.14.0
 */
export class SmtpError extends Schema.TaggedError<SmtpError, { readonly brand: unique symbol }>()(
  "SmtpError",
  {
    reason: Schema.Literals(["Unreachable", "Protocol", "Unauthorized", "Rejected", "Refused"]),
    message: Schema.String,
    code: Schema.OptionFromOptionalKey(Schema.Int),
  },
) {}

const failure = (reason: SmtpFailure, message: string, code?: number): SmtpError =>
  new SmtpError({ reason, message, code: Option.fromUndefinedOr(code) });

/**
 * How the connection is secured: `tls` from the first byte (port 465),
 * `starttls` upgraded after the greeting (port 587; the server must offer
 * it), or `none`, which only a loopback host may use.
 *
 * @since 0.14.0
 */
export type Security = "tls" | "starttls" | "none";

/**
 * SMTP AUTH: `plain` or `login` with a password, or `xoauth2` with a bearer
 * token produced per session, so a refreshed token is used as soon as it
 * exists. The server must advertise the mechanism.
 *
 * @since 0.14.0
 */
export type Auth =
  | {
      readonly mechanism: "plain" | "login";
      readonly username: string;
      readonly password: Redacted.Redacted;
    }
  | {
      readonly mechanism: "xoauth2";
      readonly username: string;
      readonly token: Effect.Effect<Redacted.Redacted>;
    };

/**
 * A submission server. `port` defaults to 465 for `tls` and 587 otherwise;
 * `security` to `tls` on port 465 and `starttls` elsewhere. `clientName` is
 * the `EHLO` argument (default `localhost`), and `timeout` bounds each wait
 * for a reply (default 60 seconds).
 *
 * @since 0.14.0
 */
export interface Options {
  readonly host: string;
  readonly port?: number;
  readonly security?: Security;
  readonly auth?: Auth;
  readonly clientName?: string;
  readonly timeout?: Duration.Input;
}

/**
 * Who the message is from and who it goes to, as the server sees them: the
 * envelope, independent of the message's headers.
 *
 * @since 0.14.0
 */
export interface Envelope {
  readonly from: string;
  readonly to: Array.NonEmptyReadonlyArray<string>;
}

/**
 * A server reply: its code and the text of each line.
 *
 * @since 0.14.0
 */
export interface Reply {
  readonly code: number;
  readonly lines: Array.NonEmptyReadonlyArray<string>;
}

const CRLF = "\r\n";
const MAX_LINE = 4096;
const encoder = new TextEncoder();

const replyText = (reply: Reply): string => truncateUpstreamBody(Array.join(reply.lines, " "));

const securityOf = (options: Options): Security =>
  options.security ?? (options.port === 465 ? "tls" : "starttls");

const portOf = (options: Options, security: Security): number =>
  options.port ?? (security === "tls" ? 465 : 587);

/** An address SMTP can carry between angle brackets: no space, control character or bracket. */
const isEnvelopeAddress = (address: string): boolean =>
  /^[^\s<>()[\]\\,;:"]+@[^\s<>()\\,;:"@]+$/u.test(address) &&
  !Array.some(Array.fromIterable(address), (char) => {
    const code = char.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });

const isAscii = (text: string): boolean =>
  Array.every(Array.fromIterable(text), (char) => char.charCodeAt(0) < 0x80);

const base64 = (text: string): string => Base64.encode(encoder.encode(text));

/**
 * The message as the `DATA` section: every line break becomes `CRLF`, each
 * line that starts with `.` gets another, and the section ends with
 * `CRLF.CRLF`. Works on bytes, so 8-bit content passes unchanged.
 *
 * @since 0.14.0
 */
export const dotStuff = (data: Uint8Array): Uint8Array => {
  const text = Array.map(Array.fromIterable(data), (byte) =>
    globalThis.String.fromCharCode(byte),
  ).join("");
  // Some servers end the message at a dot between bare line feeds, and would
  // run the rest of it as commands.
  const stuffed = text.replace(/\r\n|\r|\n/gu, CRLF).replace(/(^|\r\n)\./gu, "$1..");
  const ended = stuffed.endsWith(CRLF) || stuffed === "" ? stuffed : `${stuffed}${CRLF}`;
  return Uint8Array.from(`${ended}.${CRLF}`, (char) => char.charCodeAt(0));
};

/** The EHLO keywords, upper-cased, with their parameters. */
type Extensions = HashMap.HashMap<string, ReadonlyArray<string>>;

const extensionsOf = (reply: Reply): Extensions =>
  HashMap.fromIterable(
    Array.map(Array.drop(reply.lines, 1), (line) => {
      const [keyword, ...params] = String.split(String.trim(line), " ");
      return [String.toUpperCase(keyword), Array.map(params, String.toUpperCase)] as const;
    }),
  );

interface Session {
  readonly command: (line: string) => Effect.Effect<Reply, SmtpError>;
  readonly reply: Effect.Effect<Reply, SmtpError>;
  readonly write: (bytes: Uint8Array | string) => Effect.Effect<void, SmtpError>;
  readonly upgrade: (servername: string) => Effect.Effect<void, SmtpError>;
}

const unreachable = (step: string) => (error: Socket.SocketError) =>
  failure("Unreachable", `SMTP ${step}: the connection failed (${error.reason._tag})`);

const ReplyLine = /^(\d{3})([ -]?)(.*)$/u;

const parseLine = (line: string): Option.Option<readonly [number, boolean, string]> =>
  Option.map(Option.fromNullishOr(ReplyLine.exec(line)), (match) => [
    Number(match[1]),
    match[2] === "-",
    match[3] ?? "",
  ]);

/** A session over an open socket: line reading, replies and commands. */
const openSession = Effect.fnUntraced(function* (
  socket: Socket.Socket,
  timeout: Duration.Input,
): Effect.fn.Return<Session, SmtpError, Scope.Scope> {
  const reader = yield* Effect.mapError(socket.reader, unreachable("connect"));
  const writer = yield* socket.writer;
  const buffer = yield* Ref.make("");
  const decoder = new TextDecoder();

  const pull = Effect.flatMap(Effect.mapError(reader.pull, unreachable("read")), (chunks) =>
    Ref.update(buffer, (text) =>
      Array.reduce(
        chunks,
        text,
        (acc, chunk) =>
          `${acc}${Predicate.isString(chunk) ? chunk : decoder.decode(chunk, { stream: true })}`,
      ),
    ),
  );

  const line: Effect.Effect<string, SmtpError> = Effect.suspend(() =>
    Effect.flatMap(Ref.get(buffer), (text) => {
      const end = text.indexOf(CRLF);
      if (end >= 0) {
        return Effect.as(Ref.set(buffer, text.slice(end + 2)), text.slice(0, end));
      }
      return text.length > MAX_LINE
        ? Effect.fail(failure("Protocol", "SMTP: a reply line is too long"))
        : Effect.andThen(pull, line);
    }),
  );

  const collect = (
    lines: ReadonlyArray<string>,
    code: Option.Option<number>,
  ): Effect.Effect<Reply, SmtpError> =>
    Effect.flatMap(line, (text) =>
      Option.match(parseLine(text), {
        onNone: () => Effect.fail(failure("Protocol", "SMTP: the server's reply is not SMTP")),
        onSome: ([value, more, rest]) => {
          if (Option.isSome(code) && code.value !== value) {
            return Effect.fail(failure("Protocol", "SMTP: a multi-line reply changed its code"));
          }
          const next = [...lines, rest];
          return more
            ? collect(next, Option.some(value))
            : Effect.succeed({
                code: value,
                lines: Array.prepend(Array.drop(next, 1), next[0] ?? ""),
              });
        },
      }),
    );

  const reply = collect([], Option.none()).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () => Effect.fail(failure("Unreachable", "SMTP: the server did not answer in time")),
    }),
  );

  const write = (bytes: Uint8Array | string) =>
    Effect.mapError(writer.write(bytes), unreachable("write"));

  const command = (text: string) => Effect.andThen(write(`${text}${CRLF}`), reply);

  const upgrade = (servername: string) =>
    Effect.gen(function* () {
      const left = yield* Ref.get(buffer);
      if (left !== "") {
        return yield* failure("Protocol", "SMTP: the server sent data after its STARTTLS reply");
      }
      return yield* Effect.mapError(reader.upgrade({ servername }), unreachable("STARTTLS"));
    });

  return { command, reply, write, upgrade } satisfies Session;
});

const expect = (reply: Reply, step: string, ...codes: ReadonlyArray<number>) =>
  Array.contains(codes, reply.code)
    ? Effect.succeed(reply)
    : Effect.fail(failure("Rejected", `SMTP ${step} refused: ${replyText(reply)}`, reply.code));

const AUTH_REFUSED = [530, 534, 535, 538];

const authenticated = (reply: Reply) =>
  reply.code === 235
    ? Effect.void
    : Effect.fail(
        failure(
          Array.contains(AUTH_REFUSED, reply.code) ? "Unauthorized" : "Rejected",
          `SMTP AUTH refused: ${replyText(reply)}`,
          reply.code,
        ),
      );

const authenticate = Effect.fnUntraced(function* (
  session: Session,
  extensions: Extensions,
  auth: Auth,
) {
  const mechanism = String.toUpperCase(auth.mechanism);
  const offered = Option.getOrElse(HashMap.get(extensions, "AUTH"), Array.empty<string>);
  if (!Array.contains(offered, mechanism)) {
    return yield* failure("Refused", `SMTP: the server does not offer AUTH ${mechanism}`);
  }
  return yield* Match.value(auth).pipe(
    Match.when({ mechanism: "plain" }, ({ username, password }) =>
      Effect.flatMap(
        session.command(
          `AUTH PLAIN ${base64(`\u0000${username}\u0000${Redacted.value(password)}`)}`,
        ),
        authenticated,
      ),
    ),
    Match.when({ mechanism: "login" }, ({ username, password }) =>
      Effect.gen(function* () {
        yield* Effect.flatMap(session.command("AUTH LOGIN"), (reply) =>
          expect(reply, "AUTH LOGIN", 334),
        );
        yield* Effect.flatMap(session.command(base64(username)), (reply) =>
          reply.code === 334 ? Effect.void : authenticated(reply),
        );
        yield* Effect.flatMap(session.command(base64(Redacted.value(password))), authenticated);
      }),
    ),
    Match.when({ mechanism: "xoauth2" }, ({ username, token }) =>
      Effect.gen(function* () {
        const bearer = Redacted.value(yield* token);
        const first = yield* session.command(
          `AUTH XOAUTH2 ${base64(`user=${username}\u0001auth=Bearer ${bearer}\u0001\u0001`)}`,
        );
        // A refusal comes as a 334 challenge holding the error, which the
        // client answers with an empty line to get the final reply.
        const last = first.code === 334 ? yield* session.command("") : first;
        yield* authenticated(last);
      }),
    ),
    Match.exhaustive,
  );
});

/**
 * Submit one message: connect, `EHLO`, `STARTTLS` and `AUTH` as the options
 * ask, then `MAIL FROM`, a `RCPT TO` per recipient and `DATA`, and `QUIT`.
 * `data` is the whole RFC 5322 message, such as `Mime.make`'s bytes; this
 * dot-stuffs it and writes a bare CR or LF in it as `CRLF`. Any refused
 * recipient fails the send before `DATA`, so the message goes to every
 * recipient or none. Non-ASCII addresses need a server that offers
 * `SMTPUTF8`. Returns the server's reply to `DATA`.
 *
 * @since 0.14.0
 */
export const send = Effect.fn("Smtp.send")(function* (
  options: Options,
  envelope: Envelope,
  data: Uint8Array,
): Effect.fn.Return<Reply, SmtpError, TcpConnector.TcpConnector> {
  const security = securityOf(options);
  if (security === "none" && !TcpConnector.isLoopback(options.host)) {
    return yield* failure(
      "Refused",
      `SMTP: refusing a plain connection to ${options.host}; use tls or starttls`,
    );
  }
  const addresses = [envelope.from, ...envelope.to];
  if (!Array.every(addresses, isEnvelopeAddress)) {
    return yield* failure("Refused", "SMTP: an envelope address is malformed");
  }
  const connector = yield* TcpConnector.TcpConnector;
  const socket = yield* connector.connect({
    host: options.host,
    port: portOf(options, security),
    tls: security === "tls",
  });
  const timeout = options.timeout ?? Duration.seconds(60);
  const clientName = options.clientName ?? "localhost";

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const session = yield* openSession(socket, timeout);
      yield* Effect.flatMap(session.reply, (reply) => expect(reply, "greeting", 220));
      const hello = Effect.flatMap(session.command(`EHLO ${clientName}`), (reply) =>
        Effect.map(expect(reply, "EHLO", 250), extensionsOf),
      );
      const greeted = yield* hello;
      const extensions =
        security === "starttls"
          ? yield* Effect.gen(function* () {
              if (!HashMap.has(greeted, "STARTTLS")) {
                return yield* failure("Refused", "SMTP: the server does not offer STARTTLS");
              }
              yield* Effect.flatMap(session.command("STARTTLS"), (reply) =>
                expect(reply, "STARTTLS", 220),
              );
              yield* session.upgrade(options.host);
              return yield* hello;
            })
          : greeted;
      if (options.auth !== undefined) yield* authenticate(session, extensions, options.auth);

      const utf8 = !Array.every(addresses, isAscii);
      if (utf8 && !HashMap.has(extensions, "SMTPUTF8")) {
        return yield* failure("Refused", "SMTP: the server does not offer SMTPUTF8");
      }
      yield* Effect.flatMap(
        session.command(`MAIL FROM:<${envelope.from}>${utf8 ? " SMTPUTF8" : ""}`),
        (reply) => expect(reply, "MAIL FROM", 250),
      );
      yield* Effect.forEach(
        envelope.to,
        (recipient, index) =>
          Effect.flatMap(session.command(`RCPT TO:<${recipient}>`), (reply) =>
            expect(reply, `RCPT TO (recipient ${index + 1} of ${envelope.to.length})`, 250, 251),
          ),
        { concurrency: 1, discard: true },
      );
      yield* Effect.flatMap(session.command("DATA"), (reply) => expect(reply, "DATA", 354));
      yield* session.write(dotStuff(data));
      const accepted = yield* Effect.flatMap(session.reply, (reply) =>
        expect(reply, "message", 250),
      );
      yield* Effect.ignore(Effect.timeout(session.command("QUIT"), Duration.seconds(5)));

      return accepted;
    }),
  );
});

/**
 * @since 0.14.0
 */
export interface EmailServiceOptions extends Options {
  readonly messageIdDomain?: string;
}

const PROVIDER = "smtp";

const record = (outcome: SendOutcome): Effect.Effect<void> =>
  recordSend({ channel: "email", provider: PROVIDER, outcome });

const sendError = (error: SmtpError): EmailSendError =>
  new EmailSendError({
    provider: PROVIDER,
    message: error.message,
    cause: error,
    reason: Match.value(error.reason).pipe(
      Match.when("Unreachable", (): SendFailureReason => new TransportFailure()),
      Match.when(
        "Protocol",
        (): SendFailureReason =>
          new UnexpectedResponse({ status: Option.getOrElse(error.code, () => 0) }),
      ),
      Match.when("Refused", (): SendFailureReason => new Refused()),
      Match.orElse(
        (): SendFailureReason =>
          new Rejected({
            status: Option.none(),
            rateLimited: Option.exists(error.code, (code) => code >= 400 && code < 500),
          }),
      ),
    ),
  });

/**
 * An `EmailService` that submits each message over SMTP, one connection per
 * message. The message is serialised with `Mime.make` (its `Message-ID` on
 * `messageIdDomain`, by default the sender's domain), and the envelope names
 * every `to`, `cc` and `bcc` recipient; `Bcc` never reaches the headers. The
 * result's `id` is the `Message-ID`.
 *
 * A failure keeps the session's reason: no connection is a
 * `TransportFailure`, a refused command `Rejected` (`rateLimited` for a 4xx
 * reply, which SMTP asks the client to retry later), and a server missing a
 * feature the options need `Refused`. SMTP has no idempotency key, so a
 * retried send may arrive twice. A provider `template` is refused.
 *
 * @since 0.14.0
 */
export const layerEmailService = (
  options: EmailServiceOptions,
): Layer.Layer<EmailService, never, TcpConnector.TcpConnector> =>
  Layer.effect(
    EmailService,
    Effect.gen(function* () {
      const connector = yield* TcpConnector.TcpConnector;

      const submit = Effect.fn("Smtp.sendEmail", {
        attributes: { "effect_connect.provider": PROVIDER },
      })(function* (message: EmailMessage) {
        const domain = Option.getOrElse(
          Option.orElse(Option.fromUndefinedOr(options.messageIdDomain), () =>
            Array.last(String.split(message.from.email, "@")),
          ),
          () => "",
        );
        const mime = yield* Mime.make(message, { messageIdDomain: domain }).pipe(
          Effect.mapError(
            (error) =>
              new EmailSendError({
                provider: PROVIDER,
                message: `The message could not be serialised: ${Array.join(error.issues, "; ")}`,
                reason: new EncodeFailure(),
                cause: error,
              }),
          ),
        );
        const recipients = Array.map(
          Array.appendAll(message.to, [...(message.cc ?? []), ...(message.bcc ?? [])]),
          (recipient) => recipient.email,
        );
        yield* send(options, { from: message.from.email, to: recipients }, mime.bytes).pipe(
          Effect.provideService(TcpConnector.TcpConnector, connector),
          Effect.mapError(sendError),
        );

        return { id: Option.some(mime.messageId) } satisfies EmailSendResult;
      });

      const sendOne = (message: EmailMessage) =>
        submit(message).pipe(
          Effect.tapError((error) =>
            record(error.reason._tag === "TransportFailure" ? "unreachable" : "rejected"),
          ),
          Effect.tap(() => record("accepted")),
        );

      const sendBatch = (messages: ReadonlyArray<EmailMessage>) =>
        Effect.forEach(messages, sendOne, { concurrency: 1 });

      return { send: sendOne, sendBatch };
    }),
  );
