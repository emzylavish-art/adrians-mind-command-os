export type VoiceProviderId =
  | "xai"
  | "openai"
  | "gemini"
  | "groq"
  | "elevenlabs"
  | "compatible"
  | "browser";

export type VoiceDirection = "stt" | "tts" | "realtime";

export interface DiscoveredVoice {
  id: string;
  name: string;
  provider: VoiceProviderId;
  lang?: string;
  dynamic?: boolean;
}

export interface VoiceProviderHealth {
  provider: VoiceProviderId;
  available: boolean;
  cooldownUntil?: number;
  lastError?: string;
}

export const BUILTIN_PROVIDER_VOICES: Readonly<Record<VoiceProviderId, readonly DiscoveredVoice[]>> = Object.freeze({
  xai: Object.freeze([
    { id: "eve", name: "Eve", provider: "xai" as const },
    { id: "ara", name: "Ara", provider: "xai" as const },
    { id: "rex", name: "Rex", provider: "xai" as const },
    { id: "sal", name: "Sal", provider: "xai" as const },
    { id: "leo", name: "Leo", provider: "xai" as const },
  ]),
  openai: Object.freeze([
    { id: "alloy", name: "Alloy", provider: "openai" as const },
    { id: "ash", name: "Ash", provider: "openai" as const },
    { id: "coral", name: "Coral", provider: "openai" as const },
    { id: "echo", name: "Echo", provider: "openai" as const },
    { id: "fable", name: "Fable", provider: "openai" as const },
    { id: "nova", name: "Nova", provider: "openai" as const },
    { id: "onyx", name: "Onyx", provider: "openai" as const },
    { id: "sage", name: "Sage", provider: "openai" as const },
    { id: "shimmer", name: "Shimmer", provider: "openai" as const },
  ]),
  gemini: Object.freeze([
    { id: "Aoede", name: "Aoede", provider: "gemini" as const },
    { id: "Charon", name: "Charon", provider: "gemini" as const },
    { id: "Fenrir", name: "Fenrir", provider: "gemini" as const },
    { id: "Kore", name: "Kore", provider: "gemini" as const },
    { id: "Puck", name: "Puck", provider: "gemini" as const },
  ]),
  groq: Object.freeze([
    { id: "Fritz-PlayAI", name: "Fritz (PlayAI)", provider: "groq" as const },
    { id: "Arista-PlayAI", name: "Arista (PlayAI)", provider: "groq" as const },
    { id: "Celeste-PlayAI", name: "Celeste (PlayAI)", provider: "groq" as const },
    { id: "Mason-PlayAI", name: "Mason (PlayAI)", provider: "groq" as const },
  ]),
  elevenlabs: Object.freeze([] as DiscoveredVoice[]),
  compatible: Object.freeze([] as DiscoveredVoice[]),
  browser: Object.freeze([
    { id: "default", name: "Browser default voice", provider: "browser" as const },
  ]),
});

export function redactVoiceError(message: string, secret?: string): string {
  let out = String(message || "Voice request failed.");
  if (secret && secret.length >= 6) {
    out = out.split(secret).join("[redacted]");
  }
  return out
    .replace(/\b(sk|gsk|xai|xi|AIza)[-_A-Za-z0-9]{10,}/g, "[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer [redacted]")
    .slice(0, 240);
}

function assertHttpsEndpoint(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("Voice discovery endpoints must use HTTPS.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Voice discovery endpoints must not embed credentials.");
  }
  return parsed;
}

export async function discoverVoicesForProvider(input: {
  provider: VoiceProviderId;
  apiKey?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ ok: boolean; voices: DiscoveredVoice[]; detail: string; status?: number }> {
  const { provider, apiKey, baseUrl, fetchImpl = fetch, timeoutMs = 8000 } = input;
  const fallback = [...BUILTIN_PROVIDER_VOICES[provider]];

  if (provider === "browser") {
    return { ok: true, voices: fallback, detail: "Browser SpeechSynthesis voices are loaded on the device." };
  }
  const cleanKey = apiKey?.trim() ?? "";
  if (!cleanKey) {
    return { ok: false, voices: fallback, detail: `No API key connected for ${provider}.` };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    if (provider === "elevenlabs") {
      const url = assertHttpsEndpoint("https://api.elevenlabs.io/v1/voices");
      const res = await fetchImpl(url.toString(), {
        method: "GET",
        redirect: "error",
        headers: { "xi-api-key": cleanKey, accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, voices: [], detail: `ElevenLabs returned HTTP ${res.status}.`, status: res.status };
      }
      const data = await res.json() as { voices?: Array<{ voice_id?: unknown; name?: unknown; labels?: { language?: unknown } }> };
      const voices: DiscoveredVoice[] = (Array.isArray(data.voices) ? data.voices : [])
        .map((row) => ({
          id: typeof row.voice_id === "string" ? row.voice_id.trim() : "",
          name: typeof row.name === "string" ? row.name.trim() : "",
          provider: "elevenlabs" as const,
          ...(typeof row.labels?.language === "string" ? { lang: row.labels.language } : {}),
          dynamic: true,
        }))
        .filter((v) => v.id && v.name)
        .slice(0, 120);
      return { ok: true, voices, detail: `Discovered ${voices.length} live ElevenLabs voices.`, status: res.status };
    }

    const endpoint =
      provider === "openai"
        ? "https://api.openai.com/v1/models"
        : provider === "xai"
          ? "https://api.x.ai/v1/models"
          : provider === "groq"
            ? "https://api.groq.com/openai/v1/models"
            : provider === "gemini"
              ? "https://generativelanguage.googleapis.com/v1beta/models"
              : baseUrl
                ? `${baseUrl.replace(/\/+$/, "")}/models`
                : "";

    if (!endpoint) {
      return { ok: false, voices: fallback, detail: "Custom endpoint URL is required for discovery." };
    }
    const url = assertHttpsEndpoint(endpoint);
    const headers: Record<string, string> =
      provider === "gemini"
        ? { "x-goog-api-key": cleanKey, accept: "application/json" }
        : { authorization: `Bearer ${cleanKey}`, accept: "application/json" };

    const res = await fetchImpl(url.toString(), {
      method: "GET",
      redirect: "error",
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        voices: fallback,
        detail: `${provider} voice probe returned HTTP ${res.status}.`,
        status: res.status,
      };
    }
    const body = await res.json().catch(() => ({})) as { data?: Array<{ id?: unknown }>; models?: Array<{ name?: unknown; id?: unknown }> };
    const modelIds = [
      ...(Array.isArray(body.data) ? body.data.map((m) => (typeof m.id === "string" ? m.id : "")) : []),
      ...(Array.isArray(body.models) ? body.models.map((m) => (typeof m.id === "string" ? m.id : typeof m.name === "string" ? m.name.replace(/^models\//, "") : "")) : []),
    ].filter(Boolean);

    if (provider === "compatible") {
      const audioModels = modelIds.filter((id) => /tts|voice|audio|speech|kokoro|chatterbox|whisper|playai/i.test(id));
      const dynamicVoices: DiscoveredVoice[] = audioModels.slice(0, 40).map((id) => ({
        id,
        name: id,
        provider: "compatible",
        dynamic: true,
      }));
      return {
        ok: true,
        voices: dynamicVoices.length ? dynamicVoices : fallback,
        detail: dynamicVoices.length
          ? `Discovered ${dynamicVoices.length} compatible speech model(s).`
          : "Endpoint verified; no speech-tagged models advertised.",
        status: res.status,
      };
    }

    return {
      ok: true,
      voices: fallback.map((v) => ({ ...v, dynamic: true })),
      detail: `${provider} key verified (${modelIds.length} model(s) visible); ${fallback.length} voices ready.`,
      status: res.status,
    };
  } catch (err) {
    return {
      ok: false,
      voices: fallback,
      detail: redactVoiceError(err instanceof Error ? err.message : "Voice discovery failed.", cleanKey),
    };
  } finally {
    clearTimeout(timer);
  }
}

export class VoiceFailoverRouter {
  private readonly health = new Map<VoiceProviderId, VoiceProviderHealth>();

  recordSuccess(provider: VoiceProviderId): void {
    this.health.set(provider, { provider, available: true });
  }

  recordFailure(provider: VoiceProviderId, status: number | undefined, reason: string, now = Date.now()): void {
    const cooldownMs = status === 401 || status === 403 ? 180_000 : 60_000;
    this.health.set(provider, {
      provider,
      available: false,
      cooldownUntil: now + cooldownMs,
      lastError: redactVoiceError(reason),
    });
  }

  snapshot(providers: readonly VoiceProviderId[], now = Date.now()): VoiceProviderHealth[] {
    return providers.map((provider) => {
      const entry = this.health.get(provider);
      if (!entry) return { provider, available: true };
      const stillCooling = typeof entry.cooldownUntil === "number" && entry.cooldownUntil > now;
      return {
        provider,
        available: provider === "browser" ? true : !stillCooling,
        ...(stillCooling ? { cooldownUntil: entry.cooldownUntil } : {}),
        ...(entry.lastError ? { lastError: entry.lastError } : {}),
      };
    });
  }

  planChain(
    direction: VoiceDirection,
    availableProviders: readonly VoiceProviderId[],
    preferredProvider?: VoiceProviderId | "auto",
    now = Date.now(),
  ): VoiceProviderId[] {
    const defaultOrder: VoiceProviderId[] =
      direction === "realtime"
        ? ["xai", "openai", "gemini", "groq", "elevenlabs", "compatible", "browser"]
        : direction === "stt"
          ? ["groq", "openai", "xai", "gemini", "compatible", "browser"]
          : ["groq", "xai", "openai", "elevenlabs", "gemini", "compatible", "browser"];

    const allowed = new Set<VoiceProviderId>(availableProviders);
    const ordered: VoiceProviderId[] = [];
    if (preferredProvider && preferredProvider !== "auto" && (allowed.has(preferredProvider) || preferredProvider === "browser")) {
      ordered.push(preferredProvider);
    }
    for (const p of defaultOrder) {
      if ((allowed.has(p) || p === "browser") && !ordered.includes(p)) {
        ordered.push(p);
      }
    }
    const alive = ordered.filter((p) => {
      if (p === "browser") return true;
      const entry = this.health.get(p);
      return !entry || !entry.cooldownUntil || entry.cooldownUntil <= now;
    });
    if (!alive.includes("browser")) alive.push("browser");
    return alive;
  }

  async executeWithFailover<T>(
    direction: VoiceDirection,
    availableProviders: readonly VoiceProviderId[],
    preferredProvider: VoiceProviderId | "auto" | undefined,
    attempt: (provider: VoiceProviderId) => Promise<{ ok: true; value: T } | { ok: false; status?: number; error: string }>,
    now = Date.now(),
  ): Promise<{ ok: true; provider: VoiceProviderId; value: T; tried: VoiceProviderId[] } | { ok: false; tried: VoiceProviderId[]; error: string }> {
    const chain = this.planChain(direction, availableProviders, preferredProvider, now);
    const tried: VoiceProviderId[] = [];
    let lastError = "No voice provider answered.";
    for (const provider of chain) {
      tried.push(provider);
      try {
        const res = await attempt(provider);
        if (res.ok) {
          this.recordSuccess(provider);
          return { ok: true, provider, value: res.value, tried };
        }
        lastError = redactVoiceError(res.error);
        if (provider !== "browser") {
          this.recordFailure(provider, res.status, lastError, now);
        }
      } catch (err) {
        lastError = redactVoiceError(err instanceof Error ? err.message : "Voice attempt threw.");
        if (provider !== "browser") {
          this.recordFailure(provider, 500, lastError, now);
        }
      }
    }
    return { ok: false, tried, error: lastError };
  }
}
