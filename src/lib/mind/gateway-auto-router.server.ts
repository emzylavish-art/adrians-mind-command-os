import { 
  type GatewayCategory, 
  type GatewayRouteRecord, 
  type GatewayAttempt,
  classifyGatewayRequest, 
  gatewayCandidates 
} from "./gateway-auto-router.ts";
import { collectEnvSecrets, redactSecretsText } from "./sse-redact.ts";

let routeHistory: GatewayRouteRecord[] = [];

export function recordGatewayRoute(r: GatewayRouteRecord) {
  routeHistory.unshift(r);
  if (routeHistory.length > 50) routeHistory.pop();
}

export function recentGatewayRoutes(ownerId?: string): GatewayRouteRecord[] {
  if (!ownerId) return routeHistory;
  return routeHistory.filter((record) => record.ownerId === ownerId);
}

export function badgeFromRouteRecord(r: GatewayRouteRecord) {
  const fellBack = r.attempts.filter(a => a.status !== 'skipped_no_key').length > 1;
  const label = `Auto · ${r.category} · ${r.provider}/${r.model}${fellBack ? ' (fallback)' : ''}`;
  return {
    label,
    category: r.category,
    provider: r.provider,
    model: r.model,
    fellBack,
    attempts: r.attempts.length
  };
}

function redact(text: string, env: Record<string, string | undefined>): string {
  const extra = Object.values(env).filter((v): v is string => typeof v === "string" && v.length > 5);
  return redactSecretsText(text, [...collectEnvSecrets(env), ...extra]);
}

export async function routeGatewayRequest(
  input: { ownerId?: string; text: string; images?: string[]; forced?: GatewayCategory | null; classificationText?: string; timeoutMs?: number; maxAttempts?: number; signal?: AbortSignal },
  deps: { fetchImpl?: typeof fetch; env?: Record<string, string | undefined>; now?: () => number } = {}
): Promise<{ record: GatewayRouteRecord; text: string | null }> {
  const fetcher = deps.fetchImpl || fetch;
  const env = deps.env || process.env;
  const now = deps.now || Date.now;
  const timeoutMs = input.timeoutMs || 60000;
  const maxAttempts = input.maxAttempts || 8;

  const { category, reasons } = classifyGatewayRequest({ 
    text: input.classificationText ?? input.text, 
    hasImages: (input.images?.length ?? 0) > 0, 
    forced: input.forced 
  });

  const candidates = gatewayCandidates(category);
  const attempts: GatewayAttempt[] = [];
  let successText: string | null = null;
  let winnerProvider: string | null = null;
  let winnerModel: string | null = null;
  const startTime = now();

  for (const cand of candidates) {
    if (attempts.length >= maxAttempts || input.signal?.aborted) break;

    const apiKey = cand.keyEnv ? env[cand.keyEnv] : null;
    if (cand.keyEnv && !apiKey) {
      attempts.push({ provider: cand.provider, model: cand.model, status: "skipped_no_key", http: null, ms: 0 });
      continue;
    }

    const attemptStart = now();
    let status = "error";
    let httpStatus: number | null = null;

    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeoutMs);
    const onCallerAbort = () => controller.abort(input.signal?.reason);
    if (input.signal) {
      if (input.signal.aborted) {
        clearTimeout(id);
        attempts.push({ provider: cand.provider, model: cand.model, status: "aborted", http: null, ms: 0 });
        break;
      }
      input.signal.addEventListener("abort", onCallerAbort, { once: true });
    }

    try {
      const content: any[] = [{ type: "text", text: input.text }];
      if (input.images) {
        for (const img of input.images) {
          content.push({ type: "image_url", image_url: { url: img } });
        }
      }

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": "mind-os-blood/1.0"
      };
      if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

      const response = await fetcher(cand.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: cand.model,
          messages: [{ role: "user", content: content.length > 1 ? content : input.text }]
        }),
        signal: controller.signal
      });

      httpStatus = response.status;
      if (response.ok) {
        const data = await response.json();
        const txt = data.choices?.[0]?.message?.content;
        if (txt) {
          successText = txt;
          winnerProvider = cand.provider;
          winnerModel = cand.model;
          status = "success";
        } else {
          status = "empty_content";
        }
      } else {
        status = `http_${response.status}`;
      }
    } catch (e: any) {
      if (input.signal?.aborted) {
        status = "aborted";
      } else if (e.name === 'AbortError') {
        status = "timeout";
      } else if (e.message?.includes('fetch')) {
        status = "network_error";
      } else {
        status = redact(e.message || String(e), env);
      }
    } finally {
      clearTimeout(id);
      if (input.signal) input.signal.removeEventListener("abort", onCallerAbort);
    }

    attempts.push({
      provider: cand.provider,
      model: cand.model,
      status,
      http: httpStatus,
      ms: now() - attemptStart
    });

    if (successText || input.signal?.aborted) break;
  }

  const record: GatewayRouteRecord = {
    at: new Date(now()).toISOString(),
    ...(input.ownerId ? { ownerId: input.ownerId } : {}),
    category,
    reasons,
    provider: winnerProvider,
    model: winnerModel,
    attempts,
    latencyMs: now() - startTime,
    ok: successText !== null
  };

  recordGatewayRoute(record);
  return { record, text: successText };
}
