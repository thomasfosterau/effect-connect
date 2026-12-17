/**
 * `@thomasfosterau/effect-connect` — the provider-agnostic core: one message
 * model and one service contract per channel (email, SMS, WhatsApp, Web Push),
 * and their errors. Chat is `effect/chat`, Effect's own. Providers (`@thomasfosterau/effect-connect-resend` for email)
 * implement a channel's service over `effect/http`, through the shared
 * transport rules in `Http`.
 *
 * @module index
 * @since 0.1.0
 */

/**
 * The email message model: addresses, recipients, attachments, the message and the result of a send.
 *
 * @since 0.1.0
 */
export * as Email from "./Email.ts";
/**
 * The `EmailService` contract, its accessors and the recording test double.
 *
 * @since 0.1.0
 */
export * as EmailService from "./EmailService.ts";
/**
 * HTML for email bodies, escaped by construction, with accessible helpers and the document shell.
 *
 * @since 0.4.0
 */
export * as EmailHtml from "./EmailHtml.ts";
/**
 * Plain-text email bodies: written with the `text` template, or derived from HTML.
 *
 * @since 0.4.0
 */
export * as EmailText from "./EmailText.ts";
/**
 * Typed, localised email templates that render a subject, HTML and text together.
 *
 * @since 0.4.0
 */
export * as EmailTemplate from "./EmailTemplate.ts";
/**
 * The SMS message model: phone numbers, senders, the message and the result of a send.
 *
 * @since 0.1.0
 */
export * as Sms from "./Sms.ts";
/**
 * The `SmsService` contract, its accessors and the recording test double.
 *
 * @since 0.1.0
 */
export * as SmsService from "./SmsService.ts";
/**
 * The WhatsApp message model: free-form text and pre-approved template messages, and the result of a send.
 *
 * @since 0.1.0
 */
export * as WhatsApp from "./WhatsApp.ts";
/**
 * The `WhatsAppService` contract, its accessors and the recording test double.
 *
 * @since 0.1.0
 */
export * as WhatsAppService from "./WhatsAppService.ts";
/**
 * The Web Push message model: push subscriptions, urgency and topics, the message and the result of a send.
 *
 * @since 0.11.0
 */
export * as Push from "./Push.ts";
/**
 * The `PushService` contract, its accessors and the recording test double.
 *
 * @since 0.11.0
 */
export * as PushService from "./PushService.ts";
/**
 * The transport rules every provider applies over `effect/http`: redirect refusal, bounded error bodies.
 *
 * @since 0.1.0
 */
export * as Http from "./Http.ts";
/**
 * Email messages as RFC 5322 / MIME bytes, for raw-message transports and previews.
 *
 * @since 0.11.0
 */
export * as Mime from "./Mime.ts";
/**
 * A development email transport that writes each message to an `.eml` file.
 *
 * @since 0.11.0
 */
export * as Preview from "./Preview.ts";
/**
 * Choosing a transport at a Worker's edge: env bindings, the live-or-no-op switch and the no-op sender.
 *
 * @since 0.1.0
 */
export * as Transport from "./Transport.ts";
/**
 * The failures the channel contracts admit, and the vendor-body bound.
 *
 * @since 0.1.0
 */
export * as Errors from "./Errors.ts";
/**
 * Delivery reports normalised across providers, and the types their webhook verifiers share.
 *
 * @since 0.11.0
 */
export * as Delivery from "./Delivery.ts";

/**
 * The suppression list `Dispatch` consults before each email: unsubscribes
 * per stream, and hard bounces and complaints on every stream.
 *
 * @since 0.11.0
 */
export * as Suppression from "./Suppression.ts";

/**
 * RFC 8058 one-click unsubscribe headers and the endpoint that honours them.
 *
 * @since 0.11.0
 */
export * as Unsubscribe from "./Unsubscribe.ts";
