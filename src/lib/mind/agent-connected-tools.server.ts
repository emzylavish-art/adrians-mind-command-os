import { createHash } from "node:crypto";
import {
  callCustomConnection,
  listCustomConnections,
  validateArgs,
  type ConnectionDb,
  type PublicConnection,
} from "./custom-connection.ts";
import type { AgentExtraTool } from "./agent.ts";
import { createModuleCapabilityRegistry } from "./module-capabilities.ts";

type ReadOnlyToolDeps = {
  list?: typeof listCustomConnections;
  call?: typeof callCustomConnection;
  isHalted?: (ownerId: string) => boolean | Promise<boolean>;
};

const READ_INTENT = /\b(search|find|lookup|look up|browse|open|read|list|check|fetch|retrieve|query|show|view|get|pull)\b/i;
const STOP_WORDS = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "about", "please", "could", "would", "what", "where", "when", "which", "have", "your", "mine", "need", "want", "find", "search", "read", "show", "list", "open", "check", "fetch", "look", "my", "our"]);
const TERM_ALIASES: Record<string, string[]> = {
  email: ["gmail", "inbox", "mail", "message"], emails: ["gmail", "inbox", "mail", "messages"],
  inbox: ["gmail", "email", "mail", "messages"], drive: ["file", "files", "storage", "document"],
  notion: ["page", "pages", "database", "workspace", "notes"], calendar: ["event", "events", "schedule"],
  github: ["repo", "repository", "issue", "pull"], slack: ["channel", "messages"],
};
function terms(value: string): string[] {
  const raw = (value.toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) ?? [])
    .filter((term) => !STOP_WORDS.has(term));
  // Match common singular/plural wording without widening to unrelated tools.
  const normalized = raw.flatMap((term) => [term, ...(term.endsWith("ies") && term.length > 4
    ? [term.slice(0, -3) + "y"]
    : term.endsWith("s") && !term.endsWith("ss") && term.length > 3 ? [term.slice(0, -1)] : [])]);
  return [...new Set(normalized)];
}

/** Only invoke the remote read-tool agent for an actual retrieval intent. */
export function shouldUseConnectedReadTools(question: string): boolean {
  return READ_INTENT.test(question) || /\b(my|our|connected)\s+(notion|drive|calendar|email|emails|inbox|github|slack|workspace|files?)\b/i.test(question);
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
  return scored.slice(0, Math.max(1, Math.min(16, limit))).map((item) => item.tool);
}

function toolName(connectionId: string, operationName: string): string {
  const connectionKey = createHash("sha256").update(connectionId).digest("hex").slice(0, 8);
  const operationKey = operationName.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
  return `mcp_${connectionKey}_${operationKey}`;
}

function isReadOnly(connection: PublicConnection, operation: PublicConnection["operations"][number]): boolean {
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
  const connections = await list(db, ownerId);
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
          const isHalted = deps.isHalted ?? (async (id: string) => {
            const { readHaltState } = await import("./halt.server.ts");
            return (await readHaltState(id)) !== "off";
          });
          const result = await call({
            userId: ownerId,
            db,
            id: latest.id,
            operation: currentOperation.name,
            args: checked.args,
            confirmed: true,
            expectedRevision: revision,
            reviewedRevision: operationRevision,
            signal,
            isHalted,
          });
          return { ok: result.ok, text: result.ok ? result.text : result.text || "The connected tool did not complete." };
        },
      });
      if (names.size >= 64) return registry.agentTools();
    }
  }
  return registry.agentTools();
}
