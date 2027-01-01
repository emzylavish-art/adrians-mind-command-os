import { createFileRoute } from "@tanstack/react-router";
import { readBearerToken } from "@/lib/auth/bearer";
import { sessionErrorStatus } from "@/lib/auth/session-resolution";
import { requireUserId } from "@/lib/auth/verify.server";
import { assertSameOrigin } from "@/lib/mind/connectors/oauth-csrf";
import { allowSharedMindRequest } from "@/lib/mind/rate-limit.server";
import { listAiProviders } from "@/lib/mind/ai-provider-config.server";
import { resolveVoiceApiKey } from "@/lib/mind/voice/keys";
import {
  BUILTIN_PROVIDER_VOICES,
  discoverVoicesForProvider,
  VoiceFailoverRouter,
  type DiscoveredVoice,
  type VoiceProviderId,
} from "@/lib/mind/voice/voice-router";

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

async function resolveVoices(userId: string, refresh: boolean) {
  const configured: VoiceProviderId[] = [];
  const voices: DiscoveredVoice[] = [...BUILTIN_PROVIDER_VOICES.browser];
  const notes: Record<string, string> = {};

  const envMap: Array<[VoiceProviderId, string | undefined]> = [
    ["xai", resolveVoiceApiKey(process.env)],
    ["openai", process.env.OPENAI_API_KEY?.trim()],
    ["gemini", process.env.GEMINI_API_KEY?.trim()],
    ["groq", process.env.GROQ_API_KEY?.trim()],
    ["elevenlabs", process.env.ELEVENLABS_API_KEY?.trim()],
  ];

  for (const [provider, key] of envMap) {
    if (!key) continue;
    configured.push(provider);
    if (refresh || provider === "elevenlabs") {
      const res = await discoverVoicesForProvider({ provider, apiKey: key });
      notes[provider] = res.detail;
      voices.push(...res.voices);
    } else {
      voices.push(...BUILTIN_PROVIDER_VOICES[provider]);
      notes[provider] = `${provider} key configured.`;
    }
  }

  try {
    const ownerProviders = await listAiProviders(userId);
    for (const row of ownerProviders) {
      const host = String(row.host || "").toLowerCase();
      const mapped: VoiceProviderId | null =
        host.includes("x.ai") ? "xai"
          : host.includes("openai.com") ? "openai"
            : host.includes("googleapis.com") ? "gemini"
              : host.includes("groq.com") ? "groq"
                : host.includes("elevenlabs.io") ? "elevenlabs"
                  : null;
      if (mapped && !configured.includes(mapped)) {
        configured.push(mapped);
        voices.push(...BUILTIN_PROVIDER_VOICES[mapped]);
        notes[mapped] = `${row.label} connected via saved account provider.`;
      }
    }
  } catch {
    notes.accountProviders = "Saved account providers could not be queried right now.";
  }

  const router = new VoiceFailoverRouter();
  return {
    ok: true,
    providers: [...configured, "browser"] as VoiceProviderId[],
    voices,
    notes,
    failoverChain: {
      tts: router.planChain("tts", configured, "auto"),
      stt: router.planChain("stt", configured, "auto"),
      realtime: router.planChain("realtime", configured, "auto"),
    },
  };
}

export const Route = createFileRoute("/api/mind/voice/voices")({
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
        if (!await allowSharedMindRequest("voice_voices_get", userId, 30)) {
          return reply({ ok: false, error: "Too many voice refreshes. Wait a moment." }, 429);
        }
        return reply(await resolveVoices(userId, false));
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
        if (!await allowSharedMindRequest("voice_voices_refresh", userId, 12)) {
          return reply({ ok: false, error: "Too many voice refreshes. Wait a moment." }, 429);
        }
        return reply(await resolveVoices(userId, true));
      },
    },
  },
});
