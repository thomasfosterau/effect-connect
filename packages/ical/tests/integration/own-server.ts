/**
 * This package's own server with a store in memory, as an `HttpClient` that
 * asks it without a network. Its users are `me` and `you`, whose password is
 * `secret`.
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as DavServer from "../../src/DavServer.ts";
import * as DavStorage from "../../src/DavStorage.ts";

const askForPassword = HttpServerResponse.empty({
  status: 401,
  headers: { "www-authenticate": 'Basic realm="Integration"' },
});

const respond = Effect.flatMap(HttpServerRequest.HttpServerRequest, ({ headers }) =>
  Option.match(
    Array.findFirst(
      ["me", "you"],
      (id) => headers["authorization"] === `Basic ${btoa(`${id}:secret`)}`,
    ),
    {
      onNone: () => Effect.succeed(askForPassword),
      onSome: (id) =>
        DavServer.respond({ path: "/", user: { id, addresses: [`mailto:${id}@example.com`] } }),
    },
  ),
);

const { handler } = HttpRouter.toWebHandler(
  Layer.mergeAll(HttpRouter.add("*", "/*", respond), DavServer.wellKnown("/")).pipe(
    HttpRouter.provideRequest(DavStorage.layerMemory),
  ),
  { disableLogger: true },
);

export const client = HttpClient.make((request) =>
  HttpClientRequest.toWeb(request).pipe(
    Effect.flatMap((sent) => Effect.tryPromise({ try: () => handler(sent), catch: String })),
    Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
    Effect.orDie,
  ),
);
