/**
 * JMAP for Mail (RFC 8621) over a `Jmap.Client`: mailboxes, email queries,
 * bodies and changes, and an `EmailService` that submits the core's MIME.
 *
 * @since 0.14.0
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as R from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { EmailMessage, EmailSendResult } from "./Email.ts";
import { EmailService } from "./EmailService.ts";
import {
  EmailSendError,
  EncodeFailure,
  Refused,
  Rejected,
  type SendFailureReason,
  TransportFailure,
  UnexpectedResponse,
} from "./Errors.ts";
import * as Jmap from "./Jmap.ts";
import * as Mime from "./Mime.ts";
import { recordSend, type SendOutcome } from "./Transport.ts";

/**
 * A name and address, as JMAP writes them.
 *
 * @since 0.14.0
 */
export const EmailAddress = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  email: Schema.String,
});
/**
 * The decoded type of the {@link EmailAddress} schema.
 *
 * @since 0.14.0
 */
export type EmailAddress = typeof EmailAddress.Type;

/**
 * A mailbox. `role` is its IANA role (`inbox`, `sent`, `drafts`, …) when it
 * has one.
 *
 * @since 0.14.0
 */
export const Mailbox = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  parentId: Schema.NullOr(Schema.String),
  role: Schema.NullOr(Schema.String),
  sortOrder: Schema.Int,
  totalEmails: Schema.Int,
  unreadEmails: Schema.Int,
});
/**
 * The decoded type of the {@link Mailbox} schema.
 *
 * @since 0.14.0
 */
export type Mailbox = typeof Mailbox.Type;

const Addresses = Schema.NullOr(Schema.Array(EmailAddress));

/**
 * An email's metadata: the properties {@link query} and {@link getEmails}
 * fetch. Bodies come from {@link getBodies}.
 *
 * @since 0.14.0
 */
export const Email = Schema.Struct({
  id: Schema.String,
  blobId: Schema.String,
  threadId: Schema.String,
  mailboxIds: Schema.Record(Schema.String, Schema.Boolean),
  keywords: Schema.Record(Schema.String, Schema.Boolean),
  size: Schema.Int,
  receivedAt: Schema.String,
  messageId: Schema.NullOr(Schema.Array(Schema.String)),
  from: Addresses,
  to: Addresses,
  cc: Addresses,
  replyTo: Addresses,
  subject: Schema.NullOr(Schema.String),
  sentAt: Schema.NullOr(Schema.String),
  hasAttachment: Schema.Boolean,
  preview: Schema.String,
});
/**
 * The decoded type of the {@link Email} schema.
 *
 * @since 0.14.0
 */
export type Email = typeof Email.Type;

const emailProperties = R.keys(Email.fields);

/**
 * A filter condition for {@link query} (RFC 8621 §4.4.1). Dates are UTC
 * RFC 3339 text.
 *
 * @since 0.14.0
 */
export type FilterCondition = {
  readonly inMailbox?: string;
  readonly inMailboxOtherThan?: ReadonlyArray<string>;
  readonly before?: string;
  readonly after?: string;
  readonly minSize?: number;
  readonly maxSize?: number;
  readonly hasKeyword?: string;
  readonly notKeyword?: string;
  readonly hasAttachment?: boolean;
  readonly text?: string;
  readonly from?: string;
  readonly to?: string;
  readonly cc?: string;
  readonly bcc?: string;
  readonly subject?: string;
  readonly body?: string;
};

/**
 * Conditions combined with `AND`, `OR` or `NOT`.
 *
 * @since 0.14.0
 */
export type FilterOperator = {
  readonly operator: "AND" | "OR" | "NOT";
  readonly conditions: ReadonlyArray<Filter>;
};

/**
 * A {@link query} filter.
 *
 * @since 0.14.0
 */
export type Filter = FilterCondition | FilterOperator;

/**
 * One sort key: an email property such as `receivedAt`, descending unless
 * `isAscending`.
 *
 * @since 0.14.0
 */
export type Comparator = {
  readonly property: string;
  readonly isAscending?: boolean;
};

/**
 * Which account a call reads: the session's primary mail account unless
 * `accountId` names another.
 *
 * @since 0.14.0
 */
export interface AccountOptions {
  readonly accountId?: string;
}

/**
 * {@link query}'s options. `limit` is the page size and `position` its
 * offset; `collapseThreads` keeps one email per thread.
 *
 * @since 0.14.0
 */
export interface QueryOptions extends AccountOptions {
  readonly filter?: Filter;
  readonly sort?: ReadonlyArray<Comparator>;
  readonly position?: number;
  readonly limit?: number;
  readonly collapseThreads?: boolean;
}

/**
 * A page of {@link query} results: the emails in order, the `queryState`
 * for `Email/queryChanges`, and `total` when the server counted.
 *
 * @since 0.14.0
 */
export interface QueryResult {
  readonly emails: ReadonlyArray<Email>;
  readonly queryState: string;
  readonly position: number;
  readonly total: Option.Option<number>;
}

/**
 * What changed since a state: ids created, updated and destroyed, the
 * `newState` to ask from next, and `hasMoreChanges` when the server stopped
 * early.
 *
 * @since 0.14.0
 */
export const Changes = Schema.Struct({
  oldState: Schema.String,
  newState: Schema.String,
  hasMoreChanges: Schema.Boolean,
  created: Schema.Array(Schema.String),
  updated: Schema.Array(Schema.String),
  destroyed: Schema.Array(Schema.String),
});
/**
 * The decoded type of the {@link Changes} schema.
 *
 * @since 0.14.0
 */
export type Changes = typeof Changes.Type;

/**
 * A sending identity: the address the server lets this account send from
 * (`*@domain` for any address there).
 *
 * @since 0.14.0
 */
export const Identity = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
});
/**
 * The decoded type of the {@link Identity} schema.
 *
 * @since 0.14.0
 */
export type Identity = typeof Identity.Type;

/**
 * An email's text and HTML bodies, each the body parts joined, `none` where
 * the email has no part of that kind.
 *
 * @since 0.14.0
 */
export interface Bodies {
  readonly id: string;
  readonly text: Option.Option<string>;
  readonly html: Option.Option<string>;
}

const MAIL = [Jmap.capabilities.core, Jmap.capabilities.mail];
const SUBMISSION = [...MAIL, Jmap.capabilities.submission];

const accountOf = (
  client: Jmap.Client,
  options: AccountOptions,
  capability: string = Jmap.capabilities.mail,
): Effect.Effect<string, Jmap.JmapError> =>
  Option.match(Option.fromUndefinedOr(options.accountId), {
    onNone: () => client.accountFor(capability),
    onSome: Effect.succeed,
  });

/** An optional argument, left out of the call when absent. */
const optional = (value?: Schema.Json): Option.Option<Schema.Json> => Option.fromUndefinedOr(value);

const listOf = <A, I>(item: Schema.Codec<A, I>) => Schema.Struct({ list: Schema.Array(item) });

/**
 * Every mailbox of the account.
 *
 * @since 0.14.0
 */
export const mailboxes = Effect.fn("JmapMail.mailboxes")(function* (
  client: Jmap.Client,
  options: AccountOptions = {},
) {
  const accountId = yield* accountOf(client, options);
  const responses = yield* client.call(MAIL, [
    Jmap.invocation("Mailbox/get", { accountId, ids: null }, "m"),
  ]);
  const { list } = yield* Jmap.response(responses, "m", "Mailbox/get", listOf(Mailbox));
  return list;
});

const QueryResponse = Schema.Struct({
  queryState: Schema.String,
  position: Schema.Int,
  ids: Schema.Array(Schema.String),
  total: Schema.optionalKey(Schema.Int),
});

/**
 * One page of emails matching a filter, fetched in one request
 * (`Email/query`, then `Email/get` on its ids by result reference).
 *
 * @since 0.14.0
 */
export const query = Effect.fn("JmapMail.query")(function* (
  client: Jmap.Client,
  options: QueryOptions = {},
) {
  const accountId = yield* accountOf(client, options);
  const args = R.getSomes({
    accountId: Option.some<Schema.Json>(accountId),
    filter: optional(options.filter),
    sort: optional(options.sort),
    position: optional(options.position),
    limit: optional(options.limit),
    collapseThreads: optional(options.collapseThreads),
  });
  const responses = yield* client.call(MAIL, [
    Jmap.invocation("Email/query", args, "q"),
    Jmap.invocation(
      "Email/get",
      { accountId, "#ids": Jmap.ref("q", "Email/query", "/ids"), properties: emailProperties },
      "g",
    ),
  ]);
  const found = yield* Jmap.response(responses, "q", "Email/query", QueryResponse);
  const { list } = yield* Jmap.response(responses, "g", "Email/get", listOf(Email));
  const byId = R.fromEntries(Arr.map(list, (email) => [email.id, email] as const));
  return {
    emails: Arr.getSomes(Arr.map(found.ids, (id) => R.get(byId, id))),
    queryState: found.queryState,
    position: found.position,
    total: Option.fromUndefinedOr(found.total),
  } satisfies QueryResult;
});

/**
 * Emails by id, in the order asked; ids the server doesn't know are left out.
 *
 * @since 0.14.0
 */
export const getEmails = Effect.fn("JmapMail.getEmails")(function* (
  client: Jmap.Client,
  ids: ReadonlyArray<string>,
  options: AccountOptions = {},
) {
  const accountId = yield* accountOf(client, options);
  const responses = yield* client.call(MAIL, [
    Jmap.invocation("Email/get", { accountId, ids, properties: emailProperties }, "g"),
  ]);
  const { list } = yield* Jmap.response(responses, "g", "Email/get", listOf(Email));
  return list;
});

const BodyPart = Schema.Struct({ partId: Schema.NullOr(Schema.String) });
const BodyValue = Schema.Struct({ value: Schema.String });
const WithBodies = Schema.Struct({
  id: Schema.String,
  textBody: Schema.Array(BodyPart),
  htmlBody: Schema.Array(BodyPart),
  bodyValues: Schema.Record(Schema.String, BodyValue),
});

const joined = (
  parts: ReadonlyArray<typeof BodyPart.Type>,
  values: Readonly<Record<string, typeof BodyValue.Type>>,
): Option.Option<string> => {
  const texts = Arr.getSomes(
    Arr.map(parts, (part) =>
      Option.map(
        Option.flatMap(Option.fromNullishOr(part.partId), (id) => R.get(values, id)),
        (value) => value.value,
      ),
    ),
  );
  return Arr.isReadonlyArrayNonEmpty(texts) ? Option.some(Arr.join(texts, "")) : Option.none();
};

/**
 * The decoded text and HTML bodies of emails, by id. A server's `text/plain`
 * alternative for an HTML-only email shows up as its text body.
 *
 * @since 0.14.0
 */
export const getBodies = Effect.fn("JmapMail.getBodies")(function* (
  client: Jmap.Client,
  ids: ReadonlyArray<string>,
  options: AccountOptions = {},
) {
  const accountId = yield* accountOf(client, options);
  const responses = yield* client.call(MAIL, [
    Jmap.invocation(
      "Email/get",
      {
        accountId,
        ids,
        properties: ["id", "textBody", "htmlBody", "bodyValues"],
        fetchTextBodyValues: true,
        fetchHTMLBodyValues: true,
      },
      "b",
    ),
  ]);
  const { list } = yield* Jmap.response(responses, "b", "Email/get", listOf(WithBodies));
  return Arr.map(list, (email): Bodies => ({
    id: email.id,
    text: joined(email.textBody, email.bodyValues),
    html: joined(email.htmlBody, email.bodyValues),
  }));
});

/**
 * What changed in the account's emails since `sinceState` (a `queryState`
 * is not one: use the `state` of an `Email/get`, or a previous `newState`).
 * A state the server no longer knows fails `Method` with type
 * `cannotCalculateChanges`: fetch afresh.
 *
 * @since 0.14.0
 */
export const changes = Effect.fn("JmapMail.changes")(function* (
  client: Jmap.Client,
  sinceState: string,
  options: AccountOptions & { readonly maxChanges?: number } = {},
) {
  const accountId = yield* accountOf(client, options);
  const responses = yield* client.call(MAIL, [
    Jmap.invocation(
      "Email/changes",
      R.getSomes({
        accountId: Option.some<Schema.Json>(accountId),
        sinceState: Option.some<Schema.Json>(sinceState),
        maxChanges: optional(options.maxChanges),
      }),
      "c",
    ),
  ]);
  return yield* Jmap.response(responses, "c", "Email/changes", Changes);
});

/**
 * The account's sending identities.
 *
 * @since 0.14.0
 */
export const identities = Effect.fn("JmapMail.identities")(function* (
  client: Jmap.Client,
  options: AccountOptions = {},
) {
  const accountId = yield* accountOf(client, options, Jmap.capabilities.submission);
  const responses = yield* client.call(SUBMISSION, [
    Jmap.invocation("Identity/get", { accountId, ids: null }, "i"),
  ]);
  const { list } = yield* Jmap.response(responses, "i", "Identity/get", listOf(Identity));
  return list;
});

/**
 * The identity that may send as `address`: one with that exact address, else
 * a `*@domain` wildcard for its domain. Addresses compare case-insensitively.
 *
 * @since 0.14.0
 */
export const identityFor = (
  candidates: ReadonlyArray<Identity>,
  address: string,
): Option.Option<Identity> => {
  const wanted = Str.toLowerCase(address);
  const domain = Arr.last(Str.split(wanted, "@"));
  return Option.orElse(
    Arr.findFirst(candidates, (identity) => Str.toLowerCase(identity.email) === wanted),
    () =>
      Arr.findFirst(candidates, (identity) =>
        Option.exists(domain, (value) => Str.toLowerCase(identity.email) === `*@${value}`),
      ),
  );
};

/**
 * The {@link layerEmailService} options. `messageIdDomain` is the right-hand
 * side of each `Message-ID`, the sender's domain when left out.
 *
 * @since 0.14.0
 */
export interface EmailServiceOptions extends AccountOptions {
  readonly messageIdDomain?: string;
}

const PROVIDER = "jmap";

const record = (outcome: SendOutcome): Effect.Effect<void> =>
  recordSend({ channel: "email", provider: PROVIDER, outcome });

const sendError = (error: Jmap.JmapError): EmailSendError =>
  new EmailSendError({
    provider: PROVIDER,
    message: error.message,
    cause: error,
    reason: Match.value(error.reason).pipe(
      Match.when("Unreachable", (): SendFailureReason => new TransportFailure()),
      Match.when(
        "Protocol",
        (): SendFailureReason =>
          new UnexpectedResponse({ status: Option.getOrElse(error.status, () => 200) }),
      ),
      Match.orElse(
        (): SendFailureReason =>
          new Rejected({
            status: error.status,
            rateLimited:
              Option.contains(error.status, 429) ||
              Option.contains(error.type, "urn:ietf:params:jmap:error:limit"),
          }),
      ),
    ),
  });

const refused = (message: string): EmailSendError =>
  new EmailSendError({ provider: PROVIDER, message, reason: new Refused() });

const SetError = Schema.Struct({ type: Schema.String });
const Created = Schema.Struct({ id: Schema.String });
const SetResponse = Schema.Struct({
  created: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Created))),
  notCreated: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, SetError))),
});

const createdIn = (set: typeof SetResponse.Type, key: string): Option.Option<string> =>
  Option.map(
    Option.flatMap(Option.fromNullishOr(set.created), (created) => R.get(created, key)),
    (entry) => entry.id,
  );

const notCreatedType = (set: typeof SetResponse.Type, key: string): string =>
  Option.getOrElse(
    Option.map(
      Option.flatMap(Option.fromNullishOr(set.notCreated), (failed) => R.get(failed, key)),
      (entry) => entry.type,
    ),
    () => "unknown",
  );

const MailboxRole = Schema.Struct({ id: Schema.String, role: Schema.NullOr(Schema.String) });

const roleMailbox = (
  list: ReadonlyArray<typeof MailboxRole.Type>,
  role: string,
): Option.Option<string> =>
  Option.map(
    Arr.findFirst(list, (mailbox) => mailbox.role === role),
    (mailbox) => mailbox.id,
  );

/**
 * An `EmailService` over the {@link Jmap.JmapClient} in context. Each send
 * serialises the message with `Mime.make`, uploads it, then in one request
 * imports it into Drafts and submits it, moving it to Sent once the server
 * accepts it. The envelope names every `to`, `cc` and `bcc` recipient; `Bcc`
 * never reaches the headers. A submission the server refuses fails with its
 * `SetError` type, and the draft is destroyed.
 *
 * The sender must match one of the account's identities, and the account
 * needs mailboxes with the `drafts` and `sent` roles; otherwise the send is
 * `Refused`. A provider `template` is `Refused` too. JMAP has no idempotency
 * key, so a retried send may arrive twice. `sendBatch` sends one at a time.
 *
 * @since 0.14.0
 */
export const layerEmailService = (
  options: EmailServiceOptions = {},
): Layer.Layer<EmailService, never, Jmap.JmapClient> =>
  Layer.effect(
    EmailService,
    Effect.gen(function* () {
      const client = yield* Jmap.JmapClient;

      const submit = Effect.fn("JmapMail.send", {
        attributes: { "effect_connect.provider": PROVIDER },
      })(function* (message: EmailMessage) {
        const domain = Option.getOrElse(
          Option.orElse(Option.fromUndefinedOr(options.messageIdDomain), () =>
            Arr.last(Str.split(message.from.email, "@")),
          ),
          () => "",
        );
        const mime = yield* Mime.make(message, { messageIdDomain: domain }).pipe(
          Effect.mapError(
            (error) =>
              new EmailSendError({
                provider: PROVIDER,
                message: `The message could not be serialised: ${Arr.join(error.issues, "; ")}`,
                reason: new EncodeFailure(),
                cause: error,
              }),
          ),
        );
        const accountId = yield* Effect.mapError(
          accountOf(client, options, Jmap.capabilities.submission),
          sendError,
        );
        const [blob, setup] = yield* Effect.all(
          [
            client.upload(accountId, mime.bytes, "message/rfc822"),
            client.call(SUBMISSION, [
              Jmap.invocation("Identity/get", { accountId, ids: null }, "i"),
              Jmap.invocation(
                "Mailbox/get",
                { accountId, ids: null, properties: ["id", "role"] },
                "m",
              ),
            ]),
          ],
          { concurrency: 2 },
        ).pipe(Effect.mapError(sendError));
        const { list: known } = yield* Effect.mapError(
          Jmap.response(setup, "i", "Identity/get", listOf(Identity)),
          sendError,
        );
        const { list: boxes } = yield* Effect.mapError(
          Jmap.response(setup, "m", "Mailbox/get", listOf(MailboxRole)),
          sendError,
        );
        const identity = yield* Effect.fromOption(identityFor(known, message.from.email), () =>
          refused("No JMAP identity may send as the message's sender"),
        );
        const drafts = yield* Effect.fromOption(roleMailbox(boxes, "drafts"), () =>
          refused("The JMAP account has no Drafts mailbox"),
        );
        const sent = yield* Effect.fromOption(roleMailbox(boxes, "sent"), () =>
          refused("The JMAP account has no Sent mailbox"),
        );
        const recipients = [...message.to, ...(message.cc ?? []), ...(message.bcc ?? [])];
        const responses = yield* Effect.mapError(
          client.call(SUBMISSION, [
            Jmap.invocation(
              "Email/import",
              {
                accountId,
                emails: {
                  draft: {
                    blobId: blob.blobId,
                    mailboxIds: { [drafts]: true },
                    keywords: { $draft: true, $seen: true },
                  },
                },
              },
              "import",
            ),
            Jmap.invocation(
              "EmailSubmission/set",
              {
                accountId,
                create: {
                  submission: {
                    identityId: identity.id,
                    emailId: "#draft",
                    envelope: {
                      mailFrom: { email: message.from.email, parameters: null },
                      rcptTo: Arr.map(recipients, (recipient) => ({
                        email: recipient.email,
                        parameters: null,
                      })),
                    },
                  },
                },
                onSuccessUpdateEmail: {
                  "#submission": {
                    [`mailboxIds/${drafts}`]: null,
                    [`mailboxIds/${sent}`]: true,
                    "keywords/$draft": null,
                  },
                },
              },
              "submit",
            ),
          ]),
          sendError,
        );
        const imported = yield* Effect.mapError(
          Jmap.response(responses, "import", "Email/import", SetResponse),
          sendError,
        );
        const emailId = yield* Effect.fromOption(
          createdIn(imported, "draft"),
          () =>
            new EmailSendError({
              provider: PROVIDER,
              message: `The JMAP server refused the message: ${notCreatedType(imported, "draft")}`,
              reason: new Rejected({ status: Option.none() }),
            }),
        );
        const submitted = yield* Effect.mapError(
          Jmap.response(responses, "submit", "EmailSubmission/set", SetResponse),
          sendError,
        );
        return yield* Option.match(createdIn(submitted, "submission"), {
          onSome: (id) => Effect.succeed({ id: Option.some(id) } satisfies EmailSendResult),
          onNone: () =>
            Effect.andThen(
              Effect.ignore(
                client.call(SUBMISSION, [
                  Jmap.invocation("Email/set", { accountId, destroy: [emailId] }, "d"),
                ]),
              ),
              Effect.fail(
                new EmailSendError({
                  provider: PROVIDER,
                  message: `The JMAP server refused the submission: ${notCreatedType(submitted, "submission")}`,
                  reason: new Rejected({ status: Option.none() }),
                }),
              ),
            ),
        });
      });

      const send = (message: EmailMessage) =>
        submit(message).pipe(
          Effect.tapError((error) =>
            record(error.reason._tag === "TransportFailure" ? "unreachable" : "rejected"),
          ),
          Effect.tap(() => record("accepted")),
        );

      const sendBatch = (messages: ReadonlyArray<EmailMessage>) =>
        Effect.forEach(messages, send, { concurrency: 1 });

      return { send, sendBatch };
    }),
  );
