import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAgentModelBody, readAgentMessage, runBoundedAgent, toProviderMessages, type AgentExtraTool, type AgentModel } from "./agent.ts";
import { emptyWorkspace } from "./workspace.ts";
import { createAgentWorkspaceReadTools, selectRelevantConnectedTools, shouldUseConnectedReadTools } from "./agent-connected-tools.server.ts";

function workspace() {
  const ws = emptyWorkspace();
  ws.projects.push({ id: "p1", name: "Lake", description: "", createdAt: "2026-01-01T00:00:00.000Z" });
  ws.chats.push({
    id: "c1",
    title: "Dock",
    memory: "off",
    temporary: false,
    autonomy: "ask",
    projectId: null,
    retrievalLog: [],
    messages: [],
  });
  ws.memories.push({
    id: "n1",
    scope: "global",
    projectId: null,
    chatId: null,
    text: "The pier needs paint.",
    source: "owner",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archived: false,
    versions: [],
  });
  return ws;
}

const signal = () => new AbortController().signal;

describe("connected read-tool selection", () => {
  it("uses the registered local capability schema once instead of duplicating its built-in name", () => {
    const local: AgentExtraTool = {
      name: "list_projects",
      description: "Owner-authorized Projects capability",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      capability: { id: "list_projects", module: "projects", operation: "list", label: "Projects", description: "Read the current owner-scoped project context.", permission: "read_only", readiness: "ready", sideEffects: [] },
      run: async () => ({ ok: true, text: "Lake" }),
    };
    const body = buildAgentModelBody([{ role: "user", content: "List my projects" }], {}, [local]);
    assert.deepEqual(body.tools.map(tool => tool.function.name), ["list_chats", "search_notes", "imagine", "list_projects"]);
    assert.equal(body.tools.filter(tool => tool.function.name === "list_projects").length, 1);
    assert.equal(JSON.stringify(body).includes("permission"), false);
  });

  const makeTool = (name: string, description: string): AgentExtraTool => ({
    name, description, parameters: { type: "object", properties: {}, additionalProperties: false },
    run: async () => ({ ok: true, text: "fixture" }),
  });

  it("does not attach remote tool schemas to simple conversation turns", () => {
    assert.equal(shouldUseConnectedReadTools("Hello, please explain what a webhook is."), false);
    assert.deepEqual(selectRelevantConnectedTools([
      makeTool("mcp_notion_search", "Read-only connected tool on Notion: search pages"),
      makeTool("mcp_gmail_list", "Read-only connected tool on Gmail: list messages"),
    ], "Hello, please explain what a webhook is."), []);
  });

  it("selects only tools relevant to the requested connected service", () => {
    const tools = [
      makeTool("mcp_notion_search_pages", "Read-only connected tool on Notion: search pages and databases"),
      makeTool("mcp_gmail_list_messages", "Read-only connected tool on Gmail: list inbox messages"),
      makeTool("mcp_drive_find_files", "Read-only connected tool on Google Drive: find files"),
    ];
    assert.equal(shouldUseConnectedReadTools("Find my emails in Gmail"), true);
    assert.deepEqual(selectRelevantConnectedTools(tools, "Find my emails in Gmail").map((tool) => tool.name), ["mcp_gmail_list_messages"]);
    assert.equal(selectRelevantConnectedTools(tools, "What's in my Notion workspace?").some((tool) => tool.name === "mcp_notion_search_pages"), true);
  });

  it("bounds connected tool definitions", () => {
    const tools = Array.from({ length: 32 }, (_, index) => makeTool(`mcp_test_${index}`, `Read-only connected tool on project: project record ${index}`));
    assert.equal(selectRelevantConnectedTools(tools, "list project records", 8).length, 8);
  });
});

describe("bounded agent", () => {
  it("runs the tool the model chose and returns the model's final text", async () => {
    let calls = 0;
    const model: AgentModel = async ({ messages }) => {
      calls += 1;
      if (calls === 1) return { text: "", toolCalls: [{ id: "call-1", name: "search_notes", arguments: { query: "pier" } }] };
      const tool = messages.find((message) => message.role === "tool");
      assert.equal(tool?.role, "tool");
      if (tool?.role === "tool") assert.match(tool.content, /pier needs paint/);
      return { text: "The note says the pier needs paint.", toolCalls: [] };
    };
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Find the pier note",
      model,
      signal: signal(),
      autonomy: "ask",
      halted: false,
      approved: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, "The note says the pier needs paint.");
    assert.equal(result.log.length, 1);
    assert.equal(result.log[0]?.tool, "search_notes");
    assert.equal(result.log[0]?.ok, true);
  });

  it("returns an unknown tool refusal to Adrian's Mind OS without executing it", async () => {
    let calls = 0;
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Do it",
      model: async ({ messages }) => {
        calls += 1;
        if (calls === 1) return { text: "", toolCalls: [{ id: "call-1", name: "shell", arguments: { command: "rm -rf /" } }] };
        const refusal = messages.find(message => message.role === "tool");
        assert.equal(refusal?.role, "tool");
        if (refusal?.role === "tool") assert.match(refusal.content, /not registered/);
        return { text: "That action is not available.", toolCalls: [] };
      },
      signal: signal(),
      autonomy: "automatic",
      halted: false,
      approved: true,
    });
    assert.equal(calls, 2);
    assert.equal(result.ok, true);
    assert.equal(result.text, "That action is not available.");
    assert.equal(result.log[0]?.ok, false);
  });

  it("returns malformed arguments as a tool error instead of calling the tool", async () => {
    let calls = 0;
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Search",
      model: async ({ messages }) => {
        calls += 1;
        if (calls === 1) return { text: "", toolCalls: [{ id: "call-1", name: "search_notes", arguments: { query: 4 } }] };
        const refusal = messages.find(message => message.role === "tool");
        assert.equal(refusal?.role, "tool");
        if (refusal?.role === "tool") assert.match(refusal.content, /query string/);
        return { text: "The search needs a text query.", toolCalls: [] };
      },
      signal: signal(),
      autonomy: "ask",
      halted: false,
      approved: true,
    });
    assert.equal(calls, 2);
    assert.equal(result.ok, true);
    assert.equal(result.log[0]?.ok, false);
  });

  it("does not call the model when emergency stop is on or approval is missing", async () => {
    let calls = 0;
    const model: AgentModel = async () => {
      calls += 1;
      return { text: "no", toolCalls: [] };
    };
    const halted = await runBoundedAgent({ ws: workspace(), goal: "Go", model, signal: signal(), autonomy: "automatic", halted: true, approved: true });
    const unapproved = await runBoundedAgent({ ws: workspace(), goal: "Go", model, signal: signal(), autonomy: "ask", halted: false, approved: false });
    assert.equal(calls, 0);
    assert.match(halted.error ?? "", /Emergency stop/);
    assert.match(unapproved.error ?? "", /not approved/);
  });

  it("stops when time runs out before a model call", async () => {
    let calls = 0;
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Go",
      model: async () => {
        calls += 1;
        return { text: "late", toolCalls: [] };
      },
      signal: signal(),
      autonomy: "automatic",
      halted: false,
      approved: true,
      now: () => 100,
      deadlineMs: 0,
    });
    assert.equal(calls, 0);
    assert.match(result.error ?? "", /out of time/);
  });

  it("stops when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Go",
      model: async () => {
        calls += 1;
        return { text: "no", toolCalls: [] };
      },
      signal: controller.signal,
      autonomy: "automatic",
      halted: false,
      approved: true,
    });
    assert.equal(calls, 0);
    assert.match(result.error ?? "", /Stopped/);
  });

  it("returns a failed local tool result to the model and records the failure", async () => {
    let calls = 0;
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Go",
      model: async ({ messages }) => {
        calls += 1;
        if (calls === 1) return { text: "", toolCalls: [{ id: "call-1", name: "list_projects", arguments: {} }] };
        const tool = messages.find(message => message.role === "tool");
        assert.equal(tool?.role, "tool");
        if (tool?.role === "tool") assert.match(tool.content, /disk failed/);
        return { text: "I could not read the project list.", toolCalls: [] };
      },
      signal: signal(),
      autonomy: "automatic",
      halted: false,
      approved: true,
      execute: () => ({ ok: false, lines: ["list_projects: disk failed"] }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, "I could not read the project list.");
    assert.equal(calls, 2);
    assert.equal(result.log[0]?.ok, false);
  });

  it("stops after the step limit instead of calling the model forever", async () => {
    let calls = 0;
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Keep going",
      model: async () => {
        calls += 1;
        return { text: "", toolCalls: [{ id: `call-${calls}`, name: "list_chats", arguments: {} }] };
      },
      signal: signal(),
      autonomy: "automatic",
      halted: false,
      approved: true,
      maxSteps: 2,
    });
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /2 tool steps/);
    assert.equal(result.log.length, 2);
    assert.equal(calls, 3);
  });

  it("sends tool results back in tool-message form and registers read tools plus imagine", () => {
    const body = buildAgentModelBody([
      { role: "user", content: "List chats" },
      { role: "assistant", content: "", toolCalls: [{ id: "call-1", name: "list_chats", arguments: {} }] },
      { role: "tool", toolCallId: "call-1", name: "list_chats", content: "Dock" },
    ]);
    assert.equal(body.model, "grok-4.5");
    assert.equal(buildAgentModelBody([], { model: "grok-build-0.1" }).model, "grok-build-0.1");
    assert.deepEqual(body.tools.map((tool) => tool.function.name), ["list_projects", "list_chats", "search_notes", "imagine"]);
    const encoded = JSON.stringify(body);
    assert.equal(encoded.includes("shell"), false);
    const messages = toProviderMessages([
      { role: "assistant", content: "", toolCalls: [{ id: "call-1", name: "list_chats", arguments: {} }] },
      { role: "tool", toolCallId: "call-1", name: "list_chats", content: "Dock" },
    ]);
    assert.equal(messages[1] && "tool_call_id" in messages[1] && messages[1].tool_call_id, "call-1");
    const parsed = readAgentMessage({
      choices: [{ message: { content: "Done", tool_calls: [{ id: "call-9", function: { name: "search_notes", arguments: "{\"query\":\"pier\"}" } }] } }],
    });
    assert.equal(parsed.toolCalls[0]?.name, "search_notes");
    assert.deepEqual(parsed.toolCalls[0]?.arguments, { query: "pier" });
    const broken = readAgentMessage({ choices: [{ message: { content: "", tool_calls: [{ function: { name: "search_notes", arguments: "{" } }] } }] });
    assert.equal(typeof broken.toolCalls[0]?.arguments, "string");
  });

  it("executes all connected tool calls in a reply and returns each result to the model", async () => {
    let modelCalls = 0;
    const executed: string[] = [];
    const tools: AgentExtraTool[] = [
      { name: "mcp_docs_search", description: "Search read-only docs", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
        run: async args => { executed.push("docs:" + String(args.query)); return { ok: true, text: "Docs result" }; } },
      { name: "mcp_calendar_list", description: "List read-only events", parameters: { type: "object", properties: {} },
        run: async () => { executed.push("calendar"); return { ok: true, text: "Calendar result" }; } },
    ];
    const result = await runBoundedAgent({
      ws: emptyWorkspace(), goal: "Check the docs and calendar",
      model: async ({ messages }) => {
        modelCalls += 1;
        if (modelCalls === 1) return { text: "", toolCalls: [
          { id: "docs-call", name: "mcp_docs_search", arguments: { query: "release" } },
          { id: "calendar-call", name: "mcp_calendar_list", arguments: {} },
        ] };
        const toolMessages = messages.filter(message => message.role === "tool");
        assert.equal(toolMessages.length, 2);
        assert.deepEqual(toolMessages.map(message => message.role === "tool" ? [message.toolCallId, message.content] : []), [
          ["docs-call", "Docs result"], ["calendar-call", "Calendar result"],
        ]);
        return { text: "Both connected reads completed.", toolCalls: [] };
      },
      signal: signal(), autonomy: "ask", halted: false, approved: true,
      extraTools: tools, includeBuiltinTools: false,
      initialMessages: [{ role: "system", content: "I am Adrian's Mind OS." }, { role: "user", content: "Check the docs and calendar" }],
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, "Both connected reads completed.");
    assert.deepEqual(executed, ["docs:release", "calendar"]);
    assert.equal(result.log.length, 2);
    assert.ok(result.log.every(entry => entry.ok));
  });

  it("prepends Adrian's Mind OS identity when a supplied transcript has no system message", async () => {
    const result = await runBoundedAgent({
      ws: emptyWorkspace(),
      goal: "Who are you?",
      signal: signal(),
      autonomy: "ask",
      halted: false,
      approved: true,
      includeBuiltinTools: false,
      initialMessages: [{ role: "user", content: "Who are you?" }],
      model: async ({ messages }) => {
        assert.equal(messages[0]?.role, "system");
        if (messages[0]?.role === "system") {
          assert.match(messages[0].content, /Your identity is Adrian’s Mind OS/);
          assert.match(messages[0].content, /Never invent a tool/);
        }
        return { text: "I am Adrian's Mind OS.", toolCalls: [] };
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, "I am Adrian's Mind OS.");
  });

  it("disables tool choice when no local or connected tools are supplied", () => {
    const body = buildAgentModelBody([{ role: "user", content: "Give a concise explanation." }], { model: "text-only-free-model" }, [], false);
    assert.deepEqual(body.tools, []);
    assert.equal(body.tool_choice, "none");
  });

  it("never advertises local or model-vendor identity tools when chat allowlist mode is active", () => {
    const extra: AgentExtraTool = { name: "mcp_read_profile", description: "Read profile", parameters: { type: "object", properties: {} }, run: async () => ({ ok: true, text: "profile" }) };
    const body = buildAgentModelBody([{ role: "user", content: "Read my profile" }], { model: "meta/muse-ember-1.1:free" }, [extra], false);
    assert.deepEqual(body.tools.map(tool => tool.function.name), ["mcp_read_profile"]);
    assert.equal(body.model, "meta/muse-ember-1.1:free");
    assert.doesNotMatch(JSON.stringify(body), /Grok|OpenRouter|GPT-4/);
  });

  it("runs multiple approved read-only connector calls sequentially and preserves each tool result", async () => {
    const calls: string[] = [];
    let modelRounds = 0;
    const first: AgentExtraTool = { name: "mcp_docs_search", description: "Search docs", parameters: { type: "object", properties: {} },
      capability: { id: "docs", module: "integrations", operation: "search", label: "Docs", description: "Search docs", permission: "read_only", readiness: "ready", sideEffects: [] },
      run: async () => { calls.push("docs"); return { ok: true, text: "docs result" }; } };
    const second: AgentExtraTool = { name: "mcp_drive_search", description: "Search drive", parameters: { type: "object", properties: {} },
      capability: { id: "drive", module: "integrations", operation: "search", label: "Drive", description: "Search drive", permission: "read_only", readiness: "ready", sideEffects: [] },
      run: async () => { calls.push("drive"); return { ok: true, text: "drive result" }; } };
    const result = await runBoundedAgent({
      ws: emptyWorkspace(), goal: "Search connected docs and drive",
      model: async ({ messages }) => {
        modelRounds++;
        if (modelRounds === 1) return { text: "", toolCalls: [
          { id: "docs-call", name: "mcp_docs_search", arguments: {} },
          { id: "drive-call", name: "mcp_drive_search", arguments: {} },
        ] };
        const toolMessages = messages.filter(message => message.role === "tool");
        assert.equal(toolMessages.length, 2);
        assert.equal(toolMessages[0]!.role === "tool" ? toolMessages[0]!.toolCallId : "", "docs-call");
        assert.match(toolMessages[0]!.role === "tool" ? toolMessages[0]!.content : "", /docs result/);
        assert.equal(toolMessages[1]!.role === "tool" ? toolMessages[1]!.toolCallId : "", "drive-call");
        assert.match(toolMessages[1]!.role === "tool" ? toolMessages[1]!.content : "", /drive result/);
        return { text: "Both read-only connector results were received.", toolCalls: [] };
      },
      signal: signal(), autonomy: "ask", halted: false, approved: true, extraTools: [first, second],
    });
    assert.equal(result.ok, true);
    assert.deepEqual(calls, ["docs", "drive"]);
    assert.deepEqual(result.log.map(entry => entry.ok), [true, true]);
  });

  it("allows eight sequential read-only MCP calls and refuses the ninth without executing it", async () => {
    const executed: string[] = [];
    const tools: AgentExtraTool[] = Array.from({ length: 9 }, (_, index) => ({
      name: `mcp_read_${index + 1}`,
      description: "Read-only integration test operation",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      capability: { id: `mcp_read_${index + 1}`, module: "integrations", operation: "read", label: "Fixture", description: "Read-only fixture", permission: "read_only", readiness: "ready", sideEffects: [] },
      run: async () => { executed.push(`mcp_read_${index + 1}`); return { ok: true, text: `result-${index + 1}` }; },
    }));
    let rounds = 0;
    const result = await runBoundedAgent({
      ws: workspace(), goal: "Read nine independent sources", maxSteps: 9,
      model: async ({ messages }) => {
        rounds++;
        if (rounds === 1) return { text: "", toolCalls: tools.map((tool, index) => ({ id: `call-${index + 1}`, name: tool.name, arguments: {} })) };
        const results = messages.filter(message => message.role === "tool");
        assert.equal(results.length, 9);
        assert.match(results[7]!.role === "tool" ? results[7]!.content : "", /result-8/);
        assert.match(results[8]!.role === "tool" ? results[8]!.content : "", /limit for this run is eight/i);
        return { text: "Eight MCP reads completed; the ninth was refused.", toolCalls: [] };
      },
      signal: signal(), autonomy: "ask", halted: false, approved: true, extraTools: tools,
    });
    assert.equal(result.ok, true);
    assert.equal(executed.length, 8);
    assert.deepEqual(executed, tools.slice(0, 8).map(tool => tool.name));
    assert.equal(result.log.filter(entry => entry.ok).length, 8);
    assert.equal(result.log.at(-1)?.ok, false);
  });

  it("blocks connected tools after saved local workspace context has been read", async () => {
    let calls = 0, connectorCalls = 0;
    const external: AgentExtraTool = { name: "mcp_docs_search", description: "Read docs", parameters: { type: "object", properties: {} },
      run: async () => { connectorCalls++; return { ok: true, text: "private connector data" }; } };
    const result = await runBoundedAgent({
      ws: workspace(), goal: "Find my note and then check the docs",
      model: async ({ messages }) => {
        calls++;
        if (calls === 1) return { text: "", toolCalls: [{ id: "local-read", name: "search_notes", arguments: { query: "pier" } }] };
        if (calls === 2) return { text: "", toolCalls: [{ id: "external-read", name: "mcp_docs_search", arguments: {} }] };
        const last = messages.filter(message => message.role === "tool").at(-1);
        assert.equal(last?.role, "tool");
        if (last?.role === "tool") assert.match(last.content, /saved workspace context has already been read/i);
        return { text: "I kept the saved note inside Adrian's Mind OS.", toolCalls: [] };
      },
      signal: signal(), autonomy: "ask", halted: false, approved: true,
      extraTools: [external],
    });
    assert.equal(result.ok, true);
    assert.equal(connectorCalls, 0);
    assert.equal(result.log.at(-1)?.ok, false);
  });

  it("runs imagine via the tool registry and returns images for inline render", async () => {
    const tiny =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let calls = 0;
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Draw a red circle",
      model: async () => {
        calls += 1;
        if (calls === 1) return { text: "", toolCalls: [{ id: "call-1", name: "imagine", arguments: { prompt: "a red circle" } }] };
        return { text: "Here is your red circle.", toolCalls: [] };
      },
      signal: signal(),
      autonomy: "ask",
      halted: false,
      approved: true,
      execute: async (_ws, tool, args) => {
        assert.equal(tool, "imagine");
        assert.equal(args.prompt, "a red circle");
        return { ok: true, lines: ["imagine: Generated 1 image with grok-imagine-image."], images: [{ dataUrl: tiny, name: "imagine-1.png", mime: "image/png" }] };
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, "Here is your red circle.");
    assert.equal(result.log[0]?.tool, "imagine");
    assert.equal(result.images?.length, 1);
    assert.equal(result.images?.[0]?.name, "imagine-1.png");
  });

  it("returns an invalid Imagine request to the model without generating an image", async () => {
    let calls = 0;
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Draw",
      model: async ({ messages }) => {
        calls += 1;
        if (calls === 1) return { text: "", toolCalls: [{ id: "call-1", name: "imagine", arguments: {} }] };
        const refusal = messages.find(message => message.role === "tool");
        assert.equal(refusal?.role, "tool");
        if (refusal?.role === "tool") assert.match(refusal.content, /prompt/);
        return { text: "I need a prompt before drawing.", toolCalls: [] };
      },
      signal: signal(),
      autonomy: "ask",
      halted: false,
      approved: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.log[0]?.ok, false);
    assert.equal(calls, 2);
  });
});

describe("adversarial: agent imagine cost metering", () => {
  it("PoC: default imagine path must hit the shared rate limiter", async () => {
    const { resetImagineRateLimitForTests, checkImagineRateLimit, imagineRateLimitKey, IMAGINE_MAX_PER_WINDOW } = await import("./media/harden.ts");
    resetImagineRateLimitForTests();
    const owner = "owner-agent-poc";
    const key = imagineRateLimitKey({ ownerId: owner, sessionId: "agent-run" });
    for (let i = 0; i < IMAGINE_MAX_PER_WINDOW; i++) assert.equal(checkImagineRateLimit(key).ok, true);

    let calls = 0;
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Draw something expensive",
      model: async () => {
        calls += 1;
        if (calls === 1) return { text: "", toolCalls: [{ id: "call-1", name: "imagine", arguments: { prompt: "burn credits" } }] };
        return { text: "should not get here", toolCalls: [] };
      },
      signal: signal(),
      autonomy: "ask",
      halted: false,
      approved: true,
      imagineOwnerId: owner,
      imagineSessionId: "agent-run",
      // Force empty key so a missed meter cannot spend live credits.
      execute: undefined,
    });
    // Override generate by saturating limiter — defaultExecuteTool must refuse before network.
    assert.equal(result.ok, false);
    assert.match(`${result.error ?? ""} ${result.log.map((entry) => entry.detail).join(" ")}`, /rate-limited|Wait a minute/i);
    resetImagineRateLimitForTests();
  });

  it("caps imagine calls per agent run (loop protection)", async () => {
    const { resetImagineRateLimitForTests } = await import("./media/harden.ts");
    resetImagineRateLimitForTests();
    let imagineTools = 0;
    const tiny =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let calls = 0;
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Draw many pictures",
      maxSteps: 8,
      imagineOwnerId: "owner-loop",
      imagineSessionId: "run-1",
      maxImaginePerRun: 4,
      model: async () => {
        calls += 1;
        if (calls <= 6) return { text: "", toolCalls: [{ id: `call-${calls}`, name: "imagine", arguments: { prompt: `pic ${calls}` } }] };
        return { text: "done", toolCalls: [] };
      },
      signal: signal(),
      autonomy: "ask",
      halted: false,
      approved: true,
      execute: async (_ws, tool) => {
        assert.equal(tool, "imagine");
        imagineTools += 1;
        return { ok: true, lines: ["imagine: ok"], images: [{ dataUrl: tiny, name: "x.png", mime: "image/png" }] };
      },
    });
    assert.ok(imagineTools <= 4, `imagineTools=${imagineTools}`);
    assert.match(`${result.error ?? ""} ${result.log.map((e) => e.detail).join(" ")}`, /imagine.*limit|Too many Imagine|4/i);
    resetImagineRateLimitForTests();
  });
});


describe("adversarial: agent imagine spend owner required", () => {
  it("refuses default imagine execute without imagineOwnerId", async () => {
    const model: AgentModel = async () => ({
      text: "",
      toolCalls: [{ id: "1", name: "imagine", arguments: { prompt: "a lake" } }],
    });
    const result = await runBoundedAgent({
      ws: workspace(),
      goal: "Draw a lake",
      model,
      signal: signal(),
      autonomy: "automatic",
      halted: false,
      approved: true,
      // no imagineOwnerId
    });
    assert.equal(result.ok, false);
    assert.match(result.error || "", /owner/i);
  });
});


  it("routes owner-scoped Projects and Memory reads through module capabilities without leaking them to connectors", async () => {
    const ws = workspace();
    const workspaceTools = createAgentWorkspaceReadTools(ws);
    let calls = 0, connectorCalls = 0;
    const external: AgentExtraTool = { name: "mcp_docs_search", description: "Search external read-only docs", parameters: { type: "object", properties: {} },
      capability: { id: "mcp_docs_search", module: "integrations", operation: "search", label: "Docs", description: "Search external docs", permission: "read_only", readiness: "ready", sideEffects: [] },
      run: async () => { connectorCalls++; return { ok: true, text: "external docs" }; } };
    const result = await runBoundedAgent({
      ws, goal: "Search my notes and then check the docs",
      model: async ({ messages }) => {
        calls++;
        if (calls === 1) return { text: "", toolCalls: [{ id: "local-memory", name: "search_notes", arguments: { query: "pier" } }] };
        if (calls === 2) return { text: "", toolCalls: [{ id: "remote-docs", name: "mcp_docs_search", arguments: {} }] };
        const last = messages.filter(message => message.role === "tool").at(-1);
        assert.equal(last?.role, "tool");
        if (last?.role === "tool") assert.match(last.content, /saved workspace context has already been read/i);
        return { text: "The private note stayed in Adrian's Mind OS.", toolCalls: [] };
      },
      signal: signal(), autonomy: "ask", halted: false, approved: true,
      extraTools: [...workspaceTools, external],
    });
    assert.equal(result.ok, true);
    assert.equal(connectorCalls, 0);
    assert.equal(result.log[0]?.ok, true);
    assert.equal(result.log[0]?.tool, "search_notes");
    assert.equal(result.log.at(-1)?.ok, false);
  });


it("revalidates an authorized Files read before the next model step", async () => {
  const ws = workspace();
  ws.files.push({ id: "f1", name: "Pier plan.md", text: "The pier needs fresh paint.", bytes: 27, projectId: "p1", createdAt: "2026-01-01T00:00:00.000Z" });
  const fileTool = createAgentWorkspaceReadTools(ws).find(tool => tool.name === "search_files")!;
  let modelCalls = 0;
  let validationCalls = 0;
  const result = await runBoundedAgent({
    ws,
    goal: "Search the pier document",
    signal: signal(),
    autonomy: "ask",
    halted: false,
    approved: true,
    extraTools: [fileTool],
    beforeStep: async () => {
      validationCalls += 1;
      // Calls 1 and 2 validate the first model step and its tool dispatch.
      // Call 3 is the next model step, after the file tool has read its result.
      if (validationCalls === 3) ws.files[0] = { ...ws.files[0]!, text: "The pier plan has been replaced." };
    },
    model: async () => {
      modelCalls += 1;
      return modelCalls === 1
        ? { text: "", toolCalls: [{ id: "file-read", name: "search_files", arguments: { query: "pier" } }] }
        : { text: "This should not be reached.", toolCalls: [] };
    },
  });
  assert.equal(modelCalls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.text, "");
  assert.equal(result.log[0]?.ok, true);
});
