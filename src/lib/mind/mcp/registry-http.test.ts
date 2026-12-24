import * as approvalSnapshot from "./approval-snapshot.ts";
import * as customConnectionInput from "../custom-connection-input.ts";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { readCappedBody } from "./http-body.ts";
import * as callContract from "./call-contract.ts";
import {
  BUILTIN_ID,
  callRegistryTool as callRegistryToolImpl,
  isPrivateAddressLiteral,
  listRegistryTools as listRegistryToolsImpl,
  registerExternalServer,
  setMcpRegistryDirectory,
} from "./registry.ts";
import * as resilience from "../integration-resilience.ts";

// These transport tests inject an open execution gate; halt storage is covered
// separately and must not start an unrelated database for a loopback fixture.
const callRegistryTool = (input: Parameters<typeof callRegistryToolImpl>[0]) => callRegistryToolImpl({ isHalted: () => false, ...input });
const listRegistryTools = (...[owner, fetcher, deps]: Parameters<typeof listRegistryToolsImpl>) => listRegistryToolsImpl(owner, fetcher, { isHalted: () => false, ...deps });

const noSql = async () => ({ query: async () => [] });
const servers: Server[] = [];
after(() => {
  for (const s of servers) {
    s.closeAllConnections?.();
    s.close();
  }
});

function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`)),
  );
}

function rpcReply(id: unknown, result: unknown) {
  return JSON.stringify({ jsonrpc: "2.0", id, result });
}

async function freshOwner(url: string, owner = "owner") {
  setMcpRegistryDirectory(mkdtempSync(join(tmpdir(), "mind-mcp-http-")));
  const saved = await registerExternalServer(owner, { label: "Remote", url });
  assert.equal(saved.ok, true, saved.ok ? "" : saved.error);
  if (!saved.ok) throw new Error("register failed");
  return saved.servers.find((s) => s.kind === "http")!;
}

function compileRegistryFixture(storage: Record<string, unknown>, dns: Record<string, unknown>, globals: Record<string, unknown> = {}) {
  const compile = (path: URL, imports: Record<string, unknown>): Record<string, (...args: any[]) => any> => {
    const module = { exports: {} };
    const code = ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    runInNewContext(code, { module, exports: module.exports, require: (name: string) => { assert.ok(name in imports, name); return imports[name]; },
      fetch: async () => { throw Error("Native network is forbidden in this fixture"); }, URL, AbortController, AbortSignal, Buffer, setTimeout, clearTimeout, ...globals });
    return module.exports;
  };
  const custom = compile(new URL("../custom-connection.ts", import.meta.url), {
    "node:crypto": { createHash, randomUUID }, "./halt.server.ts": { haltIsOn: async () => false }, "./mcp/http-dns-pin.ts": dns, "./mcp/approval-snapshot.ts": approvalSnapshot,
    "./mcp/registry-store.ts": storage, "./mcp/call-contract.ts": callContract, "./mcp/http-body.ts": { readCappedBody },
    "./custom-connection-input.ts": customConnectionInput,
    "./integration-resilience.ts": resilience,
  });
  return compile(new URL("./registry.ts", import.meta.url), {
    "node:crypto": { randomUUID }, "./tools.ts": { BUILTIN_TOOL_DEFS: [] }, "./stdio-policy.ts": { isBlockedChildEnvKey: () => false },
    "./registry-store.ts": storage, "./call-contract.ts": callContract, "./http-dns-pin.ts": dns,
    "../halt.server.ts": { haltIsOn: async () => false }, "./http-body.ts": { readCappedBody }, "../custom-connection.ts": custom,
    "../integration-resilience.ts": resilience,
  });
}

describe("http MCP registry hardening (REGRESSION)", () => {
  it("default discovery uses the validated pin while an explicit synthetic adapter remains injectable", async () => {
    for (const injected of [false, true]) {
      const calls: string[] = [];
      let rows = [{ id: "fixture-server", label: "Fixture", kind: "http", protocol: "mcp", enabled: true, url: "https://mcp.example.test/rpc", state: "unchecked" }];
      const storage = {
        registryBuiltinId: () => "builtin-mind", databaseConfigured: () => true,
        loadRegistry: async (owner: string) => { assert.equal(owner, "fixture-owner"); return { servers: rows.map(row => ({ ...row })) }; },
        saveRegistry: async (owner: string, next: typeof rows) => { assert.equal(owner, "fixture-owner"); rows = next; return { ok: true }; },
      };
      const response = (init?: RequestInit) => {
        const message = JSON.parse(String(init?.body)) as { id: number; method: string };
        assert.notEqual(message.method, "tools/call");
        return Response.json({ jsonrpc: "2.0", id: message.id, result: message.method === "initialize"
          ? { protocolVersion: "2024-11-05" }
          : { tools: [{ name: "ping", inputSchema: { type: "object", properties: {}, required: [] } }] } });
      };
      const nativeFetch = async () => { calls.push("native-unpinned"); throw Error("Native network is forbidden in this fixture"); };
      const injectedFetch = async (_url: string, init?: RequestInit) => { calls.push("injected"); return response(init); };
      const dns = {
        isLocalHostname: () => false, isPrivateAddressLiteral: () => false,
        resolveAndPinMcpHostname: async (host: string) => { assert.equal(host, "mcp.example.test"); calls.push("validate-pin"); return { ok: true, pinnedAddress: "203.0.113.42", hostname: host }; },
        pinnedHttpFetch: async (url: URL, address: string, host: string, init?: RequestInit) => {
          assert.equal(url.hostname, "mcp.example.test"); assert.equal(address, "203.0.113.42"); assert.equal(host, "mcp.example.test");
          calls.push("pinned"); return response(init);
        },
      };
      const registry = compileRegistryFixture(storage, dns, { fetch: nativeFetch });
      const tools = await registry.listRegistryTools("fixture-owner", injected ? injectedFetch : undefined, { http: { timeoutMs: 300 } });
      assert.equal(tools.find((tool: { name: string }) => tool.name === "ping")?.status, "ok");
      assert.deepEqual(calls, ["validate-pin", injected ? "injected" : "pinned", "validate-pin", injected ? "injected" : "pinned"]);
    }
  });

  it("refuses private, link-local, metadata and credentialed URLs at registration", async () => {
    setMcpRegistryDirectory(mkdtempSync(join(tmpdir(), "mind-mcp-http-")));
    for (const url of [
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/mcp",
      "https://192.168.1.1/mcp",
      "https://172.20.0.1/mcp",
      "https://100.64.0.1/mcp",
      "https://0.0.0.0/mcp",
      "https://[fd00::1]/mcp",
      "https://[fe80::1]/mcp",
      "https://[::ffff:a9fe:a9fe]/mcp",
      "https://[::ffff:10.0.0.1]/mcp",
      "https://user:pass@mcp.example/mcp",
      "http://mcp.example/mcp",
    ]) {
      const saved = await registerExternalServer("owner", { label: "x", url });
      assert.equal(saved.ok, false, `should refuse ${url}`);
    }
    assert.equal((await registerExternalServer("owner", { label: "ok", url: "https://mcp.example/mcp" })).ok, true);
    assert.equal((await registerExternalServer("owner", { label: "local", url: "http://localhost:9/mcp" })).ok, true);
    assert.equal(isPrivateAddressLiteral("8.8.8.8"), false);
    assert.equal(isPrivateAddressLiteral("mcp.example"), false);
  });

  it("re-checks legacy stored internal URLs at call time and never fetches them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mind-mcp-http-"));
    setMcpRegistryDirectory(dir);
    const file = join(dir, `${createHash("sha256").update("legacy").digest("hex")}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        servers: [
          { id: BUILTIN_ID, label: "Mind built-in", kind: "builtin", enabled: true },
          { id: "old", label: "Old", kind: "http", enabled: true, url: "https://169.254.169.254/x" },
        ],
      }),
    );
    let fetched = 0;
    const spy = (async () => {
      fetched += 1;
      throw new Error("should not fetch");
    }) as never;
    const called = await callRegistryTool({ userId: "legacy", serverId: "old", tool: "t", getSql: noSql, fetch: spy });
    assert.equal(called.ok, false);
    assert.match(called.text, /refused/i);
    const tools = await listRegistryTools("legacy", spy);
    assert.equal(tools.find((t) => t.serverId === "old")?.status, "error");
    assert.equal(fetched, 0);
  });

  it("schedules the actual 300 ms list and call deadlines, aborts at expiry, and never retries", { timeout: 15_000 }, async () => {
    // Parallel CI can pause this process for seconds. Exercise the actual timer
    // callback at 299/300 ms instead of mistaking scheduler delay for API policy.
    for (const operation of ["list", "call"] as const) {
      const clock = { now: 0, next: 0, scheduled: [] as number[], timers: new Map<number, { at: number; fire: () => void }>() };
      const advance = (milliseconds: number) => {
        clock.now += milliseconds;
        for (const [id, timer] of [...clock.timers]) if (timer.at <= clock.now) { clock.timers.delete(id); timer.fire(); }
      };
      const calls: string[] = [];
      const observed = { signal: undefined as AbortSignal | undefined, aborts: 0, ready: () => {} };
      const ready = new Promise<void>(resolve => { observed.ready = resolve; });
      let rows = [{ id: "fixture-server", label: "Fixture", kind: "http", protocol: "mcp", enabled: true, url: "https://mcp.example.test/rpc", state: "unchecked" }];
      const storage = {
        registryBuiltinId: () => "builtin-mind", databaseConfigured: () => true,
        loadRegistry: async () => ({ servers: rows.map(row => ({ ...row })) }),
        saveRegistry: async (_owner: string, next: typeof rows) => { rows = next; return { ok: true }; },
      };
      const dns = {
        isLocalHostname: () => false, isPrivateAddressLiteral: () => false,
        resolveAndPinMcpHostname: async () => ({ ok: true, pinnedAddress: "203.0.113.42", hostname: "mcp.example.test" }),
        pinnedHttpFetch: async (_url: URL, _address: string, _host: string, init: RequestInit) => {
          const message = JSON.parse(String(init.body)) as { id: number; method: string };
          calls.push(message.method);
          if (message.method === "initialize") return Response.json({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2024-11-05" } });
          assert.equal(message.method, operation === "list" ? "tools/list" : "tools/call");
          assert.ok(init.signal);
          observed.signal = init.signal;
          init.signal.addEventListener("abort", () => { observed.aborts++; }, { once: true });
          observed.ready();
          // Deliberately ignore cancellation: the adapter deadline must settle
          // even when the remote transport never resolves or rejects.
          return new Promise<Response>(() => {});
        },
      };
      const registry = compileRegistryFixture(storage, dns, {
        setTimeout: (fire: () => void, delay: number) => { const id = ++clock.next; clock.scheduled.push(delay); clock.timers.set(id, { at: clock.now + delay, fire }); return id; },
        clearTimeout: (id: number) => { clock.timers.delete(id); },
      });
      let settled = false;
      const pending = (operation === "list"
        ? registry.listRegistryTools("fixture-owner", undefined, { http: { timeoutMs: 300 } })
        : registry.callRegistryTool({ userId: "fixture-owner", serverId: "fixture-server", tool: "ping", getSql: noSql, http: { timeoutMs: 300 } }))
        .then((result: any) => { settled = true; return result; });
      await ready;
      assert.deepEqual(clock.scheduled, [300, 300], "initialize and the next request both receive the requested deadline");
      assert.equal(clock.timers.size, 1, "the completed initialize deadline was cleared");
      advance(299);
      await Promise.resolve();
      assert.equal(settled, false); assert.equal(observed.signal?.aborted, false); assert.equal(observed.aborts, 0);
      advance(1);
      assert.equal(observed.signal?.aborted, true); assert.equal(observed.aborts, 1);
      const result = await pending;
      if (operation === "list") {
        const row = result.find((tool: { serverId: string }) => tool.serverId === "fixture-server");
        assert.equal(row.status, "timeout"); assert.equal(row.name, "(timeout)");
      } else { assert.equal(result.status, "timeout"); assert.equal(result.ok, false); }
      assert.equal(clock.timers.size, 0);
      advance(100_000);
      await Promise.resolve();
      assert.deepEqual(calls, ["initialize", operation === "list" ? "tools/list" : "tools/call"]);
      assert.equal(calls.filter(method => method === "tools/call").length, operation === "list" ? 0 : 1);
      assert.equal(observed.aborts, 1);
    }
  });

  it("times out a hung server instead of hanging the Tools list or call", { timeout: 15_000 }, async () => {
    const url = await listen(() => {
      /* never answer */
    });
    const server = await freshOwner(url);
    const tools = await listRegistryTools("owner", undefined, { http: { timeoutMs: 300 } });
    const row = tools.find((t) => t.serverId === server.id);
    assert.equal(row?.status, "timeout", row?.description);
    assert.equal(row?.name, "(timeout)");
    assert.equal(tools.some((t) => t.name === "pglite_query"), true);
    const called = await callRegistryTool({ userId: "owner", serverId: server.id, tool: "x", getSql: noSql, http: { timeoutMs: 300 } });
    assert.equal(called.status, "timeout");
    assert.equal(called.ok, false);
  });

  it("does not follow redirects (no blind SSRF, no token forwarding)", async () => {
    let internalHits = 0;
    const internal = await listen((_req, res) => {
      internalHits += 1;
      res.end(rpcReply(1, {}));
    });
    const url = await listen((_req, res) => {
      res.writeHead(307, { location: internal });
      res.end();
    });
    const server = await freshOwner(url);
    const called = await callRegistryTool({ userId: "owner", serverId: server.id, tool: "x", getSql: noSql });
    assert.equal(called.ok, false);
    assert.match(called.text, /redirect/i);
    assert.equal(internalHits, 0);
  });

  it("drops oversized responses instead of buffering them", async () => {
    const url = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const chunk = "x".repeat(64 * 1024);
      let sent = 0;
      const pump = () => {
        while (sent < 200) {
          sent += 1;
          if (!res.write(chunk)) return void res.once("drain", pump);
        }
        res.end();
      };
      pump();
    });
    const server = await freshOwner(url);
    const called = await callRegistryTool({ userId: "owner", serverId: server.id, tool: "x", getSql: noSql, http: { maxBytes: 100_000 } });
    assert.equal(called.ok, false);
    assert.match(called.text, /larger than 100000 bytes/);
  });

  it("stops a streamed tools/list response at the shared byte cap before parsing capabilities", async () => {
    let chunks = 0, calls = 0;
    const url = await listen((req, res) => {
      let raw = "";
      req.on("data", chunk => { raw += chunk; });
      req.on("end", () => {
        const message = JSON.parse(raw) as { id?: number; method: string };
        if (message.method === "initialize") return res.end(rpcReply(message.id, { protocolVersion: "2024-11-05" }));
        if (message.method === "tools/call") calls++;
        res.writeHead(200, { "content-type": "application/json" });
        const timer = setInterval(() => {
          chunks++;
          res.write("x".repeat(64 * 1024));
          if (chunks === 25) { clearInterval(timer); res.end(); }
        }, 5);
        res.once("close", () => clearInterval(timer));
      });
    });
    const server = await freshOwner(url);
    const tools = await listRegistryTools("owner", undefined, { http: { maxBytes: 100_000, timeoutMs: 300 } });
    const row = tools.find(tool => tool.serverId === server.id);
    assert.equal(row?.status, "error");
    assert.match(row?.description ?? "", /larger than 100000 bytes/);
    assert.ok(chunks < 25, `reader should cancel the stream early; received ${chunks} chunks`);
    assert.equal(calls, 0);
  });

  it("still lists and calls a well-behaved local MCP server", async () => {
    const url = await listen((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const msg = JSON.parse(raw) as { id?: number; method: string };
        res.setHeader("mcp-session-id", "s1");
        if (msg.method === "initialize") return res.end(rpcReply(msg.id, { protocolVersion: "2024-11-05", capabilities: {} }));
        if (msg.method === "tools/list") return res.end(rpcReply(msg.id, { tools: [{ name: "ping", description: "p", inputSchema: { type: "object", properties: {}, required: [] } }] }));
        if (msg.method === "tools/call") return res.end(rpcReply(msg.id, { content: [{ type: "text", text: "pong" }] }));
        res.statusCode = 202;
        res.end();
      });
    });
    const server = await freshOwner(url);
    const tools = await listRegistryTools("owner");
    assert.equal(tools.some((t) => t.serverId === server.id && t.name === "ping"), true);
    const called = await callRegistryTool({ userId: "owner", serverId: server.id, tool: "ping", getSql: noSql });
    assert.equal(called.ok, true);
    assert.equal(called.text, "pong");
  });
  it("opens the shared circuit after repeated MCP tool-call failures and refuses further calls until the cooldown", async () => {
    let attempts = 0;
    let mode: "fail" | "ok" = "fail";
    const url = await listen((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const msg = JSON.parse(raw) as { id?: number; method: string };
        if (msg.method === "tools/call") {
          attempts += 1;
          if (mode === "fail") { res.statusCode = 503; return res.end("down"); }
          return res.end(rpcReply(msg.id, { content: [{ type: "text", text: "recovered" }] }));
        }
        res.end(rpcReply(msg.id, { protocolVersion: "2024-11-05", capabilities: {} }));
      });
    });
    const server = await freshOwner(url, "circuit-owner");
    let clock = 1_000_000;
    const now = () => clock;
    const circuits = new resilience.CircuitRegistry({ now });
    const key = "owner:circuit-owner:mcp:" + server.id;
    for (let i = 0; i < 3; i += 1) {
      const failed = await callRegistryTool({ userId: "circuit-owner", serverId: server.id, tool: "ping", getSql: noSql, circuits, circuitKey: key });
      assert.equal(failed.ok, false);
    }
    assert.equal(attempts, 3);
    assert.equal(circuits.snapshot(key)?.state, "open");
    const refused = await callRegistryTool({ userId: "circuit-owner", serverId: server.id, tool: "ping", getSql: noSql, circuits, circuitKey: key });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "circuit_open");
    assert.match(refused.text, /paused after repeated upstream failures/);
    assert.match(refused.text, /Nothing was called/);
    assert.equal(attempts, 3);
    // After the cooldown one trial is admitted and a healthy reply closes the circuit.
    clock += 31_000;
    mode = "ok";
    const recovered = await callRegistryTool({ userId: "circuit-owner", serverId: server.id, tool: "ping", getSql: noSql, circuits, circuitKey: key });
    assert.equal(recovered.text, "recovered", recovered.ok ? "" : `${recovered.code}: ${recovered.text}`);
    assert.equal(recovered.text, "recovered", recovered.ok ? "" : `${recovered.code}: ${recovered.text}`);
    assert.equal(circuits.snapshot(key)?.state, "closed");
  });

  it("does not count an unauthorized MCP reply toward the circuit", async () => {
    const url = await listen((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const msg = JSON.parse(raw) as { id?: number; method: string };
        if (msg.method === "initialize") { res.statusCode = 401; return res.end("nope"); }
        res.end(rpcReply(msg.id, {}));
      });
    });
    const server = await freshOwner(url, "unauth-owner");
    const circuits = new resilience.CircuitRegistry();
    const key = "owner:unauth-owner:mcp:" + server.id;
    for (let i = 0; i < 4; i += 1) {
      const result = await callRegistryTool({ userId: "unauth-owner", serverId: server.id, tool: "ping", getSql: noSql, circuits, circuitKey: key });
      assert.equal(result.ok, false);
    }
    assert.equal(circuits.snapshot(key)?.consecutiveFailures ?? 0, 0);
    assert.notEqual(circuits.snapshot(key)?.state, "open");
  });
});

describe("MCP registry breaker trial resolution", () => {
  it("closes a half-open call trial on a non-retryable server refusal", async () => {
    let mode: "fail" | "refuse" = "fail";
    const url = await listen((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const msg = JSON.parse(raw) as { id?: number; method: string };
        if (msg.method === "initialize") return res.end(rpcReply(msg.id, { protocolVersion: "2024-11-05", capabilities: {} }));
        if (mode === "fail") { res.statusCode = 503; return res.end("down"); }
        res.statusCode = 404;
        res.end("no such tool");
      });
    });
    const server = await freshOwner(url, "trial-owner");
    let clock = 5_000_000;
    const now = () => clock;
    const circuits = new resilience.CircuitRegistry({ now, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:trial-owner:mcp:" + server.id;
    const failed = await callRegistryTool({ userId: "trial-owner", serverId: server.id, tool: "ping", getSql: noSql, circuits, circuitKey: key });
    assert.equal(failed.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    mode = "refuse";
    const refused = await callRegistryTool({ userId: "trial-owner", serverId: server.id, tool: "ping", getSql: noSql, circuits, circuitKey: key });
    assert.equal(refused.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 404 model/tool refusal is an answer, not an outage");
  });

  it("releases a half-open call trial when the local registry re-read throws after initialize", async () => {
    let clock = 8_000_000;
    const circuits = new resilience.CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:reread-owner:mcp:reread-server";
    let reads = 0;
    let rpcCalls = 0;
    const row = { id: "reread-server", label: "Fixture", kind: "http", protocol: "mcp", enabled: true, url: "https://mcp.example.test/rpc", state: "unchecked" };
    const storage = {
      registryBuiltinId: () => "builtin-mind", databaseConfigured: () => true,
      loadRegistry: async () => {
        reads += 1;
        // The second read (after a successful initialize) simulates a local storage fault.
        if (reads > 1) throw new Error("registry storage unavailable");
        return { servers: [{ ...row }] };
      },
      saveRegistry: async () => ({ ok: true }),
    };
    const dns = {
      isLocalHostname: () => false, isPrivateAddressLiteral: () => false,
      resolveAndPinMcpHostname: async () => ({ ok: true, pinnedAddress: "203.0.113.42", hostname: "mcp.example.test" }),
      pinnedHttpFetch: async (_url: URL, _address: string, _host: string, init: RequestInit) => {
        rpcCalls += 1;
        const message = JSON.parse(String(init.body)) as { id: number; method: string };
        return Response.json({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2024-11-05" } });
      },
    };
    const registry = compileRegistryFixture(storage, dns);
    circuits.failure(key, { status: 503 });
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    const result = await registry.callRegistryTool({ userId: "reread-owner", serverId: "reread-server", tool: "ping", getSql: noSql, circuits, circuitKey: key });
    assert.equal(result.ok, false);
    assert.match(result.text, /could not be read before dispatch/);
    assert.equal(rpcCalls, 1, "only initialize reached the server; tools/call never ran");
    assert.equal(circuits.snapshot(key)?.state, "closed", "a local registry read failure after initialize must release the trial lease");
  });

  it("records a breaker failure when a half-open trial times out, and closes a trial on a 401 refusal", async () => {
    let mode: "fail" | "hang" | "unauth" = "fail";
    const url = await listen((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const msg = JSON.parse(raw) as { id?: number; method: string };
        if (msg.method === "initialize") return res.end(rpcReply(msg.id, { protocolVersion: "2024-11-05", capabilities: {} }));
        if (mode === "fail") { res.statusCode = 503; return res.end("down"); }
        if (mode === "unauth") { res.statusCode = 401; return res.end("nope"); }
        // hang: never answer until the deadline aborts the request.
      });
    });
    const server = await freshOwner(url, "deadline-owner");
    let clock = 6_000_000;
    const circuits = new resilience.CircuitRegistry({ now: () => clock, failureThreshold: 1, cooldownMs: 5_000 });
    const key = "owner:deadline-owner:mcp:" + server.id;
    const failed = await callRegistryTool({ userId: "deadline-owner", serverId: server.id, tool: "ping", getSql: noSql, circuits, circuitKey: key });
    assert.equal(failed.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "open");
    clock += 6_000;
    mode = "hang";
    const timedOut = await callRegistryTool({ userId: "deadline-owner", serverId: server.id, tool: "ping", getSql: noSql, circuits, circuitKey: key, http: { timeoutMs: 150 } });
    assert.equal(timedOut.status, "timeout");
    assert.equal(circuits.snapshot(key)?.state, "open", "a timed-out trial is an outage, not an answer");
    clock += 20_000;
    mode = "unauth";
    const refused = await callRegistryTool({ userId: "deadline-owner", serverId: server.id, tool: "ping", getSql: noSql, circuits, circuitKey: key });
    assert.equal(refused.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a 401 refusal resolves a half-open trial");
  });
});
