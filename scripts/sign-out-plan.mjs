// @ts-check
/**
 * The sign-out sequence used by `src/lib/auth/client.ts`, kept here as a pure
 * module so its effects can be unit-tested (`node --test` only covers
 * `scripts/`), the same split `migration-plan.mjs` uses for the two appliers.
 *
 * The two environments authenticate differently, so they need different
 * answers to "the server did not reply":
 *
 * - **Live preview** — a partitioned iframe with no readable session cookie;
 *   the session rides the bearer token in `sessionStorage`. Dropping that token
 *   IS being signed out, so the server call is best effort and a wedged request
 *   must never strand the button. This is where the hang actually happens.
 * - **Deployed** — the session rides an HttpOnly `__Host-` cookie that JS
 *   cannot delete. A completed sign-out confirms the server ended the session.
 *   Redirecting on a timeout would show the visitor "signed out" while their
 *   session is still live — so here we fail loudly instead of pretending.
 */

/**
 * Live preview: aggressive, because the local clear is what signs the user out.
 * The same-origin POST normally answers in tens of ms; lower would start
 * abandoning slow-but-working sign-outs for no gain.
 */
export const PREVIEW_SIGN_OUT_TIMEOUT_MS = 1500;

/**
 * Deployed: generous, because only the server can end this session — but still
 * bounded, so a wedged request reports failure the visitor can retry instead of
 * spinning forever. A sign-out still unanswered at 10s is not going to land.
 */
export const DEPLOYED_SIGN_OUT_TIMEOUT_MS = 10_000;

/**
 * How long to wait for a sign-out in this environment. Every sign-out network
 * call picks its bound here, so the preview/deployed split cannot drift apart
 * between callers.
 * @param {boolean} livePreview
 * @returns {number}
 */
export function signOutTimeoutMs(livePreview) {
  return livePreview ? PREVIEW_SIGN_OUT_TIMEOUT_MS : DEPLOYED_SIGN_OUT_TIMEOUT_MS;
}

/**
 * Drop the origin-wide Social connection after sign-out is confirmed.
 * Draft maps are removed so the next account in this tab cannot read them.
 * Social's own sign-out button still discards the current unsaved reply.
 * The generation advances so a later signed-out save is not treated as the
 * returning account's saved connection. A save made while signed in records
 * the same generation; a missing generation still permits the first observation.
 * @param {{ removeItem?: (key: string) => void, getItem?: (key: string) => string | null, setItem?: (key: string, value: string) => void } | null | undefined} sessionStore
 * @param {{ removeItem?: (key: string) => void, key?: (index: number) => string | null, length?: number } | null | undefined} localStore
 */
export function clearRememberedSocialConnection(sessionStore, localStore) {
  forgetRememberedSocialConnection(sessionStore, localStore);
  forgetStorageKey(sessionStore, SOCIAL_CONNECTION_OWNER_KEY);
  const current = readStorageKey(sessionStore, SOCIAL_CONNECTION_GENERATION_KEY);
  const next = String((Number(current) || 0) + 1);
  writeStorageKey(sessionStore, SOCIAL_CONNECTION_GENERATION_KEY, next);
}

/**
 * Remove the connection without advancing the generation. Used when a saved
 * generation does not match the clear that already happened.
 * @param {{ removeItem?: (key: string) => void } | null | undefined} sessionStore
 * @param {{ removeItem?: (key: string) => void, key?: (index: number) => string | null, length?: number } | null | undefined} localStore
 */
export function forgetRememberedSocialConnection(sessionStore, localStore) {
  /**
   * @param {{ removeItem?: (key: string) => void } | null | undefined} storage
   * @param {string} key
   */
  function forget(storage, key) {
    forgetStorageKey(storage, key);
  }
  forget(sessionStore, "adrian-secret");
  forget(localStore, "adrian-secret");
  forget(localStore, "adrian-base");
  forget(sessionStore, SOCIAL_CONNECTION_SAVED_GENERATION_KEY);
  const drafts = [];
  try {
    const length = localStore?.length ?? 0;
    for (let index = 0; index < length; index += 1) {
      const key = localStore?.key?.(index);
      if (key?.startsWith("adrian-draft-edits:")) drafts.push(key);
    }
  } catch { /* private mode */ }
  for (const key of drafts) forget(localStore, key);
}

/** Same-tab stamp. A reload of the same account must not wipe the connection. */
export const SOCIAL_CONNECTION_OWNER_KEY = "amcos.social-connection-owner.v1";
/** Advanced only by a confirmed clear. A signed-out save cannot copy this value. */
export const SOCIAL_CONNECTION_GENERATION_KEY = "amcos.social-connection-generation.v1";
/** Written by a signed-in Social save. It must equal the generation to be kept. */
export const SOCIAL_CONNECTION_SAVED_GENERATION_KEY = "amcos.social-connection-saved-generation.v1";

/**
 * @param {{ getItem?: (key: string) => string | null } | null | undefined} storage
 * @param {string} key
 */
function readStorageKey(storage, key) {
  try { return storage?.getItem?.(key) ?? ""; } catch { return ""; }
}

/**
 * @param {{ setItem?: (key: string, value: string) => void } | null | undefined} storage
 * @param {string} key
 * @param {string} value
 */
function writeStorageKey(storage, key, value) {
  try { storage?.setItem?.(key, value); } catch { /* private mode */ }
}

/**
 * @param {{ removeItem?: (key: string) => void } | null | undefined} storage
 * @param {string} key
 */
function forgetStorageKey(storage, key) {
  try { storage?.removeItem?.(key); } catch { /* private mode */ }
}

/**
 * No generation means this tab has not confirmed a clear. An existing
 * connection may be the pre-stamp copy and is kept on first observation.
 * @param {{ getItem?: (key: string) => string | null } | null | undefined} sessionStore
 */
export function socialConnectionGenerationAllows(sessionStore) {
  const generation = readStorageKey(sessionStore, SOCIAL_CONNECTION_GENERATION_KEY);
  if (!generation) return true;
  return readStorageKey(sessionStore, SOCIAL_CONNECTION_SAVED_GENERATION_KEY) === generation;
}

/**
 * First observation stamps the account and keeps the connection. A different
 * account clears it. A missing or signed-out id does not clear and does not stamp.
 * @param {string | null | undefined} previousOwner
 * @param {string | null | undefined} nextOwner
 * @returns {"keep" | "stamp" | "clear"}
 */
export function socialConnectionOwnerAction(previousOwner, nextOwner) {
  const next = typeof nextOwner === "string" ? nextOwner.trim() : "";
  if (!next) return "keep";
  const previous = typeof previousOwner === "string" ? previousOwner.trim() : "";
  if (!previous) return "stamp";
  return previous === next ? "keep" : "clear";
}

/**
 * Apply the owner decision before Social reads session storage.
 * @param {{ getItem?: (key: string) => string | null, setItem?: (key: string, value: string) => void, removeItem?: (key: string) => void } | null | undefined} sessionStore
 * @param {{ getItem?: (key: string) => string | null, removeItem?: (key: string) => void, key?: (index: number) => string | null, length?: number } | null | undefined} localStore
 * @param {string | null | undefined} nextOwner
 * @returns {"keep" | "stamp" | "clear"}
 */
export function applySocialConnectionOwner(sessionStore, localStore, nextOwner) {
  let previous = "";
  try { previous = sessionStore?.getItem?.(SOCIAL_CONNECTION_OWNER_KEY) ?? ""; } catch { previous = ""; }
  const action = socialConnectionOwnerAction(previous, nextOwner);
  const next = typeof nextOwner === "string" ? nextOwner.trim() : "";
  if (!next) return action;
  let dropped = false;
  if (!socialConnectionGenerationAllows(sessionStore)) {
    forgetRememberedSocialConnection(sessionStore, localStore);
    dropped = true;
  }
  if (action === "clear") clearRememberedSocialConnection(sessionStore, localStore);
  if (action === "stamp" || action === "clear") {
    try { sessionStore?.setItem?.(SOCIAL_CONNECTION_OWNER_KEY, String(nextOwner).trim()); } catch { /* private mode */ }
  }
  if (!dropped && action !== "clear") authorizeObservedSocialConnection(sessionStore, localStore);
  return dropped || action === "clear" ? "clear" : action;
}

/**
 * A first observation of an existing connection records a matching generation
 * so a later confirmed clear can tell it from a signed-out replacement.
 * @param {{ getItem?: (key: string) => string | null, setItem?: (key: string, value: string) => void } | null | undefined} sessionStore
 * @param {{ getItem?: (key: string) => string | null } | null | undefined} localStore
 */
function authorizeObservedSocialConnection(sessionStore, localStore) {
  if (readStorageKey(sessionStore, SOCIAL_CONNECTION_GENERATION_KEY)) return;
  const hasConnection = Boolean(
    readStorageKey(sessionStore, "adrian-secret")
    || readStorageKey(localStore, "adrian-secret")
    || readStorageKey(localStore, "adrian-base"),
  );
  if (!hasConnection) return;
  writeStorageKey(sessionStore, SOCIAL_CONNECTION_GENERATION_KEY, "1");
  writeStorageKey(sessionStore, SOCIAL_CONNECTION_SAVED_GENERATION_KEY, "1");
}

/**
 * Run `start()` but give up after `timeoutMs`, reporting which happened. Never
 * rejects — callers decide what a failure means, and a `try/catch` around an
 * `await` does nothing for a promise that never settles.
 * @param {() => unknown} start
 * @param {number} timeoutMs
 * @returns {Promise<"ok" | "failed" | "timeout">}
 */
export function settleWithin(start, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), timeoutMs);
    /** @param {"ok" | "failed"} outcome */
    const done = (outcome) => {
      clearTimeout(timer);
      resolve(outcome);
    };
    try {
      Promise.resolve(start()).then(
        () => done("ok"),
        () => done("failed"),
      );
    } catch {
      done("failed");
    }
  });
}

/**
 * @typedef {object} SignOutSteps
 * @property {boolean} livePreview Whether the app is the sandbox preview iframe.
 * @property {boolean} hasBearer Whether a preview bearer token is stored.
 * @property {() => unknown} requestSignOut Ask the server to end the session; must reject on a failed response.
 * @property {() => void} clearToken Drop the stored bearer token.
 * @property {() => void} redirect Leave the page.
 * @property {number} [timeoutMs]
 */

/**
 * End the session, then clear the local token and redirect.
 *
 * In the live preview those last two always run. When deployed they run only if
 * the server confirmed, because nothing else can clear the cookie — a failed or
 * timed-out sign-out throws rather than reporting a sign-out that did not
 * happen.
 * @param {SignOutSteps} steps
 * @returns {Promise<void>}
 */
export async function runSignOut({
  livePreview,
  hasBearer,
  requestSignOut,
  clearToken,
  redirect,
  timeoutMs,
}) {
  if (livePreview) {
    // No bearer means a partitioned iframe with nothing to invalidate; with one,
    // still invalidate it server-side, just don't block on the answer.
    if (hasBearer) {
      await settleWithin(requestSignOut, timeoutMs ?? signOutTimeoutMs(livePreview));
    }
    clearToken();
    redirect();
    return;
  }

  const outcome = await settleWithin(requestSignOut, timeoutMs ?? signOutTimeoutMs(livePreview));
  if (outcome !== "ok") {
    throw new Error(
      outcome === "timeout"
        ? "Sign-out timed out — you are still signed in. Please try again."
        : "Sign-out failed — you are still signed in. Please try again.",
    );
  }
  clearToken();
  redirect();
}

/**
 * @typedef {object} PreSignInSteps
 * @property {boolean} livePreview Whether the app is the sandbox preview iframe.
 * @property {boolean} hasBearer Whether a preview bearer token is stored.
 * @property {() => unknown} requestSignOut Ask the server to end any prior session.
 * @property {() => void} clearToken Drop the stored bearer token.
 * @property {boolean} [requireConfirmation] A known signed-in account must end before switching.
 * @property {number} [timeoutMs]
 */

/**
 * Drop any prior session before a new sign-in starts, so switching providers
 * actually switches identity.
 *
 * First-time sign-in remains best effort when no existing account was verified.
 * A known cookie session must finish signing out before another OAuth attempt
 * starts; failure preserves its local token and stops the switch. Preview-only
 * bearer sessions retain their local-clear policy. The wait is bounded by the
 * same per-environment rule as `runSignOut`.
 * @param {PreSignInSteps} steps
 * @returns {Promise<void>}
 */
export async function runPreSignInSignOut({
  livePreview,
  hasBearer,
  requestSignOut,
  clearToken,
  timeoutMs,
  requireConfirmation = false,
}) {
  // In the preview a missing bearer means there is nothing to clear.
  if (hasBearer || !livePreview) {
    const outcome = await settleWithin(requestSignOut, timeoutMs ?? signOutTimeoutMs(livePreview));
    if (requireConfirmation && !livePreview && outcome !== "ok") {
      throw new Error("The previous session could not be ended. Account switching stopped; try signing out again.");
    }
  }
  clearToken();
}
