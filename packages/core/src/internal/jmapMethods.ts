/** The standard JMAP methods (RFC 8620 §5) as `JmapMail` and `JmapContacts` call them, whatever the type. */
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Jmap from "../Jmap.ts";

/** The account a call names, else the session's primary one for `capability`. */
export const accountIdOf = (
  client: Jmap.Client,
  options: { readonly accountId?: string },
  capability: string,
): Effect.Effect<string, Jmap.JmapError> =>
  Option.match(Option.fromUndefinedOr(options.accountId), {
    onNone: () => client.accountFor(capability),
    onSome: Effect.succeed,
  });

/** An optional argument, left out of the call when absent. */
export const optional = (value?: Schema.Json): Option.Option<Schema.Json> =>
  Option.fromUndefinedOr(value);

export const listOf = <A, I>(item: Schema.Codec<A, I>) =>
  Schema.Struct({ list: Schema.Array(item) });

/** A `/get` response with the state its objects are at. */
export const statedListOf = <A, I>(item: Schema.Codec<A, I>) =>
  Schema.Struct({ state: Schema.String, list: Schema.Array(item) });

const QueryResponse = Schema.Struct({
  queryState: Schema.String,
  position: Schema.Int,
  ids: Schema.Array(Schema.String),
  total: Schema.optionalKey(Schema.Int),
});

interface Call {
  readonly using: ReadonlyArray<string>;
  /** The JMAP type, such as `Email`. */
  readonly type: string;
  readonly accountId: string;
}

/**
 * One page of a query with its objects, in one request: `/query`, then `/get`
 * on its ids by result reference. An object gone in between is left out.
 */
export const queryPage = <A extends { readonly id: string }, I>(
  client: Jmap.Client,
  options: Call & {
    readonly item: Schema.Codec<A, I>;
    readonly properties: ReadonlyArray<string>;
    readonly query: Readonly<Record<string, Option.Option<Schema.Json>>>;
  },
) =>
  Effect.gen(function* () {
    const { accountId, properties, type, using } = options;
    const responses = yield* client.call(using, [
      Jmap.invocation(`${type}/query`, { accountId, ...Record.getSomes(options.query) }, "q"),
      Jmap.invocation(
        `${type}/get`,
        { accountId, "#ids": Jmap.ref("q", `${type}/query`, "/ids"), properties },
        "g",
      ),
    ]);
    const found = yield* Jmap.response(responses, "q", `${type}/query`, QueryResponse);
    const { list, state } = yield* Jmap.response(
      responses,
      "g",
      `${type}/get`,
      statedListOf(options.item),
    );

    const byId = Record.fromEntries(Array.map(list, (item) => [item.id, item] as const));
    return {
      items: Array.getSomes(Array.map(found.ids, (id) => Record.get(byId, id))),
      queryState: found.queryState,
      state,
      position: found.position,
      total: Option.fromUndefinedOr(found.total),
    };
  });

/** What `/changes` answers for a type since a state. */
export const changesSince = (
  client: Jmap.Client,
  options: Call & {
    readonly sinceState: string;
    readonly maxChanges: Option.Option<Schema.Json>;
  },
): Effect.Effect<Jmap.Changes, Jmap.JmapError> =>
  Effect.gen(function* () {
    const { accountId, maxChanges, sinceState, type, using } = options;
    const responses = yield* client.call(using, [
      Jmap.invocation(
        `${type}/changes`,
        { accountId, sinceState, ...Record.getSomes({ maxChanges }) },
        "c",
      ),
    ]);
    return yield* Jmap.response(responses, "c", `${type}/changes`, Jmap.Changes);
  });
