/**
 * `DavAuth`: which requests are signed in and which never are, what each
 * scheme does after a 401, and the Digest responses of RFC 7616's examples.
 * Integration tests with a stub `HttpClient`.
 */

import * as Array from "effect/Array";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { assert, describe, expect, it } from "vite-plus/test";
import * as DavAuth from "../src/DavAuth.ts";
import { runTest } from "./helpers/effect.ts";

const url = "https://dav.example.com/cal/";

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly authorization: string;
  readonly body: string;
}

/** A response, which may come from another URL than the request, as after a redirect in `fetch`. */
interface Answer {
  readonly status: number;
  readonly challenge?: string;
  readonly from?: string;
}

const ok: Answer = { status: 200 };
const denied = (challenge: string, from?: string): Answer =>
  from === undefined ? { status: 401, challenge } : { status: 401, challenge, from };

const respond = ({ status, challenge, from }: Answer): Response => {
  const response = new Response("", {
    status,
    headers: challenge === undefined ? {} : { "www-authenticate": challenge },
  });
  return from === undefined ? response : Object.defineProperty(response, "url", { value: from });
};

const get = (at = url) => HttpClientRequest.get(at);

/** Sends requests in turn through a signed-in client that gets these answers. */
const run = async <E>(
  signIn: Effect.Effect<DavAuth.SignIn, E>,
  requests: ReadonlyArray<HttpClientRequest.HttpClientRequest>,
  answers: ReadonlyArray<Answer>,
) => {
  const sent: Array<Sent> = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const answer = answers[sent.length];
      assert(answer !== undefined);
      sent.push({
        method: request.method,
        url: request.url,
        authorization: request.headers["authorization"] ?? "",
        body: Predicate.isTagged(request.body, "Raw") ? String(request.body.body) : "",
      });
      return HttpClientResponse.fromWeb(request, respond(answer));
    }),
  );
  const result = await runTest(
    Effect.flatMap(signIn, (transform) =>
      Effect.forEach(requests, (request) => transform(client).execute(request), { concurrency: 1 }),
    ).pipe(Effect.map(Array.map(({ status }) => status)), Effect.result),
  );
  return { result, sent, authorizations: Array.map(sent, ({ authorization }) => authorization) };
};

const basicOf = (credentials: string) => `Basic ${Base64.encode(credentials)}`;

const credentials = { username: "me", password: Redacted.make("pässword"), hosts: ["example.com"] };
const basic = Effect.succeed(DavAuth.basic(credentials));
const signedIn = basicOf("me:pässword");

describe("hosts", () => {
  it.each([
    ["https://example.com/", true],
    ["https://dav.example.com:8443/", true],
    ["https://DAV.Example.com/", true],
    ["http://dav.example.com/", false],
    ["https://notexample.com/", false],
    ["https://example.com.evil.example/", false],
    ["https://example.com@evil.example/", false],
  ])("signs in to %s: %s", async (at, isSignedIn) => {
    const { authorizations } = await run(basic, [get(at)], [ok]);
    expect(authorizations).toEqual([isSignedIn ? signedIn : ""]);
  });

  it.each([
    ["http://localhost:5232/cal/", true],
    ["http://localhost/", false],
    ["https://localhost:5232/", false],
    ["http://sub.localhost:5232/", false],
  ])("with an origin, signs in to %s: %s", async (at, isSignedIn) => {
    const signIn = DavAuth.basic({ ...credentials, hosts: ["http://localhost:5232"] });
    const { authorizations } = await run(Effect.succeed(signIn), [get(at)], [ok]);
    expect(authorizations).toEqual([isSignedIn ? signedIn : ""]);
  });

  it("does not answer a 401 from another host", async () => {
    const { result, sent } = await run(
      basic,
      [get(), get("https://evil.example/")],
      [denied("Basic", "https://evil.example/"), denied("Basic")],
    );
    expect(result).toEqual(Result.succeed([401, 401]));
    expect(sent).toHaveLength(2);
  });
});

describe("basic", () => {
  it("does not repeat a password that was refused", async () => {
    const { result, sent } = await run(basic, [get()], [denied("Basic")]);
    expect(result).toEqual(Result.succeed([401]));
    expect(sent).toHaveLength(1);
  });

  it("can wait until the server asks for it", async () => {
    const signIn = DavAuth.basic({ ...credentials, isPreemptive: false });
    const asked = await run(
      Effect.succeed(signIn),
      [get()],
      [denied('Negotiate YWJj==, , Basic realm="a, \\"b\\" = c", charset="UTF-8"'), ok],
    );
    expect(asked.authorizations).toEqual(["", signedIn]);
    const other = await run(Effect.succeed(signIn), [get()], [denied('Digest realm="Basic"')]);
    expect(other.authorizations).toEqual([""]);
    const malformed = await run(Effect.succeed(signIn), [get()], [denied('Basic realm="a')]);
    expect(malformed.authorizations).toEqual([""]);
  });

  it("signs in again where a redirect led to another trusted host", async () => {
    const from = "https://p42.example.com/cal/?a=1";
    const { sent } = await run(
      basic,
      [
        HttpClientRequest.makeWith(
          "PROPFIND",
          url,
          get().urlParams,
          get().hash,
          get().headers,
          HttpBody.raw("<propfind/>"),
        ),
      ],
      [denied("Basic", from), ok],
    );
    expect(sent[1]).toEqual({
      method: "PROPFIND",
      url: from,
      authorization: signedIn,
      body: "<propfind/>",
    });
  });

  it("does not write to where a redirect led", async () => {
    const { sent } = await run(
      basic,
      [HttpClientRequest.put(url)],
      [denied("Basic", "https://p42.example.com/cal/")],
    );
    expect(sent).toHaveLength(1);
  });
});

const token = (value: string) => Effect.succeed(Redacted.make(value));

describe("bearer", () => {
  it("refreshes a token that was refused, once", async () => {
    const signIn = DavAuth.bearer({
      hosts: ["example.com"],
      token: token("1"),
      refresh: token("2"),
    });
    const refreshed = await run(Effect.succeed(signIn), [get()], [denied("Bearer"), ok]);
    expect(refreshed.authorizations).toEqual(["Bearer 1", "Bearer 2"]);
    const refused = await run(
      Effect.succeed(signIn),
      [get()],
      [denied("Bearer"), denied("Bearer")],
    );
    expect(refused.result).toEqual(Result.succeed([401]));
  });

  it("does not refresh when a redirect dropped the token", async () => {
    const signIn = DavAuth.bearer({
      hosts: ["example.com"],
      token: token("1"),
      refresh: token("2"),
    });
    const { authorizations } = await run(
      Effect.succeed(signIn),
      [get()],
      [denied("Bearer", "https://p42.example.com/"), ok],
    );
    expect(authorizations).toEqual(["Bearer 1", "Bearer 1"]);
  });

  it("fails without sending anything when there is no token", async () => {
    class SignedOut extends Schema.TaggedError<SignedOut, { readonly brand: unique symbol }>()(
      "SignedOut",
      {},
    ) {}
    const signIn = DavAuth.bearer({
      hosts: ["example.com"],
      token: Effect.fail(new SignedOut()),
      refresh: token("2"),
    });
    const { result, sent } = await run(Effect.succeed(signIn), [get()], []);
    expect(sent).toHaveLength(0);
    assert(Result.isFailure(result));
    expect(result.failure).toMatchObject({
      _tag: "HttpClientError",
      reason: { _tag: "TransportError", cause: { _tag: "SignedOut" } },
    });
  });
});

describe("digest", () => {
  // The example of RFC 7616 §3.9.1.
  const cnonce = "f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ";
  const nonce = "7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v";
  const opaque = "FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS";
  const offer = (algorithm: string) =>
    `Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=${algorithm}, nonce="${nonce}", opaque="${opaque}"`;
  const page = "http://www.example.org/dir/index.html";

  const digest = (options: Partial<Parameters<typeof DavAuth.digest>[0]> = {}) =>
    Effect.gen(function* () {
      const services = yield* Layer.build(
        Layer.merge(
          Digest.layerWebCrypto,
          Layer.mock(SecureRandom.SecureRandom)({
            randomBytes: () => Effect.orDie(Effect.fromResult(Base64.decode(cnonce))),
          }),
        ),
      );
      return yield* Effect.provideContext(
        DavAuth.digest({
          username: "Mufasa",
          password: Redacted.make("Circle of Life"),
          hosts: ["http://www.example.org"],
          ...options,
        }),
        services,
      );
    }).pipe(Effect.scoped);

  it("answers the best algorithm on offer, as in the RFC's example", async () => {
    const { result, authorizations } = await run(
      digest(),
      [get(page)],
      [denied(`${offer("MD5")}, ${offer("SHA-256")}`), ok],
    );
    expect(result).toEqual(Result.succeed([200]));
    expect(authorizations).toEqual([
      "",
      `Digest username="Mufasa", realm="http-auth@example.org", nonce="${nonce}", uri="/dir/index.html", response="753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1", algorithm=SHA-256, opaque="${opaque}", qop=auth, nc=00000001, cnonce="${cnonce}"`,
    ]);
  });

  it("answers MD5 only when that is allowed", async () => {
    const refused = await run(digest(), [get(page)], [denied(offer("MD5"))]);
    expect(refused.result).toEqual(Result.succeed([401]));
    const allowed = await run(digest({ allowMd5: true }), [get(page)], [denied(offer("MD5")), ok]);
    expect(allowed.authorizations[1]).toContain('response="8ca523f5e9506fed4657c9700eebdbec"');
  });

  it("answers a server of RFC 2069, without qop or algorithm", async () => {
    // The example of RFC 2069 §2.4, with the response of its erratum 749.
    const { authorizations } = await run(
      digest({ password: Redacted.make("CircleOfLife"), allowMd5: true }),
      [get(page)],
      [denied('Digest realm="testrealm@host.com", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093"'), ok],
    );
    expect(authorizations[1]).toBe(
      'Digest username="Mufasa", realm="testrealm@host.com", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", uri="/dir/index.html", response="1949323746fe6a43ef61f9606e7febea"',
    );
  });

  it("signs in the next request at once, and counts the uses of the nonce", async () => {
    const { result, authorizations } = await run(
      digest(),
      [get(page), get(page), get(page)],
      [denied(offer("SHA-256")), ok, ok, denied(offer("SHA-256").replace(nonce, "new")), ok],
    );
    expect(result).toEqual(Result.succeed([200, 200, 200]));
    expect(
      Array.map(authorizations, (value) => /nonce="(.{3}).*nc=0*(\d)/.exec(value)?.slice(1)),
    ).toEqual([undefined, ["7yp", "1"], ["7yp", "2"], ["7yp", "3"], ["new", "1"]]);
  });

  it("stops after one refused answer", async () => {
    const { result, sent } = await run(
      digest(),
      [get(page)],
      [denied(offer("SHA-256")), denied(offer("SHA-256"))],
    );
    expect(result).toEqual(Result.succeed([401]));
    expect(sent).toHaveLength(2);
  });

  it.each([
    ["a user name that is not ASCII", "Jäsøn Doe", "", "username*=UTF-8''J%C3%A4s%C3%B8n%20Doe"],
    ["a user name with a quote", 'a"b\\c', "", 'username="a\\"b\\\\c"'],
    [
      "a hashed user name",
      "Mufasa",
      ", userhash=true",
      'username="a947aad205e80e429958a387394944c6b496301e79f89d35a4cc23b6ee12b5b6"',
    ],
    [
      "a session key",
      "Mufasa",
      "-sess",
      'response="2fd51b3a77ad75bad6afad6003e818d767133c46d9e2749e7f5232ae1ea3efd7", algorithm=SHA-256-sess',
    ],
  ])("sends %s", async (_, username, suffix, expected) => {
    const { authorizations } = await run(
      digest({ username }),
      [get(page)],
      [denied(offer(`SHA-256${suffix}`)), ok],
    );
    expect(authorizations[1]).toContain(expected);
  });

  it.each([
    ["an unknown algorithm", offer("SHA-512-256")],
    ["only auth-int", offer("SHA-256").replace("auth, auth-int", "auth-int")],
    ["no nonce", 'Digest realm="a", algorithm=SHA-256'],
    ["another scheme", "Basic"],
  ])("does not answer %s", async (_, challenge) => {
    const { authorizations } = await run(digest(), [get(page)], [denied(challenge)]);
    expect(authorizations).toEqual([""]);
  });
});
