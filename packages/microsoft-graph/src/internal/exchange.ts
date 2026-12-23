import * as Effect from "effect/Effect";
import type * as Duration from "effect/Duration";
import type * as Option from "effect/Option";
import type * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  EmailSendError,
  type SendFailureReason,
  TransportFailure,
} from "@thomasfosterau/effect-connect/Errors";
import {
  describeHttpErrorWithoutUrl,
  isSuccessStatus,
  refuseRedirects,
  rejectedReason,
  rejectionMessage,
  requestFailureReason,
  withTimeout,
} from "@thomasfosterau/effect-connect/Http";

export const PROVIDER = "microsoft-graph";

/** What every request span carries: the provider, never a mailbox, recipient, subject or body. */
export const SPAN = { attributes: { "effect_connect.provider": PROVIDER } };

export const failure = (message: string, reason: SendFailureReason): EmailSendError =>
  new EmailSendError({ provider: PROVIDER, message, reason });

export interface ExchangeOptions<A> {
  /** Who answers, as a message starts: `<service> was unreachable: …`. */
  readonly service: string;
  /** How a non-2xx message starts: `<rejected>: <status> …`. */
  readonly rejected: string;
  readonly secrets: ReadonlyArray<string>;
  readonly timeout: Option.Option<Duration.Input>;
  readonly read: (
    response: HttpClientResponse.HttpClientResponse,
  ) => Effect.Effect<A, EmailSendError>;
}

/**
 * One request under the core's transport rules, with `read` applied to a 2xx
 * inside the timeout. The `HttpClientError` is never attached as a cause: a
 * token request's body holds the client secret, and a send's URL the mailbox.
 */
export const exchange = <A>(
  http: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
  options: ExchangeOptions<A>,
): Effect.Effect<A, EmailSendError> =>
  Effect.gen(function* () {
    const response = yield* http.execute(request).pipe(
      refuseRedirects,
      Effect.mapError((error) =>
        failure(
          `${options.service} was unreachable: ${describeHttpErrorWithoutUrl(error, options.secrets)}`,
          requestFailureReason(error),
        ),
      ),
    );
    yield* Effect.annotateCurrentSpan("http.response.status_code", response.status);
    if (!isSuccessStatus(response.status)) {
      const message = yield* rejectionMessage(response, options.rejected, options.secrets);
      return yield* failure(message, yield* rejectedReason(response));
    }
    return yield* options.read(response);
  }).pipe(
    withTimeout(options.timeout),
    Effect.catchTag("TimeoutError", (cause) =>
      Effect.fail(
        failure(`${options.service} was unreachable: ${cause.message}`, new TransportFailure()),
      ),
    ),
  );
