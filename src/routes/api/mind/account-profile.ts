import { createFileRoute } from "@tanstack/react-router";
import { DEV_USER_ID, requireUserId } from "@/lib/auth/verify.server";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { withUserScope } from "@/lib/db";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { readJsonObjectBody } from "@/lib/mind/request-body";
import { defaultWorkspaceProfile, readWorkspaceProfile, validateWorkspaceProfile } from "@/lib/mind/workspace-profile-data";
import { readAccountProfile, saveAccountProfile } from "@/lib/mind/account-profile.server";

const MAX_PROFILE_CHARS = 20_000;
const revisionFormat = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body: object, status = 200) => Response.json(body, {
  status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
});

async function handle(request: Request) {
  if (!assertSameOrigin(request).ok) return json({ error: "Open profile settings inside Adrian." }, 403);
  let owner: string;
  try { owner = await requireUserId(request.headers.get("authorization")?.replace(/^Bearer\s+/i, "")); }
  catch (error) { return json({ error: "Sign in to manage your account profile." }, sessionErrorStatus(error)); }
  if (owner === DEV_USER_ID) return json({ error: "Sign in to manage your account profile." }, 401);
  try {
    if (request.method === "GET") {
      if (new URL(request.url).searchParams.get("owner") !== owner) return json({ error: "The account changed. Reopen Profile." }, 409);
      const record = await withUserScope(owner, (tx) => readAccountProfile(tx, owner));
      return json(record ?? { profile: null, revision: null });
    }
    const parsed = await readJsonObjectBody(request, MAX_PROFILE_CHARS + 8192);
    if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
    const body = parsed.body;
    if (body.owner !== owner) return json({ error: "The account changed. Reopen Profile." }, 409);
    const revision = body.revision;
    if (revision !== null && (typeof revision !== "string" || !revisionFormat.test(revision))) {
      return json({ error: "Refresh your account profile before saving." }, 400);
    }
    if (!body.profile || typeof body.profile !== "object" || Array.isArray(body.profile)) {
      return json({ error: "A profile object is required." }, 400);
    }
    const rawProfile = body.profile as Record<string, unknown>;
    if (typeof rawProfile.name !== "string" || !rawProfile.name.trim()) return json({ error: "Enter a display name." }, 400);
    const encoded = JSON.stringify(rawProfile);
    if (encoded.length > MAX_PROFILE_CHARS) return json({ error: "The profile is too large to save." }, 413);
    const profile = readWorkspaceProfile(encoded, defaultWorkspaceProfile("My workspace"));
    const validation = validateWorkspaceProfile(profile);
    if (validation) return json({ error: validation }, 400);
    // The account photo is stored separately and never duplicated in profile JSON.
    const privateProfile = { ...profile };
    delete privateProfile.avatar;
    const saved = await withUserScope(owner, (tx) => saveAccountProfile(tx, owner, privateProfile, revision as string | null));
    return saved ? json(saved) : json({ error: "Your profile changed in another session. Refresh before saving." }, 409);
  } catch {
    return json({ error: "Profile storage could not confirm this action." }, 503);
  }
}

export const Route = createFileRoute("/api/mind/account-profile")({
  server: { handlers: { GET: ({ request }) => handle(request), POST: ({ request }) => handle(request) } },
});
