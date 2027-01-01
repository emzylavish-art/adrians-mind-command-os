import assert from "node:assert/strict";
import test from "node:test";
import {
  hasInlineConnectDirective,
  parseInlineConnectSegments,
  resolveInlineConnectSpec,
} from "./inline-connect-cards.ts";
import { formatToolAwarenessPrompt } from "./tool-awareness.server.ts";
import { selectRelevantConnectedTools, shouldUseConnectedReadTools } from "./agent-connected-tools.server.ts";

test("parseInlineConnectSegments parses [[connect:...]] and <plugin-card> directives with aliases", () => {
  const input = [
    "Connect these two workspaces so I can sync your bundles:",
    "[[connect:gdrive|Upload Phase 10 bundles to materials]]",
    '<plugin-card catalog-id="notion"></plugin-card>',
    "Then tell me to continue.",
  ].join("\n");

  assert.equal(hasInlineConnectDirective(input), true);
  const segments = parseInlineConnectSegments(input);
  const cards = segments.filter((s) => s.kind === "card");
  assert.equal(cards.length, 2);
  assert.equal(cards[0]?.spec.id, "google_drive");
  assert.equal(cards[0]?.reason, "Upload Phase 10 bundles to materials");
  assert.equal(cards[1]?.spec.id, "notion");
  assert.equal(cards[1]?.spec.oauthSlug, "notion");
});

test("resolveInlineConnectSpec handles capability panels and ignores unknown ids", () => {
  assert.equal(resolveInlineConnectSpec("google-colab")?.id, "colab");
  assert.equal(resolveInlineConnectSpec("mcp-servers")?.id, "mcp");
  assert.equal(resolveInlineConnectSpec("phone-app")?.id, "phone_control");
  assert.equal(resolveInlineConnectSpec("unknown_connector_xyz"), null);
});

test("formatToolAwarenessPrompt lists live OAuth connectors, MCP tools, and card directive rules", () => {
  const prompt = formatToolAwarenessPrompt({
    connectedOauth: [{ id: "github", label: "GitHub" }],
    unconnectedOauth: [
      { id: "google_drive", label: "Google Drive" },
      { id: "notion", label: "Notion" },
    ],
    mcpServers: [
      {
        label: "Supabase MCP",
        state: "ready",
        readOnlyTools: ["list_tables", "get_project"],
        totalTools: 4,
      },
    ],
    builtinCapabilities: ["Cross-Surface Memory Spine", "Google Colab GPU Runtime"],
  });

  assert.match(prompt, /GitHub \(github\)/);
  assert.match(prompt, /Google Drive \(google_drive\)/);
  assert.match(prompt, /Supabase MCP \[ready\]: read-only tools: list_tables, get_project/);
  assert.match(prompt, /\[\[connect:<id>\]\]/);
});

test("shouldUseConnectedReadTools and selectRelevantConnectedTools expose MCP tools on general tool prompts", () => {
  assert.equal(shouldUseConnectedReadTools("What MCP tools and connectors do you have right now?"), true);
  const fakeTools = [
    { name: "mcp_abc12345_list_tables", description: "List database tables", parameters: { type: "object" } },
    { name: "mcp_def67890_search_pages", description: "Search workspace pages", parameters: { type: "object" } },
  ];
  const picked = selectRelevantConnectedTools(fakeTools, "Show me what MCP tools you can call", 8);
  assert.equal(picked.length, 2);
});
