import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createAgentReadOnlyTools,
  createAgentWorkspaceReadTools,
  selectRelevantConnectedTools,
} from "./agent-connected-tools.server.ts";
import { emptyWorkspace } from "./workspace.ts";
import {
  callCustomConnection,
  type ConnectionDb,
  type PublicConnection,
} from "./custom-connection.ts";

function connection(overrides: Partial<PublicConnection> = {}): PublicConnection {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    label: "Gmail read connector",
    kind: "mcp",
    host: "mcp.example.test",
    method: "MCP",
    auth: "bearer",
    hasToken: true,
    enabled: true,
    state: "ready",
    revision: "connection-r1",
    operations: [{
      name: "list_messages",
      description: "List inbox messages",
      compatible: true,
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      annotations: { readOnlyHint: true },
      revision: "operation-r1",
    }],
    error: "",
    ...overrides,
  };
}

const db = {} as ConnectionDb;
const signal = () => new AbortController().signal;

describe("registered connected read capabilities", () => {
  it("registers an owner-scoped read tool with revision and permission metadata", async () => {
    const saved = connection();
    const calls: Parameters<typeof callCustomConnection>[0][] = [];
    const call: typeof callCustomConnection = async input => {
      calls.push(input);
      return {
        ok: true, status: "ok", text: "Two unread emails.", connection: saved,
        transport: null, rpc: null,
      };
    };
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async (_db, owner) => {
        assert.equal(owner, "owner-a");
        return [saved];
      },
      call,
      isHalted: async owner => { assert.equal(owner, "owner-a"); return false; },
    });
    assert.equal(tools.length, 1);
    const tool = tools[0]!;
    assert.equal(tool.name, "mcp_cf4c4732_list_messages");
    assert.equal(tool.capability?.module, "integrations");
    assert.equal(tool.capability?.permission, "read_only");
    assert.equal(tool.capability?.readiness, "ready");
    assert.deepEqual(tool.capability?.sideEffects, []);
    assert.equal(tool.capability?.connectionRevision, "connection-r1");
    assert.equal(tool.capability?.operationRevision, "operation-r1");

    const result = await tool.run({ query: "unread" }, signal());
    assert.deepEqual(result, { ok: true, text: "Two unread emails." });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.userId, "owner-a");
    assert.equal(calls[0]?.confirmed, true);
    assert.equal(calls[0]?.expectedRevision, "connection-r1");
    assert.equal(calls[0]?.reviewedRevision, "operation-r1");
    assert.equal(calls[0]?.args?.query, "unread");
  });

  it("registers a compatible HTTP GET operation as read-only", async () => {
    const get = connection({
      id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      kind: "http",
      method: "GET",
      operations: [{
        name: "search_messages",
        description: "Search inbox messages",
        compatible: true,
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        },
        revision: "http-operation-r1",
      }],
    });
    let called = false;
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => [get],
      call: async input => {
        called = true;
        assert.equal(input.operation, "search_messages");
        assert.equal(input.expectedRevision, "connection-r1");
        assert.equal(input.reviewedRevision, "http-operation-r1");
        return {
          ok: true, status: "ok", text: "One result.", connection: get,
          transport: null, rpc: null,
        };
      },
      isHalted: async () => false,
    });
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.capability?.permission, "read_only");
    assert.deepEqual(await tools[0]!.run({ query: "adrian" }, signal()), { ok: true, text: "One result." });
    assert.equal(called, true);
  });

  it("does not register unclassified MCP writes or HTTP POST operations", async () => {
    const unclassified = connection({ operations: [{ ...connection().operations[0]!, annotations: {} }] });
    const post = connection({ id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", kind: "http", method: "POST" });
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => [unclassified, post],
      call: async () => { throw new Error("No write capability may be called."); },
      isHalted: async () => false,
    });
    assert.deepEqual(tools, []);
  });

  it("does not advertise a stale ready state when the bearer credential is missing", async () => {
    const missingCredential = connection({ hasToken: false });
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => [missingCredential],
      call: async () => { throw new Error("A missing credential must never be dispatched."); },
      isHalted: async () => false,
    });
    assert.deepEqual(tools, []);
  });


  it("refuses dispatch when the operation definition changes after registration", async () => {
    const saved = connection();
    let listings = 0;
    let calls = 0;
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async (_db, owner) => {
        assert.equal(owner, "owner-a");
        listings++;
        return [listings === 1 ? saved : connection({
          operations: saved.operations.map(operation => ({ ...operation, revision: "operation-revoked" })),
        })];
      },
      call: async () => {
        calls++;
        throw new Error("A changed operation must never dispatch.");
      },
      isHalted: async () => false,
    });
    const result = await tools[0]!.run({ query: "unread" }, signal());
    assert.equal(listings, 2);
    assert.equal(calls, 0);
    assert.equal(result.ok, false);
    assert.match(result.text, /permission changed/);
  });

  it("refuses dispatch when an operation loses its explicit read-only annotation", async () => {
    const saved = connection();
    let listings = 0;
    let calls = 0;
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => [++listings === 1 ? saved : connection({
        operations: saved.operations.map(operation => ({ ...operation, annotations: { readOnlyHint: false } })),
      })],
      call: async () => {
        calls++;
        throw new Error("A reclassified operation must never dispatch.");
      },
      isHalted: async () => false,
    });
    const result = await tools[0]!.run({ query: "unread" }, signal());
    assert.equal(listings, 2);
    assert.equal(calls, 0);
    assert.equal(result.ok, false);
    assert.match(result.text, /permission changed/);
  });

  it("refuses dispatch after a connection is disabled, becomes unready, or loses its bearer credential", async () => {
    const saved = connection();
    const revoked = [
      connection({ enabled: false }),
      connection({ state: "failed" }),
      connection({ hasToken: false }),
    ];
    for (const current of revoked) {
      let listings = 0;
      let calls = 0;
      const tools = await createAgentReadOnlyTools("owner-a", db, {
        list: async (_db, owner) => {
          assert.equal(owner, "owner-a");
          return [++listings === 1 ? saved : current];
        },
        call: async () => {
          calls++;
          throw new Error("A revoked connection must never dispatch.");
        },
        isHalted: async () => false,
      });
      const result = await tools[0]!.run({ query: "unread" }, signal());
      assert.equal(listings, 2);
      assert.equal(calls, 0);
      assert.equal(result.ok, false);
      assert.match(result.text, /permission changed/);
    }
  });

  it("stops an already-aborted request before re-reading or dispatching a connected tool", async () => {
    const saved = connection();
    let listings = 0;
    let calls = 0;
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => {
        listings++;
        return [saved];
      },
      call: async () => {
        calls++;
        throw new Error("An aborted request must never dispatch.");
      },
      isHalted: async () => false,
    });
    const controller = new AbortController();
    controller.abort();
    const result = await tools[0]!.run({ query: "unread" }, controller.signal);
    assert.equal(listings, 1);
    assert.equal(calls, 0);
    assert.equal(result.ok, false);
    assert.match(result.text, /stopped before the connected tool ran/);
  });

  it("stops if cancellation arrives while the fresh permission read is in flight", async () => {
    const saved = connection();
    let listings = 0;
    let calls = 0;
    let releaseRefresh!: () => void;
    let markRefreshStarted!: () => void;
    const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
    const refreshStarted = new Promise<void>((resolve) => { markRefreshStarted = resolve; });
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async (_db, owner) => {
        assert.equal(owner, "owner-a");
        listings++;
        if (listings === 2) {
          markRefreshStarted();
          await refreshGate;
        }
        return [saved];
      },
      call: async () => {
        calls++;
        throw new Error("A cancelled refresh must never dispatch.");
      },
      isHalted: async () => false,
    });
    const controller = new AbortController();
    const running = tools[0]!.run({ query: "unread" }, controller.signal);
    await refreshStarted;
    controller.abort();
    releaseRefresh();
    const result = await running;
    assert.equal(listings, 2);
    assert.equal(calls, 0);
    assert.equal(result.ok, false);
    assert.match(result.text, /stopped before the connected tool ran/);
  });

  it("rechecks the saved connection and operation revision immediately before calling", async () => {
    const saved = connection();
    let listings = 0, calls = 0;
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => {
        listings++;
        return [listings === 1 ? saved : connection({ revision: "connection-r2" })];
      },
      call: async () => {
        calls++;
        throw new Error("A stale capability must not dispatch.");
      },
      isHalted: async () => false,
    });
    const result = await tools[0]!.run({ query: "unread" }, signal());
    assert.equal(listings, 2);
    assert.equal(calls, 0);
    assert.equal(result.ok, false);
    assert.match(result.text, /permission changed/);
  });
});


  it("discovers a new Hyperbrowser connection before registering automatic read tools", async () => {
    const unchecked = connection({
      id: "oauth-hyperbrowser-grant-123",
      label: "Hyperbrowser",
      auth: "bearer",
      hasToken: true,
      state: "unchecked",
      operations: [],
    });
    const ready = connection({
      ...unchecked,
      state: "ready",
      operations: [{
        name: "search_web", description: "Search the web", compatible: true,
        inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
        revision: "hb-search-r1",
      }],
    });
    let discovered = false;
    const refresh = async (_db: ConnectionDb | null, owner: string, id: string) => {
      assert.equal(owner, "owner-a");
      assert.equal(id, unchecked.id);
      discovered = true;
      return ready;
    };
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => [discovered ? ready : unchecked],
      refresh,
      call: async () => ({
        ok: true, status: "ok", text: "Fresh Hyperbrowser search result.",
        connection: ready, transport: null, rpc: null,
      }),
      isHalted: async () => false,
    });
    assert.equal(discovered, true);
    assert.deepEqual(tools.map(tool => tool.capability?.operation), ["search_web"]);
    assert.deepEqual(await tools[0]!.run({ query: "official documentation" }, signal()), {
      ok: true, text: "Fresh Hyperbrowser search result.",
    });
  });

  it("always gives first-use Hyperbrowser discovery an emergency-stop guard", async () => {
    const unchecked = connection({
      id: "oauth-hyperbrowser-grant-456",
      label: "Hyperbrowser",
      state: "unchecked",
      operations: [],
    });
    const ready = connection({
      ...unchecked,
      state: "ready",
      operations: [{
        name: "search_web", description: "Search the web", compatible: true,
        inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
        revision: "hb-search-r2",
      }],
    });
    let receivedGuard: unknown;
    let discovered = false;
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => [discovered ? ready : unchecked],
      refresh: async (_db, _owner, _id, options) => {
        receivedGuard = options?.isHalted;
        discovered = true;
        return ready;
      },
      isHalted: async () => false,
      call: async () => ({ ok: true, status: "ok", text: "ok", connection: ready, transport: null, rpc: null }),
    });
    assert.equal(typeof receivedGuard, "function");
    assert.deepEqual(tools.map(tool => tool.capability?.operation), ["search_web"]);
  });

  it("cancels first-use Hyperbrowser discovery when the agent request is aborted", async () => {
    const unchecked = connection({
      id: "oauth-hyperbrowser-grant-cancel",
      label: "Hyperbrowser",
      state: "unchecked",
      operations: [],
    });
    const controller = new AbortController();
    let refreshCalls = 0;
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => [unchecked],
      refresh: async (_db, _owner, _id, options) => {
        refreshCalls++;
        assert.equal(options?.signal, controller.signal);
        controller.abort();
        return unchecked;
      },
      isHalted: async () => false,
      signal: controller.signal,
    });
    assert.equal(refreshCalls, 1);
    assert.deepEqual(tools, []);
  });

  it("does not discover pending Hyperbrowser tools when the emergency stop is on", async () => {
    const unchecked = connection({
      id: "oauth-hyperbrowser-grant-789",
      label: "Hyperbrowser",
      state: "unchecked",
      operations: [],
    });
    let refreshCalls = 0;
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => [unchecked],
      refresh: async () => {
        refreshCalls++;
        return unchecked;
      },
      isHalted: async () => true,
    });
    assert.equal(refreshCalls, 0);
    assert.deepEqual(tools, []);
  });

  it("exposes only Hyperbrowser read tools to automatic agents and refuses browser tasks", async () => {
    const saved = connection({
      id: "oauth-hyperbrowser-grant-123",
      label: "Hyperbrowser",
      auth: "bearer",
      hasToken: true,
      operations: [
        {
          name: "search_web", description: "Search the web", compatible: true,
          inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
          revision: "hb-search-r1",
        },
        {
          name: "web_fetch", description: "Fetch a public page", compatible: true,
          inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
          revision: "hb-fetch-r1",
        },
        {
          name: "run_browser_task", description: "Run multi-step browser automation", compatible: true,
          inputSchema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
          revision: "hb-task-r1",
        },
      ],
    });
    const called: string[] = [];
    const call: typeof callCustomConnection = async input => {
      called.push(input.operation);
      return { ok: true, status: "ok", text: "Read-only result.", connection: saved, transport: null, rpc: null };
    };
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => [saved],
      call,
      isHalted: async () => false,
    });
    assert.deepEqual(tools.map(tool => tool.capability?.operation), ["search_web", "web_fetch"]);
    assert.equal(tools.some(tool => tool.name.includes("run_browser_task")), false);
    const result = await tools[0]!.run({ query: "public APIs" }, signal());
    assert.deepEqual(result, { ok: true, text: "Read-only result." });
    assert.deepEqual(called, ["search_web"]);
  });

  it("dispatches Hyperbrowser crawl with bounded page and depth defaults", async () => {
    const saved = connection({
      id: "oauth-hyperbrowser-grant-123",
      label: "Hyperbrowser",
      auth: "bearer",
      hasToken: true,
      operations: [{
        name: "crawl_website", description: "Crawl a public website", compatible: true,
        inputSchema: {
          type: "object",
          properties: {
            url: { type: "string" },
            maxPages: { type: "integer" },
            maxDepth: { type: "integer" },
          },
          required: ["url"],
        },
        revision: "hb-crawl-r1",
      }],
    });
    const dispatched: Record<string, unknown>[] = [];
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => [saved],
      call: async input => {
        dispatched.push(input.args ?? {});
        return { ok: true, status: "ok", text: "Bounded crawl completed.", connection: saved, transport: null, rpc: null };
      },
      isHalted: async () => false,
    });
    assert.deepEqual(await tools[0]!.run({ url: "https://example.com" }, signal()), {
      ok: true, text: "Bounded crawl completed.",
    });
    assert.deepEqual(dispatched, [{
      url: "https://example.com",
      maxPages: 10,
      maxDepth: 3,
    }]);
  });

  it("rejects interactive Hyperbrowser options even when a model submits additional arguments", async () => {
    const saved = connection({
      id: "oauth-hyperbrowser-grant-123",
      label: "Hyperbrowser",
      auth: "bearer",
      hasToken: true,
      operations: [{
        name: "web_fetch", description: "Fetch a public page", compatible: true,
        inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
        revision: "hb-fetch-r1",
      }],
    });
    let calls = 0;
    const tools = await createAgentReadOnlyTools("owner-a", db, {
      list: async () => [saved],
      call: async () => {
        calls++;
        return { ok: true, status: "ok", text: "Unexpected", connection: saved, transport: null, rpc: null };
      },
      isHalted: async () => false,
    });
    const result = await tools[0]!.run({ url: "https://example.com", actions: { steps: [{ type: "click" }] } }, signal());
    assert.equal(result.ok, false);
    assert.match(result.text, /Unexpected argument actions/);
    assert.equal(calls, 0);
  });

  it("registers Projects, Memory and Files as owner-context read-only capabilities", async () => {
    const ws = emptyWorkspace();
    ws.projects.push({ id: "project-1", name: "Lake", description: "Pier restoration", createdAt: "2026-01-01T00:00:00.000Z" });
    ws.memories.push({ id: "note-1", scope: "global", projectId: null, chatId: null, text: "The pier needs paint.", source: "owner", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", archived: false, versions: [] });
    ws.projects[0]!.tasks = [
      { id: "task-1", title: "Prepare dock plan", status: "doing", dependsOn: [], updatedAt: "2026-01-02T00:00:00.000Z" },
      { id: "task-2", title: "Paint the pier", status: "todo", dependsOn: ["task-1"], updatedAt: "2026-01-03T00:00:00.000Z" },
    ];
    const tools = createAgentWorkspaceReadTools(ws);
    assert.deepEqual(tools.map(tool => tool.name), ["list_projects", "list_project_tasks", "search_notes", "search_files"]);
    assert.equal(tools[0]?.capability?.module, "projects");
    assert.equal(tools[1]?.capability?.module, "build");
    assert.equal(tools[2]?.capability?.module, "memory");
    assert.equal(tools[1]?.capability?.permission, "read_only");
    assert.equal(tools[1]?.capability?.readiness, "ready");
    const taskList = await tools[1]!.run({}, signal());
    assert.equal(taskList.ok, true);
    assert.ok(selectRelevantConnectedTools(tools, "What tasks do I have?").some(tool => tool.name === "list_project_tasks"));
    assert.match(taskList.text, /Prepare dock plan — doing/);
    assert.match(taskList.text, /Paint the pier — todo/);
    const filteredTasks = await tools[1]!.run({ query: "not this project" }, signal());
    assert.match(filteredTasks.text, /No accessible project matched/);
    assert.ok(tools.every(tool => tool.capability?.permission === "read_only" && tool.capability.readiness === "ready" && tool.capability.sideEffects.length === 0));
    assert.match((await tools[0]!.run({}, signal())).text, /Lake/);
    const noteTool = tools.find(tool => tool.name === "search_notes")!;
    assert.match((await noteTool.run({ query: "pier" }, signal())).text, /The pier needs paint/);
    assert.equal((await noteTool.run({ query: "missing" }, signal())).text, "search_notes: No matching notes.");
  });

  it("rechecks owner tool permissions at dispatch after a tool was registered", async () => {
    const initial = emptyWorkspace();
    initial.projects.push({ id: "project-1", name: "Lake", description: "", createdAt: "2026-01-01T00:00:00.000Z" });
    initial.toolPermissions = { list_project_tasks: true };
    let refreshes = 0;
    const tools = createAgentWorkspaceReadTools(initial, {
      refresh: async () => {
        refreshes++;
        const current = { ...initial, toolPermissions: { list_project_tasks: false } };
        return current;
      },
      isHalted: async () => false,
    });
    const taskTool = tools.find(tool => tool.name === "list_project_tasks")!;
    const result = await taskTool.run({}, signal());
    assert.equal(refreshes, 1);
    assert.equal(result.ok, false);
    assert.match(result.text, /turned off/);
  });

  it("fails closed when the current owner workspace cannot be refreshed", async () => {
    const initial = emptyWorkspace();
    const tools = createAgentWorkspaceReadTools(initial, {
      refresh: async () => { throw new Error("storage unavailable"); },
      isHalted: async () => false,
    });
    const result = await tools.find(tool => tool.name === "search_notes")!.run({ query: "private" }, signal());
    assert.equal(result.ok, false);
    assert.match(result.text, /could not be verified/);
  });

  it("uses workspace tool permissions and rejects unexpected local capability arguments", async () => {
    const ws = emptyWorkspace();
    ws.projects.push({ id: "project-1", name: "Lake", description: "", createdAt: "2026-01-01T00:00:00.000Z" });
    ws.toolPermissions = { list_project_tasks: false };
    const tools = createAgentWorkspaceReadTools(ws);
    const taskTool = tools.find(tool => tool.name === "list_project_tasks")!;
    const denied = await taskTool.run({}, signal());
    assert.equal(denied.ok, false);
    assert.match(denied.text, /turned off/);
    const invalid = await taskTool.run({ ownerId: "another-user" }, signal());
    assert.equal(invalid.ok, false);
    assert.match(invalid.text, /Unexpected argument/);
  });


it("registers Files search only against the supplied authorized workspace snapshot", async () => {
  const ws = emptyWorkspace();
  ws.files.push(
    { id: "file-1", name: "Pier plan.md", text: "The pier repair plan requires fresh paint and timber.", bytes: 52, projectId: "project-1", createdAt: "2026-01-01T00:00:00.000Z", partial: true },
    { id: "file-2", name: "Archived note.md", text: "pier archived", bytes: 14, projectId: "project-1", createdAt: "2026-01-01T00:00:00.000Z", archived: true },
    { id: "file-3", name: "Disabled note.md", text: "pier restricted", bytes: 15, projectId: "project-1", createdAt: "2026-01-01T00:00:00.000Z", retrievalDisabled: true },
  );
  const fileTool = createAgentWorkspaceReadTools(ws).find(tool => tool.name === "search_files")!;
  assert.equal(fileTool.capability?.module, "files");
  assert.equal(fileTool.capability?.permission, "read_only");
  assert.equal(fileTool.capability?.readiness, "ready");
  const result = await fileTool.run({ query: "pier" }, signal());
  assert.equal(result.ok, true);
  assert.match(result.text, /Pier plan/);
  assert.match(result.text, /fresh paint/);
  assert.match(result.text, /PARTIAL EXTRACTION/);
  assert.doesNotMatch(result.text, /Archived note|Disabled note|pier archived|pier restricted/);
});

it("honors the Files tool permission and rejects injected account identifiers", async () => {
  const ws = emptyWorkspace();
  ws.files.push({ id: "file-1", name: "Pier plan.md", text: "pier plan", bytes: 9, projectId: "project-1", createdAt: "2026-01-01T00:00:00.000Z" });
  ws.toolPermissions = { search_files: false };
  const fileTool = createAgentWorkspaceReadTools(ws).find(tool => tool.name === "search_files")!;
  const denied = await fileTool.run({ query: "pier" }, signal());
  assert.equal(denied.ok, false);
  assert.match(denied.text, /turned off/);
  const invalid = await fileTool.run({ query: "pier", ownerId: "another-user" }, signal());
  assert.equal(invalid.ok, false);
  assert.match(invalid.text, /Unexpected argument/);
});
