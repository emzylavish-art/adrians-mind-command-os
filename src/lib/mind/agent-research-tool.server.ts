import { allowMindRequest } from "./limits.ts";
import type { AgentExtraTool } from "./agent.ts";
import { createModuleCapabilityRegistry } from "./module-capabilities.ts";
import { rpcDispatchContext, rpcOperationId } from "./rpc-provider-request.server.ts";
import type { reserveOwnerDispatch, settleOwnerDispatch } from "./dispatch-controls.server.ts";
import type { ResearchResult } from "./research.ts";
import { resolveXaiInferenceApiKey } from "./media/xai-key.ts";

type SearchInput = {
  query: string;
  signal: AbortSignal;
  beforeDispatch: () => Promise<string | null>;
};

type ResearchToolDeps = {
  allow?: (ownerId: string) => boolean | Promise<boolean>;
  isHalted?: (ownerId: string) => boolean | Promise<boolean>;
  isPermitted?: (ownerId: string) => boolean | Promise<boolean>;
  reserve?: typeof reserveOwnerDispatch;
  settle?: typeof settleOwnerDispatch;
  search?: (input: SearchInput) => Promise<ResearchResult>;
};

async function ownerCanUseResearch(ownerId: string): Promise<boolean> {
  const { getSql } = await import("../db.ts");
  const { readSnapshot } = await import("./store.ts");
  const { normalizeWorkspace } = await import("./workspace.ts");
  const sql = await getSql();
  const workspace = normalizeWorkspace(await readSnapshot(sql, ownerId));
  return workspace.toolPermissions?.research_web !== false;
}

function citationText(result: ResearchResult): string {
  const answer = result.providerAnswer?.trim() || result.summary?.trim() || "";
  const citations = result.citations.slice(0, 8).map((source, index) => {
    const publication = source.publishedAt ? ` · published ${source.publishedAt}` : "";
    const excerpt = source.excerpt ? `\n${source.excerpt.slice(0, 900)}` : "";
    return `${index + 1}. ${source.title}${publication} — ${source.url}${excerpt}`;
  });
  return [
    answer,
    citations.length ? "Sources returned by the search provider (not independently verified):" : "",
    ...citations,
    "Evidence boundary: these are provider-returned search sources/snippets. Adrian has not independently inspected or verified the pages.",
  ].filter(Boolean).join("\n\n").slice(0, 10_000);
}

/** Authenticated Agent-side adapter for the same bounded Research route used by searchWeb. */
export function createAgentResearchTools(
  ownerId: string,
  options: { enabled?: boolean; freeOnly?: boolean } = {},
  deps: ResearchToolDeps = {},
): AgentExtraTool[] {
  if (!ownerId || options.enabled === false || options.freeOnly === true) return [];
  const configuredSearch = Boolean(process.env.MIND_SEARCH_ENDPOINT?.trim() && process.env.MIND_SEARCH_KEY?.trim());
  if (!deps.search && !configuredSearch && !resolveXaiInferenceApiKey()) return [];
  const registry = createModuleCapabilityRegistry();
  const registryKey = "research_web";
  registry.register({
    id: registryKey,
    module: "research",
    operation: "search",
    label: "Research",
    description: "Search the web for current sources and return provider-supplied titles, URLs and excerpts. Results are not independently verified and this operation uses the account's configured Research provider and dispatch limits.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", minLength: 1, maxLength: 300 } },
      required: ["query"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: { ok: { type: "boolean" }, text: { type: "string" } },
      required: ["ok", "text"],
      additionalProperties: false,
    },
    permission: "read_only",
    readiness: "ready",
    sideEffects: [],
    execute: async (args, signal) => {
      if (signal.aborted) return { ok: false, text: "Research was stopped before it ran. No search was sent." };
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query || query.length > 300 || Object.keys(args).some((key) => key !== "query")) {
        return { ok: false, text: "Research needs one query of 1 to 300 characters. No search was sent." };
      }
      const canUseResearch = async () => {
        try { return await (deps.isPermitted ?? ownerCanUseResearch)(ownerId); }
        catch { return false; }
      };
      if (!(await canUseResearch())) return { ok: false, text: "Research permission is turned off or could not be verified. No search was sent." };
      const allowed = await (deps.allow ?? ((id: string) => allowMindRequest("search", id, 6)))(ownerId);
      if (!allowed) return { ok: false, text: "The account search limit has been reached. No search was sent." };
      const isHalted = deps.isHalted ?? (async (id: string) => {
        const { haltIsOn } = await import("./halt.server.ts");
        return haltIsOn(id);
      });
      if (await isHalted(ownerId)) return { ok: false, text: "Emergency stop is on. No search was sent." };

      const operationId = rpcOperationId(undefined, "agent-research");
      const endpoint = process.env.MIND_SEARCH_ENDPOINT?.trim();
      const key = process.env.MIND_SEARCH_KEY?.trim();
      const configuredSearch = Boolean(endpoint && key);
      let reservationId: string | undefined;
      const reserve = deps.reserve ?? (await import("./dispatch-controls.server.ts")).reserveOwnerDispatch;
      const settle = deps.settle ?? (await import("./dispatch-controls.server.ts")).settleOwnerDispatch;
      const beforeDispatch = async (): Promise<string | null> => {
        if (signal.aborted) return "Research was stopped before the provider call. No search was sent.";
        if (!(await canUseResearch())) return "Research permission was revoked or could not be verified. No provider request was sent.";
        if (await isHalted(ownerId)) return "Emergency stop is on. No search was sent.";
        const model = configuredSearch ? "" : (await import("./xai-search.ts")).SEARCH_MODEL;
        const dispatch = rpcDispatchContext({
          operationId: `${operationId}:search`,
          taskId: operationId,
          provider: configuredSearch ? "configured-search" : "xai",
          model,
          textOnly: false,
        }, { query, tool: registryKey });
        const result = await reserve(ownerId, undefined, Date.now(), dispatch);
        if (!result.ok) return result.error;
        reservationId = result.reservationId;
        return null;
      };

      try {
        let result: ResearchResult;
        // Search serves the same provider for the whole install, so the pause is
        // per owner. Configured search and xAI web search keep separate keys.
        const { sharedIntegrationCircuits } = await import("./integration-resilience.ts");
        const circuitKey = "owner:" + ownerId + (configuredSearch ? ":research:configured" : ":research:xai");
        if (deps.search) {
          result = await deps.search({ query, signal, beforeDispatch });
        } else if (configuredSearch) {
          const { performSearch, withResearchProvenance } = await import("./research.ts");
          const { researchRouteIdentity } = await import("./research-route.server.ts");
          const route = researchRouteIdentity({
            provider: "configured-search",
            endpoint: endpoint!,
            key: key!,
            strategy: "single_query",
          });
          result = withResearchProvenance(await performSearch({
            query, endpoint, key, deep: false, signal, beforeDispatch, circuits: sharedIntegrationCircuits, circuitKey,
          }), route, query);
        } else {
          const { searchWithGrok, SEARCH_MODEL } = await import("./xai-search.ts");
          const { resolveXaiInferenceApiKey } = await import("./media/xai-key.ts");
          const { researchRouteIdentity } = await import("./research-route.server.ts");
          const apiKey = resolveXaiInferenceApiKey();
          if (!apiKey) return { ok: false, text: "No Research provider is configured. Nothing was searched." };
          const route = researchRouteIdentity({
            provider: "xai",
            endpoint: "https://api.x.ai/v1/responses",
            key: apiKey,
            model: SEARCH_MODEL,
            strategy: "single_query",
          });
          const { withResearchProvenance } = await import("./research.ts");
          result = withResearchProvenance(await searchWithGrok(query, { apiKey, signal, beforeDispatch, circuits: sharedIntegrationCircuits, circuitKey }), route, query);
        }
        if (signal.aborted) return { ok: false, text: "Research was interrupted. The provider result was not presented as complete." };
        if (await isHalted(ownerId)) return { ok: false, text: "Emergency stop was enabled while Research was running. The provider result was withheld." };
        return result.ok
          ? { ok: true, text: citationText(result) }
          : { ok: false, text: result.error || "Research returned no verified source records." };
      } catch {
        return { ok: false, text: "Research could not complete. Its provider result and citations were not assumed." };
      } finally {
        if (reservationId) {
          await settle(ownerId, reservationId, { outcome: "unknown" }).catch(() => undefined);
        }
      }
    },
  });
  return registry.agentTools();
}
