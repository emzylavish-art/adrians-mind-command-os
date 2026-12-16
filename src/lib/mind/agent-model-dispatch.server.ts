import { buildAgentModelBody, readAgentMessage, type AgentExtraTool, type AgentMessage, type AgentModel, type AgentRunResult } from "./agent.ts";
import { dispatchContext, reserveDispatchAttempt, runSettledDispatch, settleDispatchResult, type ReserveDispatch, type SettleDispatch } from "./dispatch-attempt.ts";
import { rpcOperationId } from "./rpc-provider-request.server.ts";
import { readProviderReceipt, type ProviderReceipt } from "./provider-usage.ts";
import { resolveXaiInferenceApiKey } from "./xai-adapter.ts";
import { executeCustomAgentRound, validateCustomAgentProviderSelection } from "./ai-provider-config.server.ts";
import { circuitDecision, circuitFailureStatus, sharedProviderCircuits, type CircuitRegistry } from "./integration-resilience.ts";

const MAX_AGENT_MODEL_RESPONSE_BYTES = 2_000_000;

async function readBoundedAgentResponse(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers?.get("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_AGENT_MODEL_RESPONSE_BYTES) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error("The agent model response exceeded the configured size limit.");
  }
  const reader = response.body?.getReader();
  if (!reader) return response.json();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_AGENT_MODEL_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error("The agent model response exceeded the configured size limit.");
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return JSON.parse(chunks.join("")) as unknown;
  } finally { reader.releaseLock(); }
}

type GuardResult = { ok: true } | { ok: false; error: string };
type ModelOptions = { model: string; temperature: number; max_tokens: number; reasoning_effort?: "low" | "medium" | "high" | "xhigh" };
export type AgentProvider = "xai" | "groq" | "openai" | "openrouter" | "custom";

/** Preserve canonical provider identity when a saved BYOK connection enters the bounded Agent runtime. */
export function agentProviderForConnection(providerId: string): AgentProvider {
  if (providerId === "xai" || providerId === "groq" || providerId === "openai" || providerId === "openrouter") return providerId;
  return "custom";
}

/** Saved workspace reads are never allowed to flow into a connector request. */
export function usesSavedWorkspaceContext(messages: readonly AgentMessage[]): boolean {
  const savedReads = new Set(["list_projects", "list_chats", "search_notes", "search_files"]);
  return messages.some(message => message.role === "tool" && savedReads.has(message.name));
}
export type AgentModelRoundReceipt = {
  step: number;
  operationId: string;
  provider: AgentProvider;
  requestedModel: string;
  reportedModel: string | null;
  state: "not_sent" | "responded" | "failed" | "unknown";
  requestId: string | null;
  usage: ProviderReceipt["usage"];
};
export type AgentDispatchDependencies = {
  fetchImpl?: typeof fetch;
  reserve?: ReserveDispatch;
  settle?: SettleDispatch;
  halt?: (ownerId: string) => Promise<"on" | "off" | "unknown">;
  memory?: (ownerId: string, usedSavedContext: boolean) => Promise<GuardResult>;
  catalogue?: (ownerId: string, model: string, requirements: { images: number; outputTokens: number; tools: boolean }) => Promise<GuardResult>;
  resolveKey?: () => { ok: true; key: string } | { ok: false; error: string };
  onDispatch?: () => void;
  /** Optional per-owner provider breaker registry; injected fetchImpl transports stay exempt by default. */
  circuits?: CircuitRegistry | null;
  now?: () => number;
};

export type BudgetedAgentResult = AgentRunResult & {
  operationId: string;
  modelRounds: AgentModelRoundReceipt[];
  dispatched?: false;
  approvalId?: string;
  retryable?: false;
};

/** One fixed route, one immutable request per round, and one task budget for the entire run. */
export function createBudgetedAgentModel(input: {
  ownerId: string;
  apiKey: string;
  signal: AbortSignal;
  options: ModelOptions;
  provider?: AgentProvider;
  operationId?: unknown;
  taskId?: unknown;
  projectId?: unknown;
  extraTools?: readonly AgentExtraTool[];
  includeBuiltinTools?: boolean;
  savedProviderSelection?: { id: string; model: string };
  savedProviderFinancialProviderId?: string;
  freeOnly?: boolean;
}, deps: AgentDispatchDependencies = {}): { model: AgentModel; operationId: string; finish: (result: AgentRunResult) => BudgetedAgentResult } {
  const operationId = rpcOperationId(input.operationId, "agent");
  const provider = input.provider ?? "xai";
  const catalogProviderId = provider === "openrouter" ? "openrouter" : provider === "openai" ? "openai" : provider === "groq" ? "groq" : "grok";
  const dispatchProviderId = input.savedProviderFinancialProviderId
    ?? (provider === "openrouter" ? "openrouter" : provider === "openai" ? "openai" : provider === "groq" ? "groq" : provider === "custom" ? "custom" : "xai");
  const modelRounds: AgentModelRoundReceipt[] = [];
  // Production calls share the owner-scoped provider breakers; an injected
  // transport (tests) is exempt unless a registry is passed explicitly.
  const circuits = deps.circuits === undefined ? (deps.fetchImpl ? null : sharedProviderCircuits) : deps.circuits;
  let dispatches = 0;
  let failure: { error: string; approvalId?: string; retryable: boolean } | null = null;
  const readKey = deps.resolveKey ?? (() => input.savedProviderSelection
    ? { ok: true as const, key: "owner-saved-provider" }
    : provider === "openrouter"
      ? (process.env.OPENROUTER_API_KEY?.trim() ? { ok: true as const, key: process.env.OPENROUTER_API_KEY.trim() } : { ok: false as const, error: "No OpenRouter key is configured. Nothing was sent." })
      : provider === "openai"
        ? (process.env.OPENAI_API_KEY?.trim() ? { ok: true as const, key: process.env.OPENAI_API_KEY.trim() } : { ok: false as const, error: "No OpenAI key is configured. Nothing was sent." })
        : provider === "groq"
          ? { ok: false as const, error: "Groq agent runs require the owner-saved encrypted provider connection. Server-wide keys are not used for interactive accounts." }
          : resolveXaiInferenceApiKey(process.env));

  const guard = async (messages: AgentMessage[], signal: AbortSignal, revalidateContext?: () => Promise<void>): Promise<GuardResult> => {
    if (!input.ownerId?.trim()) return { ok: false, error: "Sign in is required. No new model action can run." };
    if (signal.aborted) return { ok: false, error: "The agent was stopped before the next model request." };
    try {
      const readHalt = deps.halt ?? (await import("./halt.server.ts")).readHaltState;
      const halted = await readHalt(input.ownerId);
      if (halted !== "off") return { ok: false, error: halted === "on" ? "Emergency stop is on. No new model action can run." : "The current emergency-stop state is unavailable. No new model action can run." };
      const usedSavedContext = usesSavedWorkspaceContext(messages);
      const memory = await (deps.memory ?? (await import("./memory/policy.server.ts")).assertOwnerMemoryDispatch)(input.ownerId, usedSavedContext);
      if (!memory.ok) return memory;
      const images = messages.reduce((count, message) => count + (Array.isArray(message.content) ? message.content.filter(part => part.type === "image_url").length : 0), 0);
      const requirements = { images, outputTokens: input.options.max_tokens, tools: input.includeBuiltinTools !== false || (input.extraTools?.length ?? 0) > 0 };
      const catalogue = input.savedProviderSelection
        ? await validateCustomAgentProviderSelection(input.ownerId, input.savedProviderSelection, { freeOnly: input.freeOnly, options: { controls: { answerTokens: input.options.max_tokens } } })
        : deps.catalogue
          ? await deps.catalogue(input.ownerId, input.options.model, requirements)
          : await (await import("./environment-model-catalog.server.ts")).validateEnvironmentModel(input.ownerId, catalogProviderId, input.options.model, requirements);
      if (!catalogue.ok) return catalogue;
      // The caller refreshes the exact scoped workspace and checks all retained reads.
      // This must run again after reservation, after the other asynchronous guards.
      if (usedSavedContext && !revalidateContext) return { ok: false, error: "Saved planner context could not be revalidated. No new model request was sent." };
      await revalidateContext?.();
      // Context refresh can await storage after its own stop check. Re-read the
      // authoritative stop state as the last asynchronous authorization gate.
      // This is a pre-send fence, not a recall of requests already transmitted.
      const finalHalt = await readHalt(input.ownerId);
      if (finalHalt !== "off") return { ok: false, error: finalHalt === "on" ? "Emergency stop is on. No new model action can run." : "The current emergency-stop state is unavailable. No new model action can run." };
      const keyed = readKey();
      if (!keyed.ok) return { ok: false, error: keyed.error };
      if (!input.savedProviderSelection && keyed.key !== input.apiKey) return { ok: false, error: "The configured provider credential changed during this agent attempt. Start a new reviewed run; nothing was substituted." };
      return signal.aborted ? { ok: false, error: "The agent was stopped before the next model request." } : { ok: true };
    } catch {
      return { ok: false, error: "Current stop, privacy or model-catalogue policy could not be checked. No new model request was sent." };
    }
  };

  const model: AgentModel = async ({ messages, signal, revalidateContext }) => {
    const linked = AbortSignal.any([input.signal, signal]);
    const step = modelRounds.length + 1;
    const imageCount = messages.reduce((count, message) =>
      count + (Array.isArray(message.content) ? message.content.filter(part => part.type === "image_url").length : 0), 0);
    const body = buildAgentModelBody(messages, input.options, input.extraTools ?? [], input.includeBuiltinTools !== false);
    const context = dispatchContext({ operationId, taskId: input.taskId ?? operationId, projectId: input.projectId, provider: dispatchProviderId, model: input.options.model, stage: `agent-model-${step}`, args: body, textOnly: imageCount === 0 });
    const receipt: AgentModelRoundReceipt = { step, operationId: context.operationId, provider, requestedModel: input.options.model, reportedModel: null, state: "not_sent", requestId: null, usage: null };
    modelRounds.push(receipt);
    const refuse = (error: string, retryable = true, approvalId?: string): never => {
      failure = { error, retryable, ...(approvalId ? { approvalId } : {}) };
      throw new Error(error);
    };
    const initial = await guard(messages, linked, revalidateContext);
    if (!initial.ok) return refuse(initial.error);
    let reservation;
    try { reservation = await reserveDispatchAttempt(input.ownerId, context, deps.reserve); }
    catch { return refuse("The model budget could not be reserved. No model request was sent."); }
    if (!reservation.ok) return refuse(reservation.error, true, reservation.approvalId);

    // Reservation/approval waits must not permit a newly halted or private context to dispatch.
    const current = await guard(messages, linked, revalidateContext);
    if (!current.ok) {
      await settleDispatchResult(input.ownerId, reservation.reservationId, { ok: false, dispatched: false }, deps.settle);
      return refuse(current.error, !reservation.reservationId);
    }
    try {
      const result = await runSettledDispatch(input.ownerId, reservation.reservationId, async () => {
        if (input.savedProviderSelection) {
          const response = await executeCustomAgentRound(
            input.ownerId,
            input.savedProviderSelection,
            messages,
            body.tools as Array<{ type: "function"; function: { name: string; description: string; parameters: object } }>,
            linked,
            {
              freeOnly: input.freeOnly,
              options: { controls: { answerTokens: input.options.max_tokens } },
              // Mark the round only after the local dispatch callback succeeds: a
              // local callback throw happens before any provider request and
              // executeCustomAgentRound returns a not-sent refusal for it.
              onDispatch: () => { deps.onDispatch?.(); dispatches++; receipt.state = "unknown"; },
              ...(circuits ? { circuits, circuitKey: "owner:" + input.ownerId + ":custom:" + input.savedProviderSelection.id } : {}),
              ...(deps.now ? { now: deps.now } : {}),
            },
          );
          receipt.requestId = response.ok ? response.requestId : null;
          if (!response.ok) {
            if (response.dispatched) receipt.state = "failed";
            return { ok: false, dispatched: response.dispatched, requestId: receipt.requestId };
          }
          receipt.usage = response.usage;
          receipt.reportedModel = response.model.slice(0, 200);
          receipt.state = "responded";
          return { ok: true, dispatched: true, text: response.text, toolCalls: response.toolCalls, requestId: response.requestId };
        }
        const circuitKey = "owner:" + input.ownerId + ":" + (provider === "xai" ? "grok" : provider);
        if (circuits) {
          const decision = circuitDecision(circuits.snapshot(circuitKey), circuitKey, { now: deps.now });
          if (!decision.allowed) {
            receipt.state = "not_sent";
            return { ok: false as const, dispatched: false as const, error: "The provider is paused after repeated upstream failures. Nothing was sent. Try again explicitly after " + decision.retryAt + "." };
          }
          circuits.admit(circuitKey);
        }
        // A local dispatch callback failure before any request leaves this
        // process is not an upstream outage; release the admitted breaker lease.
        try { deps.onDispatch?.(); }
        catch {
          circuits?.success(circuitKey);
          return { ok: false as const, dispatched: false as const, error: "The agent dispatch could not be recorded locally. Nothing was sent." };
        }
        dispatches++;
        receipt.state = "unknown";
        let response: Response;
        try {
          response = await (deps.fetchImpl ?? fetch)(provider === "openrouter" ? "https://openrouter.ai/api/v1/chat/completions" : provider === "openai" ? "https://api.openai.com/v1/chat/completions" : provider === "groq" ? "https://api.groq.com/openai/v1/chat/completions" : "https://api.x.ai/v1/chat/completions", {
            method: "POST", signal: linked, redirect: "error",
            headers: { "content-type": "application/json", authorization: "Bearer " + input.apiKey },
            body: JSON.stringify(body),
          });
        } catch (caught) {
          if (circuits) {
            // A caller stop is not an outage; a timeout or failed transport is.
            if (linked.aborted && !(caught instanceof Error && caught.name === "TimeoutError")) circuits.success(circuitKey);
            else circuits.failure(circuitKey, { status: null });
          }
          throw caught;
        }
        if (circuits && !response.ok) {
          if (circuitFailureStatus(response.status)) circuits.failure(circuitKey, { status: response.status, retryAfterHeader: response.status === 429 ? response.headers.get("retry-after") : null });
          else circuits.success(circuitKey);
        }
        receipt.requestId = readProviderReceipt("openai", null, response.headers).requestId;
        if (!response.ok) { receipt.state = "failed"; throw new Error("The agent model request failed (HTTP " + response.status + "). No substitute model was called."); }
        let payload: unknown;
        try {
          payload = await readBoundedAgentResponse(response);
        } catch (caught) {
          // A 2xx with an unreadable body is a malformed answer, not an outage —
          // unless our own request deadline aborted the body read (an upstream
          // timeout), which must record a breaker failure like any other timeout.
          const timedOut = (caught instanceof Error && caught.name === "TimeoutError") ||
            (linked.aborted && linked.reason instanceof Error && linked.reason.name === "TimeoutError");
          if (timedOut) circuits?.failure(circuitKey, { status: null });
          else circuits?.success(circuitKey);
          throw caught;
        }
        circuits?.success(circuitKey);
        const usage = readProviderReceipt("openai", payload, response.headers);
        receipt.requestId = usage.requestId;
        receipt.usage = usage.usage;
        const reported = payload && typeof payload === "object" ? (payload as { model?: unknown }).model : null;
        receipt.reportedModel = typeof reported === "string" && reported.length <= 200 && !/\p{Cc}/u.test(reported) ? reported : null;
        const answer = readAgentMessage(payload);
        if (!answer.text.trim() && !answer.toolCalls.length) throw new Error("The model returned no usable message. Nothing was marked finished.");
        receipt.state = "responded";
        return { ok: true, dispatched: true, ...answer, requestId: receipt.requestId };
      }, deps.settle);
      if (!result.ok) {
        receipt.state = result.dispatched ? "failed" : "not_sent";
        return refuse(result.dispatched ? "The saved provider request failed. No substitute model was called." : (result.error || "The saved provider could not be used. Nothing was sent."));
      }
      return { text: result.text, toolCalls: result.toolCalls };
    } catch {
      // Preserve an exact guard/reservation refusal raised by refuse(). Only
      // classify an error as ambiguous when this round had no prior decision.
      failure ??= { error: linked.aborted
        ? "Stopped. The last model request may have been sent; it cannot be replayed automatically."
        : receipt.state === "failed"
          ? "The agent model request failed. No substitute model was called; any earlier tool results remain in the activity log."
          : "The model response could not be confirmed. Nothing was marked finished; the request cannot be replayed automatically.",
        retryable: false };
      throw new Error(failure.error);
    }
  };

  return {
    model,
    operationId,
    finish: result => ({
      ...result,
      ...(!result.ok && failure ? { error: failure.error } : {}),
      operationId,
      modelRounds: modelRounds.map(receipt => ({ ...receipt, usage: receipt.usage ? { ...receipt.usage } : null })),
      ...(!dispatches ? { dispatched: false as const } : {}),
      ...(!result.ok && !dispatches && failure?.approvalId ? { approvalId: failure.approvalId } : {}),
      ...(!result.ok && (dispatches > 0 || failure?.retryable === false) ? { retryable: false as const } : {}),
    }),
  };
}
