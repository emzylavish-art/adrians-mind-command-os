import type { AgentExtraTool } from "./agent.ts";
import { createModuleCapabilityRegistry } from "./module-capabilities.ts";
import { normalizeWorkspace } from "./workspace.ts";
import type { Workspace } from "./types.ts";

type AccountReadDeps = {
  load?: (ownerId: string) => Promise<Workspace>;
  isHalted?: (ownerId: string) => boolean | Promise<boolean>;
};

const querySchema = {
  type: "object",
  properties: { query: { type: "string", minLength: 1, maxLength: 100 } },
  required: [],
  additionalProperties: false,
};

async function loadOwnerWorkspace(ownerId: string): Promise<Workspace> {
  const { getSql } = await import("../db.ts");
  const { readSnapshot } = await import("./store.ts");
  const sql = await getSql();
  return normalizeWorkspace(await readSnapshot(sql, ownerId));
}

/**
 * Read-only summaries from the signed-in owner's account snapshot.
 * Private agent instructions/knowledge, schedule instructions, chat IDs and
 * execution controls are intentionally never placed in model-visible output.
 */
export function createAgentAccountReadTools(ownerId: string, deps: AccountReadDeps = {}): AgentExtraTool[] {
  if (!ownerId) return [];
  const registry = createModuleCapabilityRegistry();
  const halt = deps.isHalted ?? (async (id: string) => {
    const { haltIsOn } = await import("./halt.server.ts");
    return haltIsOn(id);
  });
  const load = deps.load ?? loadOwnerWorkspace;
  const definitions = [
    {
      name: "list_agents",
      module: "agents" as const,
      operation: "list",
      label: "Agents",
      description: "List non-archived agent names, roles and short descriptions from this signed-in owner's account. Private agent instructions, knowledge, provider settings and tool grants are never returned.",
      empty: "No non-archived agents are available in this account.",
      render: (workspace: Workspace, query: string) => workspace.agents
        .filter(agent => !agent.archived && (!query || `${agent.name} ${agent.role} ${agent.description}`.toLowerCase().includes(query)))
        .slice(0, 20)
        .map(agent => `[${agent.role}] ${agent.name} — ${agent.description.slice(0, 240)}`),
    },
    {
      name: "list_schedules",
      module: "scheduled" as const,
      operation: "list",
      label: "Schedules",
      description: "List schedule names, enabled/disabled state, next-run time, timezone and last run status from this signed-in owner's account. Schedule instructions, internal account identifiers, chat IDs, run IDs and execution controls are never returned.",
      empty: "No schedules are configured in this account.",
      render: (workspace: Workspace, query: string) => workspace.schedules
        .filter(schedule => !query || schedule.name.toLowerCase().includes(query))
        .slice(0, 20)
        .map(schedule => {
          const state = schedule.enabled ? "enabled" : "disabled";
          const next = schedule.enabled ? `next run ${schedule.nextRunAt} (${schedule.timeZone})` : "no active next run";
          const last = schedule.lastRunAt ? `last run ${schedule.lastRunAt}; status ${schedule.lastStatus || "unknown"}` : "never run";
          return `${schedule.name} — ${state}; ${next}; ${last}`;
        }),
    },
  ] as const;

  for (const definition of definitions) {
    registry.register({
      id: definition.name,
      module: definition.module,
      operation: definition.operation,
      label: definition.label,
      description: definition.description,
      inputSchema: querySchema,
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
        if (signal.aborted) return { ok: false, text: "The account read was stopped before it ran. No records were read." };
        const queryValue = args.query;
        if (Object.keys(args).some(key => key !== "query") ||
            (queryValue !== undefined && (typeof queryValue !== "string" || !queryValue.trim() || queryValue.length > 100))) {
          return { ok: false, text: "Use an optional text filter of 1 to 100 characters. No account records were read." };
        }
        const query = typeof queryValue === "string" ? queryValue.trim().toLowerCase() : "";
        try {
          if (await halt(ownerId)) return { ok: false, text: "Emergency stop is on. No account records were read." };
          const workspace = await load(ownerId);
          if (signal.aborted) return { ok: false, text: "The account read was interrupted. No result was returned." };
          if (await halt(ownerId)) return { ok: false, text: "Emergency stop is on. No account records were returned." };
          if (workspace.toolPermissions?.[definition.name] === false) return { ok: false, text: "This tool is turned off for the workspace. Nothing was read." };
          const records = definition.render(workspace, query);
          return {
            ok: true,
            text: records.length
              ? records.join("\n").slice(0, 5000)
              : query ? `No ${definition.label.toLowerCase()} matched that filter.` : definition.empty,
          };
        } catch {
          return { ok: false, text: "The current owner account snapshot could not be verified. No empty result or completion was assumed." };
        }
      },
    });
  }
  return registry.agentTools();
}
