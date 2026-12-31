/**
 * The Worker under test: each exported `test` handler runs one Resend,
 * Microsoft Graph (after its token request) or Twilio send, and one Web Push send (WebCrypto ECDH, HKDF, AES-GCM and an
 * ES256 VAPID token), through that provider's `resolveTransport(env)`, the call a deployed Worker makes, inside
 * workerd. Every outbound `fetch` is routed to the stub origin (`origin.js`),
 * which answers with the status named in the bearer credential and counts
 * the requests it saw for it. One more renders an email template, whose
 * locale handling leans on `Intl`, which Workers ships its own build of,
 * one renders a React Email component through react-dom's server build, and
 * one compiles MJML through mjml-browser.
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import {
  Email,
  EmailHtml,
  EmailService,
  EmailTemplate,
  Errors,
  Push,
  PushService,
  Sms,
  SmsService,
} from "@thomasfosterau/effect-connect";
import { Resend } from "@thomasfosterau/effect-connect-resend";
import { MicrosoftGraph } from "@thomasfosterau/effect-connect-microsoft-graph";
import { Twilio } from "@thomasfosterau/effect-connect-twilio";
import { WebPush } from "@thomasfosterau/effect-connect-webpush";
import { L10n } from "@thomasfosterau/effect-connect-l10n";
import { Mjml } from "@thomasfosterau/effect-connect-mjml";
import { ReactEmail } from "@thomasfosterau/effect-connect-react-email";
import * as DavStore from "@thomasfosterau/effect-connect/DavStore";
import * as WebDavClient from "@thomasfosterau/effect-connect/WebDavClient";
import * as CalDav from "@thomasfosterau/effect-connect/CalDav";
import * as IcalCalDav from "@thomasfosterau/effect-ical/CalDav";
import type { DavXmlError } from "@thomasfosterau/effect-ical/DavXml";
import * as IcalWebDav from "@thomasfosterau/effect-ical/WebDav";
import * as Jmap from "@thomasfosterau/effect-connect/Jmap";
import * as JmapMail from "@thomasfosterau/effect-connect/JmapMail";
import * as CardDav from "@thomasfosterau/effect-connect/CardDav";
import * as ICalendar from "@thomasfosterau/effect-connect/ICalendar";
import * as VCard from "@thomasfosterau/effect-connect/VCard";
import * as WebDavServer from "@thomasfosterau/effect-connect/WebDavServer";
import * as HttpRouter from "effect/http/HttpRouter";
import { createElement } from "react";

/** The stub origin, bound as a service so a test can ask it what it saw. */
interface Origin {
  readonly fetch: (url: string) => Promise<Response>;
}

interface Env {
  readonly ORIGIN: Origin;
}

/** A scenario did not behave as a deployed Worker must. */
class Unexpected extends Schema.TaggedError<Unexpected, { readonly brand: unique symbol }>()(
  "Unexpected",
  { message: Schema.String },
) {}

const expectThat = (holds: boolean, message: string): Effect.Effect<void, Unexpected> =>
  holds ? Effect.void : Effect.fail(new Unexpected({ message }));

const emailMessage = Schema.decodeSync(Email.EmailMessage)({
  from: { email: "noreply@example.test", name: "Example, Inc." },
  to: [{ email: "reader@example.test", name: 'a, b "c" <c@d.e>' }],
  subject: "workerd",
  text: "sent from inside workerd",
});

/** One send with a credential that tells the origin which status to answer. */
const sendAnswered = (status: number) =>
  EmailService.send(emailMessage).pipe(
    Effect.provide(Resend.resolveTransport({ RESEND_API_KEY: `status-${String(status)}` })),
  );

const sendResendTimeout = (key: string) =>
  EmailService.send(emailMessage).pipe(
    Effect.provide(
      Resend.layer({ apiKey: Redacted.make(key), timeout: "20 millis" }).pipe(
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
  );

/** One Microsoft Graph send with client credentials, whose secret (the origin's token) names the status to answer. */
const graphAnswered = (status: number) =>
  EmailService.send(emailMessage).pipe(
    Effect.provide(
      MicrosoftGraph.resolveTransport({
        MICROSOFT_GRAPH_TENANT_ID: "tenant",
        MICROSOFT_GRAPH_CLIENT_ID: "client",
        MICROSOFT_GRAPH_CLIENT_SECRET: `graph-status-${String(status)}`,
        MICROSOFT_GRAPH_USER: "noreply@example.test",
      }),
    ),
  );

const smsMessage = Schema.decodeSync(Sms.SmsMessage)({
  to: "+61412345678",
  from: "workerd",
  body: "sent from inside workerd",
});

/** One Twilio send whose auth token tells the origin which status to answer. */
const smsAnswered = (status: number) =>
  SmsService.sendSms(smsMessage).pipe(
    Effect.provide(
      Twilio.resolveTransport({
        TWILIO_ACCOUNT_SID: "AC_workerd",
        TWILIO_AUTH_TOKEN: `sms-status-${String(status)}`,
      }),
    ),
  );

const sendTwilioTimeout = (key: string) =>
  SmsService.sendSms(smsMessage).pipe(
    Effect.provide(
      Twilio.layer({
        accountSid: "AC_workerd",
        authToken: Redacted.make(key),
        from: "workerd",
        timeout: "20 millis",
      }).pipe(Layer.provide(FetchHttpClient.layer)),
    ),
  );

const VAPID_PUBLIC_KEY =
  "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const VAPID_PRIVATE_KEY = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";

const pushMessage = (endpoint: string): Push.PushMessage =>
  Schema.decodeSync(Push.PushMessage)({
    subscription: {
      endpoint,
      keys: {
        p256dh:
          "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        auth: "BTBZMqHH6r4Tts7J_aSIgg",
      },
    },
    payload: "sent from inside workerd",
    urgency: "high",
  });

/** One Web Push send, to an endpoint whose last segment tells the origin which status to answer. */
const pushAnswered = (status: number) =>
  PushService.sendPush(
    pushMessage(`https://push.example.test/push/push-status-${String(status)}`),
  ).pipe(
    Effect.provide(
      WebPush.resolveTransport({
        VAPID_PUBLIC_KEY,
        VAPID_PRIVATE_KEY,
        VAPID_SUBJECT: "mailto:push@example.test",
      }),
    ),
  );

const sendPushTimeout = (key: string) =>
  PushService.sendPush(pushMessage(`https://push.example.test/push/${key}`)).pipe(
    Effect.provide(
      WebPush.layer({
        vapid: {
          publicKey: VAPID_PUBLIC_KEY,
          privateKey: Redacted.make(VAPID_PRIVATE_KEY),
          subject: "mailto:push@example.test",
        },
        timeout: "20 millis",
      }).pipe(Layer.provide(FetchHttpClient.layer)),
    ),
  );

const requestsSeenKey = (env: Env, key: string) =>
  Effect.tryPromise({
    try: () =>
      env.ORIGIN.fetch(`https://origin.test/seen?key=${key}`).then((response) => response.text()),
    catch: () => new Unexpected({ message: "the stub origin could not be asked for its count" }),
  });

/** How many requests the origin saw for `status`'s credential (`prefix` keeps each provider's counts apart). */
const requestsSeen = (env: Env, status: number, prefix = "") =>
  requestsSeenKey(env, `${prefix}status-${String(status)}`);

const timesOut = <A>(env: Env, key: string, send: Effect.Effect<A, Errors.SendError>) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(send).pipe(
      Effect.mapError(() => new Unexpected({ message: `${key} was answered as a success` })),
    );
    yield* expectThat(
      error.reason._tag === "TransportFailure",
      `${key} failed for a reason other than the transport: ${error.reason._tag}`,
    );
    yield* expectThat(error.message.includes("timed out"), `${key} did not report a timeout`);
    const seen = yield* requestsSeenKey(env, key);
    yield* expectThat(seen === "1", `${key} made ${seen} requests, expected 1`);
  });

const succeedsOn200 = (env: Env) =>
  Effect.gen(function* () {
    const result = yield* sendAnswered(200);
    yield* expectThat(Option.isSome(result.id), "a 200 send answered no id");
    const seen = yield* requestsSeen(env, 200);
    yield* expectThat(seen === "1", `a 200 send made ${seen} requests, expected 1`);
  });

const refuses = (env: Env, status: number) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(sendAnswered(status)).pipe(
      Effect.mapError(
        () => new Unexpected({ message: `a ${String(status)} was answered as a success` }),
      ),
    );
    yield* expectThat(
      error instanceof Errors.EmailSendError,
      "a redirect did not fail as EmailSendError",
    );
    yield* expectThat(
      error.message === `Resend was unreachable: redirect refused (${String(status)})`,
      `unexpected message for a ${String(status)}: ${error.message}`,
    );
    const seen = yield* requestsSeen(env, status);
    yield* expectThat(seen === "1", `a ${String(status)} made ${seen} requests, expected 1`);
  });

/** The token request and the send each reach the origin once. */
const graphRequestedOnce = (env: Env, status: number) =>
  Effect.gen(function* () {
    const tokens = yield* requestsSeen(env, status, "token-graph-");
    const sends = yield* requestsSeen(env, status, "graph-");
    yield* expectThat(
      tokens === "1" && sends === "1",
      `a Graph ${String(status)} made ${tokens} token requests and ${sends} sends, expected 1 each`,
    );
  });

const graphSucceedsOn202 = (env: Env) =>
  Effect.gen(function* () {
    const result = yield* graphAnswered(202);
    yield* expectThat(result.dropped !== true, "a 202 Graph send was dropped");
    yield* graphRequestedOnce(env, 202);
  });

const graphRefuses = (env: Env, status: number) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(graphAnswered(status)).pipe(
      Effect.mapError(
        () => new Unexpected({ message: `a Graph ${String(status)} was answered as a success` }),
      ),
    );
    yield* expectThat(
      error.message === `Microsoft Graph was unreachable: redirect refused (${String(status)})`,
      `unexpected message for a Graph ${String(status)}: ${error.message}`,
    );
    yield* graphRequestedOnce(env, status);
  });

/** How many chunks of the huge error body the origin was asked for. */
const chunksPulled = (env: Env) =>
  Effect.tryPromise({
    try: () =>
      env.ORIGIN.fetch("https://origin.test/seen?key=pulled").then((response) => response.text()),
    catch: () => new Unexpected({ message: "the stub origin could not be asked for its count" }),
  });

const boundsHugeErrorBody = (env: Env) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(sendAnswered(502)).pipe(
      Effect.mapError(() => new Unexpected({ message: "a 502 was answered as a success" })),
    );
    yield* expectThat(
      error.message === `Resend rejected the send: 502 ${"e".repeat(200)}`,
      `unexpected message for a 502: ${error.message.slice(0, 300)}`,
    );
    const pulled = Number(yield* chunksPulled(env));
    // 160 chunks make the whole body; a bounded read leaves nearly all unread.
    yield* expectThat(pulled < 16, `the 502 body was read ${String(pulled)} chunks deep`);
  });

const smsSucceedsOn201 = (env: Env) =>
  Effect.gen(function* () {
    const result = yield* smsAnswered(201);
    yield* expectThat(Option.isSome(result.id), "a 201 SMS send answered no id");
    const seen = yield* requestsSeen(env, 201, "sms-");
    yield* expectThat(seen === "1", `a 201 SMS send made ${seen} requests, expected 1`);
  });

const smsRefuses = (env: Env, status: number) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(smsAnswered(status)).pipe(
      Effect.mapError(
        () => new Unexpected({ message: `an SMS ${String(status)} was answered as a success` }),
      ),
    );
    yield* expectThat(
      error instanceof Errors.SmsSendError,
      "a redirect did not fail as SmsSendError",
    );
    yield* expectThat(
      error.message === `Twilio was unreachable: redirect refused (${String(status)})`,
      `unexpected message for an SMS ${String(status)}: ${error.message}`,
    );
    const seen = yield* requestsSeen(env, status, "sms-");
    yield* expectThat(seen === "1", `an SMS ${String(status)} made ${seen} requests, expected 1`);
  });

const pushSucceedsOn201 = (env: Env) =>
  Effect.gen(function* () {
    const result = yield* pushAnswered(201);
    yield* expectThat(result.dropped !== true, "a 201 push send was dropped");
    const seen = yield* requestsSeen(env, 201, "push-");
    yield* expectThat(seen === "1", `a 201 push send made ${seen} requests, expected 1`);
  });

const pushRefuses = (env: Env, status: number) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(pushAnswered(status)).pipe(
      Effect.mapError(
        () => new Unexpected({ message: `a push ${String(status)} was answered as a success` }),
      ),
    );
    yield* expectThat(
      error instanceof Errors.PushSendError,
      `a push ${String(status)} did not fail as PushSendError`,
    );
    yield* expectThat(
      error.message === `The push service was unreachable: redirect refused (${String(status)})`,
      `unexpected message for a push ${String(status)}: ${error.message}`,
    );
    const seen = yield* requestsSeen(env, status, "push-");
    yield* expectThat(seen === "1", `a push ${String(status)} made ${seen} requests, expected 1`);
  });

const Welcome = EmailTemplate.make({
  data: Schema.Struct({ name: Schema.String }),
  messages: { en: { subject: "Welcome" }, ar: { subject: "مرحبا" } },
  subject: (_, { t: target }) => target.subject,
  html: ({ name }, { t: target }) =>
    EmailHtml.html`<p>${target.subject} ${name}</p><a href="https://example.test">Start</a>`,
});

const templateMessage = Schema.decodeSync(Email.EmailMessage)({
  from: { email: "noreply@example.test" },
  to: [{ email: "reader@example.test" }],
  subject: "workerd",
  template: { id: "welcome", variables: { NAME: "Ada", COUNT: 1 } },
});
const jmapMessage = Schema.decodeSync(Email.EmailMessage)({
  from: { email: "noreply@example.com" },
  to: [{ email: "reader@example.com" }],
  subject: "Hello",
  text: "Hello from workerd",
});

/** A Resend send of a provider template: a JSON body with `template` and no `html` / `text`. */
const sendsProviderTemplate = (env: Env) =>
  Effect.gen(function* () {
    const result = yield* Effect.flatMap(EmailService.EmailService, (email) =>
      email.send(templateMessage),
    ).pipe(Effect.provide(Resend.resolveTransport({ RESEND_API_KEY: "template-status-200" })));
    yield* expectThat(Option.isSome(result.id), "a template send answered no id");
    const seen = yield* requestsSeen(env, 200, "template-");
    yield* expectThat(seen === "1", `a template send made ${seen} requests, expected 1`);
  });

const rendersTemplate = () =>
  Effect.gen(function* () {
    const content = yield* EmailTemplate.render(Welcome, { name: "<Ada>" }, { locale: "ar-EG" });
    yield* expectThat(
      content.html.includes('<html lang="ar" dir="rtl">'),
      "the template did not render an Arabic, right-to-left document",
    );
    yield* expectThat(
      content.text === "مرحبا <Ada>\n\nStart (https://example.test)",
      `unexpected derived text: ${content.text}`,
    );
  });

const ReactWelcome = ReactEmail.template({
  data: Schema.Struct({ name: Schema.String }),
  messages: { en: { hello: "Hello" }, he: { hello: "שלום" } },
  subject: (_, { t: target }) => target.hello,
  component: ({ name }, { t: target }) =>
    createElement(
      "html",
      null,
      createElement("body", null, createElement("p", null, `${target.hello} ${name}`)),
    ),
});

const rendersReactEmail = () =>
  Effect.gen(function* () {
    const content = yield* EmailTemplate.render(ReactWelcome, { name: "<Ada>" }, { locale: "he" });
    yield* expectThat(
      content.html.includes('lang="he" dir="rtl"') && content.html.includes("<title>שלום</title>"),
      "the React Email template did not render a Hebrew, right-to-left document",
    );
    yield* expectThat(content.text === "שלום <Ada>", `unexpected derived text: ${content.text}`);
  });

const MjmlWelcome = Mjml.template({
  data: Schema.Struct({ name: Schema.String }),
  messages: { en: { hello: "Hello" }, ar: { hello: "مرحبا" } },
  subject: (_, { t: target }) => target.hello,
  mjml: ({ name }, { t: target }) =>
    EmailHtml.html`<mjml><mj-body><mj-section><mj-column><mj-text>${target.hello} ${name}</mj-text></mj-column></mj-section></mj-body></mjml>`,
});

const compilesMjml = () =>
  Effect.gen(function* () {
    const content = yield* EmailTemplate.render(MjmlWelcome, { name: "<Ada>" }, { locale: "ar" });
    yield* expectThat(
      content.html.includes('<html lang="ar" dir="rtl"') &&
        content.html.includes("<title>مرحبا</title>"),
      "the MJML template did not compile an Arabic, right-to-left document",
    );
    yield* expectThat(content.text === "مرحبا <Ada>", `unexpected derived text: ${content.text}`);
  });

/** Stands in for a message `effect-l10n compile` generates. */
const l10nGreeting = {
  parts: (params: { readonly name: string }, options?: { readonly locale?: string }) => [
    { type: "text" as const, value: options?.locale === "ar" ? "مرحبا " : "Hello " },
    { type: "markup" as const, kind: "open" as const, name: "b" as const, options: {} },
    { type: "string" as const, value: params.name, parts: [], locale: options?.locale ?? "en" },
    { type: "markup" as const, kind: "close" as const, name: "b" as const, options: {} },
  ],
};

const L10nWelcome = L10n.make(
  { locales: ["en", "ar"], baseLocale: "en" },
  {
    data: Schema.Struct({ name: Schema.String }),
    subject: ({ name }, { t: translator }) => translator.text(l10nGreeting, { name }),
    html: ({ name }, { t: translator }) =>
      translator.html(
        l10nGreeting,
        { name },
        { b: (children) => EmailHtml.html`<b>${children}</b>` },
      ),
  },
);

const rendersL10n = () =>
  Effect.gen(function* () {
    const content = yield* EmailTemplate.render(L10nWelcome, { name: "<Ada>" }, { locale: "ar" });
    yield* expectThat(
      content.html.includes('<html lang="ar" dir="rtl">') &&
        content.html.includes("مرحبا <b>&lt;Ada&gt;</b>"),
      "the effect-l10n template did not render an escaped, right-to-left document",
    );
  });

/** A WebDAV MKCOL and a depth-1 PROPFIND: the extension methods `HttpMethod` doesn't name, sent through workerd's `fetch`. */
const listsWebDav = (env: Env) =>
  Effect.gen(function* () {
    const files = yield* WebDavClient.makeClient({
      baseUrl: "https://dav.example.test/dav/",
      authorization: WebDavClient.bearer(Effect.succeed(Redacted.make("dav"))),
    });
    yield* files.mkcol("notes/");
    const entries = yield* files.list("notes/");
    yield* expectThat(
      entries.length === 1 && entries[0]?.path === "notes/a.txt",
      "the listing should hold notes/a.txt alone",
    );
    const made = yield* requestsSeenKey(env, "dav-MKCOL");
    const listed = yield* requestsSeenKey(env, "dav-PROPFIND");
    yield* expectThat(
      made === "1" && listed === "1",
      "one MKCOL and one PROPFIND should reach the origin",
    );
  }).pipe(Effect.provide(FetchHttpClient.layer));

/** A calendar made by extended MKCOL (workerd refuses the MKCALENDAR method) and a calendar-query REPORT through workerd's `fetch`, the event parsed as iCalendar. */
const queriesCalDav = (env: Env) =>
  Effect.gen(function* () {
    const client = yield* WebDavClient.makeClient({
      baseUrl: "https://dav.example.test/dav/",
      authorization: WebDavClient.bearer(Effect.succeed(Redacted.make("dav"))),
    });
    yield* CalDav.makeCalendar(client, "cal/garden/", { displayName: "Garden" });
    const objects = yield* CalDav.query(client, "cal/garden/");
    const summary = Option.flatMap(Array.head(objects), (object) =>
      Result.match(object.calendar, {
        onFailure: () => Option.none<string>(),
        onSuccess: (calendar) =>
          Option.flatMap(Array.head(ICalendar.components(calendar, "VEVENT")), (event) =>
            ICalendar.text(event, "SUMMARY"),
          ),
      }),
    );
    yield* expectThat(
      Option.contains(summary, "Sow beans"),
      "the calendar-query should answer one event, Sow beans",
    );
    const made = yield* requestsSeenKey(env, "dav-cal-MKCOL");
    const reported = yield* requestsSeenKey(env, "dav-cal-REPORT");
    yield* expectThat(
      made === "1" && reported === "1",
      "one MKCOL and one REPORT should reach the origin",
    );
  }).pipe(Effect.provide(FetchHttpClient.layer));

/** effect-ical's client, which asks with MKCALENDAR first: workerd refuses to send it, so the calendar is made by extended MKCOL. */
const makesIcalCalendar = (env: Env) =>
  Effect.gen(function* () {
    yield* IcalCalDav.makeCalendar("ical/garden/", { displayName: "Garden" });
    const made = yield* requestsSeenKey(env, "dav-ical-MKCOL");
    yield* expectThat(made === "1", "one MKCOL should reach the origin");
  }).pipe(
    Effect.provide(
      IcalWebDav.layer({ baseUrl: "https://dav.example.test/dav/" }).pipe(
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
  );

/** An address book made by extended MKCOL and an addressbook-query REPORT through workerd's `fetch`, the contact parsed as vCard. */
const queriesCardDav = (env: Env) =>
  Effect.gen(function* () {
    const client = yield* WebDavClient.makeClient({
      baseUrl: "https://dav.example.test/dav/",
      authorization: WebDavClient.bearer(Effect.succeed(Redacted.make("dav"))),
    });
    yield* CardDav.makeAddressBook(client, "card/friends/", { displayName: "Friends" });
    const objects = yield* CardDav.query(client, "card/friends/", {
      filters: [{ property: "FN", text: "ada" }],
    });
    const name = Option.flatMap(Array.head(objects), (object) =>
      Option.flatMap(Result.getSuccess(object.card), (card) => VCard.text(card, "FN")),
    );
    yield* expectThat(
      Option.contains(name, "Ada Lovelace"),
      "the addressbook-query should answer one card, Ada Lovelace",
    );
    const made = yield* requestsSeenKey(env, "dav-card-MKCOL");
    const reported = yield* requestsSeenKey(env, "dav-card-REPORT");
    yield* expectThat(
      made === "1" && reported === "1",
      "one MKCOL and one REPORT should reach the origin",
    );
  }).pipe(Effect.provide(FetchHttpClient.layer));

/**
 * The WebDAV server answering inside the Worker, over the in-memory store,
 * driven by the WebDAV client: request and response bodies stream through
 * workerd's own `Request` and `Response`, and a lock token comes from its
 * `crypto`.
 */
const servesWebDav = () =>
  Effect.gen(function* () {
    const { handler } = HttpRouter.toWebHandler(
      WebDavServer.layer({ mount: "/dav" }).pipe(Layer.provide(DavStore.DavStore.layerMemory)),
      { disableLogger: true },
    );
    const files = yield* WebDavClient.makeClient({
      baseUrl: "https://dav.example.test/dav/",
      authorization: WebDavClient.bearer(Effect.succeed(Redacted.make("dav"))),
    }).pipe(
      Effect.provide(
        FetchHttpClient.layer.pipe(
          Layer.provide(
            Layer.succeed(FetchHttpClient.Fetch, (input, init) =>
              handler(new Request(input, init)),
            ),
          ),
        ),
      ),
    );
    yield* files.mkcol("notes/");
    yield* files.put("notes/a.txt", "hello from workerd", { contentType: "text/plain" });
    const token = yield* files.lock("notes/a.txt", { scope: "exclusive" });
    yield* files.put("notes/a.txt", "locked write", { lockToken: token });
    yield* files.unlock("notes/a.txt", token);
    const entries = yield* files.list("notes/");
    const file = yield* files.get("notes/a.txt");
    yield* expectThat(
      entries.length === 1 &&
        entries[0]?.path === "notes/a.txt" &&
        new TextDecoder().decode(file.body) === "locked write",
      "the server should list and serve the file it was sent",
    );
  });

/** workerd's test controller, which no scenario uses. */
type TestController = Readonly<Record<string, never>>;

const jmapOptions: Jmap.Options = {
  sessionUrl: "https://jmap.example.test/jmap/session",
  authorization: Jmap.bearer(Effect.succeed(Redacted.make("jmap"))),
};

/** A JMAP submission through workerd's `fetch`: the session, the MIME upload, then one request that sets up and one that imports and submits. */
const sendsJmap = (env: Env) =>
  Effect.gen(function* () {
    const result = yield* EmailService.send(jmapMessage);
    yield* expectThat(
      Option.contains(result.id, "sub_workerd"),
      "the submission's id should be the send's id",
    );
    const uploads = yield* requestsSeenKey(env, "jmap-upload");
    const calls = yield* requestsSeenKey(env, "jmap-api");
    yield* expectThat(
      uploads === "1" && calls === "2",
      "one upload and two API requests should reach the origin",
    );
  }).pipe(
    Effect.provide(
      JmapMail.layerEmailService().pipe(
        Layer.provide(Jmap.JmapClient.layer(jmapOptions)),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
  );

/** A pushed change read from a response body that never ends, which workerd must stream. */
const hearsJmapPush = () =>
  Effect.gen(function* () {
    const client = yield* Jmap.makeClient(jmapOptions);
    const change = yield* Stream.runHead(Jmap.events(client));
    yield* expectThat(
      Option.exists(change, ({ changed }) => changed["a1"]?.["Email"] === "s2"),
      "the pushed change should arrive while the connection is open",
    );
  }).pipe(Effect.provide(FetchHttpClient.layer));

/**
 * A scenario as a `test` handler `workerd test` runs. This is the Worker's
 * entry point: the one place the effect is run, with the transport provided
 * from the handler's `env`.
 */
const scenario = (
  run: (
    env: Env,
  ) => Effect.Effect<
    void,
    | Unexpected
    | Errors.EmailSendError
    | Errors.SmsSendError
    | Errors.PushSendError
    | Errors.EmailTemplateError
    | WebDavClient.WebDavError
    | IcalWebDav.DavError
    | DavXmlError
    | Jmap.JmapError
  >,
) => ({
  test: (_controller: TestController, env: Env) => Effect.runPromise(run(env)),
});

export const send200 = scenario(succeedsOn200);
export const redirect301 = scenario((env) => refuses(env, 301));
export const redirect302 = scenario((env) => refuses(env, 302));
export const redirect303 = scenario((env) => refuses(env, 303));
export const redirect307 = scenario((env) => refuses(env, 307));
export const redirect308 = scenario((env) => refuses(env, 308));
export const hugeErrorBody502 = scenario(boundsHugeErrorBody);
export const graph202 = scenario(graphSucceedsOn202);
export const graphRedirect302 = scenario((env) => graphRefuses(env, 302));
export const sms201 = scenario(smsSucceedsOn201);
export const smsRedirect302 = scenario((env) => smsRefuses(env, 302));
export const smsRedirect307 = scenario((env) => smsRefuses(env, 307));
export const push201 = scenario(pushSucceedsOn201);
export const pushRedirect302 = scenario((env) => pushRefuses(env, 302));
export const resendRequestTimeout = scenario((env) =>
  timesOut(env, "resend-request-timeout", sendResendTimeout("resend-request-timeout")),
);
export const resendBodyTimeout = scenario((env) =>
  timesOut(env, "resend-body-timeout", sendResendTimeout("resend-body-timeout")),
);
export const twilioRequestTimeout = scenario((env) =>
  timesOut(env, "twilio-request-timeout", sendTwilioTimeout("twilio-request-timeout")),
);
export const twilioBodyTimeout = scenario((env) =>
  timesOut(env, "twilio-body-timeout", sendTwilioTimeout("twilio-body-timeout")),
);
export const pushRequestTimeout = scenario((env) =>
  timesOut(env, "push-request-timeout", sendPushTimeout("push-request-timeout")),
);
export const template = scenario(rendersTemplate);
export const providerTemplate = scenario(sendsProviderTemplate);
export const reactEmail = scenario(rendersReactEmail);
export const mjml = scenario(compilesMjml);
export const l10n = scenario(rendersL10n);
export const webDav = scenario(listsWebDav);
export const webDavServer = scenario(servesWebDav);
export const calDav = scenario(queriesCalDav);
export const jmap = scenario(sendsJmap);
export const jmapPush = scenario(hearsJmapPush);
export const icalCalendar = scenario(makesIcalCalendar);
export const cardDav = scenario(queriesCardDav);
