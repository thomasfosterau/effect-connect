# @thomasfosterau/effect-connect-microsoft-graph

The Microsoft Graph email provider: `POST /v1.0/me/sendMail` or `/v1.0/users/{user}/sendMail` over `effect/http`, no SDK. Sending only.

## Boundary

Imports the core only; never another provider.

## Invariants

- **`index.ts` only re-exports modules as namespaces**: `MicrosoftGraph` (mapping, layers, `noop`, resolver) and `ClientCredentials` (the Entra token). `internal/exchange.ts` is the one place either makes a request.
- **Literal hosts by default** (`DEFAULT_BASE_URL`, `DEFAULT_LOGIN_URL`). `baseUrl` and `loginUrl` are for national clouds and test stubs, never request input or an env binding, and `checkedBaseUrl` checks both.
- **Redirects are refused on the token request too**: it carries the client secret. `tests/workerd` proves the send's under the real runtime.
- **No `HttpClientError` or parse failure is a `cause`**: a token request's body holds the client secret, its response the token, and a send's URL the mailbox.
- **What Graph can't send is refused before the token is asked for** (`refusalOf`): a `template`, no body, a custom header without `x-`, more than five of them.
- **Tokens are reused until five minutes before they expire**; a failed request isn't cached. A caller's `accessToken` effect runs before every send and is never cached here.
- **A 202 has no message id**, so `id` is `none`; its body is discarded.
- **`sendBatch` sends one message at a time**, stopping at the first failure: Exchange allows few concurrent requests per mailbox.
- **`noop` succeeds with `dropped: true` and logs the subject only.** Safe only while the mail is advisory.
