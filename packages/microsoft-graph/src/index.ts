/**
 * `@thomasfosterau/effect-connect-microsoft-graph`: the Microsoft Graph email
 * provider for `@thomasfosterau/effect-connect`, sending from Exchange Online
 * and Microsoft 365 mailboxes over `effect/http` with no SDK.
 *
 * @module index
 * @since 0.15.0
 */

/**
 * An application's own access token, by the OAuth 2.0 client credentials grant.
 *
 * @since 0.15.0
 */
export * as ClientCredentials from "./ClientCredentials.ts";
/**
 * The provider: the payload mapping, the `EmailService` layers, the no-op
 * transport and the Worker env resolver.
 *
 * @since 0.15.0
 */
export * as MicrosoftGraph from "./MicrosoftGraph.ts";
