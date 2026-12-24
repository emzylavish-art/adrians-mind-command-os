import type { ChatContent } from "./media/types.ts";
import type { ResolvedModelTier } from "./model-tiers.ts";
import { buildRelayModelBody } from "./relay.ts";
import { readModelPayload, reportedModel } from "./stream.ts";
import { CHAT_TIMEOUT_REPLY } from "./turn-timeouts.ts";
import { readHaltState } from "./halt.server.ts";
import { assertOwnerMemoryDispatch } from "./memory/policy.server.ts";
import { validateEnvironmentModel } from "./environment-model-catalog.server.ts";
import { resolveXaiInferenceApiKey } from "./xai-adapter.ts";
import { rpcDispatchContext, rpcOperationId, runOwnerProviderRequest } from "./rpc-provider-request.server.ts";

import { assertCurrentMemoryContext } from "./memory/dispatch-policy.server.ts";
import { sharedProviderCircuits, type CircuitRegistry } from "./integration-resilience.ts";
import type { MemoryDispatchBody } from "./memory/dispatch-policy.ts";

export type LegacyPreparedTurn = {
  dispatchBody?: MemoryDispatchBody;
  assembled: { messages: { role: "system" | "user" | "assistant"; content: ChatContent }[]; usedIds: string[] };
  memory: "off" | "on";
  model: string;
  modelTier: ResolvedModelTier;
  userId: string;
  operationId?: unknown;
  taskId?: unknown;
  projectId?: unknown;
  usedSavedMemory?: boolean;
};
export type LegacyTurnDependencies = {
  halt?: typeof readHaltState;
  memory?: typeof assertOwnerMemoryDispatch;
  catalogue?: typeof validateEnvironmentModel;
  credential?: () => { ok: true; key: string } | { ok: false; error: string };
  finance?: Parameters<typeof runOwnerProviderRequest>[3];
  fetchImpl?: typeof fetch;
  circuits?: CircuitRegistry | null;
};

/** Legacy RPC uses the same owner policy as streaming chat; it is not a budget bypass. */
export async function completeLegacyModelReply(prepared: LegacyPreparedTurn, deps: LegacyTurnDependencies = {}) {
  const operationId = rpcOperationId(prepared.operationId, "legacy-chat");
  const refused = (error: string) => ({ ok: false as const, error, operationId, dispatched: false as const });
  if (!prepared.userId?.trim()) return refused("Sign in is required. This chat request was not sent.");
  const stop = await (deps.halt ?? readHaltState)(prepared.userId);
  if (stop !== "off") return refused(stop === "on" ? "Emergency stop is on. This chat request was not sent." : "Emergency stop status is unavailable. This chat request was not sent.");
  if (prepared.dispatchBody) {
    const permission = await assertCurrentMemoryContext(prepared.userId, prepared.dispatchBody);
    if (!permission.ok) return refused(permission.error);
  }
  const privacy = await (deps.memory ?? assertOwnerMemoryDispatch)(prepared.userId, prepared.usedSavedMemory === true || prepared.assembled.usedIds.length > 0);
  if (!privacy.ok) return refused(privacy.error);
  const images = prepared.assembled.messages.reduce((count, message) => count + (Array.isArray(message.content) ? message.content.filter(part => part.type === "image_url").length : 0), 0);
  const readiness = await (deps.catalogue ?? validateEnvironmentModel)(prepared.userId, "grok", prepared.model, { images, outputTokens: prepared.modelTier.params.max_tokens });
  if (!readiness.ok) return refused(readiness.error);
  const keyed = (deps.credential ?? (() => resolveXaiInferenceApiKey(process.env)))();
  if (!keyed.ok) return refused(keyed.error);
  const body = buildRelayModelBody(prepared.model, prepared.assembled.messages, {
    temperature: prepared.modelTier.params.temperature,
    max_tokens: prepared.modelTier.params.max_tokens,
    reasoning_effort: prepared.modelTier.params.reasoning_effort,
  });
  const dispatch = rpcDispatchContext({ operationId, taskId: rpcOperationId(prepared.taskId ?? operationId, "legacy-task"),
    projectId: typeof prepared.projectId === "string" && prepared.projectId.trim() ? prepared.projectId.trim() : null,
    provider: "xai", model: prepared.model, textOnly: images === 0 }, body);
  // Uses the shared provider breaker on the owner grok key when production fetch is used;
  // injected fetch without a registry (tests) stays exempt.
  const circuits = deps.circuits === undefined ? (deps.fetchImpl ? null : sharedProviderCircuits) : deps.circuits;
  const circuitKey = "owner:" + prepared.userId + ":grok";
  const admitted = circuits ? circuits.admit(circuitKey) : null;
  if (admitted && !admitted.allowed) {
    return refused("Grok is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + (admitted.retryAt ?? "the cooldown") + ".");
  }
  let executeStarted = false;
  const result = await runOwnerProviderRequest(prepared.userId, dispatch, async () => {
    executeStarted = true;
    let response: Response;
    try {
      response = await (deps.fetchImpl ?? fetch)("https://api.x.ai/v1/chat/completions", {
        method: "POST", signal: AbortSignal.timeout(25_000),
        headers: { "content-type": "application/json", authorization: `Bearer ${keyed.key}` }, body: JSON.stringify(body),
      });
    } catch {
      circuits?.failure(circuitKey, { status: null });
      return { ok: false as const, error: CHAT_TIMEOUT_REPLY };
    }
    if (!response.ok) {
      if (circuits && (response.status === 429 || response.status >= 500 || response.status === 408)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers?.get("retry-after") ?? null : null });
      // A non-retryable refusal still means Grok answered: release any trial lease.
      else circuits?.success(circuitKey);
      return { ok: false as const, error: `Grok returned ${response.status}. Nothing was saved as a success.` };
    }
    let raw = "";
    try {
      raw = await response.text();
    } catch (caught) {
      // The 2xx status line arrived, so a broken body read is a shape defect, not
      // an outage. But if our own 25 s deadline aborted the body read, that is an
      // upstream timeout and must record a failure rather than release the trial.
      if (caught instanceof Error && caught.name === "TimeoutError") {
        circuits?.failure(circuitKey, { status: null });
        return { ok: false as const, error: CHAT_TIMEOUT_REPLY };
      }
      circuits?.success(circuitKey);
      return { ok: false as const, error: "Grok returned an unreadable response. Nothing was saved as a success." };
    }
    const parsed = readModelPayload(raw);
    if (!parsed.text) {
      // Grok answered 2xx; an empty reply is not a transport outage.
      circuits?.success(circuitKey);
      return { ok: false as const, error: "Grok returned an empty reply.", usage: parsed.usage, requestId: response.headers.get("x-request-id") };
    }
    circuits?.success(circuitKey);
    return { ok: true as const, text: parsed.text, model: reportedModel(parsed.model), modelTier: prepared.modelTier.selected,
      resolvedTier: prepared.modelTier.resolved, tierReason: prepared.modelTier.reason, requestId: response.headers.get("x-request-id"), usage: parsed.usage,
      memory: prepared.memory, usedIds: prepared.assembled.usedIds, memorySaved: false as const, savedMemoryId: null as string | null };
  }, deps.finance).catch((error) => {
    // A throw before any provider outcome is local bookkeeping, not an outage.
    if (!executeStarted) circuits?.success(circuitKey);
    throw error;
  });
  if (!executeStarted) {
    // The pre-dispatch reservation refused (local guard): the provider was never
    // contacted, so release the admitted half-open trial lease instead of holding it.
    circuits?.success(circuitKey);
  }
  return result;
}
