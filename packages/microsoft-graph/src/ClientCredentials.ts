/**
 * An application's own access token from Microsoft Entra ID (the OAuth 2.0
 * client credentials grant with a client secret), cached until shortly
 * before it expires.
 *
 * @module ClientCredentials
 * @since 0.15.0
 */

import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { type EmailSendError, UnexpectedResponse } from "@thomasfosterau/effect-connect/Errors";
import { checkedBaseUrl } from "@thomasfosterau/effect-connect/Http";
import { exchange, failure, SPAN } from "./internal/exchange.ts";

/**
 * Microsoft Entra ID's global sign-in host.
 *
 * @since 0.15.0
 */
export const DEFAULT_LOGIN_URL = "https://login.microsoftonline.com";

/**
 * The scope a token is asked for by default: every application permission
 * granted to the app on the global Microsoft Graph.
 *
 * @since 0.15.0
 */
export const DEFAULT_SCOPE = "https://graph.microsoft.com/.default";

/**
 * What {@link make} takes: the app registration's tenant (its id or a
 * verified domain), client id and client secret.
 *
 * @since 0.15.0
 */
export interface ClientCredentialsInput {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
  /**
   * The sign-in host, without a trailing slash: {@link DEFAULT_LOGIN_URL}, or
   * a national cloud's. The client secret is sent there, so it must never
   * come from request input or the environment. {@link make} dies unless it
   * is `https:` (or `http:` on a loopback host).
   */
  readonly loginUrl?: string;
  /** The scope, {@link DEFAULT_SCOPE} unless the Graph host is a national cloud's. */
  readonly scope?: string;
  /** The maximum time for one token request, its response body included. No timeout by default. */
  readonly timeout?: Duration.Input;
}

const TokenResponse = Schema.Struct({
  access_token: Schema.Redacted(Schema.NonEmptyString),
  expires_in: Schema.Finite,
});

/** How long before its expiry a token stops being reused, so none expires on the way to Graph. */
const EXPIRY_MARGIN = Duration.minutes(5);

/** The app's token, as the one entry of a cache whose lookup requests it. */
const tokenCache = Effect.fnUntraced(function* (input: ClientCredentialsInput) {
  const http = yield* HttpClient.HttpClient;
  const loginUrl = yield* checkedBaseUrl(input.loginUrl ?? DEFAULT_LOGIN_URL);
  const url = `${loginUrl}/${encodeURIComponent(input.tenantId)}/oauth2/v2.0/token`;

  const requestToken = Effect.fn(
    "MicrosoftGraph.requestToken",
    SPAN,
  )(function* () {
    const clientSecret = Redacted.value(input.clientSecret);
    const request = HttpClientRequest.post(url, { acceptJson: true }).pipe(
      HttpClientRequest.bodyUrlParams({
        grant_type: "client_credentials",
        client_id: input.clientId,
        client_secret: clientSecret,
        scope: input.scope ?? DEFAULT_SCOPE,
      }),
    );
    return yield* exchange(http, request, {
      service: "Microsoft Entra",
      rejected: "Microsoft Entra refused the token request",
      secrets: [clientSecret],
      timeout: Option.fromUndefinedOr(input.timeout),
      read: (response) =>
        HttpClientResponse.schemaBodyJson(TokenResponse)(response).pipe(
          // The parse failure can quote the body, which holds the token, so it is not a cause.
          Effect.mapError(() =>
            failure(
              `Microsoft Entra answered ${response.status} with an unexpected body`,
              new UnexpectedResponse({ status: response.status }),
            ),
          ),
        ),
    });
  });

  return yield* Cache.makeWith(requestToken, {
    capacity: 1,
    timeToLive: Exit.match({
      onFailure: () => Duration.zero,
      onSuccess: (token) => Duration.subtract(Duration.seconds(token.expires_in), EXPIRY_MARGIN),
    }),
  });
});

/**
 * An effect that answers the app's access token: the first run requests one,
 * later runs reuse it until five minutes before it expires, and concurrent
 * runs share one request. A failure isn't cached. It fails with the
 * `EmailSendError` the send then fails with, whose message never holds the
 * client secret.
 *
 * @example
 * ```ts
 * import * as assert from "node:assert";
 * import * as Effect from "effect/Effect";
 * import * as Redacted from "effect/Redacted";
 * import { HttpClient, HttpClientResponse } from "effect/http";
 * import { ClientCredentials } from "@thomasfosterau/effect-connect-microsoft-graph";
 *
 * // Stands in for Microsoft Entra ID.
 * const entra = HttpClient.make((request) =>
 *   Effect.succeed(
 *     HttpClientResponse.fromWeb(request, Response.json({ access_token: "eyJ0", expires_in: 3599 })),
 *   ),
 * );
 *
 * const token = await Effect.runPromise(
 *   Effect.flatten(
 *     ClientCredentials.make({
 *       tenantId: "contoso.example",
 *       clientId: "00000000-0000-0000-0000-000000000000",
 *       clientSecret: Redacted.make("secret"),
 *     }),
 *   ).pipe(Effect.provideService(HttpClient.HttpClient, entra)),
 * );
 * assert.strictEqual(Redacted.value(token), "eyJ0");
 * ```
 *
 * @since 0.15.0
 */
export const make = (
  input: ClientCredentialsInput,
): Effect.Effect<Effect.Effect<Redacted.Redacted, EmailSendError>, never, HttpClient.HttpClient> =>
  Effect.map(tokenCache(input), (cache) =>
    Effect.map(Cache.get(cache, "token"), (token) => token.access_token),
  );
