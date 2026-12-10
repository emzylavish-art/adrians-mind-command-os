import { createHash } from "node:crypto";
import {
  callCustomConnection,
  listCustomConnections,
  validateArgs,
  type ConnectionDb,
  type PublicConnection,
} from "./custom-connection.ts";
import type { AgentExtraTool } from "./agent.ts";

type ReadOnlyToolDeps = {
  list?: typeof listCustomConnections;
  call?: typeof callCustomConnection;
  isHalted?: (ownerId: string) => boolean | Promise<boolean>;
};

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
  const tools: AgentExtraTool[] = [];
  const names = new Set<string>();

  for (const connection of connections) {
    if (connection.enabled !== true || connection.state !== "ready") continue;
    for (const operation of connection.operations) {
      if (!operation.compatible || !operation.inputSchema || !isReadOnly(connection, operation)) continue;
      const name = toolName(connection.id, operation.name);
      if (names.has(name)) continue;
      names.add(name);
      const revision = connection.revision;
      const operationRevision = operation.revision;
      if (!revision || !operationRevision) continue;

      tools.push({
        name,
        description: `Read-only connected tool on ${connection.label}: ${operation.description || operation.name}`.slice(0, 240),
        parameters: {
          type: "object",
          properties: operation.inputSchema.properties,
          required: operation.inputSchema.required,
          additionalProperties: false,
        },
        run: async (args, signal) => {
          if (signal.aborted) return { ok: false, text: "The request was stopped before the connected tool ran." };
          const latest = (await list(db, ownerId)).find((item) => item.id === connection.id);
          const currentOperation = latest?.operations.find((item) => item.name === operation.name);
          if (!latest || latest.enabled !== true || latest.state !== "ready" ||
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
            // The model may invoke only operations already proven read-only.
            // callCustomConnection still enforces owner, schema, DNS, revision,
            // transport and emergency-stop gates.
            confirmed: true,
            expectedRevision: revision,
            reviewedRevision: operationRevision,
            signal,
            isHalted,
          });
          return { ok: result.ok, text: result.ok ? result.text : result.text || "The connected tool did not complete." };
        },
      });
      if (tools.length >= 64) return tools;
    }
  }
  return tools;
}
