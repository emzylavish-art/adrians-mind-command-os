/**
 * Optional server-side dictation polish via existing xAI chat completions.
 * Never used for local/open-source models. Keys stay server-side.
 * Callers must insert local refinement first; this must not block insertion.
 */

import { XAI_CHAT_URL, DEFAULT_XAI_MODEL } from "../xai-adapter.ts";
import { sharedProviderCircuits, type CircuitRegistry } from "../integration-resilience.ts";
import { readCappedBody } from "../mcp/http-body.ts";

export const dictationRefineCircuitKey = "xai:dictation-refine";
export const MAX_REFINE_RESPONSE_BYTES = 128_000;

export const WHISPER_FLOW_LLM_REFINE_SYSTEM =
  "You polish short dictation transcripts for Adrian's Mind. " +
  "Fix capitalization and punctuation, remove fillers (um, uh, like), " +
  "and apply obvious self-corrections. " +
  "Return ONLY the polished transcript text with no quotes, labels, or commentary. " +
  "If the input is already fine, return it unchanged. Never invent facts.";

export type LlmRefineResult =
  | { ok: true; text: string }
  | { ok: false; error: string; skipped?: boolean };

/** Reject clearly unsafe / empty model output; keep local text instead. */
export function acceptPolishedText(original: string, polished: string): LlmRefineResult {
  const src = original.trim();
  const out = polished.trim().replace(/^["'`]+|["'`]+$/g, "");
  if (!src) return { ok: false, error: "Nothing to refine.", skipped: true };
  if (!out) {
    return {
      ok: false,
      error: "Optional LLM refinement returned empty text. Local refinement was kept.",
      skipped: true,
    };
  }
  // Guardrail: refuse huge expansions (likely commentary).
  if (out.length > Math.max(80, src.length * 3)) {
    return {
      ok: false,
      error: "Optional LLM refinement looked unusable. Local refinement was kept.",
      skipped: true,
    };
  }
  return { ok: true, text: out };
}

export async function polishDictationWithXai(input: {
  text: string;
  apiKey: string;
  model?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  circuits?: CircuitRegistry | null;
  circuitKey?: string;
  signal?: AbortSignal;
}): Promise<LlmRefineResult> {
  const text = input.text.trim().slice(0, 2000);
  if (!text) return { ok: false, error: "Nothing to refine.", skipped: true };
  if (!input.apiKey) {
    return {
      ok: false,
      error: "No chat model key is configured for optional refinement. Local refinement was kept.",
      skipped: true,
    };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const circuits = input.circuits === undefined ? (input.fetchImpl ? null : sharedProviderCircuits) : input.circuits;
  const circuitKey = input.circuitKey ?? dictationRefineCircuitKey;
  const admitted = circuits ? circuits.admit(circuitKey) : null;
  if (admitted && !admitted.allowed) {
    return {
      ok: false,
      skipped: true,
      error: "Optional LLM refinement is paused after repeated upstream failures. Nothing was sent. Local refinement was kept. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".",
    };
  }
  const model = input.model || DEFAULT_XAI_MODEL;
  const requestSignal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs ?? 12_000)]) : AbortSignal.timeout(input.timeoutMs ?? 12_000);
  let response: Response;
  try {
    response = await fetchImpl(XAI_CHAT_URL, {
      method: "POST",
      redirect: "error",
      signal: requestSignal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 512,
        messages: [
          { role: "system", content: WHISPER_FLOW_LLM_REFINE_SYSTEM },
          { role: "user", content: text },
        ],
      }),
    });
  } catch {
    circuits?.failure(circuitKey, { status: null });
    return {
      ok: false,
      error: "Optional LLM refinement timed out. Local refinement was kept.",
      skipped: true,
    };
  }
  if (!response.ok) {
    if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) {
      circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
    } else {
      // A non-retryable refusal (400/401/403/404) is a live provider answer, so
      // release any half-open trial lease instead of holding it.
      circuits?.success(circuitKey);
    }
    return {
      ok: false,
      error: `Optional LLM refinement returned ${response.status}. Local refinement was kept.`,
      skipped: true,
    };
  }
  // The provider answered 2xx: the destination is up, so the breaker records
  // success even if the body is unreadable or the polish is rejected. Otherwise a
  // half-open trial would stay leased and keep blocking refinement after cooldown.
  let payload: { choices?: Array<{ message?: { content?: string } }> };
  try {
    if (response.body === undefined) payload = (await response.json()) as typeof payload;
    else {
      const capped = await readCappedBody(response, MAX_REFINE_RESPONSE_BYTES, { signal: requestSignal });
      if (!capped.ok) {
        circuits?.success(circuitKey);
        return { ok: false, error: "Optional LLM refinement exceeded the response size limit. Local refinement was kept.", skipped: true };
      }
      payload = JSON.parse(capped.text) as typeof payload;
    }
  } catch (caught) {
    const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
      (requestSignal.aborted && requestSignal.reason instanceof Error && requestSignal.reason.name === "TimeoutError");
    if (timedOut) {
      circuits?.failure(circuitKey, { status: null });
      return {
        ok: false,
        error: "Optional LLM refinement timed out. Local refinement was kept.",
        skipped: true,
      };
    }
    circuits?.success(circuitKey);
    return {
      ok: false,
      error: "Optional LLM refinement returned unreadable JSON. Local refinement was kept.",
      skipped: true,
    };
  }
  const content = payload.choices?.[0]?.message?.content ?? "";
  const accepted = acceptPolishedText(text, String(content));
  circuits?.success(circuitKey);
  return accepted;
}
