import { readBearerToken } from "../auth/bearer.ts";
import { sessionErrorStatus } from "../auth/session-resolution.ts";
import { requireUserId } from "../auth/verify.server";
import { runBoundedAgent } from "./agent";
import { agentProviderForConnection, createBudgetedAgentModel } from "./agent-model-dispatch.server.ts";
import { NEMOTRON_MODEL, selectProvider } from "./provider-call.ts";
import { parseCustomProviderChoice, validateCustomAgentProviderSelection } from "./ai-provider-config.server.ts";
import { createAgentReadOnlyTools, createAgentWorkspaceReadTools, selectRelevantConnectedTools } from "./agent-connected-tools.server.ts";
import { createAgentResearchTools } from "./agent-research-tool.server.ts";
import { createAgentAccountReadTools } from "./agent-account-read-tools.server.ts";
import { createAgentGithubReadTools } from "./agent-github-read.server.ts";
import { refreshVerifiedFreePricing } from "./financial-policy.server.ts";
import { resolveModelTier } from "./model-tiers";
import { AGENT_TIMEOUT_REPLY, agentRunTimeoutMs, boundAbortSignal, isTimeoutAbort } from "./turn-timeouts";
import { guardMindEnv, resolveMindProjectConfig } from "./isolation";
import { AGENT_RATE_LIMIT_REPLY, jsonRateLimited } from "./limits";
import { consumeSharedMindRateLimit } from "./rate-limit.server.ts";
import { decideRequestIsolation } from "./request-guard";
import { sanitizeAttachments } from "./media/index.ts";
import { resolveXaiInferenceApiKey } from "./xai-adapter";
import { parseModelTierField, readJsonObjectBody } from "./request-body";
import { resolveDatabaseUrl } from "../env.server.ts";
import { readAuthorizedAgentContext } from "./memory/dispatch-policy.server.ts";
import { nativeReadRequest } from "./native-connector-read.ts";
import { savedReadIntent } from "./operator-tools.ts";

const MAX_BODY = 2_500_000;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function handleAgentRun(request: Request): Promise<Response> {
  if (request.method !== "POST") return json({ ok: false, error: "Method not allowed.", log: [] }, 405);
  if (decideRequestIsolation(request) === "block") {
    return json({ ok: false, error: "Forbidden: cross-site request blocked", log: [] }, 403);
  }
  let userId: string;
  try {
    userId = await requireUserId(readBearerToken(request));
  } catch (error) {
    const status = sessionErrorStatus(error);
    const message = error instanceof Error ? error.message : "Unauthorized";
    return json({ ok: false, error: status === 401 ? "Sign in is required." : message, log: [] }, status);
  }
  const read = await readJsonObjectBody(request, MAX_BODY);
  if (!read.ok) return json({ ok: false, error: read.error, log: [] }, read.status);
  const body: { goal?: unknown; projects?: unknown; chats?: unknown; notes?: unknown; modelTier?: unknown; images?: unknown; operationId?: unknown; projectId?: unknown; taskId?: unknown; provider?: unknown; freeOnly?: unknown; skillId?: unknown } = read.body;
  if (body.operationId !== undefined && (typeof body.operationId !== "string" || !/^[A-Za-z0-9:_-]{1,180}$/.test(body.operationId))) return json({ ok: false, dispatched: false, error: "The agent operation identity is invalid. Nothing was sent.", log: [] }, 400);
  if ([['projectId', 160], ['taskId', 240]].some(([key, max]) => { const value = read.body[String(key)]; return value != null && (typeof value !== "string" || !value.trim() || value.length > Number(max) || /\p{Cc}/u.test(value)); })) return json({ ok: false, dispatched: false, error: "The agent project or task scope is invalid. Nothing was sent.", log: [] }, 400);
  if (read.body.expectedOwnerId !== undefined && read.body.expectedOwnerId !== userId) return json({ ok: false, error: "The signed-in account changed. Nothing was called.", log: [], dispatched: false, retryable: false }, 409);
  const goal = typeof body.goal === "string" ? body.goal : "";
  const native = (body.images == null || (Array.isArray(body.images) && body.images.length === 0)) ? nativeReadRequest(goal) : null;
  const savedRead = !native && (body.images == null || (Array.isArray(body.images) && body.images.length === 0)) ? savedReadIntent(goal) : null;
  if (body.skillId !== undefined && (native || savedRead)) return json({ ok: false, dispatched: false, error: "Connector commands use their authorized direct-read route, not a Skill Forge model route. Nothing was sent.", log: [] }, 400);
  if (body.skillId !== undefined && !goal.trim()) return json({ ok: false, dispatched: false, error: "A goal is required for a Skill Forge model route. Nothing was sent.", log: [] }, 400);
  const requestedProvider = typeof body.provider === "string" ? body.provider.trim() : "";
  let skillModelRoute: { skillId: string; model: string; recovered: boolean; source: "preferred" | "free_fallback" } | null = null;
  if (body.skillId !== undefined) {
    if (typeof body.skillId !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(body.skillId)) return json({ ok: false, dispatched: false, error: "The Skill Forge model route identity is invalid. Nothing was sent.", log: [] }, 400);
    if (requestedProvider && !["openrouter", "nemotron"].includes(requestedProvider.toLowerCase())) return json({ ok: false, dispatched: false, error: "A Skill Forge model route is free-only OpenRouter and cannot be combined with another provider selection.", log: [] }, 400);
    if (Array.isArray(body.images) && body.images.length > 0) return json({ ok: false, dispatched: false, error: "Skill Forge model routes are text-only. Remove attachments; no model request was sent.", log: [] }, 400);
    try {
      const [{ resolveOwnerSkillModelRoute }, { getSql }] = await Promise.all([import("./skills/model-routing.server.ts"), import("../db.ts")]);
      const resolved = await resolveOwnerSkillModelRoute(userId, body.skillId, await getSql());
      if (!resolved.ok) return json({ ok: false, dispatched: false, error: resolved.error, log: [] }, resolved.status);
      skillModelRoute = resolved.route;
    } catch {
      return json({ ok: false, dispatched: false, error: "Owner Skill Forge or model-catalogue state could not be verified. No model request was sent.", log: [] }, 503);
    }
  }
  const rawProvider = skillModelRoute ? "openrouter" : requestedProvider;
  const freeOnly = skillModelRoute !== null || read.body.freeOnly === true;
  const customSelection = rawProvider.startsWith("custom:") ? parseCustomProviderChoice(rawProvider) : null;
  if (customSelection && !customSelection.ok) return json({ ok: false, error: customSelection.error, log: [] }, 400);
  if (rawProvider && !["grok", "groq", "openai", "nemotron", "openrouter"].includes(rawProvider.toLowerCase()) && !rawProvider.startsWith("custom:")) return json({ ok: false, error: "That agent provider is not available. Nothing was sent.", log: [] }, 400);
  const savedProviderSelection = customSelection?.ok ? { id: customSelection.id, model: customSelection.model } : undefined;
  const agentProvider = savedProviderSelection ? "custom" as const
    : ["nemotron", "openrouter"].includes(rawProvider.toLowerCase()) ? "openrouter" as const
    : rawProvider.toLowerCase() === "openai" ? "openai" as const : rawProvider.toLowerCase() === "groq" ? "groq" as const : "xai" as const;
  if (agentProvider === "groq" && !savedProviderSelection) return json({ ok: false, dispatched: false, error: "Groq agent runs require the signed-in owner’s encrypted API connection. Select the saved Groq model; server-wide keys are not used for interactive accounts.", log: [] }, 403);
  if (freeOnly && !native && !savedRead && !savedProviderSelection && agentProvider !== "openrouter") return json({ ok: false, error: "Free-only mode requires an explicit OpenRouter free model. Nothing was sent.", log: [] }, 403);
  const tierField = parseModelTierField(body.modelTier);
  if (!tierField.ok) return json({ ok: false, error: tierField.error, log: [] }, 400);
  const { haltIsOn } = await import("./halt.server");
  if (await haltIsOn(userId)) return json({ ok: false, error: "Emergency stop is on. No new action can run.", log: [] });
  // Rate limit after body guard + tier parse so malformed bodies stay 400 and do not consume a token.
  const limited = await consumeSharedMindRateLimit("agent", userId, 6);
  if (!limited.ok && "unavailable" in limited) return json({ ok: false, error: "Usage limits could not be checked. No agent call was sent.", log: [] }, 503);
  if (!limited.ok) return jsonRateLimited(AGENT_RATE_LIMIT_REPLY, limited.retryAfterSec, { log: [] });
  const gate = guardMindEnv({
    databaseUrl: resolveDatabaseUrl(process.env),
    ...resolveMindProjectConfig(process.env),
  });
  if (!gate.ok) return json({ ok: false, error: gate.error, log: [] });
  const currentContext = await readAuthorizedAgentContext(userId, read.body);
  if (!currentContext.ok) return json({ ...currentContext, log: [] }, 409);
  // Explicit connector reads do not need a language model. Never send saved workspace
  // context to a connector; use only the recognized command and its selected grant.
  if (native) {
    const { readAuthorizedNativeConnector, nativeNotionScope } = await import("./native-connector-read.server.ts");
    const scope = native.connector === "notion" ? await nativeNotionScope(userId, read.body.chatId, read.body.notionWorkspaceId) : {ok:true as const,workspaceId:undefined};
    if(!scope.ok)return json({ok:false,error:scope.error,log:[],retryable:false},409);
    const result = await readAuthorizedNativeConnector(userId, native, scope.workspaceId, request.signal);
    return json({ ok: result.ok, text: result.ok ? result.text : "", ...(result.ok ? {} : { error: result.text }),
      operationId: body.operationId, retryable: false, modelRounds: [], log: [{ step: 1, tool: native.connector, ok: result.ok, detail: result.ok ? "Authorized read completed; no model called." : "Read not completed." }] });
  }
  if(savedRead){
    const {runAuthorizedSavedRead}=await import("./saved-connector-read.server.ts");
    const result=await runAuthorizedSavedRead(userId,savedRead,request.signal);
    return json({ok:result.ok,text:result.ok?result.text:"",...(result.ok?{}:{error:result.text}),operationId:body.operationId,retryable:false,modelRounds:[],log:[{step:1,tool:result.label,ok:result.ok,detail:result.ok?"Saved connector result; no model called.":"Saved connector operation not completed."}]});
  }
  const keyed = savedProviderSelection
    ? { ok: true as const, key: "owner-saved-provider" }
    : agentProvider === "openrouter"
      ? (process.env.OPENROUTER_API_KEY?.trim() ? { ok: true as const, key: process.env.OPENROUTER_API_KEY.trim() } : { ok: false as const, error: "Nemotron is selected, but no server OpenRouter key is configured. Select the saved OpenRouter connection; no Grok fallback was used." })
      : agentProvider === "openai"
        ? (process.env.OPENAI_API_KEY?.trim() ? { ok: true as const, key: process.env.OPENAI_API_KEY.trim() } : { ok: false as const, error: "OpenAI is selected, but no OpenAI key is connected. Nothing was sent." })
        : resolveXaiInferenceApiKey(process.env);
  if (!keyed.ok) return json({ ok: false, error: keyed.error, log: [] });
  const apiKey = keyed.key;
  const ws = currentContext.workspace;
  const tier = resolveModelTier(tierField.tier, goal || (Array.isArray(body.images) && body.images.length ? "image" : ""), process.env);
  if (agentProvider === "openrouter" || savedProviderSelection) {
    tier.model = skillModelRoute?.model ?? savedProviderSelection?.model ?? NEMOTRON_MODEL;
    tier.params = { ...tier.params, temperature: 0.2, max_tokens: 500 };
  } else if (agentProvider === "openai") {
    const selectedProvider = selectProvider(agentProvider, process.env);
    if (!selectedProvider.ok) return json({ ok: false, error: selectedProvider.error, log: [] }, 503);
    tier.model = selectedProvider.model;
    tier.params = { ...tier.params, temperature: 0.2, max_tokens: 500 };
  }
  const images = sanitizeAttachments(body.images);
  if (images.length && ["openai", "groq"].includes(agentProvider)) {
    return json({ ok: false, error: "The bounded provider tool route is text-only in this workflow. Remove attachments; no other model was substituted.", log: [] }, 400);
  }
  let savedProviderRoute: { providerId: string; openRouterFree: boolean } | undefined;
  if (savedProviderSelection) {
    if (images.length) return json({ ok: false, error: "The selected connected provider's tool workflow is text-only. Remove attachments; no other model was substituted.", log: [] }, 400);
    const selected = await validateCustomAgentProviderSelection(userId, savedProviderSelection, { freeOnly });
    if (!selected.ok) return json({ ok: false, error: selected.error, log: [] }, 409);
    savedProviderRoute = selected;
  }
  if (agentProvider === "openrouter" || savedProviderRoute?.openRouterFree) {
    const pricing = await refreshVerifiedFreePricing(userId);
    if (!pricing.ok) return json({ ok: false, error: "OpenRouter free pricing could not be verified right now. No model request was sent.", log: [] }, 503);
  }
  const workspaceTools = skillModelRoute ? [] : createAgentWorkspaceReadTools(ws, {
    refresh: async () => {
      const current = await readAuthorizedAgentContext(userId, read.body);
      if (!current.ok) throw new Error(current.error);
      return current.workspace;
    },
    isHalted: () => haltIsOn(userId),
  });
  const researchTools = skillModelRoute ? [] : createAgentResearchTools(userId, { enabled: ws.toolPermissions?.research_web !== false, freeOnly });
  const accountTools = skillModelRoute ? [] : createAgentAccountReadTools(userId);
  let connectedTools: Awaited<ReturnType<typeof createAgentReadOnlyTools>> = [];
  if (!skillModelRoute) {
    try {
      const { databaseConfigured } = await import("./mcp/registry-store.ts");
      const db = databaseConfigured() ? await (await import("../db.ts")).getSql() : null;
      connectedTools = await createAgentReadOnlyTools(userId, db, { isHalted: haltIsOn, signal: request.signal });
    } catch {
      // Owner-authorized local reads remain available; no unverified connector tools are advertised.
    }
  }
  const githubTools = !skillModelRoute && /\b(github|repo|repository)\b/i.test(goal) ? await createAgentGithubReadTools(userId).catch(() => []) : [];
  const extraTools = skillModelRoute ? [] : selectRelevantConnectedTools([...workspaceTools, ...researchTools, ...accountTools, ...connectedTools, ...githubTools], goal);
  const bound = boundAbortSignal(request.signal, agentRunTimeoutMs());
  const budgetProvider = savedProviderRoute ? agentProviderForConnection(savedProviderRoute.providerId) : agentProvider;
  const budgeted = createBudgetedAgentModel({
    ownerId: userId, apiKey, signal: bound.signal,
    provider: budgetProvider,
    operationId: body.operationId, projectId: body.projectId, taskId: body.taskId,
    options: { model: tier.model, temperature: tier.params.temperature, max_tokens: tier.params.max_tokens, reasoning_effort: tier.params.reasoning_effort },
    extraTools,
    includeBuiltinTools: !skillModelRoute,
    freeOnly,
    ...(savedProviderSelection ? { savedProviderSelection, savedProviderFinancialProviderId: savedProviderRoute?.providerId } : {}),
  });
  try {
    const result = budgeted.finish(await runBoundedAgent({
      ws,
      goal: goal || (images.length ? "Describe the attached image and use tools only if needed." : ""),
      model: budgeted.model,
      signal: bound.signal,
      autonomy: "ask",
      halted: false,
      beforeStep: async () => {
        if (await haltIsOn(userId)) throw new Error("Emergency stop is on. No new agent step can run.");
        const current = await readAuthorizedAgentContext(userId, read.body);
        if (!current.ok) throw new Error(current.error);
        Object.assign(ws, current.workspace);
      },
      approved: true,
      images,
      extraTools,
      includeBuiltinTools: !skillModelRoute,
    }));
    if (!result.ok && isTimeoutAbort(bound.signal, bound.signal.reason)) {
      return json({
        ...result,
        ok: false,
        text: "",
        log: result.log,
        error: AGENT_TIMEOUT_REPLY,
        model: tier.model,
        modelTier: tier.selected,
        resolvedTier: tier.resolved,
        tierReason: tier.reason,
        ...(skillModelRoute ? { skillModelRoute } : {}),
      });
    }
    return json({
      ...result,
      ok: result.ok,
      text: result.text,
      log: result.log,
      error: result.error ?? "",
      model: tier.model,
      modelTier: tier.selected,
      resolvedTier: tier.resolved,
      tierReason: tier.reason,
      images: result.images?.map((image) => ({ dataUrl: image.dataUrl, name: image.name, mime: image.mime })) ?? [],
      ...(skillModelRoute ? { skillModelRoute } : {}),
    });
  } catch (caught) {
    if (isTimeoutAbort(bound.signal, caught) || isTimeoutAbort(bound.signal, bound.signal.reason)) {
      return json({
        ...budgeted.finish({ ok: false, text: "", log: [], error: AGENT_TIMEOUT_REPLY }),
        ok: false,
        text: "",
        log: [],
        error: AGENT_TIMEOUT_REPLY,
        model: tier.model,
        modelTier: tier.selected,
        resolvedTier: tier.resolved,
        tierReason: tier.reason,
        ...(skillModelRoute ? { skillModelRoute } : {}),
      });
    }
    throw caught;
  } finally {
    bound.cleanup();
  }
}
