/**
 * A `WebDav` service over a stub `HttpClient` with one canned response, for
 * the tests of the clients on top of it.
 */

import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import { assert } from "vite-plus/test";
import * as WebDav from "../../src/WebDav.ts";
import { runTest } from "./effect.ts";

export const origin = "https://dav.example.com";

/** What a request gets: a response, or the error that `fetch` rejects with. */
type Answer = Response | Error;

/** Runs an operation against a server that answers with these in turn, and gives what was sent. */
const run = async <A, E>(
  responses: Answer | ReadonlyArray<Answer>,
  operation: Effect.Effect<A, E, WebDav.WebDav>,
) => {
  const sent: Array<{
    readonly method: string;
    readonly url: string;
    readonly headers: { readonly [name: string]: string };
    readonly body: string;
  }> = [];
  const client = HttpClient.make((request) =>
    Effect.suspend(() => {
      const answer = [responses].flat()[sent.length] ?? new Response("", { status: 500 });
      sent.push({
        method: request.method,
        url: request.url,
        headers: { ...request.headers },
        body: Predicate.isTagged(request.body, "Raw") ? String(request.body.body) : "",
      });
      return Predicate.isError(answer)
        ? Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request, cause: answer }),
            }),
          )
        : Effect.succeed(HttpClientResponse.fromWeb(request, answer));
    }),
  );
  const result = await runTest(
    operation.pipe(
      Effect.provideServiceEffect(WebDav.WebDav, WebDav.make({ baseUrl: origin })),
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.result,
    ),
  );
  return { result, sent };
};

export const succeed = async <A, E>(
  responses: Answer | ReadonlyArray<Answer>,
  operation: Effect.Effect<A, E, WebDav.WebDav>,
) => {
  const { result, sent } = await run(responses, operation);
  assert(Result.isSuccess(result));
  return { value: result.success, sent };
};

export const fail = async <A, E>(
  responses: Answer | ReadonlyArray<Answer>,
  operation: Effect.Effect<A, E, WebDav.WebDav>,
) => {
  const { result, sent } = await run(responses, operation);
  assert(Result.isFailure(result));
  return { error: result.failure, sent };
};

export const multistatus = (body: string) =>
  new Response(
    `<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:R="urn:ietf:params:xml:ns:carddav" xmlns:A="http://apple.com/ns/ical/" xmlns:S="http://calendarserver.org/ns/">${body}</multistatus>`,
    { status: 207 },
  );

export const found = (href: string, props: string, status = "200 OK") =>
  `<response><href>${href}</href><propstat><prop>${props}</prop><status>HTTP/1.1 ${status}</status></propstat></response>`;

export const refused = (href: string, status: string) =>
  `<response><href>${href}</href><status>HTTP/1.1 ${status}</status></response>`;
