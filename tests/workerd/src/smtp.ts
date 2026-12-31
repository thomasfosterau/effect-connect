/**
 * SMTP from inside workerd over `cloudflare:sockets`, against the Node server
 * in `smtpServer.js`. Its certificate names `localhost` only, so a connection
 * to `127.0.0.1` has the wrong name and must fail before a credential leaves.
 */
import * as Smtp from "@thomasfosterau/effect-connect/Smtp";
import { CloudflareTcpConnector } from "@thomasfosterau/effect-connect-cloudflare";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

interface Env {
  readonly SMTP_PORT: string;
  readonly SMTPS_PORT: string;
  readonly REPORT_PORT: string;
}

/** A scenario did not behave as a deployed Worker must. */
class Unexpected extends Schema.TaggedError<Unexpected, { readonly brand: unique symbol }>()(
  "Unexpected",
  { message: Schema.String },
) {}

const PASSWORD = "hunter2";

const send = (options: Pick<Smtp.Options, "host" | "security" | "clientName">, port: string) =>
  Smtp.send(
    {
      ...options,
      port: Number(port),
      auth: { mechanism: "plain", username: "ada", password: Redacted.make(PASSWORD) },
      timeout: "5 seconds",
    },
    { from: "ada@example.com", to: ["grace@example.com"] },
    new TextEncoder().encode("Subject: Hi\r\n\r\nHello"),
  ).pipe(Effect.provide(CloudflareTcpConnector.layer({ openTimeout: "5 seconds" })));

/** What the server read in the session that said `EHLO name`. */
const transcript = (env: Env, name: string) =>
  Effect.gen(function* () {
    const response = yield* HttpClient.get(`http://127.0.0.1:${env.REPORT_PORT}/${name}`);
    return yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(yield* response.json);
  }).pipe(Effect.provide(FetchHttpClient.layer));

const SESSION = [
  "tls AUTH PLAIN AGFkYQBodW50ZXIy",
  "tls MAIL FROM:<ada@example.com>",
  "tls RCPT TO:<grace@example.com>",
  "tls DATA",
  "tls Subject: Hi",
  "tls ",
  "tls Hello",
  "tls .",
  "tls QUIT",
];

const saw = (env: Env, name: string, expected: ReadonlyArray<string>) =>
  Effect.flatMap(transcript(env, name), (lines) =>
    Array.join(lines, "\n") === Array.join(expected, "\n")
      ? Effect.void
      : Effect.fail(
          new Unexpected({ message: `${name}: the server read\n${Array.join(lines, "\n")}` }),
        ),
  );

const sendsOverStartTls = (env: Env) =>
  Effect.andThen(
    send({ host: "localhost", security: "starttls", clientName: "starttls" }, env.SMTP_PORT),
    saw(env, "starttls", [
      "plain EHLO starttls",
      "plain STARTTLS",
      "tls EHLO starttls",
      ...SESSION,
    ]),
  );

const sendsOverTls = (env: Env) =>
  Effect.andThen(
    send({ host: "localhost", security: "tls", clientName: "tls" }, env.SMTPS_PORT),
    saw(env, "tls", ["tls EHLO tls", ...SESSION]),
  );

const unreachable = <A, E extends { readonly reason: string }, R>(
  name: string,
  attempt: Effect.Effect<A, E, R>,
) =>
  Effect.flatMap(Effect.flip(attempt), ({ reason }) =>
    reason === "Unreachable"
      ? Effect.void
      : Effect.fail(new Unexpected({ message: `${name}: failed as ${reason}` })),
  );

const refusesWrongName = (env: Env) =>
  Effect.gen(function* () {
    yield* unreachable(
      "wrong name, TLS",
      send({ host: "127.0.0.1", security: "tls", clientName: "wrong-tls" }, env.SMTPS_PORT),
    );
    yield* saw(env, "wrong-tls", []);
    yield* unreachable(
      "wrong name, STARTTLS",
      send(
        { host: "127.0.0.1", security: "starttls", clientName: "wrong-starttls" },
        env.SMTP_PORT,
      ),
    );
    yield* saw(env, "wrong-starttls", ["plain EHLO wrong-starttls", "plain STARTTLS"]);
  });

const failsWhenNothingListens = () =>
  unreachable("nothing listens", send({ host: "localhost", security: "starttls" }, "1"));

const scenario = <E>(run: (env: Env) => Effect.Effect<void, E>) => ({
  test: (_controller: TestController, env: Env) => Effect.runPromise(run(env)),
});

export const startTls = scenario(sendsOverStartTls);
export const implicitTls = scenario(sendsOverTls);
export const wrongName = scenario(refusesWrongName);
export const nothingListens = scenario(failsWhenNothingListens);
