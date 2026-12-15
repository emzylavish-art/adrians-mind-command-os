import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { saveCustomConnection } from "@/lib/mind/custom-connection";
import { kimiDeviceStatus, pollKimiDeviceLogin, startKimiDeviceLogin } from "@/lib/mind/kimi/device-login.server";
import { listKimiPlugins } from "@/lib/mind/kimi/plugin-catalog.server";
import { handleKimiProviders } from "@/lib/mind/kimi/phase4.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

export const Route = createFileRoute("/api/mind/build/providers")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("view") !== "kimi") return handleKimiProviders(request);
        let userId: string;
        try {
          userId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Provider status could not verify your session." }, status);
        }
        try {
          const status = await kimiDeviceStatus(userId);
          const plugins = status.state === "connected" ? await listKimiPlugins(userId) : { ok: true as const, plugins: [] };
          return json({ ok: true, ...status, plugins: plugins.ok ? plugins.plugins : [], pluginError: plugins.ok ? undefined : plugins.error });
        } catch {
          return json({ ok: false, error: "Provider status is temporarily unavailable." }, 503);
        }
      },
      POST: async ({ request }) => {
        const origin = assertSameOrigin(request);
        if (!origin.ok) return json({ ok: false, error: origin.error }, 403);
        const parsed = await readJsonObjectBody(request.clone(), 65_536);
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
        const body = parsed.body;
        if (!body.action || body.action === "save") return handleKimiProviders(request);
        let userId: string;
        try {
          userId = await requireUserId(readBearerToken(request));
        } catch (error) {
          const status = sessionErrorStatus(error);
          return json({ ok: false, error: status === 401 ? "Sign in is required." : "Provider action could not verify your session." }, status);
        }
        try {
          if (body.action === "device_start") return json(await startKimiDeviceLogin(userId));
          if (body.action === "device_poll") return json(await pollKimiDeviceLogin(userId));
          if (body.action === "mcp_save") {
            const saved = await saveCustomConnection(null, userId, {
              label: typeof body.label === "string" && body.label.trim() ? body.label : "Kimi MCP",
              kind: "mcp",
              url: typeof body.url === "string" ? body.url : "",
              auth: "none",
            });
            return json(saved, saved.ok ? 200 : 400);
          }
          return json({ ok: false, error: "Unknown Kimi connection action." }, 400);
        } catch {
          return json({ ok: false, error: "Provider action could not be completed." }, 503);
        }
      },
    },
  },
});
