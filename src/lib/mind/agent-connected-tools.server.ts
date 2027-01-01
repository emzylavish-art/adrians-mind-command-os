import { createHash } from "node:crypto";
import {
  callCustomConnection,
  listCustomConnections,
  validateArgs,
  type ConnectionDb,
  type PublicConnection,
} from "./custom-connection.ts";
import type { AgentExtraTool } from "./agent.ts";
import { runLocalPlan, type LocalTool } from "./local-tools.ts";
import type { Workspace } from "./types.ts";
import { createModuleCapabilityRegistry } from "./module-capabilities.ts";
import { getOwnerConnectorTrust, getOwnerLiveShield } from "./frontier/live-runtime.ts";
import { isHyperbrowserSafeAgentTool, safeHyperbrowserAgentArguments } from "./connectors/hyperbrowser-mcp.ts";
import { refreshMcp } from "./custom-connection.ts";
import { readHaltState } from "./halt.server.ts";

type ReadOnlyToolDeps = {
  list?: typeof listCustomConnections;
  call?: typeof callCustomConnection;
  isHalted?: (ownerId: string) => boolean | Promise<boolean>;
  refresh?: typeof refreshMcp;
  signal?: AbortSignal;
};

const READ_INTENT = /\b(research|search|find|lookup|look up|browse|open|read|list|check|fetch|retrieve|query|show|view|get|pull|inspect|audit|sync|status|call|run|use|tasks?|agents?|schedules?|projects?|tools?|mcps?|connectors?|integrations?)\b/i;
const STOP_WORDS = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "about", "please", "could", "would", "what", "where", "when", "which", "have", "your", "mine", "need", "want", "find", "search", "read", "show", "list", "open", "check", "fetch", "look", "my", "our"]);
const TERM_ALIASES: Record<string, string[]> = {
  email: ["gmail", "inbox", "mail", "message"], emails: ["gmail", "inbox", "mail", "messages"],
  inbox: ["gmail", "email", "mail", "messages"], drive: ["file", "files", "storage", "document", "gdrive"],
  notion: ["page", "pages", "database", "workspace", "notes"], calendar: ["event", "events", "schedule"],
  github: ["repo", "repository", "issue", "pull", "commit", "branch"], slack: ["channel", "messages"],
  vercel: ["deploy", "deployment", "preview", "project"], mcp: ["tool", "server", "connector"],
};
const BROAD_TOOL_DISCOVERY_RE = /\b(mcp|tools?|connectors?|integrations?|connected\s+services?)\b/i;
function terms(value: string): string[] {
  const raw = (value.toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) ?? [])
    .filter((term) => !STOP_WORDS.has(term));
  // Match common singular/plural wording without widening to unrelated tools.
  const normalized = raw.flatMap((term) => [term, ...(term.endsWith("ies") && term.length > 4
    ? [term.slice(0, -3) + "y"]
    : term.endsWith("s") && !term.endsWith("ss") && term.length > 3 ? [term.slice(0, -1)] : [])]);
  return [...new Set(normalized)];
}

/** Only invoke the remote read-tool agent for an actual retrieval or tool-use intent. */
export function shouldUseConnectedReadTools(question: string): boolean {
  return (
    READ_INTENT.test(question) ||
    BROAD_TOOL_DISCOVERY_RE.test(question) ||
    /\b(my|our|connected)\s+(notion|drive|gdrive|calendar|email|emails|inbox|github|slack|vercel|hyperbrowser|workspace|files?|repos?)\b/i.test(question)
  );
}

/** Keep only a bounded, query-relevant subset of read-only connection schemas. */
export function selectRelevantConnectedTools<T extends { name: string; description: string; parameters: object }>(
  tools: readonly T[], question: string, limit = 8,
): T[] {
  const queryTerms = terms(question);
  if (!tools.length || !queryTerms.length || !shouldUseConnectedReadTools(question)) return [];
  const expanded = new Set(queryTerms.flatMap((term) => [term, ...(TERM_ALIASES[term] ?? [])]));
  const scored = tools.map((tool, index) => {
    const text = new Set((tool.name.replace(/_/g, " ") + " " + tool.description + " " + JSON.stringify(tool.parameters)).toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) ?? []);
    const score = [...expanded].reduce((total, term) => total + (text.has(term) ? 1 : 0), 0);
    return { tool, index, score };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
  const bounded = Math.max(1, Math.min(16, limit));
  if (scored.length > 0) return scored.slice(0, bounded).map((item) => item.tool);
  // When the user explicitly asks about connected MCPs/tools generally, expose the bounded set so the model can inspect/call them.
  if (BROAD_TOOL_DISCOVERY_RE.test(question)) return tools.slice(0, bounded);
  return [];
}

function toolName(connectionId: string, operationName: string): string {
  const connectionKey = createHash("sha256").update(connectionId).digest("hex").slice(0, 8);
  const operationKey = operationName.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
  return `mcp_${connectionKey}_${operationKey}`;
}

function isReadOnly(connection: PublicConnection, operation: PublicConnection["operations"][number]): boolean {
  if (connection.id.startsWith("oauth-hyperbrowser-")) return isHyperbrowserSafeAgentTool(operation.name);
  if (connection.kind === "http") return connection.method === "GET";
  return operation.annotations?.readOnlyHint === true;
}

/**
 * Publish only explicitly enabled, ready, schema-compatible read operations.
 * MCP operations must declare readOnlyHint; HTTP calls must be GET. Mutations,
 * POST endpoints, and unclassified MCP methods are deliberately not exposed.
 */
export async function createAgentReadOnlyTools(
  ownerId: string,
  db: ConnectionDb | null,
  deps: ReadOnlyToolDeps = {},
): Promise<AgentExtraTool[]> {
  if (!db) return [];
  const list = deps.list ?? listCustomConnections;
  const call = deps.call ?? callCustomConnection;
  let connections = await list(db, ownerId);
  // A freshly authorized Hyperbrowser grant starts with an unchecked service
  // record. Discover its current tool schemas on the first eligible agent
  // request, rather than requiring the owner to visit Tools manually first.
  // The discovery function enforces same-owner credentials, deadlines and halt.
  const pendingHyperbrowser = connections.filter((connection) =>
    connection.id.startsWith("oauth-hyperbrowser-") &&
    connection.enabled === true &&
    connection.state === "unchecked"
  );
  if (deps.signal?.aborted) return [];
  const isHalted = deps.isHalted ?? (async (owner: string) => (await readHaltState(owner)) !== "off");
  const refresh = deps.refresh ?? refreshMcp;
  for (const connection of pendingHyperbrowser) {
    if (deps.signal?.aborted || await isHalted(ownerId)) break;
    await refresh(db, ownerId, connection.id, { isHalted, signal: deps.signal });
    if (deps.signal?.aborted) return [];
  }
  if (pendingHyperbrowser.length && !deps.signal?.aborted) connections = await list(db, ownerId);
  const registry = createModuleCapabilityRegistry();
  const names = new Set<string>();

  for (const connection of connections) {
    if (connection.enabled !== true || connection.state !== "ready" ||
        (connection.auth === "bearer" && connection.hasToken !== true)) continue;
    for (const operation of connection.operations) {
      if (!operation.compatible || !operation.inputSchema || !isReadOnly(connection, operation)) continue;
      const name = toolName(connection.id, operation.name);
      if (names.has(name)) continue;
      const revision = connection.revision;
      const operationRevision = operation.revision;
      if (!revision || !operationRevision) continue;
      names.add(name);

      registry.register({
        id: name,
        module: "integrations",
        operation: operation.name,
        label: connection.label,
        description: operation.description || operation.name,
        inputSchema: {
          type: "object",
          properties: operation.inputSchema.properties,
          required: operation.inputSchema.required,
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
        connectionRevision: revision,
        operationRevision,
        execute: async (args, signal) => {
          if (signal.aborted) return { ok: false, text: "The request was stopped before the connected tool ran." };
          const latest = (await list(db, ownerId)).find((item) => item.id === connection.id);
          if (signal.aborted) return { ok: false, text: "The request was stopped before the connected tool ran." };
          const currentOperation = latest?.operations.find((item) => item.name === operation.name);
          if (!latest || latest.enabled !== true || latest.state !== "ready" ||
              (latest.auth === "bearer" && latest.hasToken !== true) ||
              latest.revision !== revision || !currentOperation?.compatible ||
              !currentOperation.inputSchema || currentOperation.revision !== operationRevision ||
              !isReadOnly(latest, currentOperation)) {
            return { ok: false, text: "The connected tool or its read-only permission changed. Refresh Connections and review it again. Nothing was called." };
          }
          const checked = validateArgs(currentOperation.inputSchema, args);
          if (!checked.ok) return { ok: false, text: checked.error };
          let dispatchArgs = checked.args;
          if (latest.id.startsWith("oauth-hyperbrowser-")) {
            const bounded = safeHyperbrowserAgentArguments(currentOperation.name, checked.args);
            if (!bounded.ok) return { ok: false, text: bounded.error };
            // Pass the bounded values to the provider, not just validate them.
            // Otherwise omitted crawl limits could fall through to provider defaults.
            dispatchArgs = bounded.args;
          }
          const isHalted = deps.isHalted ?? (async (id: string) => {
            const { readHaltState } = await import("./halt.server.ts");
            return (await readHaltState(id)) !== "off";
          });
          // Live LTL3 shadow/enforce guard (MIND_LTL3_ENFORCE=1 opts into blocking).
          const shield = getOwnerLiveShield(ownerId);
          const preCheck = shield.evaluateToolCall(name, { readOnly: true });
          const trust = getOwnerConnectorTrust(ownerId);
          if (!preCheck.allowExecution) {
            trust.recordReceipt({
              entityId: `mcp/${latest.id}`,
              ok: false,
              shieldBlocked: true,
              serverReceiptVerified: true,
            });
            return { ok: false, text: `Blocked by temporal safety shield (${preCheck.entry.blockingContractIds.join(", ") || preCheck.entry.decision}). Nothing was called.` };
          }
          const startedAt = Date.now();
          const result = await call({
            userId: ownerId,
            db,
            id: latest.id,
            operation: currentOperation.name,
            args: dispatchArgs,
            confirmed: true,
            expectedRevision: revision,
            reviewedRevision: operationRevision,
            signal,
            isHalted,
          });
          const latencyMs = Math.max(0, Date.now() - startedAt);
          shield.recordVerifiedOutcome(name, {
            ok: result.ok,
            readOnly: true,
            verifiedResult: true,
          });
          trust.recordReceipt({
            entityId: `mcp/${latest.id}`,
            ok: result.ok,
            latencyMs,
            serverReceiptVerified: true,
          });
          return { ok: result.ok, text: result.ok ? result.text : result.text || "The connected tool did not complete." };
        },
      });
      if (names.size >= 64) return registry.agentTools();
    }
  }
  return registry.agentTools();
}


/**
 * Expose local Project and Memory reads only from the already authorized workspace
 * snapshot supplied by the authenticated Agent handler. The handler revalidates
 * that snapshot before every model/tool step; this factory never reads an account
 * store or accepts an owner/project identifier from model arguments.
 */
type WorkspaceReadToolDeps = {
  refresh?: () => Promise<Workspace>;
  isHalted?: () => boolean | Promise<boolean>;
};

/** Revalidate owner-authorized workspace state and tool permissions immediately before each local read. */
export function createAgentWorkspaceReadTools(workspace: Workspace, deps: WorkspaceReadToolDeps = {}): AgentExtraTool[] {
  const registry = createModuleCapabilityRegistry();
  const outputSchema = {
    type: "object",
    properties: { ok: { type: "boolean" }, text: { type: "string" } },
    required: ["ok", "text"],
    additionalProperties: false,
  };
  const definitions: {
    name: "list_projects" | "search_notes" | "search_files" | "list_project_tasks";
    module: "projects" | "memory" | "files" | "build";
    operation: string;
    label: string;
    description: string;
    localTool: LocalTool;
    inputSchema: import("./custom-connection.ts").OperationSchema;
  }[] = [
    {
      name: "list_projects",
      module: "projects",
      operation: "list",
      label: "Projects",
      description: "List project names and descriptions from the current owner-authorized agent context.",
      localTool: "list_projects",
      inputSchema: { type: "object", properties: {}, required: [] },
    },
    {
      name: "list_project_tasks",
      module: "build",
      operation: "list_tasks",
      label: "Build",
      description: "List tasks and their current todo, doing or done status from the projects already authorized for this agent conversation. This is read-only.",
      localTool: "list_project_tasks",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", minLength: 1, maxLength: 80 } },
        required: [],
      },
    },
    {
      name: "search_notes",
      module: "memory",
      operation: "search",
      label: "Memory",
      description: "Search notes already selected and authorized for this agent conversation. This does not search the web.",
      localTool: "search_notes",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", minLength: 1, maxLength: 200 } },
        required: ["query"],
      },
    },
    {
      name: "search_files",
      module: "files",
      operation: "search",
      label: "Files",
      description: "Search document text and filenames already authorized for this conversation project context. Returns bounded excerpts, not arbitrary account files.",
      localTool: "search_files",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", minLength: 1, maxLength: 200 } },
        required: ["query"],
      },
    },
  ];

  for (const definition of definitions) {
    registry.register({
      id: definition.name,
      module: definition.module,
      operation: definition.operation,
      label: definition.label,
      description: definition.description,
      inputSchema: definition.inputSchema,
      outputSchema,
      permission: "read_only",
      readiness: "ready",
      sideEffects: [],
      execute: async (args, signal) => {
        if (signal.aborted) return { ok: false, text: "The local workspace read was stopped before it ran." };
        const checked = validateArgs(definition.inputSchema, args);
        if (!checked.ok) return { ok: false, text: checked.error };
        let currentWorkspace = workspace;
        try {
          if (deps.isHalted && await deps.isHalted()) return { ok: false, text: "Emergency stop is on. No workspace records were read." };
          if (deps.refresh) currentWorkspace = await deps.refresh();
          if (signal.aborted) return { ok: false, text: "The local workspace read was interrupted. No result was returned." };
          if (deps.isHalted && await deps.isHalted()) return { ok: false, text: "Emergency stop is on. No workspace records were read." };
        } catch {
          return { ok: false, text: "The current owner workspace could not be verified. No records were read." };
        }
        if (currentWorkspace.halted === true) return { ok: false, text: "Emergency stop is on. No workspace records were read." };
        if (currentWorkspace.toolPermissions?.[definition.name] === false) return { ok: false, text: "This tool is turned off for the workspace. Nothing was read." };
        const query = typeof checked.args.query === "string" ? checked.args.query : undefined;
        const result = runLocalPlan(currentWorkspace, [{
          id: definition.name,
          tool: definition.localTool,
          ...(query ? { query } : {}),
        }], {
          autonomy: "automatic",
          halted: false,
          tokens: { [definition.name]: `approve:${definition.name}` },
        });
        return { ok: result.ok, text: result.lines.join("\\n").slice(0, 4000) };
      },
    });
  }
  return registry.agentTools();
}
