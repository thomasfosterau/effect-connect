import type * as HttpMethod from "effect/http/HttpMethod";

/**
 * A WebDAV method (`PROPFIND`, `MKCOL`, `REPORT`, …) as an `HttpMethod`.
 * Effect's union names only the methods of RFC 9110, but `fetch` (workerd's
 * included) sends any token method as given, and the client executes every
 * request through it.
 */
export const davMethod = (name: string): HttpMethod.HttpMethod =>
  // SAFETY: every request goes through `fetch`, which sends any token method.
  name as unknown as HttpMethod.HttpMethod;
