import { haltIsOn } from "@/lib/mind/halt.server";
import { externalResourceCall } from "@/lib/mind/external-resource-call.server";
import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { allowSharedMindRequest as allowMindRequest } from "@/lib/mind/rate-limit.server";
import { NUANCE_PERSONAS, redactSecrets } from "@/lib/mind/nuance-live";
import { hasForbiddenPollutionKey } from "@/lib/mind/request-body";
import {
  endSavedConversation,
  listSavedActiveConversations,
  mintSavedNuanceSessionForPersona,
  readOwnerNuanceKey,
} from "@/lib/mind/nuance-live.server";

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

async function caller(request: Request): Promise<string | Response> {
  try {
    return await requireUserId(readBearerToken(request));
  } catch (error) {
    const status = sessionErrorStatus(error);
    return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Nuance session could not verify your account." }, status);
  }
}

async function readOptionalBoundedText(request: Request, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false; status: 413 }> {
  const declared = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, status: 413 };
  if (!request.body) return { ok: true, text: "" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(merged) };
}

export const Route = createFileRoute("/api/mind/nuance/session")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const user = await caller(request);
        if (user instanceof Response) return user;
        const configured = await readOwnerNuanceKey(user) !== null;
        const active = configured ? await listSavedActiveConversations(user) : null;
        return reply({
          ok: true,
          configured,
          personas: NUANCE_PERSONAS,
          active: active?.ok ? active.ids.length : null,
          providerState: !active ? "unconfigured" : active.ok ? "verified" : active.status === 401 || active.status === 403 ? "rejected" : "unavailable",
          providerDetail: active && !active.ok ? active.error : null,
        });
      },
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
        const user = await caller(request);
        if (user instanceof Response) return user;
        if (!await allowMindRequest("nuance_session", user, 8)) {
          return reply({ ok: false, error: "Too many video calls. Please wait." }, 429);
        }
        let camera = false;
        let persona = "sonia";
        let action = "start";
        let endId = "";
        try {
          const limited = await readOptionalBoundedText(request, 2_000);
          if (!limited.ok) return reply({ ok: false, error: "That request is too large." }, 413);
          if (limited.text.trim()) {
            const body = JSON.parse(limited.text) as Record<string, unknown>;
            if (!body || typeof body !== "object" || Array.isArray(body) || hasForbiddenPollutionKey(body)) {
              return reply({ ok: false, error: "The video call request was not understood." }, 400);
            }
            camera = body.camera === true;
            if (typeof body.persona === "string") persona = body.persona;
            if (body.action === "end") action = "end";
            if (typeof body.id === "string") endId = body.id;
          }
        } catch {
          return reply({ ok: false, error: "The video call request was not understood." }, 400);
        }
        if (action === "end") {
          if (endId) {
            const ended = await endSavedConversation(user, endId);
            if (!ended.ok) return reply({ ok: false, error: ended.error }, 502);
            return reply({ ok: true, ended: 1 });
          }
          return reply({ ok: false, error: "Select the call to end." }, 400);
        }
        if (await haltIsOn(user)) return reply({ ok: false, error: "Emergency stop is on or unavailable. Session was not started." }, 403);
        const minted = await externalResourceCall({ owner: user, provider: "nuance", model: persona, unknownTokens: true }, () => mintSavedNuanceSessionForPersona(user, camera, persona));
        if (!minted.ok) return reply({ ok: false, error: redactSecrets(minted.error) }, minted.status);
        return reply({ ok: true, token: minted.token, persona });
      },
    },
  },
});
