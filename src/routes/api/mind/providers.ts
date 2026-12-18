import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { allowSharedMindRequest as allowMindRequest } from "@/lib/mind/rate-limit.server";
import { readHaltState } from "@/lib/mind/halt.server";
import { listEnvironmentModelCatalogs, refreshEnvironmentModelCatalog } from "@/lib/mind/environment-model-catalog.server";
import { buildHubProviderStatuses, loadAiHubGuardrails, saveAiHubGuardrails } from "@/lib/mind/ai-hub-policy.server";
import { recordPermissionCenterEvent } from "@/lib/mind/permission-center.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";
import {
  listAiProviders, saveAiProvider, deleteAiProvider, discoverAiModels, setAiProviderModel, rotateAiProviderKey, listAiProviderDependencies,
} from "@/lib/mind/ai-provider-config.server";

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

async function owner(request: Request): Promise<string> {
  return requireUserId(readBearerToken(request));
}

export const Route = createFileRoute("/api/mind/providers")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        let userId: string;
        try {
          userId = await owner(request);
        } catch (error) {
          const status = sessionErrorStatus(error);
          return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Provider settings are unavailable. Try again shortly." }, status);
        }
        try {
          const providers = await listAiProviders(userId);
          return reply({
            ok: true,
            ownerId: userId,
            providers,
            environmentCatalogs: await listEnvironmentModelCatalogs(userId),
            hubGuardrails: loadAiHubGuardrails(userId),
            hubProviders: buildHubProviderStatuses(userId, providers),
          });
        } catch {
          return reply({ ok: false, error: "Provider settings are unavailable. Try again shortly." }, 503);
        }
      },
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return reply({ ok: false, error: origin.error }, 403);
        let userId: string;
        try { userId = await owner(request); }
        catch (error) {
          const status = sessionErrorStatus(error);
          return reply({ ok: false, error: status === 401 ? "Sign in is required." : "Provider settings could not verify your session." }, status);
        }
        if (!await allowMindRequest("provider_config", userId, 15)) {
          return reply({ ok: false, error: "Too many provider changes. Please wait." }, 429);
        }
        const parsed = await readJsonObjectBody(request, 6000);
        if (!parsed.ok) return reply({ ok: false, error: parsed.status === 413 ? "The provider configuration is too large." : "Invalid JSON input." }, parsed.status);
        const data = parsed.body;
        if (data.expectedOwnerId !== userId) return reply({ ok: false, error: "The signed-in account changed. Reload provider settings before making changes." }, 409);
        try {
          if (data.action === "guardrails") {
            const actor = data.actor === "eve" || data.actor === "agent" ? data.actor : "owner";
            const saved = await saveAiHubGuardrails(userId, data.guardrails, { actor });
            if (!saved.ok) return reply(saved, actor !== "owner" ? 403 : 503);
            const providers = await listAiProviders(userId).catch(() => []);
            return reply({
              ok: true,
              hubGuardrails: saved.guardrails,
              hubProviders: buildHubProviderStatuses(userId, providers),
            });
          }
          if (data.action === "save" || data.action === "discover" || data.action === "discover-environment") {
            const halt = await readHaltState(userId);
            if (halt === "unknown") return reply({ ok: false, error: "Emergency stop status is unavailable. Try again when storage is reachable." }, 503);
            if (halt === "on") {
              await recordPermissionCenterEvent(userId, { requester: "ai-hub", action: "provider_key", target: String(data.action), kind: "refused", actor: "owner", status: "denied", emergencyStopOn: true, detail: "Emergency stop is on. Provider operation paused." });
              return reply({ ok: false, error: "Emergency stop is on. Model discovery is paused." }, 423);
            }
          }
          if (data.action === "discover-environment") {
            const { sharedIntegrationCircuits } = await import("@/lib/mind/integration-resilience");
            const providerKey = typeof data.provider === "string" && data.provider.trim() ? data.provider.trim() : "unknown";
            const discovered = await refreshEnvironmentModelCatalog(userId, data.provider, {
              circuits: sharedIntegrationCircuits,
              circuitKey: "owner:" + userId + ":discovery:" + providerKey,
            });
            return reply(discovered, discovered.ok ? 200 : 400);
          }
          if (data.action === "save") {
            const saved = await saveAiProvider(userId, data);
            if (!saved.ok) return reply(saved, 400);
            await recordPermissionCenterEvent(userId, { requester: "ai-hub", action: "provider_key", target: `save ${saved.provider.label} (${saved.provider.host})`, kind: "approved", actor: "owner", status: "approved", detail: "Owner saved an encrypted provider credential. Zero-spend default applies until opt-in; no paid inference was run." });
            const discovered = await discoverAiModels(userId, saved.provider.id);
            return reply({ ok: true, saved: true, stage: "saved", provider: discovered.provider || saved.provider, discovery: { ok: discovered.ok, error: discovered.ok ? undefined : discovered.error }, inferenceVerified: false });
          }
          if (data.action === "discover" && typeof data.id === "string") {
            const discovered = await discoverAiModels(userId, data.id);
            return reply(discovered, discovered.ok ? 200 : 400);
          }
          if (data.action === "model" && typeof data.id === "string" && typeof data.model === "string") {
            const result = await setAiProviderModel(userId, data.id, data.model);
            return reply(result, result.ok ? 200 : 400);
          }
          if (data.action === "rotate-key" && typeof data.id === "string") {
            const result = await rotateAiProviderKey(userId, data.id, data.apiKey);
            if (result.ok) {
              await recordPermissionCenterEvent(userId, { requester: "ai-hub", action: "provider_key", target: `rotate-key ${result.provider.label}`, kind: "approved", actor: "owner", status: "approved", detail: "Owner rotated provider credential; capabilities remain unverified until tested." });
            }
            return reply(result, result.ok ? 200 : 400);
          }
          if (data.action === "delete" && typeof data.id === "string") {
            const deleted = await deleteAiProvider(userId, data.id);
            if (deleted.ok) {
              await recordPermissionCenterEvent(userId, { requester: "ai-hub", action: "provider_key", target: `disconnect ${data.id}`, kind: "revoked", actor: "owner", status: "revoked", detail: "Owner disconnected and removed provider credential." });
            }
            return reply(deleted, deleted.ok ? 200 : 404);
          }
          if (data.action === "dependencies" && typeof data.id === "string") {
            const result = await listAiProviderDependencies(userId, data.id);
            return reply(result, result.ok ? 200 : 404);
          }
          return reply({ ok: false, error: "Unknown provider action." }, 400);
        } catch {
          return reply({ ok: false, error: "The provider database operation failed. Nothing was reported as successful." }, 503);
        }
      },
    },
  },
});
