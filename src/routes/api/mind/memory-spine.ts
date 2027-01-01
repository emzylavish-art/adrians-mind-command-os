import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { withUserScope } from "@/lib/db";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { buildCrossSurfaceMemorySnapshot } from "@/lib/mind/cross-surface-memory";
import { allowSharedMindRequest } from "@/lib/mind/rate-limit.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";
import { readSnapshot } from "@/lib/mind/store";
import { normalizeWorkspace } from "@/lib/mind/workspace";

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function loadSpine(userId: string, query: string, limit: number) {
  const raw = await withUserScope(userId, (tx) => readSnapshot(tx, userId));
  const ws = normalizeWorkspace(raw);
  const snapshot = buildCrossSurfaceMemorySnapshot(ws, query, limit);
  return { ok: true, ...snapshot };
}

export const Route = createFileRoute("/api/mind/memory-spine")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let userId: string;
        try {
          userId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Account verification unavailable." }, status);
        }
        if (!await allowSharedMindRequest("memory_spine_get", userId, 30)) {
          return reply({ ok: false, error: "Too many memory lookups. Wait a moment." }, 429);
        }
        const url = new URL(request.url);
        const query = (url.searchParams.get("q") || "").slice(0, 200);
        const limitRaw = Number(url.searchParams.get("limit") || "8");
        const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(24, Math.floor(limitRaw))) : 8;
        try {
          return reply(await loadSpine(userId, query, limit));
        } catch {
          return reply({ ok: false, error: "Cross-surface memory could not be read right now." }, 503);
        }
      },
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
        let userId: string;
        try {
          userId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Account verification unavailable." }, status);
        }
        if (!await allowSharedMindRequest("memory_spine_post", userId, 20)) {
          return reply({ ok: false, error: "Too many memory lookups. Wait a moment." }, 429);
        }
        const read = await readJsonObjectBody(request, 8_000);
        if (!read.ok) return reply({ ok: false, error: read.error }, read.status);
        const query = typeof read.body.query === "string" ? read.body.query.slice(0, 200) : "";
        const limitRaw = typeof read.body.limit === "number" ? read.body.limit : 8;
        const limit = Math.max(1, Math.min(24, Math.floor(limitRaw)));
        try {
          return reply(await loadSpine(userId, query, limit));
        } catch {
          return reply({ ok: false, error: "Cross-surface memory could not be read right now." }, 503);
        }
      },
    },
  },
});
