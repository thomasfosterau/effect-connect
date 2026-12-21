// A WebDAV client over canned answers at the `fetch` seam, for the CalDAV and CardDAV suites.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as WebDavClient from "../../src/WebDavClient.ts";

export interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: string;
}

export type Answer = (request: Seen) => Response;

interface State {
  answers: Readonly<Record<string, Answer>>;
  seen: Array<Seen>;
}

const state: State = { answers: {}, seen: [] };

const fetch: typeof globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const entry = {
    method: request.method,
    path: decodeURIComponent(url.pathname),
    headers: request.headers,
    body: await request.text(),
  };
  state.seen.push(entry);
  const answer = state.answers[`${entry.method} ${entry.path}`];
  return answer === undefined ? new Response(null, { status: 404 }) : answer(entry);
};

/** The HTTP client every request of a suite goes through. */
export const http = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
);

/** A multistatus whose `C:` prefix is `namespace`. */
export const multistatusIn = (namespace: string) => (inner: string) =>
  new Response(`<D:multistatus xmlns:D="DAV:" xmlns:C="${namespace}">${inner}</D:multistatus>`, {
    status: 207,
  });

/** One `200 OK` member. */
export const ok = (href: string, props: string) =>
  `<D:response><D:href>${href}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;

export const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export const created: Answer = () => new Response(null, { status: 201 });

/** Canned answers keyed by `METHOD path` for the next requests, which are recorded afresh. */
export const harness = (origin: string, answers: Readonly<Record<string, Answer>>) => {
  const seen: Array<Seen> = [];
  state.answers = answers;
  state.seen = seen;
  const run = <A, E, R>(use: (client: WebDavClient.Client) => Effect.Effect<A, E, R>) =>
    Effect.flatMap(
      WebDavClient.makeClient({
        baseUrl: origin,
        authorization: WebDavClient.basic("ada", Redacted.make("app-password")),
      }),
      use,
    );
  return { seen, run };
};

export const reasonOf = <A, R>(effect: Effect.Effect<A, WebDavClient.WebDavError, R>) =>
  Effect.match(effect, { onFailure: (error) => error.reason, onSuccess: () => "succeeded" });
