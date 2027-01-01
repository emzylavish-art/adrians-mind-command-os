import type { LiveTurnResult } from "./live-turn.ts";

export const CHAT_GATEWAY_HEADER = "x-mind-chat-gateway";

const GATEWAY_TIMEOUT_MS = 90_000;
const MAX_PROMPT_CHARS = 20_000;

type Body = Record<string, unknown>;

function imageDataUrl(img: unknown): string | null {
  if (typeof img === "string") return img.startsWith("data:image/") ? img : null;
  if (img && typeof img === "object") {
    const row = img as { dataUrl?: unknown; src?: unknown; url?: unknown };
    for (const value of [row.dataUrl, row.src, row.url]) {
      if (typeof value === "string" && value.startsWith("data:image/")) return value;
    }
  }
  return null;
}

/** Build the router prompt from recent history plus the new message. */
export function chatGatewayPrompt(body: Body): string | null {
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) return null;
  const history = Array.isArray(body.history) ? body.history.slice(-12) : [];
  const lines: string[] = [];
  for (const entry of history) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as { role?: unknown; content?: unknown };
    if (typeof row.role !== "string" || typeof row.content !== "string" || !row.content.trim()) continue;
    lines.push(`${row.role.toLowerCase() === "user" ? "User" : "Assistant"}: ${row.content.trim().slice(0, 2000)}`);
  }
  const tail = `User: ${text}\nAssistant:`;
  let prompt = [...lines, tail].join("\n");
  while (prompt.length > MAX_PROMPT_CHARS && lines.length) {
    lines.shift();
    prompt = [...lines, tail].join("\n");
  }
  return prompt.length > MAX_PROMPT_CHARS ? null : prompt;
}

/**
 * Route an opted-in Chat turn through the gateway auto-router.
 * Returns null whenever the existing /api/mind/turn path should answer instead.
 */
export async function routeChatTurnViaGateway(input: {
  url: string;
  body: unknown;
  headers: HeadersInit;
  signal: AbortSignal;
  fetchImpl: typeof fetch;
  onDelta: (text: string) => void;
}): Promise<LiveTurnResult | null> {
  const headers = new Headers(input.headers);
  if (headers.get(CHAT_GATEWAY_HEADER) !== "1") return null;
  if (!/\/api\/mind\/turn(?:\?.*)?$/.test(input.url)) return null;
  if (!input.body || typeof input.body !== "object") return null;
  const body = input.body as Body;
  if (body.composerMode === "orchestrator" || body.orchestrator || body.consult) return null;
  if (input.signal.aborted) return null;

  const prompt = chatGatewayPrompt(body);
  if (!prompt) return null;

  const images: string[] = [];
  if (Array.isArray(body.images) && body.images.length) {
    if (body.images.length > 4) return null;
    for (const img of body.images) {
      const url = imageDataUrl(img);
      if (!url) return null;
      images.push(url);
    }
  }

  // Call through globalThis so the browser fetch keeps its required Window receiver.
  const fetcher: typeof fetch = input.fetchImpl.bind(globalThis);
  const gatewayUrl = input.url.replace(/\/api\/mind\/turn(?=\?|$)/, "/api/mind/gateway-router");
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), GATEWAY_TIMEOUT_MS);
  const onAbort = () => timeout.abort();
  input.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const out: Record<string, string> = { "content-type": "application/json" };
    const auth = headers.get("authorization");
    if (auth) out.authorization = auth;
    const response = await fetcher(gatewayUrl, {
      method: "POST",
      credentials: "same-origin",
      headers: out,
      signal: timeout.signal,
      body: JSON.stringify(images.length ? { text: prompt, images } : { text: prompt }),
    });
    if (!response.ok || input.signal.aborted) return null;
    const json = (await response.json()) as { ok?: unknown; text?: unknown; record?: Record<string, unknown>; badge?: Record<string, unknown> } | null;
    if (!json || json.ok !== true || typeof json.text !== "string" || !json.text.trim()) return null;
    const record = json.record ?? {};
    const badge = json.badge ?? {};
    const category = typeof record.category === "string" ? record.category : null;
    const provider = typeof record.provider === "string" ? record.provider : null;
    const model = typeof record.model === "string" ? record.model : null;
    if (!category || !provider || !model) return null;
    const fellBack = badge.fellBack === true;
    input.onDelta(json.text);
    return {
      ok: true,
      text: json.text,
      provider: `Auto · ${category}`,
      model: `${provider}/${model}${fellBack ? " (fallback)" : ""}`,
      usage: null,
      usedIds: [],
      requestId: null,
    };
  } catch (err) {
    if (input.signal.aborted) throw err;
    return null;
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener("abort", onAbort);
  }
}

// src/lib/mind/chat-gateway-route.ts
export interface GatewayRouteView {
  category: string;
  provider: string;
  model: string;
  fellBack: boolean;
}

export function readGatewayRoute(value: unknown): GatewayRouteView | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value)
  )
    return undefined;

  const obj = value as Record<string, unknown>;

  const category = typeof obj.category === "string" ? obj.category : "";
  const validCategories = ["code", "reasoning", "chat", "vision"];
  if (!validCategories.includes(category)) return undefined;

  const provider = typeof obj.provider === "string" && obj.provider.length > 0 ? obj.provider : "";
  const model = typeof obj.model === "string" && obj.model.length > 0 ? obj.model : "";
  const attempts = Array.isArray(obj.attempts) ? obj.attempts : [];

  if (!provider || !model) return undefined;

  const fellBack =
    attempts.filter(
      (a) => a && typeof a === "object" && (a as any).status !== "skipped_no_key"
    ).length > 1;

  return { category, provider, model, fellBack };
}

export function gatewayBadgeFields(route: GatewayRouteView): { provider: string; model: string } {
  const provider = `Auto · ${route.category}`;
  const model = `${route.provider}/${route.model}${route.fellBack ? " (fallback)" : ""}`;
  return { provider, model };
}
