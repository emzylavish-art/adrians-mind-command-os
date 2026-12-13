/**
 * Shared LIVE-PREVIEW OAuth client id (server-only module; the id is public).
 *
 * The sandbox serves each live preview on a dynamic `https://*.grok-sandbox.com`
 * URL, which can't be pre-registered per app. The broker instead exposes ONE
 * shared "preview" client that accepts any
 * `https://*.grok-sandbox.com/api/auth/oauth2/callback/*`
 * (broker: `app-builder-deployer/auth/src/preview-oauth.ts`). The client id is
 * public; the matching client secret is injected by the sandbox runtime and is
 * never committed here. Hosted deployments require their own per-app
 * `GROK_AUTH_*` credentials (see `server.ts`).
 *
 * The preview client secret is NEVER committed here. Inject
 * `GROK_AUTH_CLIENT_SECRET` into the sandbox runtime; without it, preview sign-in
 * remains disabled rather than treating a source-controlled placeholder as a credential.
 */
export const PREVIEW_CLIENT_ID = "grok_preview";

/** The shared auth broker issuer (OIDC discovery lives under it). */
export const GROK_ISSUER_DEFAULT = "https://auth.grok.me";

/**
 * Host patterns whose callbacks the preview client accepts. Better Auth derives
 * the live preview's real origin from the request host and validates it against
 * this list (wildcard-matched), so the OAuth `redirect_uri` becomes the concrete
 * `https://<preview-host>/api/auth/oauth2/callback/...` the broker allows.
 */
export const PREVIEW_ALLOWED_HOSTS = ["*.grok-sandbox.com"] as const;
