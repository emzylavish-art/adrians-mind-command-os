import { createFileRoute } from "@tanstack/react-router";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { allowSharedMindRequest } from "@/lib/mind/rate-limit.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";
import {
  readOwnerHyperbrowserApiKey,
  removeOwnerHyperbrowserApiKey,
  saveOwnerHyperbrowserApiKey,
} from "@/lib/mind/hyperbrowser-cloud.server";
import { getSql } from "@/lib/db";

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

export const Route = createFileRoute("/api/mind/hyperbrowser/key")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
        let owner: string;
        try {
          owner = await requireUserId(request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || undefined);
        } catch {
          return reply({ ok: false, error: "Sign in is required." }, 401);
        }
        const parsed = await readJsonObjectBody(request, 2048);
        if (!parsed.ok) return reply({ ok: false, error: parsed.error }, parsed.status);
        const action = parsed.body.action;
        const sql = await getSql();
        if (action === "status") {
          const key = await readOwnerHyperbrowserApiKey(owner, { sql });
          return reply({ ok: true, configured: Boolean(key) });
        }
        if (!await allowSharedMindRequest("hyperbrowser_key", owner, 5)) {
          return reply({ ok: false, error: "Too many key changes. Please wait." }, 429);
        }
        if (action === "save") {
          const key = typeof parsed.body.key === "string" ? parsed.body.key : "";
          const saved = await saveOwnerHyperbrowserApiKey(owner, key, { sql });
          if (!saved.ok) return reply(saved, 400);
          return reply({ ok: true, configured: true });
        }
        if (action === "disconnect") {
          const removed = await removeOwnerHyperbrowserApiKey(owner, { sql });
          if (!removed.ok) return reply(removed, 409);
          return reply({ ok: true, configured: false });
        }
        return reply({ ok: false, error: "Choose a supported Hyperbrowser key action." }, 400);
      },
    },
  },
});
