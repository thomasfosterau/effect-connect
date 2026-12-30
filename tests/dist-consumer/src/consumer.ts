/**
 * A consumer's view of every package, imported through their EMITTED
 * declarations (`paths` in tsconfig.json points the package names at
 * `dist/index.d.ts`). Each block exercises the types a real consumer
 * depends on, so a declaration that degrades to `any` fails here rather
 * than in an application. Never executed; type-checked only.
 */

import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  Email,
  EmailService,
  Errors,
  Http,
  Push,
  PushService,
  Sms,
  SmsService,
  WhatsApp,
  WhatsAppService,
} from "@thomasfosterau/effect-connect";
import { Resend } from "@thomasfosterau/effect-connect-resend";
import { Twilio } from "@thomasfosterau/effect-connect-twilio";
import { Vapid, WebPush } from "@thomasfosterau/effect-connect-webpush";
import {
  CloudflareEmail,
  Events as CloudflareEvents,
} from "@thomasfosterau/effect-connect-cloudflare-email";
import { ClientCredentials, MicrosoftGraph } from "@thomasfosterau/effect-connect-microsoft-graph";
import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "@thomasfosterau/effect-connect-alchemy-cloudflare";
import { CloudflareTcpConnector } from "@thomasfosterau/effect-connect-cloudflare";
import { NodeTcpConnector } from "@thomasfosterau/effect-connect-node";
import * as Ical from "@thomasfosterau/effect-ical";
import type * as ICalDav from "@thomasfosterau/effect-ical/CalDav";
import type * as IWebDav from "@thomasfosterau/effect-ical/WebDav";
import type * as Scope from "effect/Scope";
import type * as Imap from "@thomasfosterau/effect-connect/Imap";
import type * as Smtp from "@thomasfosterau/effect-connect/Smtp";
import type { TcpConnector } from "@thomasfosterau/effect-connect/TcpConnector";

/** A compile-time assertion: `T` must be exactly `true`. */
type Assert<T extends true> = T;
type Equals<A, B> =
  (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false;

// ── core ──────────────────────────────────────────────────────────────────

const message = new Email.EmailMessage({
  from: { email: Email.EmailAddress.make("noreply@example.com"), name: "Example" },
  to: [{ email: Email.EmailAddress.make("reader@example.com") }],
  subject: "Welcome",
  text: "Welcome aboard.",
});

export const sent = Effect.flatMap(EmailService.EmailService, (email) => email.send(message));
export const decoded = Email.decodeEmailMessage({});
export const recording: Layer.Layer<EmailService.EmailService | EmailService.Recording> =
  EmailService.EmailService.layerRecording();
export const recorded: Effect.Effect<
  ReadonlyArray<Email.EmailMessage>,
  never,
  EmailService.Recording
> = Effect.flatMap(EmailService.Recording, (accessor) => accessor.sent);
export const legacyRecording: Layer.Layer<EmailService.EmailService> =
  EmailService.EmailService.layerRecording([]);

const sms = new Sms.SmsMessage({
  to: Sms.PhoneNumber.make("+61412345678"),
  body: "Your code is 123456",
});

export const smsSent = SmsService.sendSms(sms);
export const smsDecoded = Sms.decodeSmsMessage({});
export const smsRecording: Layer.Layer<SmsService.SmsService | SmsService.Recording> =
  SmsService.SmsService.layerRecording();
export const smsRecorded: Effect.Effect<
  ReadonlyArray<Sms.SmsMessage>,
  never,
  SmsService.Recording
> = Effect.flatMap(SmsService.Recording, (accessor) => accessor.sent);

const whatsapp: WhatsApp.WhatsAppMessage = new WhatsApp.WhatsAppTemplateMessage({
  to: Sms.PhoneNumber.make("+61412345678"),
  template: { id: "HX0123", variables: { "1": "123456" } },
});

export const whatsappSent = WhatsAppService.sendWhatsApp(whatsapp);
export const whatsappDecoded = WhatsApp.decodeWhatsAppMessage({});
export const whatsappRecording: Layer.Layer<
  WhatsAppService.WhatsAppService | WhatsAppService.Recording
> = WhatsAppService.WhatsAppService.layerRecording();
export const whatsappRecorded: Effect.Effect<
  ReadonlyArray<WhatsApp.WhatsAppMessage>,
  never,
  WhatsAppService.Recording
> = Effect.flatMap(WhatsAppService.Recording, (accessor) => accessor.sent);

export const pushRecording: Layer.Layer<PushService.PushService | PushService.Recording> =
  PushService.PushService.layerRecording();
export const pushRecorded: Effect.Effect<
  ReadonlyArray<Push.PushMessage>,
  never,
  PushService.Recording
> = Effect.flatMap(PushService.Recording, (accessor) => accessor.sent);

// ── resend ────────────────────────────────────────────────────────────────

export const resendLayer: Layer.Layer<EmailService.EmailService, never, HttpClient.HttpClient> =
  Resend.layer({
    apiKey: Redacted.make("re_key"),
    timeout: "5 seconds",
  });
export const resolved: Layer.Layer<EmailService.EmailService> = Resend.resolveTransport({
  RESEND_API_KEY: "re_key",
});
export const noop: Layer.Layer<EmailService.EmailService> = Resend.noop;
export const resendPayload: Resend.ResendSendPayload = Resend.toResendPayload(message);

// ── twilio ────────────────────────────────────────────────────────────────

export const twilioLayer: Layer.Layer<SmsService.SmsService, never, HttpClient.HttpClient> =
  Twilio.layer({
    accountSid: "AC123",
    authToken: Redacted.make("token"),
    from: "Example",
    timeout: "5 seconds",
  });
export const twilioResolved: Layer.Layer<SmsService.SmsService> = Twilio.resolveTransport({
  TWILIO_ACCOUNT_SID: "AC123",
  TWILIO_AUTH_TOKEN: "token",
});
export const twilioNoop: Layer.Layer<SmsService.SmsService> = Twilio.noop;
export const twilioPayload: Option.Option<Twilio.TwilioSendPayload> = Twilio.toTwilioPayload(sms, {
  from: Option.some("Example"),
  messagingServiceSid: Option.none(),
});

// ── webpush ───────────────────────────────────────────────────────────────

const pushMessage = new Push.PushMessage({
  subscription: {
    endpoint: "https://push.example.net/wpush/v2/token",
    keys: { p256dh: "BCVx", auth: "BTBZ" },
  },
  payload: "Hello",
  urgency: "high",
});
export const pushSent: Effect.Effect<
  Push.PushSendResult,
  Errors.PushSendError | Errors.PushValidationError,
  PushService.PushService
> = PushService.sendPush(pushMessage);
export const pushGone: (error: Errors.PushSendError) => boolean = Errors.isGone;
export const webPushLayer: Layer.Layer<PushService.PushService, never, HttpClient.HttpClient> =
  WebPush.layer({
    vapid: {
      publicKey: "BP4z",
      privateKey: Redacted.make("yfWP"),
      subject: "mailto:push@example.net",
    },
    timeout: "5 seconds",
  });
export const webPushResolved: Layer.Layer<PushService.PushService> = WebPush.resolveTransport({
  VAPID_PUBLIC_KEY: "BP4z",
  VAPID_PRIVATE_KEY: "yfWP",
  VAPID_SUBJECT: "mailto:push@example.net",
});
export const webPushNoop: Layer.Layer<PushService.PushService> = WebPush.noop;
export const vapidKeys: Vapid.VapidKeys = {
  publicKey: "BP4z",
  privateKey: Redacted.make("yfWP"),
  subject: "https://example.net",
};
// ── cloudflare-email ──────────────────────────────────────────────────────

declare const emailBinding: CloudflareEmail.SendEmailBinding;
export const cloudflareLayer: Layer.Layer<EmailService.EmailService> =
  CloudflareEmail.layer(emailBinding);
export const cloudflareResolved: Layer.Layer<EmailService.EmailService> =
  CloudflareEmail.resolveTransport({ EMAIL: emailBinding });
export const cloudflarePayload: CloudflareEmail.CloudflarePayload =
  CloudflareEmail.toCloudflarePayload(message);
export const cloudflareViolation: Option.Option<string> = CloudflareEmail.limitViolation(message);
export const cloudflareEvents = CloudflareEvents.decodeEvents({ messages: [] });

// ── microsoft-graph ───────────────────────────────────────────────────────

export const graphLayer: Layer.Layer<EmailService.EmailService, never, HttpClient.HttpClient> =
  MicrosoftGraph.layer({
    accessToken: Effect.succeed(Redacted.make("token")),
    timeout: "5 seconds",
  });
export const graphToken: Effect.Effect<
  Effect.Effect<Redacted.Redacted, Errors.EmailSendError>,
  never,
  HttpClient.HttpClient
> = ClientCredentials.make({
  tenantId: "tenant",
  clientId: "client",
  clientSecret: Redacted.make("secret"),
});
export const graphResolved: Layer.Layer<EmailService.EmailService> =
  MicrosoftGraph.resolveTransport({});
export const graphPayload: MicrosoftGraph.GraphSendPayload = MicrosoftGraph.toGraphPayload(message);

// ── refuseRedirects: every call shape 0.2.0 accepted still compiles ─────────

/** A request as a provider executes it. */
const executed = Effect.flatMap(HttpClient.HttpClient, (http) =>
  http.execute(HttpClientRequest.get("https://api.example.test/send")),
);

/** Called directly on a request: the same type 0.2.0 answered. */
export const refusedDirect = Http.refuseRedirects(executed);

/** Point-free in a pipe, the shape every provider uses: the response and the error still infer. */
export const refusedPiped = executed.pipe(
  Http.refuseRedirects,
  Effect.mapError((error) => error.reason._tag),
  Effect.map((response) => response.status),
);

/** On an effect that answers no response (0.2.0 took any effect): still accepted. */
export const pinnedOnly = Http.refuseRedirects(Effect.succeed("not a response"));

// ── alchemy-cloudflare ────────────────────────────────────────────────────

export const resendBindings: Alchemy.Resend.ResendBindings = Alchemy.Resend.resendBindings({
  apiKey: Redacted.make("re_123"),
});

export const twilioBindings: Alchemy.Twilio.TwilioBindings = Alchemy.Twilio.twilioBindings({
  accountSid: "AC123",
  authToken: Redacted.make("token"),
  from: "+61400000000",
});

declare const sendEmail: Cloudflare.Email.SendEmail;
export const cloudflareEmailBindings: Alchemy.CloudflareEmail.CloudflareEmailBindings =
  Alchemy.CloudflareEmail.cloudflareEmailBindings({ binding: sendEmail });

/**
 * Every compile-time assertion, exported so `noUnusedLocals` keeps them and a
 * failing one names itself in the error.
 */
const nodeConnector = NodeTcpConnector.layer();
const cloudflareConnector = CloudflareTcpConnector.layer();

export type Checks = [
  /** _nodeConnectorIsTcpConnector */ Assert<
    Equals<typeof nodeConnector, Layer.Layer<TcpConnector>>
  >,
  /** _cloudflareConnectorIsTcpConnector */ Assert<
    Equals<typeof cloudflareConnector, Layer.Layer<TcpConnector>>
  >,
  /** _smtpEmailServiceNeedsConnector */ Assert<
    Equals<Layer.Services<ReturnType<typeof Smtp.layerEmailService>>, TcpConnector>
  >,
  /** _imapConnectNeedsConnectorAndScope */ Assert<
    Equals<Effect.Services<ReturnType<typeof Imap.connect>>, TcpConnector | Scope.Scope>
  >,
  /** _refuseRedirectsKeepsARequestsType */ Assert<
    Equals<
      typeof refusedDirect,
      Effect.Effect<
        HttpClientResponse.HttpClientResponse,
        HttpClientError.HttpClientError,
        HttpClient.HttpClient
      >
    >
  >,
  /** _refuseRedirectsInfersInAPipe */ Assert<Equals<Effect.Success<typeof refusedPiped>, number>>,
  /** _refuseRedirectsTakesAnyEffect */ Assert<Equals<Effect.Success<typeof pinnedOnly>, string>>,
  /** _resultIdIsOption */ Assert<Equals<Email.EmailSendResult["id"], Option.Option<string>>>,
  /** _sendSucceedsWithResult */ Assert<Equals<Effect.Success<typeof sent>, Email.EmailSendResult>>,
  /** _sendFailsWithSendError */ Assert<Equals<Effect.Error<typeof sent>, Errors.EmailSendError>>,
  /** _sendRequiresService */ Assert<
    Equals<Effect.Services<typeof sent>, EmailService.EmailService>
  >,
  /** _decodeFailsWithValidation */ Assert<
    Equals<Effect.Error<typeof decoded>, Errors.EmailValidationError>
  >,
  /** _sendErrorTag */ Assert<Equals<Errors.EmailSendError["_tag"], "EmailSendError">>,
  /** _sendErrorReason */ Assert<Equals<Errors.EmailSendError["reason"], Errors.SendFailureReason>>,
  /** _sendErrorRejectedStatus */ Assert<Equals<Errors.Rejected["status"], Option.Option<number>>>,
  /** _smsResultIdIsOption */ Assert<Equals<Sms.SmsSendResult["id"], Option.Option<string>>>,
  /** _smsSendSucceedsWithResult */ Assert<
    Equals<Effect.Success<typeof smsSent>, Sms.SmsSendResult>
  >,
  /** _smsSendFailsWithSendError */ Assert<
    Equals<Effect.Error<typeof smsSent>, Errors.SmsSendError>
  >,
  /** _smsSendRequiresService */ Assert<
    Equals<Effect.Services<typeof smsSent>, SmsService.SmsService>
  >,
  /** _smsDecodeFailsWithValidation */ Assert<
    Equals<Effect.Error<typeof smsDecoded>, Errors.SmsValidationError>
  >,
  /** _smsSendErrorTag */ Assert<Equals<Errors.SmsSendError["_tag"], "SmsSendError">>,
  /** _whatsappResultIdIsOption */ Assert<
    Equals<WhatsApp.WhatsAppSendResult["id"], Option.Option<string>>
  >,
  /** _whatsappSendSucceedsWithResult */ Assert<
    Equals<Effect.Success<typeof whatsappSent>, WhatsApp.WhatsAppSendResult>
  >,
  /** _whatsappSendFailsWithSendError */ Assert<
    Equals<Effect.Error<typeof whatsappSent>, Errors.WhatsAppSendError>
  >,
  /** _whatsappSendRequiresService */ Assert<
    Equals<Effect.Services<typeof whatsappSent>, WhatsAppService.WhatsAppService>
  >,
  /** _whatsappDecodeFailsWithValidation */ Assert<
    Equals<Effect.Error<typeof whatsappDecoded>, Errors.WhatsAppValidationError>
  >,
  /** _whatsappSendErrorTag */ Assert<
    Equals<Errors.WhatsAppSendError["_tag"], "WhatsAppSendError">
  >,
  /** _whatsappTags */ Assert<Equals<WhatsApp.WhatsAppMessage["_tag"], "Text" | "Template">>,
  /** _alchemyResendKeyRedacted */ Assert<
    Equals<Alchemy.Resend.ResendBindings["RESEND_API_KEY"], Redacted.Redacted>
  >,
  /** _alchemyResendDeployedIsEnv */ Assert<
    Alchemy.Bindings.Deployed<Alchemy.Resend.ResendBindings> extends Resend.ResendEnv ? true : false
  >,
  /** _alchemyDeployedIsInferEnv */ Assert<
    Equals<
      Alchemy.Bindings.Deployed<Alchemy.Resend.ResendBindings>,
      Cloudflare.InferEnv<Cloudflare.Worker<Alchemy.Resend.ResendBindings>>
    >
  >,
  /** _alchemyResendDeployedKeyString */ Assert<
    Equals<
      Alchemy.Bindings.Deployed<Alchemy.Resend.ResendBindings>,
      { readonly RESEND_API_KEY: string }
    >
  >,
  /** _alchemyResendIsWorkerBindings */ Assert<
    Alchemy.Resend.ResendBindings extends Alchemy.Bindings.WorkerBindings<Alchemy.Resend.ResendBindings>
      ? true
      : false
  >,
  /** _alchemyTwilioTokenRedacted */ Assert<
    Equals<Alchemy.Twilio.TwilioBindings["TWILIO_AUTH_TOKEN"], Redacted.Redacted>
  >,
  /** _alchemyTwilioDeployedIsEnv */ Assert<
    Alchemy.Bindings.Deployed<Alchemy.Twilio.TwilioBindings> extends Twilio.TwilioEnv ? true : false
  >,
  /** _alchemyTwilioDeployedIsInferEnv */ Assert<
    Equals<
      Alchemy.Bindings.Deployed<Alchemy.Twilio.TwilioBindings>,
      Cloudflare.InferEnv<Cloudflare.Worker<Alchemy.Twilio.TwilioBindings>>
    >
  >,
  /** _alchemyTwilioDeployedOptionals */ Assert<
    Equals<
      Alchemy.Bindings.Deployed<Alchemy.Twilio.TwilioBindings>,
      {
        readonly TWILIO_ACCOUNT_SID: string;
        readonly TWILIO_AUTH_TOKEN: string;
        readonly TWILIO_FROM?: string;
        readonly TWILIO_MESSAGING_SERVICE_SID?: string;
      }
    >
  >,
  /** _alchemyTwilioIsWorkerBindings */ Assert<
    Alchemy.Twilio.TwilioBindings extends Alchemy.Bindings.WorkerBindings<Alchemy.Twilio.TwilioBindings>
      ? true
      : false
  >,
  /** _resendPayloadTo */ Assert<
    Equals<Resend.ResendSendPayload["to"], readonly [string, ...Array<string>]>
  >,
];

// ── ical ──────────────────────────────────────────────────────────────────

export const calendar: Effect.Effect<Ical.Model.VCalendar, Ical.Parser.ParseError> =
  Ical.Parser.parse("");
export const calendarText: Effect.Effect<string, Ical.Encoder.EncodeError> = Effect.flatMap(
  calendar.pipe(Effect.orDie),
  Ical.Encoder.encode,
);
export type DtstartIsText = Assert<Equals<Ical.Event.Event["dtstart"], string>>;
export type CalendarsNeedWebDav = Assert<
  Equals<Effect.Services<ReturnType<typeof ICalDav.listCalendars>>, IWebDav.WebDav>
>;
