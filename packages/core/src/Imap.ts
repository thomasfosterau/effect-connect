/**
 * An IMAP client (IMAP4rev1, RFC 3501, which IMAP4rev2 servers also answer)
 * over the {@link TcpConnector.TcpConnector} port: mailboxes, search, fetch,
 * flags, filing, append and waiting for new mail. Messages are always named
 * by UID.
 *
 * @since 0.15.0
 */
import * as Array from "effect/Array";
import type * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Exit from "effect/Exit";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as String from "effect/String";
import type * as Socket from "effect/socket/Socket";
import { truncateUpstreamBody } from "./Errors.ts";
import * as Metadata from "./internal/imapMessage.ts";
import * as Response from "./internal/imapResponse.ts";
import * as Search from "./internal/imapSearch.ts";
import { decodeMailbox, encodeMailbox } from "./internal/imapText.ts";
import * as TcpConnector from "./TcpConnector.ts";

/**
 * Why an IMAP command failed:
 *
 * - `Unreachable`: the connection failed, dropped, timed out or was closed.
 *   The session is over; connect again.
 * - `Protocol`: the server answered with something that isn't IMAP, or more
 *   than `maxResponseSize`. The session is over.
 * - `Unauthorized`: the server refused the credentials.
 * - `Rejected`: the server refused a command; `code` is its response code,
 *   when it gave one. The session goes on.
 * - `Refused`: the client refused before sending: the server lacks a feature,
 *   an argument is malformed, or a plain connection would leave the loopback
 *   host.
 *
 * @since 0.15.0
 */
export type ImapFailure = "Unreachable" | "Protocol" | "Unauthorized" | "Rejected" | "Refused";

/**
 * An IMAP command failed. `message` names the command and quotes the server's
 * text (truncated), never a credential; `code` is the server's response code,
 * such as `NONEXISTENT` or `TRYCREATE`.
 *
 * @since 0.15.0
 */
export class ImapError extends Schema.TaggedError<ImapError, { readonly brand: unique symbol }>()(
  "ImapError",
  {
    reason: Schema.Literals(["Unreachable", "Protocol", "Unauthorized", "Rejected", "Refused"]),
    message: Schema.String,
    code: Schema.OptionFromOptionalKey(Schema.String),
  },
) {}

const failure = (
  reason: ImapFailure,
  message: string,
  code: Option.Option<string> = Option.none(),
): ImapError => new ImapError({ reason, message, code });

/**
 * How the connection is secured: `tls` from the first byte (port 993),
 * `starttls` upgraded after the greeting (port 143; the server must offer
 * it), or `none`, which only a loopback host may use.
 *
 * @since 0.15.0
 */
export type Security = "tls" | "starttls" | "none";

/**
 * How to authenticate: `login` (the `LOGIN` command) or `plain`
 * (`AUTHENTICATE PLAIN`) with a password, or `xoauth2` with a bearer token
 * produced per session, so a refreshed token is used as soon as it exists.
 *
 * @since 0.15.0
 */
export type Auth =
  | {
      readonly mechanism: "login" | "plain";
      readonly username: string;
      readonly password: Redacted.Redacted;
    }
  | {
      readonly mechanism: "xoauth2";
      readonly username: string;
      readonly token: Effect.Effect<Redacted.Redacted>;
    };

/**
 * An IMAP server. `security` defaults to `starttls` on port 143 and `tls`
 * elsewhere, and `port` to 143 for `starttls` and 993 otherwise. `timeout`
 * bounds each wait for the server's next bytes (default 60 seconds), and
 * `maxResponseSize` the bytes of one response, so of one fetched message
 * (default 64 MiB): a larger one ends the session.
 *
 * @since 0.15.0
 */
export interface Options {
  readonly host: string;
  readonly port?: number;
  readonly security?: Security;
  readonly auth: Auth;
  readonly timeout?: Duration.Input;
  readonly maxResponseSize?: number;
}

/**
 * What a mailbox is for (RFC 6154), when the server says so.
 *
 * @since 0.15.0
 */
export type Role = "inbox" | "all" | "archive" | "drafts" | "flagged" | "junk" | "sent" | "trash";

/**
 * A mailbox. `name` is its whole path, its levels separated by `delimiter`.
 * One that isn't `selectable` only holds others. `attributes` are the
 * server's, lower case, with their backslash.
 *
 * @since 0.15.0
 */
export interface Mailbox {
  readonly name: string;
  readonly delimiter: Option.Option<string>;
  readonly role: Option.Option<Role>;
  readonly selectable: boolean;
  readonly attributes: ReadonlyArray<string>;
}

/**
 * A mailbox's counts, without selecting it.
 *
 * @since 0.15.0
 */
export interface MailboxStatus {
  readonly messages: number;
  readonly unseen: number;
  readonly uidNext: number;
  readonly uidValidity: number;
}

/**
 * The selected mailbox. UIDs kept from an earlier session still name the same
 * messages only while `uidValidity` is the same. `permanentFlags` are the
 * flags a change to outlives the session; `\*` among them allows new
 * keywords.
 *
 * @since 0.15.0
 */
export interface Selected {
  readonly exists: number;
  readonly uidValidity: number;
  readonly uidNext: Option.Option<number>;
  readonly flags: ReadonlyArray<string>;
  readonly permanentFlags: ReadonlyArray<string>;
  readonly readOnly: boolean;
}

/**
 * A name and address from a message's envelope.
 *
 * @since 0.15.0
 */
export type Address = Metadata.Address;

/**
 * A message's main headers, as the server parsed them, with encoded words
 * decoded.
 *
 * @since 0.15.0
 */
export type Envelope = Metadata.Envelope;

/**
 * One part of a message that isn't a multipart. An attached message
 * (`message/rfc822`) is one part.
 *
 * @since 0.15.0
 */
export type Part = Metadata.Part;

/**
 * A multipart and its parts, in order.
 *
 * @since 0.15.0
 */
export type Multipart = Metadata.Multipart;

/**
 * How a message is made up.
 *
 * @since 0.15.0
 */
export type Structure = Metadata.Structure;

/**
 * A message's metadata; {@link Session.body} fetches its content.
 * `structure` is none when the server's isn't well formed, which happens for
 * malformed messages.
 *
 * @since 0.15.0
 */
export interface Message {
  readonly uid: number;
  readonly flags: ReadonlyArray<string>;
  /** When the server received it. */
  readonly internalDate: Option.Option<DateTime.Utc>;
  readonly size: number;
  readonly envelope: Envelope;
  readonly structure: Option.Option<Structure>;
}

/**
 * Conditions a message must meet, all of them. Text matches as a
 * case-insensitive substring, and dates by day, in UTC.
 *
 * @since 0.15.0
 */
export type Condition = Search.Condition;

/**
 * Criteria combined: `AND` all, `OR` any, `NOT` none of them.
 *
 * @since 0.15.0
 */
export type Operator = Search.Operator;

/**
 * What {@link Session.search} looks for; `{}` is every message.
 *
 * @since 0.15.0
 */
export type Criteria = Search.Criteria;

/**
 * What changed in the selected mailbox since it was selected or last
 * reported, this session's own changes included: `exists` messages in it now,
 * `arrived` new ones, `expunged` gone, and `flagged` flag changes. To find
 * new messages, search for UIDs above the highest one seen.
 *
 * @since 0.15.0
 */
export interface Changes {
  readonly exists: number;
  readonly arrived: number;
  readonly expunged: number;
  readonly flagged: number;
}

/**
 * A logged-in session. Its commands run one at a time, in order, and those on
 * messages act on the selected mailbox. An interrupted command ends the
 * session, except `idle`.
 *
 * @since 0.15.0
 */
export interface Session {
  /** The server's capabilities after login, upper case. */
  readonly capabilities: HashSet.HashSet<string>;
  /** Every mailbox. */
  readonly mailboxes: Effect.Effect<ReadonlyArray<Mailbox>, ImapError>;
  readonly status: (mailbox: string) => Effect.Effect<MailboxStatus, ImapError>;
  readonly createMailbox: (mailbox: string) => Effect.Effect<void, ImapError>;
  /** Selects a mailbox; `readOnly` guarantees nothing in it changes. */
  readonly select: (
    mailbox: string,
    options?: { readonly readOnly?: boolean },
  ) => Effect.Effect<Selected, ImapError>;
  /** The UIDs of the messages that match, ascending. */
  readonly search: (criteria: Criteria) => Effect.Effect<ReadonlyArray<number>, ImapError>;
  /** The messages' metadata, by ascending UID. A UID that no longer exists is left out. */
  readonly fetch: (uids: ReadonlyArray<number>) => Effect.Effect<ReadonlyArray<Message>, ImapError>;
  /**
   * A message's bytes (RFC 5322), or those of one `section`: a part's (`1.2`),
   * `HEADER` or `TEXT`. Doesn't mark the message seen. None when it no longer
   * exists.
   */
  readonly body: (
    uid: number,
    section?: string,
  ) => Effect.Effect<Option.Option<Uint8Array>, ImapError>;
  /** Adds, removes or replaces flags, such as `\Seen` or a keyword. */
  readonly store: (
    uids: ReadonlyArray<number>,
    change: "add" | "remove" | "set",
    flags: ReadonlyArray<string>,
  ) => Effect.Effect<void, ImapError>;
  readonly copy: (uids: ReadonlyArray<number>, mailbox: string) => Effect.Effect<void, ImapError>;
  /** Moves messages; without `MOVE`, by copying them and expunging the originals. */
  readonly move: (uids: ReadonlyArray<number>, mailbox: string) => Effect.Effect<void, ImapError>;
  /**
   * Deletes these messages for good, and no others. Refused when the server
   * can't expunge by UID (`UIDPLUS`), since it would delete every message
   * marked `\Deleted`.
   */
  readonly expunge: (uids: ReadonlyArray<number>) => Effect.Effect<void, ImapError>;
  /**
   * Files a whole message, such as `Mime.make`'s bytes, in a mailbox. Answers
   * its UID there when the server says it.
   */
  readonly append: (
    mailbox: string,
    message: Uint8Array,
    options?: { readonly flags?: ReadonlyArray<string>; readonly internalDate?: DateTime.DateTime },
  ) => Effect.Effect<Option.Option<Appended>, ImapError>;
  /**
   * Waits until the selected mailbox changes, at once when it already has.
   * Other commands wait meanwhile; interrupting it (with a timeout, say)
   * leaves the session usable. Refused without the `IDLE` capability.
   */
  readonly idle: Effect.Effect<Changes, ImapError>;
  /** Asks what changed without waiting. */
  readonly poll: Effect.Effect<Changes, ImapError>;
}

/**
 * Where an appended message is.
 *
 * @since 0.15.0
 */
export interface Appended {
  readonly uidValidity: number;
  readonly uid: number;
}

const CRLF = "\r\n";
const DEFAULT_MAX_RESPONSE = 64 * 1024 * 1024;
/** Servers may drop a client idle for 30 minutes (RFC 2177), and some do sooner. */
const IDLE_REFRESH = Duration.minutes(9);
const FAREWELL = Duration.seconds(5);

const encoder = new TextEncoder();
const base64 = (text: string): string => Base64.encode(encoder.encode(text));

const unreachable = (step: string) => (error: Socket.SocketError) =>
  failure("Unreachable", `IMAP ${step}: the connection failed (${error.reason._tag})`);

const NO_CHANGES = { arrived: 0, expunged: 0, flagged: 0 };

const hasChanged = (changes: Changes): boolean =>
  changes.arrived > 0 || changes.expunged > 0 || changes.flagged > 0;

/** `changes` after one more untagged response. */
const noted = (changes: Changes, response: Response.Untagged): Changes => {
  const number = Option.getOrElse(response.number, () => 0);
  if (response.name === "EXISTS")
    return {
      ...changes,
      exists: number,
      arrived: changes.arrived + Math.max(0, number - changes.exists),
    };
  if (response.name === "EXPUNGE")
    return {
      ...changes,
      exists: Math.max(0, changes.exists - 1),
      expunged: changes.expunged + 1,
    };
  return response.name === "FETCH" ? { ...changes, flagged: changes.flagged + 1 } : changes;
};

/** A command: its name (for errors), its text and literals, and what it sends when the server asks for more. */
interface Command {
  readonly name: string;
  readonly pieces: ReadonlyArray<Search.Piece>;
  readonly answers?: ReadonlyArray<string>;
  /** Whether an untagged response answers this command, rather than reporting a change. */
  readonly answersIt?: (response: Response.Untagged) => boolean;
}

interface Answer {
  readonly final: Response.Status;
  readonly untagged: ReadonlyArray<Response.Untagged>;
  /** The untagged status lines, whose codes describe a mailbox being selected. */
  readonly notes: ReadonlyArray<Response.Status>;
}

/** Collects a command's untagged responses. */
interface Collected {
  readonly untagged: Array<Response.Untagged>;
  readonly notes: Array<Response.Status>;
}

/** A command as it is written: the text before each literal, the literal, and the text after the last. */
interface Writes {
  readonly literals: ReadonlyArray<{ readonly before: string; readonly bytes: Uint8Array }>;
  readonly tail: string;
}

const writesOf = (pieces: ReadonlyArray<Search.Piece>): Writes =>
  Array.reduce<Search.Piece, Writes>(
    pieces,
    { literals: [], tail: "" },
    ({ literals, tail }, piece) =>
      String.isString(piece)
        ? { literals, tail: `${tail}${piece}` }
        : { literals: [...literals, { before: tail, bytes: piece }], tail: "" },
  );

interface Connection {
  readonly read: Effect.Effect<Response.Response, ImapError>;
  readonly upgrade: Effect.Effect<void, ImapError>;
  /** Runs a command to its tagged status, whatever that is. */
  readonly exchange: (command: Command) => Effect.Effect<Answer, ImapError>;
  /** Runs a command that must succeed. */
  readonly run: (command: Command) => Effect.Effect<Answer, ImapError>;
  readonly idle: Effect.Effect<Changes, ImapError>;
  /** The changes so far, which start again from none. */
  readonly takeChanges: Effect.Effect<Changes>;
  readonly selected: (exists: number) => Effect.Effect<void>;
}

const rejection = (name: string, status: Response.Status): ImapError =>
  failure("Rejected", `IMAP ${name} refused: ${truncateUpstreamBody(status.text)}`, status.code);

const openConnection = Effect.fnUntraced(function* (
  socket: Socket.Socket,
  options: Options,
): Effect.fn.Return<Connection, ImapError, Scope.Scope> {
  const reader = yield* Effect.mapError(socket.reader, unreachable("connect"));
  const writer = yield* socket.writer;
  const decoder = Response.makeDecoder(options.maxResponseSize ?? DEFAULT_MAX_RESPONSE);
  const timeout = options.timeout ?? Duration.seconds(60);
  const lock = yield* Semaphore.make(1);
  const lastTag = yield* Ref.make(0);
  const ended = yield* Ref.make(false);
  const changes = yield* Ref.make<Changes>({ exists: 0, ...NO_CHANGES });

  // An interrupted read may stop between chunks, never lose one.
  const pull = Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(restore(Effect.mapError(reader.pull, unreachable("read"))), (chunks) =>
      Effect.sync(() =>
        Array.forEach(chunks, (chunk) =>
          decoder.feed(String.isString(chunk) ? encoder.encode(chunk) : chunk),
        ),
      ),
    ),
  );
  const pullInTime = Effect.timeoutOrElse(pull, {
    duration: timeout,
    orElse: () => Effect.fail(failure("Unreachable", "IMAP: the server did not answer in time")),
  });

  const readWith = (more: Effect.Effect<void, ImapError>) => {
    const next: Effect.Effect<Response.Response, ImapError> = Effect.suspend(() =>
      Result.match(decoder.next(), {
        onFailure: (why) => Effect.fail(failure("Protocol", `IMAP: ${why}`)),
        onSuccess: Option.match({
          onNone: () => Effect.andThen(more, next),
          onSome: (response) => Effect.succeed(response),
        }),
      }),
    );
    return next;
  };
  const read = readWith(pullInTime);

  const write = (bytes: Uint8Array | string) =>
    Effect.mapError(writer.write(bytes), unreachable("write"));

  const upgrade = Effect.suspend(() =>
    decoder.isEmpty()
      ? Effect.mapError(reader.upgrade({ servername: options.host }), unreachable("STARTTLS"))
      : Effect.fail(failure("Protocol", "IMAP: the server sent data after its STARTTLS reply")),
  );

  const nextTag = Effect.map(
    Ref.updateAndGet(lastTag, (count) => count + 1),
    (count) => `A${count}`,
  );

  /** Reads until the server asks for more or ends the command, collecting what comes before. */
  const gather = (
    command: Command,
    tag: string,
    collected: Collected,
    from: Effect.Effect<Response.Response, ImapError> = read,
  ): Effect.Effect<Response.Continuation | Response.Status, ImapError> =>
    Effect.flatMap(from, (response) => {
      if (Response.isUntagged(response)) {
        collected.untagged.push(response);
        const own = command.answersIt?.(response) ?? false;
        return Effect.andThen(
          own ? Effect.void : Ref.update(changes, (current) => noted(current, response)),
          gather(command, tag, collected, from),
        );
      }
      if (!Response.isStatus(response) || response.tag === tag) return Effect.succeed(response);
      if (response.tag !== "*")
        return Effect.fail(failure("Protocol", "IMAP: the server answered another command"));
      if (response.status === "BYE" && command.name !== "LOGOUT")
        return Effect.fail(
          failure(
            "Unreachable",
            `IMAP: the server closed the session: ${truncateUpstreamBody(response.text)}`,
            response.code,
          ),
        );
      collected.notes.push(response);
      return gather(command, tag, collected, from);
    });

  /** Sends the command, waiting before each literal; the status when the server ends it early. */
  const send = (
    command: Command,
    tag: string,
    collected: Collected,
    { literals, tail }: Writes,
  ): Effect.Effect<Option.Option<Response.Status>, ImapError> => {
    const [next, ...rest] = literals;
    if (next === undefined) return Effect.as(write(`${tail}${CRLF}`), Option.none());
    return Effect.gen(function* () {
      yield* write(`${next.before}{${next.bytes.length}}${CRLF}`);
      const reply = yield* gather(command, tag, collected);
      if (Response.isStatus(reply)) return Option.some(reply);
      yield* write(next.bytes);
      return yield* send(command, tag, collected, { literals: rest, tail });
    });
  };

  const finish = (
    command: Command,
    tag: string,
    collected: Collected,
    answers: ReadonlyArray<string>,
  ): Effect.Effect<Response.Status, ImapError> =>
    Effect.flatMap(gather(command, tag, collected), (reply) => {
      if (Response.isStatus(reply)) return Effect.succeed(reply);
      const [answer, ...rest] = answers;
      return answer === undefined
        ? Effect.fail(failure("Protocol", `IMAP ${command.name}: the server asked for more`))
        : Effect.andThen(write(`${answer}${CRLF}`), finish(command, tag, collected, rest));
    });

  const unlessEnded = <A>(effect: Effect.Effect<A, ImapError>) =>
    Semaphore.withPermit(
      lock,
      Effect.flatMap(Ref.get(ended), (over) =>
        over ? Effect.fail(failure("Unreachable", "IMAP: the session has ended")) : effect,
      ),
    );

  const survives = (error: ImapError): boolean =>
    error.reason === "Rejected" || error.reason === "Refused";

  /** Ends the session when `effect` leaves the connection between two answers. */
  const guarded = <A>(effect: Effect.Effect<A, ImapError>, interruptible = false) =>
    Effect.onExit(effect, (exit) =>
      Exit.isSuccess(exit) ||
      Option.exists(Exit.findErrorOption(exit), survives) ||
      (interruptible && Exit.hasInterrupts(exit))
        ? Effect.void
        : Ref.set(ended, true),
    );

  const exchange = (command: Command) =>
    unlessEnded(
      guarded(
        Effect.gen(function* () {
          const tag = yield* nextTag;
          const collected: Collected = { untagged: [], notes: [] };
          const early = yield* send(
            command,
            tag,
            collected,
            writesOf([`${tag} `, ...command.pieces]),
          );
          const final = yield* Option.match(early, {
            onNone: () => finish(command, tag, collected, command.answers ?? []),
            onSome: (status) => Effect.succeed(status),
          });

          return { final, ...collected };
        }),
      ),
    );

  const run = (command: Command) =>
    Effect.filterOrFail(
      exchange(command),
      ({ final }) => final.status === "OK",
      ({ final }) => rejection(command.name, final),
    );

  const takeChanges = Ref.modify(changes, (current): readonly [Changes, Changes] => [
    current,
    { exists: current.exists, ...NO_CHANGES },
  ]);

  const idleCommand: Command = { name: "IDLE", pieces: ["IDLE"] };
  const readForever = readWith(pull);

  /** One `IDLE`, over when something changed or it is time to renew it. */
  const idleOnce = Effect.acquireUseRelease(
    Effect.gen(function* () {
      const tag = yield* nextTag;
      yield* write(`${tag} IDLE${CRLF}`);
      const reply = yield* gather(idleCommand, tag, { untagged: [], notes: [] });
      return yield* Response.isStatus(reply)
        ? Effect.fail(rejection("IDLE", reply))
        : Effect.succeed(tag);
    }),
    (tag) => {
      const wait: Effect.Effect<void, ImapError> = Effect.flatMap(Ref.get(changes), (current) =>
        hasChanged(current)
          ? Effect.void
          : Effect.flatMap(readForever, (response) =>
              Response.isUntagged(response)
                ? Effect.andThen(
                    Ref.update(changes, (before) => noted(before, response)),
                    wait,
                  )
                : Response.isStatus(response) && response.tag === "*" && response.status !== "BYE"
                  ? wait
                  : Effect.fail(
                      failure("Unreachable", "IMAP: the server ended the session while idle"),
                    ),
            ),
      );
      return Effect.as(Effect.timeoutOption(wait, IDLE_REFRESH), tag);
    },
    (tag, exit) =>
      Exit.isFailure(exit) && !Exit.hasInterrupts(exit)
        ? Effect.void
        : guarded(
            Effect.andThen(
              write(`DONE${CRLF}`),
              Effect.asVoid(
                Effect.flatMap(gather(idleCommand, tag, { untagged: [], notes: [] }), (reply) =>
                  Response.isStatus(reply)
                    ? Effect.void
                    : Effect.fail(failure("Protocol", "IMAP IDLE: the server asked for more")),
                ),
              ),
            ),
          ),
  );

  const idleUntilChanged: Effect.Effect<Changes, ImapError> = Effect.flatMap(
    Ref.get(changes),
    (current) => (hasChanged(current) ? takeChanges : Effect.andThen(idleOnce, idleUntilChanged)),
  );

  return {
    read: guarded(read),
    upgrade,
    exchange,
    run,
    idle: unlessEnded(
      guarded(
        Effect.suspend(() => idleUntilChanged),
        true,
      ),
    ),
    takeChanges,
    selected: (exists) => Ref.set(changes, { exists, ...NO_CHANGES }),
  } satisfies Connection;
});

const simple = (text: string): Command => ({ name: text, pieces: [text] });

const capabilitiesOf = (connection: Connection) =>
  Effect.map(connection.run(simple("CAPABILITY")), ({ untagged }) =>
    HashSet.fromIterable(
      Array.flatMap(untagged, (response) =>
        response.name === "CAPABILITY"
          ? Array.map(
              Array.getSomes(
                Array.map(response.values, (value) => Metadata.textOf(Option.some(value))),
              ),
              String.toUpperCase,
            )
          : [],
      ),
    ),
  );

/** `text` without the secrets a server may have echoed. */
const without = (secrets: ReadonlyArray<string>, text: string): string =>
  Array.reduce(Array.filter(secrets, String.isNonEmpty), text, (clean, secret) =>
    String.replaceAll(secret, "<redacted>")(clean),
  );

/** A credential ready to send: the command, and the secrets its text holds. */
interface Credential {
  readonly command: Command;
  readonly secrets: ReadonlyArray<string>;
}

const sasl = (
  capabilities: HashSet.HashSet<string>,
  mechanism: string,
  secret: string,
  response: string,
): Credential => {
  const initial = base64(response);
  const inline = HashSet.has(capabilities, "SASL-IR");
  const name = `AUTHENTICATE ${mechanism}`;
  return {
    command: {
      name,
      pieces: [inline ? `${name} ${initial}` : name],
      // A refusal may come as a challenge holding the error, answered with an
      // empty line to get the final reply.
      answers: inline ? [""] : [initial, ""],
    },
    secrets: [initial, secret],
  };
};

const credentialFor = (
  capabilities: HashSet.HashSet<string>,
  auth: Auth,
): Effect.Effect<Credential, ImapError> => {
  const needs = (offered: boolean, what: string, credential: Effect.Effect<Credential>) =>
    offered
      ? credential
      : Effect.fail(failure("Refused", `IMAP: the server does not offer ${what}`));
  if (auth.mechanism === "xoauth2")
    return needs(
      HashSet.has(capabilities, "AUTH=XOAUTH2"),
      "AUTH=XOAUTH2",
      Effect.map(auth.token, (token) => {
        const bearer = Redacted.value(token);
        return sasl(
          capabilities,
          "XOAUTH2",
          bearer,
          `user=${auth.username}\u0001auth=Bearer ${bearer}\u0001\u0001`,
        );
      }),
    );
  const password = Redacted.value(auth.password);
  return auth.mechanism === "plain"
    ? needs(
        HashSet.has(capabilities, "AUTH=PLAIN"),
        "AUTH=PLAIN",
        Effect.sync(() =>
          sasl(capabilities, "PLAIN", password, `\u0000${auth.username}\u0000${password}`),
        ),
      )
    : needs(
        !HashSet.has(capabilities, "LOGINDISABLED"),
        "LOGIN",
        Effect.succeed({
          command: {
            name: "LOGIN",
            pieces: ["LOGIN ", Search.string(auth.username), " ", Search.string(password)],
          },
          secrets: [password, password.replace(/(["\\])/g, "\\$1")],
        }),
      );
};

const authenticate = Effect.fnUntraced(function* (
  connection: Connection,
  capabilities: HashSet.HashSet<string>,
  auth: Auth,
) {
  const { command, secrets } = yield* credentialFor(capabilities, auth);
  const { final } = yield* connection.exchange(command);
  if (final.status === "OK") return undefined;
  const { code, message } = rejection(command.name, {
    ...final,
    text: without(secrets, final.text),
  });
  // `UNAVAILABLE` (RFC 5530) is the server's trouble, not the credential's.
  const refused = final.status === "NO" && !Option.contains(code, "UNAVAILABLE");
  return yield* failure(refused ? "Unauthorized" : "Rejected", message, code);
});

const securityOf = (options: Options): Security =>
  options.security ?? (options.port === 143 ? "starttls" : "tls");

/** Greets the server and secures the connection: whether it is logged in already. */
const greet = Effect.fnUntraced(function* (connection: Connection, security: Security) {
  const greeting = yield* connection.read;
  if (!Response.isStatus(greeting) || greeting.tag !== "*") {
    return yield* failure("Protocol", "IMAP: the server's greeting is not IMAP");
  }
  if (greeting.status !== "OK" && greeting.status !== "PREAUTH") {
    return yield* rejection("greeting", greeting);
  }
  const preauthenticated = greeting.status === "PREAUTH";
  if (security !== "starttls") return preauthenticated;
  // A logged-in connection can't start TLS, so an attacker could use the
  // greeting to keep it plain.
  if (preauthenticated) {
    return yield* failure("Refused", "IMAP: the server's greeting rules out STARTTLS");
  }
  if (!HashSet.has(yield* capabilitiesOf(connection), "STARTTLS")) {
    return yield* failure("Refused", "IMAP: the server does not offer STARTTLS");
  }
  yield* connection.run(simple("STARTTLS"));
  yield* connection.upgrade;

  return false;
});

const ROLES = HashMap.fromIterable<string, Role>([
  ["\\all", "all"],
  ["\\archive", "archive"],
  ["\\drafts", "drafts"],
  ["\\flagged", "flagged"],
  ["\\junk", "junk"],
  ["\\sent", "sent"],
  ["\\trash", "trash"],
]);

const mailboxOf = (response: Response.Untagged): Option.Option<Mailbox> => {
  const [attributes, delimiter, name] = response.values;
  return Option.map(Metadata.textOf(Option.fromUndefinedOr(name)), (raw) => {
    const lower = Array.map(
      Metadata.textsOf(Option.fromUndefinedOr(attributes)),
      String.toLowerCase,
    );
    return {
      name: decodeMailbox(raw),
      delimiter: Metadata.textOf(Option.fromUndefinedOr(delimiter)),
      role:
        String.toUpperCase(raw) === "INBOX"
          ? Option.some<Role>("inbox")
          : Array.head(
              Array.getSomes(Array.map(lower, (attribute) => HashMap.get(ROLES, attribute))),
            ),
      selectable: !Array.contains(lower, "\\noselect") && !Array.contains(lower, "\\nonexistent"),
      attributes: lower,
    };
  });
};

const named = (untagged: ReadonlyArray<Response.Untagged>, name: string) =>
  Array.filter(untagged, (response) => response.name === name);

const digits = (text: string): Option.Option<number> =>
  /^\d{1,15}$/.test(text) ? Option.some(Number(text)) : Option.none();

const selectedOf = (answer: Answer, readOnly: boolean): Option.Option<Selected> => {
  const note = (code: string) =>
    Option.map(
      Array.findLast(answer.notes, (status) => Option.contains(status.code, code)),
      (status) => status.args,
    );
  const flags = Option.match(Array.last(named(answer.untagged, "FLAGS")), {
    onNone: () => [],
    onSome: (response) => Metadata.textsOf(Array.head(response.values)),
  });
  return Option.map(Option.flatMap(note("UIDVALIDITY"), digits), (uidValidity) => ({
    exists: Option.getOrElse(
      Option.flatMap(Array.last(named(answer.untagged, "EXISTS")), (response) => response.number),
      () => 0,
    ),
    uidValidity,
    uidNext: Option.flatMap(note("UIDNEXT"), digits),
    flags,
    permanentFlags: Option.match(note("PERMANENTFLAGS"), {
      // Without the code, every flag is permanent (RFC 3501 §6.3.1).
      onNone: () => flags,
      onSome: (args) =>
        Array.filter(String.split(args.replace(/[()]/g, ""), " "), String.isNonEmpty),
    }),
    readOnly: readOnly || Option.contains(answer.final.code, "READ-ONLY"),
  }));
};

type Attributes = HashMap.HashMap<string, Response.Value>;

/** The attributes of each message in a `FETCH` answer, by UID. */
const fetched = (untagged: ReadonlyArray<Response.Untagged>): HashMap.HashMap<number, Attributes> =>
  Array.reduce(named(untagged, "FETCH"), HashMap.empty<number, Attributes>(), (all, response) => {
    const attributes = Metadata.pairsOf(Array.head(response.values));
    return Option.match(Response.numberOf(HashMap.get(attributes, "UID")), {
      onNone: () => all,
      onSome: (uid) =>
        HashMap.modifyAt(all, uid, (before) =>
          Option.some(
            Option.match(before, {
              onNone: () => attributes,
              onSome: (known) => HashMap.union(known, attributes),
            }),
          ),
        ),
    });
  });

/** The message, unless the attributes are only an unasked-for flag change. */
const messageOf = (uid: number, attributes: Attributes): Option.Option<Message> =>
  Option.map(Response.numberOf(HashMap.get(attributes, "RFC822.SIZE")), (size) => ({
    uid,
    flags: Metadata.textsOf(HashMap.get(attributes, "FLAGS")),
    internalDate: Metadata.dateOf(HashMap.get(attributes, "INTERNALDATE")),
    size,
    envelope: Metadata.envelopeOf(HashMap.get(attributes, "ENVELOPE")),
    structure: Metadata.structureOf(HashMap.get(attributes, "BODYSTRUCTURE")),
  }));

/** Whether a `FETCH` response carries `attribute`, so answers a command that asked for it. */
const carries =
  (attribute: string) =>
  (response: Response.Untagged): boolean =>
    response.name === "FETCH" &&
    HashMap.some(Metadata.pairsOf(Array.head(response.values)), (_, name) =>
      String.startsWith(attribute)(name),
    );

const isSection = (section: string): boolean =>
  /^(?:\d{1,9}(?:\.\d{1,9})*(?:\.(?:HEADER|TEXT|MIME))?|HEADER|TEXT)?$/i.test(section);

const isFlag = (flag: string): boolean => Search.isAtomText(flag.replace(/^\\/, ""));

const refuseUnless = (valid: boolean, why: string): Effect.Effect<void, ImapError> =>
  valid ? Effect.void : Effect.fail(failure("Refused", `IMAP: ${why}`));

const mailboxName = (mailbox: string): Search.Piece => Search.string(encodeMailbox(mailbox));

const flagList = (flags: ReadonlyArray<string>): string => `(${Array.join(flags, " ")})`;

const makeSession = (connection: Connection, capabilities: HashSet.HashSet<string>): Session => {
  const has = (capability: string) =>
    HashSet.has(capabilities, capability) || HashSet.has(capabilities, "IMAP4REV2");

  /** Runs one command per UID set, in order. */
  const perSet = (
    uids: ReadonlyArray<number>,
    command: (set: string) => Command,
  ): Effect.Effect<ReadonlyArray<Answer>, ImapError> =>
    Effect.andThen(
      refuseUnless(Array.every(uids, Search.isUid), "a UID is not between 1 and 4294967295"),
      Effect.forEach(Search.uidSets(uids), (set) => connection.run(command(set)), {
        concurrency: 1,
      }),
    );

  const mailboxes = Effect.fn("Imap.mailboxes")(function* () {
    const roles =
      HashSet.has(capabilities, "SPECIAL-USE") && HashSet.has(capabilities, "LIST-EXTENDED");
    const { untagged } = yield* connection.run({
      name: "LIST",
      pieces: [`LIST "" "*"${roles ? " RETURN (SPECIAL-USE)" : ""}`],
    });

    return Array.getSomes(Array.map(named(untagged, "LIST"), mailboxOf));
  });

  const status = Effect.fn("Imap.status")(function* (mailbox: string) {
    const { untagged } = yield* connection.run({
      name: "STATUS",
      pieces: ["STATUS ", mailboxName(mailbox), " (MESSAGES UNSEEN UIDNEXT UIDVALIDITY)"],
    });
    const items = Metadata.pairsOf(
      Option.flatMap(Array.last(named(untagged, "STATUS")), (response) =>
        Array.get(response.values, 1),
      ),
    );
    const item = (name: string) => Response.numberOf(HashMap.get(items, name));
    return yield* Effect.fromOption(
      Option.all({
        messages: item("MESSAGES"),
        unseen: item("UNSEEN"),
        uidNext: item("UIDNEXT"),
        uidValidity: item("UIDVALIDITY"),
      }),
      () => failure("Rejected", "IMAP STATUS: the server left out a count"),
    );
  });

  const createMailbox = Effect.fn("Imap.createMailbox")(function* (mailbox: string) {
    yield* connection.run({ name: "CREATE", pieces: ["CREATE ", mailboxName(mailbox)] });
  });

  const select = Effect.fn("Imap.select")(function* (
    mailbox: string,
    options?: { readonly readOnly?: boolean },
  ) {
    const readOnly = options?.readOnly ?? false;
    const name = readOnly ? "EXAMINE" : "SELECT";
    const answer = yield* connection.run({ name, pieces: [`${name} `, mailboxName(mailbox)] });
    const selected = yield* Effect.fromOption(selectedOf(answer, readOnly), () =>
      failure("Rejected", `IMAP ${name}: the server gave the mailbox no UIDVALIDITY`),
    );
    yield* connection.selected(selected.exists);

    return selected;
  });

  const search = Effect.fn("Imap.search")(function* (criteria: Criteria) {
    yield* Option.match(Search.invalidCriteria(criteria), {
      onNone: () => Effect.void,
      onSome: (why) => refuseUnless(false, why),
    });
    const keys = Search.searchKeys(criteria);
    const { untagged } = yield* connection.run({
      name: "SEARCH",
      pieces: [`UID SEARCH ${Search.hasLiteral(keys) ? "CHARSET UTF-8 " : ""}`, ...keys],
    });

    const uids = Array.flatMap(named(untagged, "SEARCH"), (response) =>
      Array.getSomes(Array.map(response.values, (value) => Response.numberOf(Option.some(value)))),
    );
    return Array.sort(HashSet.fromIterable(uids), Order.Number);
  });

  const fetch = Effect.fn("Imap.fetch")(function* (uids: ReadonlyArray<number>) {
    const answers = yield* perSet(uids, (set) => ({
      name: "FETCH",
      pieces: [`UID FETCH ${set} (UID FLAGS INTERNALDATE RFC822.SIZE ENVELOPE BODYSTRUCTURE)`],
      answersIt: carries("RFC822.SIZE"),
    }));

    const messages = Array.getSomes(
      Array.map(
        HashMap.toEntries(fetched(Array.flatMap(answers, ({ untagged }) => untagged))),
        ([uid, attributes]) => messageOf(uid, attributes),
      ),
    );
    return Array.sort(
      messages,
      Order.mapInput(Order.Number, (message: Message) => message.uid),
    );
  });

  const body = Effect.fn("Imap.body")(function* (uid: number, section?: string) {
    const path = section ?? "";
    yield* refuseUnless(isSection(path), "a section is malformed");
    const answers = yield* perSet([uid], (set) => ({
      name: "FETCH",
      pieces: [`UID FETCH ${set} (UID BODY.PEEK[${path}])`],
      answersIt: carries("BODY["),
    }));

    const attributes = HashMap.get(
      fetched(Array.flatMap(answers, ({ untagged }) => untagged)),
      uid,
    );
    return Option.flatMap(
      Option.flatMap(attributes, HashMap.get(`BODY[${String.toUpperCase(path)}]`)),
      Metadata.bytesOf,
    );
  });

  const store = Effect.fn("Imap.store")(function* (
    uids: ReadonlyArray<number>,
    change: "add" | "remove" | "set",
    flags: ReadonlyArray<string>,
  ) {
    yield* refuseUnless(Array.every(flags, isFlag), "a flag is malformed");
    const sign = change === "add" ? "+" : change === "remove" ? "-" : "";
    yield* perSet(uids, (set) => ({
      name: "STORE",
      pieces: [`UID STORE ${set} ${sign}FLAGS.SILENT ${flagList(flags)}`],
    }));
  });

  const copy = Effect.fn("Imap.copy")(function* (uids: ReadonlyArray<number>, mailbox: string) {
    yield* perSet(uids, (set) => ({
      name: "COPY",
      pieces: [`UID COPY ${set} `, mailboxName(mailbox)],
    }));
  });

  const expunge = Effect.fn("Imap.expunge")(function* (uids: ReadonlyArray<number>) {
    yield* refuseUnless(has("UIDPLUS"), "the server can't expunge only the messages named");
    yield* store(uids, "add", ["\\Deleted"]);
    yield* perSet(uids, (set) => ({ name: "EXPUNGE", pieces: [`UID EXPUNGE ${set}`] }));
  });

  const move = Effect.fn("Imap.move")(function* (uids: ReadonlyArray<number>, mailbox: string) {
    if (has("MOVE")) {
      yield* perSet(uids, (set) => ({
        name: "MOVE",
        pieces: [`UID MOVE ${set} `, mailboxName(mailbox)],
      }));
      return;
    }
    yield* refuseUnless(has("UIDPLUS"), "the server can't move messages");
    yield* copy(uids, mailbox);
    yield* expunge(uids);
  });

  const append = Effect.fn("Imap.append")(function* (
    mailbox: string,
    message: Uint8Array,
    options?: { readonly flags?: ReadonlyArray<string>; readonly internalDate?: DateTime.DateTime },
  ) {
    const flags = options?.flags ?? [];
    yield* refuseUnless(Array.every(flags, isFlag), "a flag is malformed");
    const date = Option.match(Option.fromUndefinedOr(options?.internalDate), {
      onNone: () => "",
      onSome: (at) => ` "${Metadata.printDateTime(at)}"`,
    });
    const { final } = yield* connection.run({
      name: "APPEND",
      pieces: ["APPEND ", mailboxName(mailbox), ` ${flagList(flags)}${date} `, message],
    });

    if (!Option.contains(final.code, "APPENDUID")) return Option.none<Appended>();
    const [validity, uid = ""] = String.split(final.args, " ");
    return Option.all({ uidValidity: digits(validity), uid: digits(uid) });
  });

  return {
    capabilities,
    mailboxes: Effect.suspend(mailboxes),
    status,
    createMailbox,
    select,
    search,
    fetch,
    body,
    store,
    copy,
    move,
    expunge,
    append,
    idle: Effect.andThen(
      refuseUnless(has("IDLE"), "the server does not offer IDLE; use poll"),
      connection.idle,
    ).pipe(Effect.withSpan("Imap.idle")),
    poll: Effect.andThen(connection.run(simple("NOOP")), connection.takeChanges).pipe(
      Effect.withSpan("Imap.poll"),
    ),
  };
};

/**
 * Connects and logs in. The session lasts as long as the scope, whose closing
 * logs out. A dropped connection fails the command that finds it, and every
 * later one, with `Unreachable`: connect again (`Effect.retry` around the
 * scoped work), then select the mailbox and carry on from the last UID.
 *
 * @example
 * ```ts
 * import * as Effect from "effect/Effect";
 * import * as Redacted from "effect/Redacted";
 * import * as Imap from "@thomasfosterau/effect-connect/Imap";
 *
 * // The unread messages in the inbox. Run it with a `TcpConnector`, such as
 * // `NodeTcpConnector.layer()` from `effect-connect-node`.
 * export const unread = Effect.scoped(
 *   Effect.gen(function* () {
 *     const session = yield* Imap.connect({
 *       host: "imap.fastmail.com",
 *       auth: {
 *         mechanism: "login",
 *         username: "ada@example.com",
 *         password: Redacted.make("app-password"),
 *       },
 *     });
 *     yield* session.select("INBOX", { readOnly: true });
 *     return yield* session.fetch(yield* session.search({ seen: false }));
 *   }),
 * );
 * ```
 *
 * @since 0.15.0
 */
export const connect = Effect.fn("Imap.connect")(function* (
  options: Options,
): Effect.fn.Return<Session, ImapError, TcpConnector.TcpConnector | Scope.Scope> {
  const security = securityOf(options);
  if (security === "none" && !TcpConnector.isLoopback(options.host)) {
    return yield* failure(
      "Refused",
      `IMAP: refusing a plain connection to ${options.host}; use tls or starttls`,
    );
  }
  const connector = yield* TcpConnector.TcpConnector;
  const socket = yield* connector.connect({
    host: options.host,
    port: options.port ?? (security === "starttls" ? 143 : 993),
    tls: security === "tls",
  });
  const connection = yield* openConnection(socket, options);
  yield* Effect.addFinalizer(() =>
    Effect.ignore(Effect.timeout(connection.run(simple("LOGOUT")), FAREWELL)),
  );
  const preauthenticated = yield* greet(connection, security);
  if (!preauthenticated) {
    yield* authenticate(connection, yield* capabilitiesOf(connection), options.auth);
  }

  return makeSession(connection, yield* capabilitiesOf(connection));
});
