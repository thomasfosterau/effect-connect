/** A JMAP client whose requests, after the session, go to a handler at the `fetch` seam. */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Jmap from "../../src/Jmap.ts";

const ORIGIN = "https://jmap.example";

const session = {
  capabilities: {},
  accounts: {},
  primaryAccounts: { [Jmap.capabilities.contacts]: "u1" },
  username: "ada@example.com",
  apiUrl: `${ORIGIN}/api/`,
  downloadUrl: `${ORIGIN}/download/{accountId}/{blobId}/{name}`,
  uploadUrl: `${ORIGIN}/upload/{accountId}/`,
  eventSourceUrl: `${ORIGIN}/events/?types={types}&closeafter={closeafter}&ping={ping}`,
  state: "s0",
};

export const clientOver = (
  handler: (request: Request) => Response | Promise<Response>,
  overrides: Partial<typeof session> = {},
): Effect.Effect<Jmap.Client, Jmap.JmapError> => {
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    return request.url === `${ORIGIN}/session`
      ? Response.json({ ...session, ...overrides })
      : handler(request);
  };
  const client = Jmap.makeClient({
    sessionUrl: `${ORIGIN}/session`,
    authorization: Jmap.bearer(Effect.succeed(Redacted.make("token-1"))),
  });
  const http = FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
  );
  return Effect.scoped(
    Effect.flatMap(Layer.build(http), (context) => Effect.provide(client, context)),
  );
};

type Call = readonly [name: string, args: Schema.JsonObject, id: string];
const Calls = Schema.fromJsonString(
  Schema.Struct({
    methodCalls: Schema.Array(
      Schema.Tuple([Schema.String, Schema.Record(Schema.String, Schema.Json), Schema.String]),
    ),
  }),
);

/** A handler that answers each method call by `answer`, recording what was asked. */
export const methods = (answer: Readonly<Record<string, Schema.JsonObject>>) => {
  const asked: Array<Call> = [];
  const handler = async (request: Request): Promise<Response> => {
    const { methodCalls } = Schema.decodeSync(Calls)(await request.text());
    asked.push(...methodCalls);
    return Response.json({
      sessionState: "s0",
      methodResponses: methodCalls.map(([name, , id]) => [name, answer[name] ?? {}, id]),
    });
  };
  return { asked, handler };
};
