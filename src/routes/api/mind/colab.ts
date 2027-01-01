import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { allowSharedMindRequest } from "@/lib/mind/rate-limit.server";
import { readJsonObjectBody } from "@/lib/mind/request-body";
import { saveAiProvider } from "@/lib/mind/ai-provider-config.server";
import {
  buildColabHostNotebook,
  COLAB_HOST_PRESETS,
  probeColabRuntime,
  validateColabEndpointUrl,
  type ColabHostPresetId,
} from "@/lib/mind/colab-runtime";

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

function isPresetId(value: unknown): value is ColabHostPresetId {
  return typeof value === "string" && COLAB_HOST_PRESETS.some((p) => p.id === value);
}

export const Route = createFileRoute("/api/mind/colab")({
  server: {
    handlers: {
      GET: () => reply({ ok: true, presets: COLAB_HOST_PRESETS }),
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
        if (!await allowSharedMindRequest("colab_runtime", userId, 20)) {
          return reply({ ok: false, error: "Too many Colab requests. Wait a moment." }, 429);
        }
        const read = await readJsonObjectBody(request, 16_000);
        if (!read.ok) return reply({ ok: false, error: read.error }, read.status);
        const body = read.body;
        const action = typeof body.action === "string" ? body.action : "";

        if (action === "generate-notebook") {
          const preset: ColabHostPresetId = isPresetId(body.preset) ? body.preset : "ollama-llm";
          const model = typeof body.model === "string" ? body.model : undefined;
          const notebook = buildColabHostNotebook(preset, model);
          return reply({ ok: true, filename: `adrians-mind-os-${preset}.ipynb`, notebook });
        }

        if (action === "probe") {
          const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl : "";
          const token = typeof body.token === "string" ? body.token : "";
          const result = await probeColabRuntime({ baseUrl, token });
          return reply(result, result.ok ? 200 : 200);
        }

        if (action === "register") {
          const checked = validateColabEndpointUrl(typeof body.baseUrl === "string" ? body.baseUrl : "");
          if (!checked.ok) return reply({ ok: false, error: checked.error }, 400);
          const token = typeof body.token === "string" ? body.token.trim() : "";
          const model = typeof body.model === "string" ? body.model.trim() : "";
          const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 60) : "Google Colab GPU";
          const saved = await saveAiProvider(userId, {
            label,
            baseUrl: `${checked.url}/v1`,
            apiKey: token,
            model,
          });
          if (!saved.ok) return reply({ ok: false, error: saved.error }, 400);
          return reply({ ok: true, provider: saved.provider });
        }

        return reply({ ok: false, error: "Unsupported Colab action." }, 400);
      },
    },
  },
});
