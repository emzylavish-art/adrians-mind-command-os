import { routeGatewayRequest } from "./gateway-auto-router.server.ts";
import {
  type GatewayRouteRecord,
} from "./gateway-auto-router.ts";

export function gatewayTurnPrompt(
  messages: readonly {
    role: string;
    content:
      | string
      | readonly (
          | { type: "text"; text: string }
          | { type: "image_url"; image_url: { url: string; detail?: string } }
        )[];
  }[]
): string | null {
  const lines = messages.map((m) => {
    const prefix = `${m.role.charAt(0).toUpperCase()}${m.role.slice(1).toLowerCase()}:` ;
    const txt =
      typeof m.content === "string"
        ? m.content
        : m.content
            .filter((c) => (c as any).type === "text")
            .map((c) => (c as any).text)
            .join(" ");
    return `${prefix} ${txt}`;
  });
  const out = `${lines.join("\n")}\nAssistant:`;
  return out.length > 60000 ? null : out;
}

export async function runTurnGateway(input: {
  prompt: string;
  userText: string;
  images: string[];
  signal: AbortSignal;
  onDispatch: () => void;
  budgetMs: number;
}): Promise<{ record: GatewayRouteRecord; text: string } | null> {
  if (input.signal.aborted) return null;
  const overall = new AbortController();
  const timer = setTimeout(() => overall.abort(), input.budgetMs);
  const abortListener = () => overall.abort();
  input.signal.addEventListener("abort", abortListener, { once: true });

  let dispatched = false;
  const fetchImpl: typeof fetch = (resource, init) => {
    if (overall.signal.aborted) throw new Error("Gateway turn stopped");
    if (!dispatched) {
      dispatched = true;
      input.onDispatch();
    }
    const sig = init?.signal
      ? AbortSignal.any([overall.signal, init.signal])
      : overall.signal;
    return globalThis.fetch(resource, { ...init, signal: sig });
  };

  try {
    const res = await routeGatewayRequest(
      {
        text: input.prompt,
        images: input.images.length ? input.images : undefined,
        classificationText: input.userText,
        timeoutMs: Math.min(10000, input.budgetMs),
      },
      { fetchImpl }
    );
    const { record, text } = res;
    if (!record.ok || input.signal.aborted) return null;
    if (!text?.trim()) return null;
    if (!record.provider || !record.model) return null;
    return { record, text };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener("abort", abortListener);
  }
}

export function gatewayTurnSse(
  text: string,
  done: Record<string, unknown>
): Response {
  const payload =
    `event: delta\n` +
    `data: ${JSON.stringify({ text })}\n\n` +
    `event: done\n` +
    `data: ${JSON.stringify(done)}\n\n`;
  return new Response(payload, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-store, no-transform",
      "x-content-type-options": "nosniff",
      "x-mind-primary-dispatched": "1",
    },
  });
}
