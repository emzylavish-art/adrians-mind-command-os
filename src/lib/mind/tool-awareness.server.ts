import { CONNECTOR_DISPLAY_NAMES, CONNECTOR_IDS, readConnection, type ConnectorId } from "./connectors/store.ts";
import { listCustomConnections, type ConnectionDb } from "./custom-connection.ts";
import { INLINE_CONNECT_CATALOG } from "./inline-connect-cards.ts";

export interface ToolAwarenessSnapshot {
  connectedOauth: Array<{ id: ConnectorId; label: string }>;
  unconnectedOauth: Array<{ id: ConnectorId; label: string }>;
  mcpServers: Array<{
    label: string;
    state: string;
    readOnlyTools: string[];
    totalTools: number;
  }>;
  builtinCapabilities: string[];
}

export const BUILTIN_MIND_CAPABILITIES = [
  "Cross-Surface Memory Spine (shared Chat/Speak/Build/Intelligence context via /api/mind/memory-spine)",
  "Universal Multi-Provider Voice Router & Dynamic Voice Discovery (/api/mind/voice/voices)",
  "Subscription CLI Harnesses (local Claude Code, Codex, Gemini CLI, Ollama via /api/mind/harnesses)",
  "Google Colab Free GPU Runtime Bridge (nbformat-4 notebook generator & HTTPS tunnel via /api/mind/colab)",
  "Phone Control App Pairing & 3-Tier Fail-Closed Safety Contract (/api/mind/pairing/manifest)",
  "Build IDE Workspace (CodeMirror 6 editor, diff view, repository explorer)",
] as const;

export function formatToolAwarenessPrompt(snapshot: ToolAwarenessSnapshot): string {
  const connectedList = snapshot.connectedOauth.length
    ? snapshot.connectedOauth.map((c) => `${c.label} (${c.id})`).join(", ")
    : "none connected yet";
  const unconnectedList = snapshot.unconnectedOauth.length
    ? snapshot.unconnectedOauth.map((c) => `${c.label} (${c.id})`).join(", ")
    : "all native OAuth connectors connected";
  const mcpLines = snapshot.mcpServers.length
    ? snapshot.mcpServers.map((s) => {
        const toolsPreview = s.readOnlyTools.length
          ? `read-only tools: ${s.readOnlyTools.slice(0, 8).join(", ")}${s.readOnlyTools.length > 8 ? ` (+${s.readOnlyTools.length - 8} more)` : ""}`
          : `${s.totalTools} discovered tool(s), none marked readOnly`;
        return `- ${s.label} [${s.state}]: ${toolsPreview}`;
      }).join("\n")
    : "- No external MCP servers connected yet (user can connect any MCP server via [[connect:mcp]]).";
  const cardIds = Object.keys(INLINE_CONNECT_CATALOG).join(", ");

  return [
    "## Live Mind OS Tool, MCP & Connector Awareness",
    "You have real-time visibility into Adrian's Mind OS tools, MCP servers, and connectors:",
    `- Connected OAuth connectors: ${connectedList}`,
    `- Available OAuth connectors (not yet connected): ${unconnectedList}`,
    "- Connected MCP servers & tools:",
    mcpLines,
    `- Built-in Mind OS capabilities: ${snapshot.builtinCapabilities.join("; ")}`,
    "",
    "### Tool Calling & On-Demand Inline Connect Cards (Mandatory)",
    "1. Never claim you lack visibility into tools or MCPs listed above; report their exact live connection status honestly.",
    "2. Whenever read-only tools are attached to this turn and relevant to the user's request, call them directly to retrieve real evidence instead of guessing.",
    "3. Whenever the user asks to connect a service, asks to see a connection card, or requests an action that needs an unconnected service or setup panel, emit an inline connect card directive on its own line:",
    "   [[connect:<id>]]   or   [[connect:<id>|short reason]]",
    `   Valid card IDs: ${cardIds}`,
    "   Mind OS renders these directives as interactive Connect / Connected cards directly inside Chat, Work/Build, and Intelligence.",
  ].join("\n");
}

export async function buildOwnerToolAwarenessSnapshot(
  ownerId: string,
  db?: ConnectionDb | null,
): Promise<ToolAwarenessSnapshot> {
  const connectedOauth: Array<{ id: ConnectorId; label: string }> = [];
  const unconnectedOauth: Array<{ id: ConnectorId; label: string }> = [];

  for (const id of CONNECTOR_IDS) {
    let conn = null;
    try {
      conn = readConnection(ownerId, id);
    } catch {
      conn = null;
    }
    const entry = { id, label: CONNECTOR_DISPLAY_NAMES[id] };
    if (conn) connectedOauth.push(entry);
    else unconnectedOauth.push(entry);
  }

  const mcpServers: ToolAwarenessSnapshot["mcpServers"] = [];
  if (db) {
    try {
      const rows = await listCustomConnections(db, ownerId);
      for (const row of rows) {
        if (!row.enabled) continue;
        const readOnlyTools = row.operations
          .filter((op) => op.compatible && (row.kind === "http" ? row.method === "GET" : op.annotations?.readOnlyHint === true))
          .map((op) => op.name);
        mcpServers.push({
          label: row.label,
          state: row.state,
          readOnlyTools,
          totalTools: row.operations.length,
        });
      }
    } catch {
      // Optional awareness read must never fail a normal turn.
    }
  }

  return {
    connectedOauth,
    unconnectedOauth,
    mcpServers,
    builtinCapabilities: [...BUILTIN_MIND_CAPABILITIES],
  };
}

export async function buildOwnerToolAwarenessContext(ownerId: string): Promise<string> {
  let db: ConnectionDb | null = null;
  try {
    const { databaseConfigured } = await import("./mcp/registry-store.ts");
    if (databaseConfigured()) {
      const { getSql } = await import("../db.ts");
      db = (await getSql()) as unknown as ConnectionDb;
    }
  } catch {
    db = null;
  }
  const snapshot = await buildOwnerToolAwarenessSnapshot(ownerId, db);
  return formatToolAwarenessPrompt(snapshot);
}
