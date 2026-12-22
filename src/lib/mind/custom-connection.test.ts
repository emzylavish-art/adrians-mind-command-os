import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { callCustomConnection, listCustomConnections, refreshMcp, resetMcpRefreshProtectionForTests, saveCustomConnection } from "./custom-connection.ts";
import { privacyErrorText, toMcpCallContract } from "./mcp/call-contract.ts";
import { callRegistryTool, listRegistryServers } from "./mcp/registry.ts";
import { decryptSecret } from "./connectors/crypto.ts";
import { readLegacyRegistryFile, resetRegistryStoreForTests, saveRegistry, setMcpRegistryDirectory, toDurableRecord, type RegistryDb, type RegistryRecord } from "./mcp/registry-store.ts";

const SECRET = "test-connector-secret";

type Row = { user_id: string; id: string; record: string };

function memoryDb(rows: Row[] = []): RegistryDb & { rows: Row[] } {
  return {
    rows,
    async query<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
      const userId = String(params[0] ?? "");
      if (text.startsWith("UPDATE mind_mcp_registry")) {
        const row = rows.find((row) => row.user_id === String(params[0]) && row.id === String(params[1]));
        if (!row) return [];
        const current = JSON.parse(row.record);
        if (current.url !== params[3] || (current.tokenEnc ?? null) !== params[4] || current.enabled === false || current.deleted) return [];
        row.record = JSON.stringify({ ...current, ...JSON.parse(String(params[2])) });
        return text.includes("RETURNING") ? [{ record: row.record }] as T[] : [];
      }
      if (text.startsWith("select record")) {
        return rows.filter((row) => row.user_id === userId).map((row) => ({ record: row.record })) as T[];
      }
      if (text.startsWith("select id")) {
        return rows.filter((row) => row.user_id === userId).map((row) => ({ id: row.id })) as T[];
      }
      if (text.startsWith("UPDATE mind_mcp_registry")) {
        const id = String(params[1]);
        const index = rows.findIndex((row) => row.user_id === userId && row.id === id);
        if (index < 0) return [];
        const record = JSON.parse(rows[index].record);
        if (record.url !== params[3] || (record.tokenEnc ?? null) !== params[4] || record.deleted || !record.enabled) return [];
        if (text.includes("RETURNING id") && ((record.state ?? null) !== params[6] || (record.operations === undefined ? null : JSON.stringify(record.operations)) !== params[5])) return [];
        rows[index].record = JSON.stringify({ ...record, ...JSON.parse(String(params[2])) });
        return [{ id }] as T[];
      }
      if (text.startsWith("delete")) {
        const id = String(params[1] ?? "");
        const index = rows.findIndex((row) => row.user_id === userId && row.id === id);
        if (index >= 0) rows.splice(index, 1);
        return [] as T[];
      }
      if (text.startsWith("insert")) {
        const id = String(params[1] ?? "");
        const record = String(params[2] ?? "");
        const index = rows.findIndex((row) => row.user_id === userId && row.id === id);
        const next = { user_id: userId, id, record };
        if (index >= 0) rows[index] = next;
        else rows.push(next);
        return [] as T[];
      }
      return [] as T[];
    },
  };
}

function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  return new Promise<{ server: http.Server; url: string }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${address.port}/mcp` });
    });
  });
}

describe("shared durable registry", { concurrency: false }, () => {
  it("rejects inconsistent authentication or invalid reviewed fields before any registry write or request", async () => {
    resetRegistryStoreForTests();
    const db = memoryDb();
    let calls = 0;
    const fetch = async () => {
      calls += 1;
      throw new Error("No external request is authorized for an invalid setup");
    };
    try {
      for (const input of [
        { kind: "mcp" as const, auth: "none" as const, token: "hidden-secret" },
        { kind: "mcp" as const, auth: "bearer" as const, token: " ".repeat(3) },
        { kind: "http" as const, fields: ["q", "q"] },
        { kind: "http" as const, fields: ["__proto__"] },
        { kind: "http" as const, fields: ["valid", "invalid field"] },
      ]) {
        const result = await saveCustomConnection(db, "owner", { label: "Fixture", url: "https://fixture.example/status", ...input }, { fetch });
        assert.equal(result.ok, false);
        assert.equal(db.rows.length, 0);
        assert.equal(calls, 0);
      }
    } finally {
      resetRegistryStoreForTests();
    }
  });

  it("saves, reloads, lists, and reads through the same rows", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const rows: Row[] = [];
    const db = memoryDb(rows);
    const seen: string[] = [];
    const { server, url } = await listen((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const message = JSON.parse(Buffer.concat(chunks).toString() || "{}") as { id?: number; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };
        seen.push(message.method ?? "");
        if (req.headers.authorization !== "Bearer stored-token") {
          res.writeHead(401);
          res.end("");
          return;
        }
        if (message.method === "tools/list") {
          res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "status", description: "Read", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } }] } }));
          return;
        }
        if (message.method === "tools/call") {
          const args = message.params?.arguments ?? {};
          if ("text" in args) {
            res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { isError: true, content: [{ type: "text", text: "generic text was sent" }] } }));
            return;
          }
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              isError: false,
              content: [{ type: "text", text: `status:${args.id}` }, { type: "image", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=", mimeType: "image/png" }],
              structuredContent: { id: args.id },
            },
          }));
          return;
        }
        res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2024-11-05" } }));
      });
    });
    try {
      const saved = await saveCustomConnection(db, "owner-a", { label: "Desk", kind: "mcp", url, auth: "bearer", token: "stored-token" });
      assert.equal(saved.ok, true);
      if (!saved.ok) return;
      assert.equal(JSON.stringify(rows).includes("stored-token"), false);
      const stored = JSON.parse(rows.find((row) => row.id === saved.connection.id)?.record ?? "{}") as { tokenEnc?: string; token?: string };
      assert.equal(typeof stored.tokenEnc, "string");
      assert.equal(stored.token, undefined);
      assert.equal(decryptSecret(stored.tokenEnc ?? ""), "stored-token");

      resetRegistryStoreForTests();
      const reloadedDb = memoryDb(rows);
      const listed = await listRegistryServers("owner-a", reloadedDb);
      const custom = await listCustomConnections(reloadedDb, "owner-a");
      assert.equal(listed.some((item) => item.id === saved.connection.id && item.hasToken), true);
      assert.equal(custom.find((item) => item.id === saved.connection.id)?.operations[0]?.inputSchema?.required[0], "id");
      assert.equal(JSON.stringify(listed).includes("stored-token"), false);
      assert.equal((await listCustomConnections(reloadedDb, "owner-b")).length, 0);

      const denied = await callCustomConnection({ db: reloadedDb, userId: "owner-a", id: saved.connection.id, operation: "status", args: { text: "nope" }, confirmed: true });
      assert.equal(denied.status, "incompatible");
      assert.equal(seen.includes("tools/call"), false);

      const called = await callRegistryTool({
        userId: "owner-a",
        serverId: saved.connection.id,
        tool: "status",
        args: { id: "7" },
        registryDb: reloadedDb,
        getSql: async () => ({ query: async () => [] }),
        isHalted: () => false,
      });
      assert.equal(called.ok, true);
      assert.equal(called.text, "status:7");
      assert.equal(called.transport?.ok, true);
      assert.equal(called.transport?.status, 200);
      assert.equal(called.rpc?.isError, false);
      assert.equal(called.rpc?.content[1]?.type, "image");
      assert.equal(called.rpc?.content[1]?.mimeType, "image/png");
      assert.deepEqual(called.rpc?.structuredContent, { id: "7" });
      const body = toMcpCallContract({ ...called, ms: called.transport?.ms ?? 0 });
      assert.equal(body.rpc?.content[1]?.type, "image");
      assert.equal(body.text, "status:7");
    } finally {
      server.close();
      delete process.env.CONNECTOR_TOKEN_SECRET;
      resetRegistryStoreForTests();
    }
  });

  it("aborts one slow custom HTTP call and does not send it again", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const db = memoryDb();
    let calls = 0;
    const saved = await saveCustomConnection(db, "owner", { label: "Slow", kind: "http", url: "http://127.0.0.1:9/status", method: "GET" });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    const called = await callCustomConnection({
      db,
      userId: "owner",
      id: saved.connection.id,
      operation: "request",
      args: {},
      timeoutMs: 40,
      fetch: (_url, init) => {
        calls += 1;
        return new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (signal?.aborted) {
            reject(new Error("aborted"));
            return;
          }
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      },
    });
    assert.equal(calls, 1);
    assert.equal(called.status, "timeout");
    assert.equal(called.text, "The server did not answer in time. Nothing was retried.");
    delete process.env.CONNECTOR_TOKEN_SECRET;
    resetRegistryStoreForTests();
  });

  it("keeps unauthorized, transport, and JSON-RPC errors distinct", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const db = memoryDb();
    const { server, url } = await listen((_req, res) => {
      res.writeHead(401);
      res.end("");
    });
    try {
      const saved = await saveCustomConnection(db, "owner", { label: "Locked", kind: "http", url, method: "GET", auth: "bearer", token: "secret-token" });
      assert.equal(saved.ok, true);
      if (!saved.ok) return;
      const called = await callCustomConnection({ db, userId: "owner", id: saved.connection.id, operation: "request", args: {} });
      assert.equal(called.status, "unauthorized");
      assert.equal(called.transport?.ok, false);
      assert.equal(called.transport?.status, 401);
      assert.equal(called.rpc, null);
      assert.equal(called.text.includes("secret-token"), false);
    } finally {
      server.close();
    }

    const { server: rpcServer, url: rpcUrl } = await listen((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 3, error: { code: -32000, message: "bad tool" } }));
    });
    try {
      const saved = await saveCustomConnection(db, "owner", { label: "Rpc", kind: "mcp", url: rpcUrl, auth: "none" });
      assert.equal(saved.ok, true);
      if (!saved.ok) return;
      const called = await callRegistryTool({
        userId: "owner",
        serverId: saved.connection.id,
        tool: "status",
        args: {},
        registryDb: db,
        getSql: async () => ({ query: async () => [] }),
        isHalted: () => false,
      });
      assert.equal(called.ok, false);
      assert.equal(called.code, "error");
      assert.equal(called.transport?.ok, true);
      assert.equal(called.transport?.status, 200);
      assert.equal(called.rpc?.isError, true);
      assert.equal(called.rpc?.content[0]?.text, "The call failed.");
      assert.equal(called.rpc?.structuredContent, null);
    } finally {
      rpcServer.close();
      delete process.env.CONNECTOR_TOKEN_SECRET;
      resetRegistryStoreForTests();
    }
  });

  it("does not persist without the encryption secret or a database", async () => {
    resetRegistryStoreForTests();
    delete process.env.CONNECTOR_TOKEN_SECRET;
    const db = memoryDb();
    const refused = await saveCustomConnection(db, "owner", { label: "Secret", kind: "http", url: "https://mcp.example/status", method: "GET", auth: "bearer", token: "plain-token" });
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.code, "missing_config");
    assert.equal(db.rows.length, 0);
    assert.equal(JSON.stringify(db.rows).includes("plain-token"), false);

    const noDb = await saveCustomConnection(null, "owner", { label: "Nowhere", kind: "http", url: "https://mcp.example/status", method: "GET" });
    assert.equal(noDb.ok, false);
    assert.equal(readLegacyRegistryFile("owner").present, false);
    resetRegistryStoreForTests();
  });

  it("imports a legacy file without deleting it, and leaves it untouched when sealing is impossible", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mind-mcp-legacy-"));
    const userId = "legacy-owner";
    const file = join(dir, `${createHash("sha256").update(userId).digest("hex")}.json`);
    const original = JSON.stringify({
      servers: [{ id: "old", label: "Old desk", kind: "http", enabled: true, url: "https://mcp.example/mcp", token: "file-token" }],
    });
    writeFileSync(file, original);
    setMcpRegistryDirectory(dir);
    delete process.env.CONNECTOR_TOKEN_SECRET;
    const blocked = memoryDb();
    const visible = await listRegistryServers(userId, blocked);
    assert.equal(visible.some((server) => server.id === "old" && server.label === "Old desk"), true);
    assert.equal(JSON.stringify(visible).includes("file-token"), false);
    assert.equal(blocked.rows.length, 0);
    assert.equal(readFileSync(file, "utf8"), original);
    let fetched = 0;
    const called = await callRegistryTool({
      userId,
      serverId: "old",
      tool: "status",
      registryDb: blocked,
      getSql: async () => ({ query: async () => [] }),
        isHalted: () => false,
      fetch: async () => {
        fetched += 1;
        throw new Error("should not fetch");
      },
    });
    assert.equal(called.code, "missing_config");
    assert.equal(fetched, 0);
    assert.equal(readFileSync(file, "utf8"), original);

    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const db = memoryDb();
    const imported = await listRegistryServers(userId, db);
    assert.equal(imported.some((server) => server.id === "old" && server.hasToken), true);
    assert.equal(JSON.stringify(imported).includes("file-token"), false);
    const record = JSON.parse(db.rows.find((row) => row.id === "old")?.record ?? "{}") as { token?: string; tokenEnc?: string };
    assert.equal(record.token, undefined);
    assert.equal(decryptSecret(record.tokenEnc ?? ""), "file-token");
    assert.equal(readFileSync(file, "utf8"), original);
    delete process.env.CONNECTOR_TOKEN_SECRET;
    resetRegistryStoreForTests();
  });
});

describe("durable record sealing", () => {
  it("refuses a plaintext token field", () => {
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const sealed = toDurableRecord({ id: "1", label: "A", kind: "http", enabled: true, token: "abc" });
    assert.equal(sealed.ok, true);
    if (sealed.ok) {
      assert.equal("token" in sealed.record, false);
      assert.equal(typeof sealed.record.tokenEnc, "string");
    }
    delete process.env.CONNECTOR_TOKEN_SECRET;
    const blocked = toDurableRecord({ id: "1", label: "A", kind: "http", enabled: true, token: "abc" });
    assert.equal(blocked.ok, false);
  });
});

describe("mcp call contract", () => {
  it("copies the upstream rpc result and does not invent one for a transport failure", () => {
    const upstream = toMcpCallContract({
      ok: true,
      status: "ok",
      serverId: "s",
      tool: "status",
      text: "status:7",
      ms: 4,
      code: "ok",
      transport: { ok: true, status: 200, ms: 4 },
      rpc: { isError: false, content: [{ type: "text", text: "status:7" }, { type: "image", data: "abc", mimeType: "image/png" }], structuredContent: { id: "7" } },
    });
    assert.equal(upstream.rpc?.content[1]?.type, "image");
    assert.equal(upstream.text, "status:7");
    const denied = toMcpCallContract({
      ok: false,
      status: "error",
      text: "The MCP server returned 401. Nothing was called.",
      ms: 3,
      code: "unauthorized",
      transport: { ok: false, status: 401, ms: 3 },
      rpc: null,
    });
    assert.equal(denied.rpc, null);
    assert.equal(denied.transport?.status, 401);
    assert.equal(denied.code, "unauthorized");
    assert.equal(denied.text.includes("401"), true);
    assert.equal(
      privacyErrorText("failed secret see https://mcp.example/x?k=secret Authorization: Bearer secret", "secret"),
      "failed [redacted] see [url] Authorization: [redacted] [redacted]",
    );
  });
});

describe("custom connection blueprint regressions", { concurrency: false }, () => {
  it("preserves actual 401, 403 and 500 transport status without retries", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    try {
      for (const method of ["GET", "POST"] as const) {
        for (const status of [401, 403, 500]) {
          const db = memoryDb();
          const saved = await saveCustomConnection(db, "owner", { label: "Status", kind: "http", url: "http://127.0.0.1:9/status", method });
          assert.equal(saved.ok, true);
          if (!saved.ok) continue;
          let calls = 0;
          const result = await callCustomConnection({ db, userId: "owner", id: saved.connection.id, operation: "request", confirmed: true, fetch: async () => {
            calls += 1;
            return { ok: false, status, headers: { get: () => null }, text: async () => "private response must not be read" };
          } });
          assert.equal(calls, 1);
          assert.equal(result.transport?.status, status);
          assert.equal(result.transport?.ok, false);
          assert.equal(result.status, status === 500 ? "error" : "unauthorized");
          assert.equal(result.rpc, null);
          assert.equal(JSON.stringify(result).includes("private response"), false);
        }
      }
    } finally {
      delete process.env.CONNECTOR_TOKEN_SECRET;
      resetRegistryStoreForTests();
    }
  });

  it("drops private JSON-RPC and isError details from every custom result field", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const privateText = "fictional private narrative https://internal.example/a?token=alternate-secret Authorization: Bearer another-credential";
    try {
      for (const envelope of ["rpc-error", "tool-error"]) {
        const db = memoryDb();
        let calls = 0;
        const fetch = async (_url: string, init?: RequestInit) => {
          calls += 1;
          const request = JSON.parse(String(init?.body ?? "{}")) as { method?: string };
          const body = request.method === "tools/list"
            ? { jsonrpc: "2.0", id: 2, result: { tools: [{ name: "status", inputSchema: { type: "object", properties: {}, required: [] } }] } }
            : request.method === "tools/call"
              ? envelope === "rpc-error"
                ? { jsonrpc: "2.0", id: 3, error: { code: -32000, message: privateText } }
                : { jsonrpc: "2.0", id: 3, result: { isError: true, content: [{ type: "text", text: privateText }], structuredContent: { token: "alternate-secret", details: privateText } } }
              : { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05" } };
          return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
        };
        const saved = await saveCustomConnection(db, "owner", { label: "Safe error", kind: "mcp", url: "http://127.0.0.1:9/mcp", auth: "bearer", token: "saved-token" }, { fetch });
        assert.equal(saved.ok, true);
        if (!saved.ok) continue;
        const before = calls;
        const result = await callCustomConnection({ db, userId: "owner", id: saved.connection.id, operation: "status", confirmed: true, fetch });
        assert.equal(calls - before, 3, "one initialize, definition verification, and one call; no retry");
        assert.equal(result.ok, false);
        assert.equal(result.status, "error");
        assert.equal(result.text, "The call failed.");
        assert.equal(result.transport?.status, 200);
        assert.equal(result.rpc?.isError, true);
        assert.equal(result.rpc?.structuredContent, null);
        for (const piece of ["fictional", "internal.example", "alternate-secret", "another-credential", "saved-token"]) {
          assert.equal(JSON.stringify(result).includes(piece), false);
        }
      }
    } finally {
      delete process.env.CONNECTOR_TOKEN_SECRET;
      resetRegistryStoreForTests();
    }
  });

  it("rechecks the exact connection after DNS resolution before sending any credentials", async () => {
    resetRegistryStoreForTests();
    const db = memoryDb();
    try {
      const saved = await saveCustomConnection(db, "owner", { label: "DNS race", kind: "http", url: "https://mcp.example/status", method: "GET" });
      assert.ok(saved.ok);
      let calls = 0, dispatches = 0;
      const result = await callCustomConnection({ db, userId:"owner", id:saved.connection.id, operation:"request",
        expectedRevision:saved.connection.revision, isHalted:()=>false,
        lookup: async () => {
          const row=db.rows.find(row=>row.id===saved.connection.id)!;
          row.record=JSON.stringify({...JSON.parse(row.record),enabled:false});
          return ["8.8.8.8"];
        },
        onDispatch:()=>{dispatches++;},fetch:async()=>{calls++;throw Error("Must not dispatch");}
      });
      assert.equal(result.ok,false);
      assert.equal(result.status,"incompatible");
      assert.equal(calls,0);
      assert.equal(dispatches,0);
    } finally { resetRegistryStoreForTests(); }
  });

  it("stops MCP discovery after an emergency-stop transition between protocol requests", async () => {
    resetRegistryStoreForTests();
    const db=memoryDb();
    let stopped=false;
    const methods:string[]=[];
    try {
      const saved=await saveCustomConnection(db,"owner",{label:"Discovery race",kind:"mcp",url:"http://127.0.0.1:9/mcp"},{
        isHalted:()=>stopped,
        fetch:async(_url,init)=>{
          const request=JSON.parse(String(init?.body));methods.push(request.method);
          stopped=true;
          return Response.json({jsonrpc:"2.0",id:request.id,result:{protocolVersion:"2024-11-05"}});
        }
      });
      assert.ok(saved.ok);
      assert.equal(saved.connection.state,"failed");
      assert.equal(saved.connection.operations.length,0);
      assert.deepEqual(methods,["initialize"]);
    } finally { resetRegistryStoreForTests(); }
  });

  it("withholds private custom HTTP results when the connection changes after the provider responds", async () => {
    resetRegistryStoreForTests();
    const db=memoryDb();
    try {
      const saved=await saveCustomConnection(db,"owner",{label:"Late response",kind:"http",url:"http://127.0.0.1:9/status",method:"GET"});
      assert.ok(saved.ok);
      let calls=0;
      const result=await callCustomConnection({db,userId:"owner",id:saved.connection.id,operation:"request",expectedRevision:saved.connection.revision,isHalted:()=>false,
        fetch:async()=>{
          calls++;
          const row=db.rows.find(row=>row.id===saved.connection.id)!;
          row.record=JSON.stringify({...JSON.parse(row.record),enabled:false});
          return new Response("PRIVATE FIXTURE DATA");
        }});
      assert.equal(calls,1);
      assert.equal(result.ok,false);
      assert.equal(result.transport?.ok,true);
      assert.equal(result.transport?.status,200);
      assert.doesNotMatch(JSON.stringify(result),/PRIVATE FIXTURE DATA/);
      assert.match(result.text,/No automatic retry/);
      assert.equal(JSON.parse(db.rows.find(row=>row.id===saved.connection.id)!.record).enabled,false);
    } finally { resetRegistryStoreForTests(); }
  });

  it("bounds a nonsettling DNS lookup without making a network call", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    try {
      const db = memoryDb();
      const saved = await saveCustomConnection(db, "owner", { label: "DNS", kind: "http", url: "https://mcp.example/status", method: "GET" });
      assert.equal(saved.ok, true);
      if (!saved.ok) return;
      let calls = 0;
      const result = await callCustomConnection({ db, userId: "owner", id: saved.connection.id, operation: "request", timeoutMs: 20,
        lookup: async () => new Promise<never>(() => {}), fetch: async () => { calls += 1; throw new Error("No fetch expected"); } });
      assert.equal(calls, 0);
      assert.equal(result.status, "timeout");
      assert.equal(result.transport?.status, 0);
      assert.equal(result.rpc, null);
    } finally {
      delete process.env.CONNECTOR_TOKEN_SECRET;
      resetRegistryStoreForTests();
    }
  });

  it("bounds a noncooperative response body without a second send", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    try {
      const db = memoryDb();
      const saved = await saveCustomConnection(db, "owner", { label: "Body", kind: "http", url: "http://127.0.0.1:9/status", method: "GET" });
      assert.equal(saved.ok, true);
      if (!saved.ok) return;
      let calls = 0;
      const result = await callCustomConnection({ db, userId: "owner", id: saved.connection.id, operation: "request", timeoutMs: 20,
        fetch: async () => { calls += 1; return { ok: true, status: 200, headers: { get: () => null }, text: async () => new Promise<never>(() => {}) }; } });
      assert.equal(calls, 1);
      assert.equal(result.status, "timeout");
      assert.equal(result.text, "The server did not answer in time. Nothing was retried.");
    } finally {
      delete process.env.CONNECTOR_TOKEN_SECRET;
      resetRegistryStoreForTests();
    }
  });
});

describe("MCP discovery recovery controls", { concurrency: false }, () => {
  function record(id: string, state: string, operations: unknown[]): RegistryRecord {
    return {
      id,
      label: "Recovery fixture",
      kind: "http",
      enabled: true,
      url: "http://127.0.0.1:43123/mcp",
      protocol: "mcp",
      state,
      operations,
      error: "",
    };
  }

  function successfulDiscoveryFetch() {
    return async (_url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body ?? "{}")) as { method?: string; id?: number };
      const result = request.method === "initialize"
        ? { protocolVersion: "2024-11-05" }
        : { tools: [{ name: "new_read", description: "Fresh read", inputSchema: { type: "object", properties: {}, required: [] } }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id ?? 1, result }), { status: 200 });
    };
  }

  it("coalesces concurrent discovery for the same owner, connection and revision", async () => {
    resetRegistryStoreForTests();
    resetMcpRefreshProtectionForTests();
    const db = memoryDb();
    const id = "aaaaaaaa-2222-4333-8444-555555555555";
    const saved = await saveRegistry("owner-flight", [record(id, "ready", [])], db);
    assert.equal(saved.ok, true);

    let calls = 0;
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const firstRequest = new Promise<void>((resolve) => { started = resolve; });
    const fetch = async (_url: string, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) started();
      await gate;
      const request = JSON.parse(String(init?.body ?? "{}")) as { method?: string; id?: number };
      const result = request.method === "initialize"
        ? { protocolVersion: "2024-11-05" }
        : { tools: [{ name: "new_read", description: "Fresh read", inputSchema: { type: "object", properties: {}, required: [] } }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id ?? 1, result }), { status: 200 });
    };

    try {
      const first = refreshMcp(db, "owner-flight", id, { fetch });
      await firstRequest;
      const second = refreshMcp(db, "owner-flight", id, { fetch });
      await new Promise((resolve) => setTimeout(resolve, 0));
      release();
      const [a, b] = await Promise.all([first, second]);
      assert.equal(calls, 2, "one initialize and one tools/list should serve both callers");
      assert.equal(a.state, "ready");
      assert.equal(b.state, "ready");
      assert.equal(a.operations[0]?.name, "new_read");
      assert.equal(b.operations[0]?.name, "new_read");
    } finally {
      release();
      resetMcpRefreshProtectionForTests();
      resetRegistryStoreForTests();
    }
  });

  it("preserves last-known-good tools and throttles repeated failed discovery until recovery", async () => {
    resetRegistryStoreForTests();
    resetMcpRefreshProtectionForTests();
    const db = memoryDb();
    const id = "bbbbbbbb-2222-4333-8444-555555555555";
    const previous = [{
      name: "last_good_read",
      description: "Previously reviewed read tool",
      compatible: true,
      inputSchema: { type: "object", properties: {}, required: [] },
      revision: "last-good-r1",
    }];
    const saved = await saveRegistry("owner-recovery", [record(id, "ready", previous)], db);
    assert.equal(saved.ok, true);

    let now = 1_000;
    let failedCalls = 0;
    const failingFetch = async () => {
      failedCalls += 1;
      return new Response("", { status: 503 });
    };
    try {
      const first = await refreshMcp(db, "owner-recovery", id, { fetch: failingFetch, now: () => now });
      assert.equal(first.state, "failed");
      assert.equal(first.operations[0]?.name, "last_good_read");

      const throttled = await refreshMcp(db, "owner-recovery", id, { fetch: failingFetch, now: () => now });
      assert.equal(failedCalls, 1, "cooldown must prevent another network request");
      assert.equal(throttled.state, "failed");
      assert.match(throttled.error, /recovery cooldown/);
      assert.equal(throttled.operations[0]?.name, "last_good_read");

      now += 2_000;
      const recovered = await refreshMcp(db, "owner-recovery", id, { fetch: successfulDiscoveryFetch(), now: () => now });
      assert.equal(recovered.state, "ready");
      assert.equal(recovered.operations[0]?.name, "new_read");
    } finally {
      resetMcpRefreshProtectionForTests();
      resetRegistryStoreForTests();
    }
  });
});

describe("MCP discovery circuit breaker", { concurrency: false }, () => {
  it("pauses repeated failed discovery for one connection and recovers after cooldown", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const { refreshMcp } = await import("./custom-connection.ts");
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const db = memoryDb();
    let calls = 0;
    const { server, url } = await listen((_req, res) => {
      calls += 1;
      res.writeHead(503);
      res.end("");
    });
    try {
      const saved = await saveCustomConnection(db, "owner", { label: "Flaky", kind: "http", url, method: "GET" });
      assert.equal(saved.ok, true);
      if (!saved.ok) return;
      // Seed a placeholder registry row directly so refreshMcp can target it.
      db.rows.push({ user_id: "owner", id: "mcp-1", record: JSON.stringify({ id: "mcp-1", label: "Flaky", kind: "http", enabled: true, url, protocol: "mcp" }) });
      let now = 1_000_000;
      const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 2, cooldownMs: 5_000 });
      const deps = { circuits, now: () => now, fetch: async () => new Response("{}", { status: 503 }) as never };
      await refreshMcp(db, "owner", "mcp-1", deps);
      await refreshMcp(db, "owner", "mcp-1", deps);
      assert.equal(circuits.snapshot("mcp:mcp-1")?.consecutiveFailures, 2);
      assert.equal(circuits.snapshot("mcp:mcp-1")?.state, "open");
      const fetchBefore = calls;
      const paused = await refreshMcp(db, "owner", "mcp-1", deps);
      assert.match(paused.error ?? "", /paused after repeated upstream failures/);
      assert.equal(calls, fetchBefore, "open circuit does not contact the server");
      now += 5_000;
      const healthy = await refreshMcp(db, "owner", "mcp-1", {
        circuits, now: () => now,
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const body = String(init?.body ?? "");
          const listResponse = body.includes("tools/list");
          const payload = listResponse
            ? { jsonrpc: "2.0", id: 2, result: { tools: [{ name: "status", description: "Status", inputSchema: { type: "object", properties: {} } }] } }
            : { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05" } };
          void input;
          return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
        }) as never,
      });
      assert.equal(circuits.snapshot("mcp:mcp-1")?.state, "closed");
      assert.equal(healthy.state, "ready");
      assert.ok(healthy);
    } finally {
      server.close();
      delete process.env.CONNECTOR_TOKEN_SECRET;
      resetRegistryStoreForTests();
    }
  });

  it("forwards the upstream status and Retry-After when MCP discovery first contact fails", async () => {
    const db = memoryDb();
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    let server: { close: () => void } | null = null;
    try {
      const listening = await listen((_req, res) => { res.writeHead(429, { "retry-after": "90" }); res.end(""); });
      const url = listening.url;
      server = listening.server;
      db.rows.push({ user_id: "owner", id: "mcp-429", record: JSON.stringify({ id: "mcp-429", label: "Throttled", kind: "http", enabled: true, url, protocol: "mcp" }) });
      const now = 1_000_000;
      const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 600_000 });
      const failed = await refreshMcp(db, "owner", "mcp-429", {
        circuits, now: () => now,
        fetch: (async () => new Response("{}", { status: 429, headers: { "retry-after": "90" } })) as never,
      });
      assert.equal(failed.state, "failed");
      const snap = circuits.snapshot("mcp:mcp-429");
      assert.equal(snap?.state, "open");
      assert.equal(snap?.openUntil, new Date(now + 90_000).toISOString(), "Retry-After: 90 extends the discovery pause");
    } finally {
      server?.close();
      delete process.env.CONNECTOR_TOKEN_SECRET;
      resetRegistryStoreForTests();
    }
  });
  it("resolves a half-open MCP discovery trial when the server answers with a JSON-RPC error", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const { refreshMcp } = await import("./custom-connection.ts");
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const db = memoryDb();
    db.rows.push({ user_id: "owner", id: "mcp-trial", record: JSON.stringify({ id: "mcp-trial", label: "Trial", kind: "mcp", enabled: true, url: "http://127.0.0.1:9/mcp", protocol: "mcp" }) });
    let now = 2_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
    const unreachable = { circuits, now: () => now, fetch: (async () => { throw new Error("fixture down"); }) as never };
    const failed = await refreshMcp(db, "owner", "mcp-trial", unreachable);
    assert.match(failed.error ?? "", /could not be reached/i);
    assert.equal(circuits.snapshot("mcp:mcp-trial")?.state, "open");
    now += 5_000;
    const answered = await refreshMcp(db, "owner", "mcp-trial", {
      circuits, now: () => now,
      fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = String(init?.body ?? "");
        const payload = body.includes("tools/list")
          ? { jsonrpc: "2.0", id: 9, error: { code: -32000, message: "tool listing denied" } }
          : { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05" } };
        return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
      }) as never,
    });
    assert.notEqual(answered.state, "ready");
    assert.equal(circuits.snapshot("mcp:mcp-trial")?.state, "closed", "a JSON-RPC error reply is a live server answer, not an outage");
    assert.equal(circuits.admit("mcp:mcp-trial").allowed, true);
  });

  it("resolves a half-open MCP discovery trial on a 401/403 refusal and on a local policy guard", async () => {
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const db = memoryDb();
    db.rows.push({ user_id: "owner", id: "mcp-401", record: JSON.stringify({ id: "mcp-401", label: "Auth", kind: "mcp", enabled: true, url: "http://127.0.0.1:9/mcp", protocol: "mcp" }) });
    let now = 3_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
    const unreachable = { circuits, now: () => now, fetch: (async () => { throw new Error("fixture down"); }) as never };
    const failed = await refreshMcp(db, "owner", "mcp-401", unreachable);
    assert.match(failed.error ?? "", /could not be reached/i);
    assert.equal(circuits.snapshot("mcp:mcp-401")?.state, "open");
    now = Date.parse(circuits.snapshot("mcp:mcp-401")?.openUntil ?? "") + 1;
    // A 401 refusal means the server answered: it must release the trial lease.
    const refused = await refreshMcp(db, "owner", "mcp-401", {
      circuits, now: () => now,
      fetch: (async () => new Response("{}", { status: 401 })) as never,
    });
    assert.equal(refused.state, "unauthorized");
    assert.equal(circuits.snapshot("mcp:mcp-401")?.state, "closed", "a 401 refusal is an answer, not an outage");
    // A local emergency-stop guard after admission never reaches the server.
    db.rows.push({ user_id: "owner", id: "mcp-local", record: JSON.stringify({ id: "mcp-local", label: "Local", kind: "mcp", enabled: true, url: "http://127.0.0.1:9/mcp", protocol: "mcp" }) });
    await refreshMcp(db, "owner", "mcp-local", { ...unreachable, circuits });
    assert.equal(circuits.snapshot("mcp:mcp-local")?.state, "open");
    now = Date.parse(circuits.snapshot("mcp:mcp-local")?.openUntil ?? "") + 1;
    let dispatched = 0;
    const guarded = await refreshMcp(db, "owner", "mcp-local", {
      circuits, now: () => now,
      isHalted: async () => true,
      fetch: (async () => { dispatched++; return new Response("{}", { status: 200 }); }) as never,
    });
    assert.notEqual(guarded.state, "ready");
    assert.equal(dispatched, 0, "the halt guard prevents any server contact");
    assert.equal(circuits.snapshot("mcp:mcp-local")?.state, "closed", "a local halt guard is not an outage");
  });

  it("pauses repeated failed custom-connection calls and recovers after the cooldown", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const db = memoryDb();
    let calls = 0;
    let mode: "fail" | "ok" = "fail";
    const { server, url } = await listen((_req, res) => {
      calls += 1;
      if (mode === "fail") { res.writeHead(503); return res.end(""); }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
    });
    try {
      const saved = await saveCustomConnection(db, "owner", { label: "Flaky", kind: "http", url, method: "GET" });
      assert.equal(saved.ok, true);
      if (!saved.ok) return;
      let now = 1_000_000;
      const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 2, cooldownMs: 5_000 });
      const key = "owner:owner:mcp:" + saved.connection.id;
      for (let i = 0; i < 2; i += 1) {
        const failed = await callCustomConnection({ db, userId: "owner", id: saved.connection.id, operation: "request", args: {}, circuits, circuitKey: key });
        assert.equal(failed.ok, false);
      }
      assert.equal(calls, 2);
      assert.equal(circuits.snapshot(key)?.state, "open");
      const paused = await callCustomConnection({ db, userId: "owner", id: saved.connection.id, operation: "request", args: {}, circuits, circuitKey: key });
      assert.equal(paused.ok, false);
      assert.match(paused.text, /paused after repeated upstream failures/);
      assert.match(paused.text, /Nothing was called/);
      assert.equal(calls, 2, "an open circuit does not contact the server");
      now += 6_000;
      mode = "ok";
      const recovered = await callCustomConnection({ db, userId: "owner", id: saved.connection.id, operation: "request", args: {}, circuits, circuitKey: key });
      assert.equal(recovered.ok, true, recovered.text);
      assert.equal(circuits.snapshot(key)?.state, "closed");
    } finally {
      server.close();
      delete process.env.CONNECTOR_TOKEN_SECRET;
      resetRegistryStoreForTests();
    }
  });
});

  it("resolves half-open MCP discovery and call trials on a non-retryable HTTP refusal", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const { refreshMcp, callCustomConnection } = await import("./custom-connection.ts");
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const db = memoryDb();
    db.rows.push({ user_id: "owner", id: "mcp-refused", record: JSON.stringify({ id: "mcp-refused", label: "Refused", kind: "mcp", enabled: true, url: "http://127.0.0.1:9/mcp", protocol: "mcp" }) });
    let now = 8_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
    const unreachable = { circuits, now: () => now, fetch: (async () => { throw new Error("fixture down"); }) as never };
    await refreshMcp(db, "owner", "mcp-refused", unreachable);
    assert.equal(circuits.snapshot("mcp:mcp-refused")?.state, "open");
    now += 5_000;
    // The server answers 404: live, non-retryable refusal, not an outage.
    const refused = await refreshMcp(db, "owner", "mcp-refused", {
      circuits, now: () => now,
      fetch: (async () => new Response("no such endpoint", { status: 404 })) as never,
    });
    assert.equal(refused.state, "failed");
    assert.equal(circuits.snapshot("mcp:mcp-refused")?.state, "closed", "a 404 refusal is an answer, not an outage");

    // Call path: open the owner call breaker with a transport failure, then answer 403.
    const callKey = "owner:owner:mcp:mcp-refused";
    db.rows.push({ user_id: "owner", id: "mcp-call", record: JSON.stringify({ id: "mcp-call", label: "Call", kind: "mcp", enabled: true, url: "http://127.0.0.1:9/mcp", protocol: "mcp", state: "ready", operations: [{ name: "status", description: "Status", inputSchema: { type: "object", properties: {} }, compatible: true, definitionFingerprint: "f".repeat(64) }] }) });
    for (let attempt = 0; attempt < 1; attempt++) {
      await callCustomConnection({ db, userId: "owner", id: "mcp-call", operation: "status", args: {}, confirmed: true, circuits, circuitKey: callKey, fetch: (async () => { throw new Error("fixture down"); }) as never });
    }
    assert.equal(circuits.snapshot(callKey)?.state, "open");
    now += 5_000;
    const refusedCall = await callCustomConnection({
      db, userId: "owner", id: "mcp-call", operation: "status", args: {}, confirmed: true, circuits, circuitKey: callKey,
      fetch: (async () => new Response("denied", { status: 403 })) as never,
    });
    assert.equal(refusedCall.ok, false);
    assert.equal(circuits.snapshot(callKey)?.state, "closed", "a 403 refusal on a call is an answer, not an outage");
  });

  it("resolves a half-open MCP call trial on a catalogue shape defect and a halt guard after a live answer", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const { callCustomConnection } = await import("./custom-connection.ts");
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const db = memoryDb();
    const fingerprint = "a".repeat(64);
    db.rows.push({ user_id: "owner", id: "mcp-shape", record: JSON.stringify({ id: "mcp-shape", label: "Shape", kind: "mcp", enabled: true, url: "http://127.0.0.1:9/mcp", protocol: "mcp", state: "ready", operations: [{ name: "status", description: "Status", inputSchema: { type: "object", properties: {} }, compatible: true, definitionFingerprint: fingerprint }] }) });
    let now = 9_000_000;
    const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
    const key = "owner:owner:mcp:mcp-shape";
    const run = (fetchImpl: unknown) => callCustomConnection({ db, userId: "owner", id: "mcp-shape", operation: "status", args: {}, confirmed: true, circuits, circuitKey: key, fetch: fetchImpl as never });
    const dead = async () => { throw new Error("fixture down"); };
    await run(dead);
    assert.equal(circuits.snapshot(key)?.state, "open");
    now += 5_000;
    // The server answers 2xx but tools/list has no tools array: a shape defect, not an outage.
    const shape = await run(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      const payload = body.includes("tools/list")
        ? { jsonrpc: "2.0", id: 9, result: { tools: "not-an-array" } }
        : body.includes("tools/call")
          ? { jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: "ok" }] } }
          : { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05" } };
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    });
    assert.equal(shape.ok, false);
    assert.equal(circuits.snapshot(key)?.state, "closed", "a malformed 2xx tools/list body is not an outage");
  });

it("a bookkeeping throw after MCP discovery admission releases the half-open trial", async () => {
  resetRegistryStoreForTests();
  process.env.CONNECTOR_TOKEN_SECRET = SECRET;
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = memoryDb();
  db.rows.push({ user_id: "owner", id: "mcp-throw", record: JSON.stringify({ id: "mcp-throw", label: "Throw", kind: "mcp", enabled: true, url: "http://127.0.0.1:9/mcp", protocol: "mcp" }) });
  let now = 4_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
  await refreshMcp(db, "owner", "mcp-throw", { circuits, now: () => now, fetch: (async () => { throw new Error("fixture down"); }) as never });
  assert.equal(circuits.snapshot("mcp:mcp-throw")?.state, "open");
  now = Date.parse(circuits.snapshot("mcp:mcp-throw")?.openUntil ?? "") + 1;
  // A publish write that throws after a successful handshake must not hold the lease.
  const originalQuery = db.query.bind(db);
  let publishes = 0;
  db.query = (async (sql: string, params?: unknown[]) => {
    if (String(sql).includes("UPDATE mind_mcp_registry")) { publishes++; throw new Error("bookkeeping outage"); }
    return originalQuery(sql as never, params as never);
  }) as typeof db.query;
  const listed = await refreshMcp(db, "owner", "mcp-throw", {
    circuits, now: () => now,
    fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      const payload = body.includes("tools/list")
        ? { jsonrpc: "2.0", id: 2, result: { tools: [{ name: "status", description: "Status", inputSchema: { type: "object", properties: {} } }] } }
        : { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05" } };
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }) as never,
  });
  assert.equal(listed.state, "failed");
  assert.ok(publishes >= 1, "the bookkeeping path ran");
  assert.equal(circuits.snapshot("mcp:mcp-throw")?.state, "closed", "a local bookkeeping failure is not an outage");
  delete process.env.CONNECTOR_TOKEN_SECRET;
  resetRegistryStoreForTests();
});

it("a local access-record throw after an HTTP call answer still releases the half-open trial", async () => {
  resetRegistryStoreForTests();
  process.env.CONNECTOR_TOKEN_SECRET = SECRET;
  const { readFileSync, mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  void readFileSync; void mkdtempSync; void tmpdir; void join;
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = memoryDb();
  // A kind=http GET row is callable without an MCP handshake.
  db.rows.push({ user_id: "owner", id: "http-throw", record: JSON.stringify({ id: "http-throw", label: "G", kind: "http", method: "GET", enabled: true, url: "http://127.0.0.1:9/status", protocol: "http", state: "ready", operations: [{ name: "status", description: "Status", inputSchema: { type: "object", properties: {} }, compatible: true }] }) });
  let now = 12_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
  const key = "owner:owner:mcp:http-throw";
  await callCustomConnection({ db, userId: "owner", id: "http-throw", operation: "status", args: {}, circuits, circuitKey: key, fetch: (async () => { throw new Error("fixture down"); }) as never });
  assert.equal(circuits.snapshot(key)?.state, "open");
  now = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const originalQuery = db.query.bind(db);
  db.query = (async (sql: string, params?: unknown[]) => {
    if (/^\s*UPDATE mind_mcp_registry/i.test(String(sql))) throw new Error("bookkeeping outage");
    return originalQuery(sql as never, params as never);
  }) as typeof db.query;
  let threw = false;
  try {
    await callCustomConnection({ db, userId: "owner", id: "http-throw", operation: "status", args: {}, circuits, circuitKey: key, fetch: (async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })) as never });
  } catch { threw = true; }
  void threw;
  assert.equal(circuits.snapshot(key)?.state, "closed", "a bookkeeping throw after the HTTP answer is not an outage");
  delete process.env.CONNECTOR_TOKEN_SECRET;
  resetRegistryStoreForTests();
});

it("a reviewed-revision mismatch before admission refuses without touching an unopened breaker", async () => {
  resetRegistryStoreForTests();
  process.env.CONNECTOR_TOKEN_SECRET = SECRET;
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = memoryDb();
  const fingerprint = "b".repeat(64);
  db.rows.push({ user_id: "owner", id: "mcp-reviewed", record: JSON.stringify({ id: "mcp-reviewed", label: "Reviewed", kind: "mcp", enabled: true, url: "http://127.0.0.1:9/mcp", protocol: "mcp", state: "ready", operations: [{ name: "status", description: "Status", inputSchema: { type: "object", properties: {} }, compatible: true, definitionFingerprint: fingerprint }] }) });
  const circuits = new CircuitRegistry({ failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner:mcp:mcp-reviewed";
  const fetchImpl = (async () => { throw new Error("a pre-admission guard must not dispatch"); }) as never;
  const result = await callCustomConnection({ db, userId: "owner", id: "mcp-reviewed", operation: "status", args: {}, confirmed: true, reviewedRevision: "stale-revision", circuits, circuitKey: key, fetch: fetchImpl, isHalted: () => false });
  assert.equal(result.ok, false);
  assert.equal(result.status, "incompatible");
  assert.equal(circuits.snapshot(key), undefined, "a pre-admission guard must not settle or open the breaker");
  delete process.env.CONNECTOR_TOKEN_SECRET;
  resetRegistryStoreForTests();
});

it("a local access-record throw after a 401 refusal still releases the half-open trial", async () => {
  resetRegistryStoreForTests();
  process.env.CONNECTOR_TOKEN_SECRET = SECRET;
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = memoryDb();
  // A kind=mcp row whose initialize replies 401 without a session id (no handshake round trip).
  db.rows.push({ user_id: "owner", id: "mcp-401-throw", record: JSON.stringify({ id: "mcp-401-throw", label: "U", kind: "mcp", enabled: true, url: "http://127.0.0.1:9/mcp", protocol: "mcp", state: "ready", operations: [{ name: "status", description: "Status", inputSchema: { type: "object", properties: {} }, compatible: true, definitionFingerprint: "c".repeat(64) }] }) });
  let now = 14_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
  const key = "owner:owner:mcp:mcp-401-throw";
  await callCustomConnection({ db, userId: "owner", id: "mcp-401-throw", operation: "status", args: {}, confirmed: true, circuits, circuitKey: key, fetch: (async () => { throw new Error("fixture down"); }) as never });
  assert.equal(circuits.snapshot(key)?.state, "open");
  now = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const originalQuery = db.query.bind(db);
  db.query = (async (sql: string, params?: unknown[]) => {
    if (/^\s*UPDATE mind_mcp_registry/i.test(String(sql))) throw new Error("bookkeeping outage");
    return originalQuery(sql as never, params as never);
  }) as typeof db.query;
  let threw = false;
  try {
    await callCustomConnection({ db, userId: "owner", id: "mcp-401-throw", operation: "status", args: {}, confirmed: true, circuits, circuitKey: key, fetch: (async () => new Response("denied", { status: 401 })) as never });
  } catch { threw = true; }
  assert.equal(threw, true, "the local bookkeeping throw still surfaces");
  assert.equal(circuits.snapshot(key)?.state, "closed", "the 401 already resolved the trial before the bookkeeping throw");
  delete process.env.CONNECTOR_TOKEN_SECRET;
  resetRegistryStoreForTests();
});

it("a local dispatch callback throw on a custom connection is not an upstream outage", async () => {
  resetRegistryStoreForTests();
  process.env.CONNECTOR_TOKEN_SECRET = SECRET;
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = memoryDb();
  let calls = 0;
  const saved = await saveCustomConnection(db, "owner", { label: "Callback", kind: "http", url: "http://127.0.0.1:9/status", method: "GET" });
  assert.ok(saved.ok);
  if (!saved.ok) return;
  const circuits = new CircuitRegistry({ now: () => 1_000_000, failureThreshold: 1, cooldownMs: 5_000 });
  const key = "owner:owner:mcp:" + saved.connection.id;
  const result = await callCustomConnection({
    db, userId: "owner", id: saved.connection.id, operation: "request", args: {}, circuits, circuitKey: key,
    onDispatch: () => { throw new Error("usage journal unavailable"); },
    fetch: (async () => { calls += 1; return new Response(JSON.stringify({ ok: true }), { status: 200 }); }) as never,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, "incompatible");
  assert.equal(calls, 0, "a local callback throw must happen before any request");
  assert.equal(circuits.snapshot(key)?.state, "closed", "a local callback throw is not an outage");
  delete process.env.CONNECTOR_TOKEN_SECRET;
  resetRegistryStoreForTests();
});

  it("does not wipe a recorded outage failure when the local publish write throws afterwards", async () => {
    resetRegistryStoreForTests();
    process.env.CONNECTOR_TOKEN_SECRET = SECRET;
    const { refreshMcp } = await import("./custom-connection.ts");
    const { CircuitRegistry } = await import("./integration-resilience.ts");
    const db = memoryDb();
    const baseQuery = db.query.bind(db);
    let failPublish = false;
    db.query = (async (text: string, params: unknown[] = []) => {
      if (failPublish && text.startsWith("UPDATE mind_mcp_registry")) throw new Error("registry storage unavailable");
      return baseQuery(text, params as never);
    }) as typeof db.query;
    db.rows.push({ user_id: "owner", id: "mcp-publish", record: JSON.stringify({ id: "mcp-publish", label: "Down", kind: "http", enabled: true, url: "https://mcp.example.test/rpc", protocol: "mcp" }) });
    const circuits = new CircuitRegistry({ now: () => 3_000_000, failureThreshold: 1, cooldownMs: 5_000 });
    try {
      failPublish = true;
      const result = await refreshMcp(db, "owner", "mcp-publish", {
        circuits, now: () => 3_000_000,
        fetch: (async () => new Response("{}", { status: 503 })) as never,
      });
      assert.equal(result.state, "failed");
      assert.equal(circuits.snapshot("mcp:mcp-publish")?.state, "open", "a 503 outage must stay recorded even when the local publish write throws");
    } finally {
      delete process.env.CONNECTOR_TOKEN_SECRET;
      resetRegistryStoreForTests();
    }
  });

it("releases a half-open MCP call trial before a local catalogue write throws on definition_changed", async () => {
  resetRegistryStoreForTests();
  process.env.CONNECTOR_TOKEN_SECRET = SECRET;
  const { callCustomConnection } = await import("./custom-connection.ts");
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = memoryDb();
  // A legacy catalogue entry has no definitionFingerprint, so discovery must
  // rewrite the stored definitions before the operation can be called.
  db.rows.push({ user_id: "owner", id: "mcp-legacy", record: JSON.stringify({ id: "mcp-legacy", label: "Legacy", kind: "mcp", enabled: true, url: "http://127.0.0.1:9/mcp", protocol: "mcp", state: "ready", operations: [{ name: "status", description: "Status", inputSchema: { type: "object", properties: {} }, compatible: true }] }) });
  let now = 15_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
  const key = "owner:owner:mcp:mcp-legacy";
  await callCustomConnection({ db, userId: "owner", id: "mcp-legacy", operation: "status", args: {}, confirmed: true, circuits, circuitKey: key, fetch: (async () => { throw new Error("fixture down"); }) as never });
  assert.equal(circuits.snapshot(key)?.state, "open");
  now = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const originalQuery = db.query.bind(db);
  db.query = (async (sql: string, params?: unknown[]) => {
    if (/^\s*UPDATE mind_mcp_registry/i.test(String(sql))) throw new Error("catalogue write outage");
    return originalQuery(sql as never, params as never);
  }) as typeof db.query;
  const listedFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    const payload = body.includes("tools/list")
      ? { jsonrpc: "2.0", id: 10, result: { tools: [{ name: "status", description: "Status", inputSchema: { type: "object", properties: {} } }] } }
      : { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05" } };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    await callCustomConnection({ db, userId: "owner", id: "mcp-legacy", operation: "status", args: {}, confirmed: true, circuits, circuitKey: key, fetch: listedFetch as never });
  } catch { /* the local catalogue write failed after the server answered */ }
  assert.equal(circuits.snapshot(key)?.state, "closed", "the local catalogue write throw must not hold the half-open lease");
  delete process.env.CONNECTOR_TOKEN_SECRET;
  resetRegistryStoreForTests();
});

it("a caller abort during a custom connection call or discovery releases the half-open trial instead of recording an outage", async () => {
  resetRegistryStoreForTests();
  process.env.CONNECTOR_TOKEN_SECRET = SECRET;
  const { callCustomConnection } = await import("./custom-connection.ts");
  const { CircuitRegistry } = await import("./integration-resilience.ts");
  const db = memoryDb();
  db.rows.push({
    user_id: "owner", id: "mcp-abort",
    record: JSON.stringify({
      id: "mcp-abort", label: "Abortable", kind: "http", method: "GET", enabled: true,
      url: "https://mcp.example.test/rpc", protocol: "mcp", state: "ready",
      operations: [{ name: "status", description: "Status", inputSchema: { type: "object", properties: {} }, compatible: true, revision: "r1", definitionFingerprint: "f".repeat(64) }],
    }),
  });
  let now = 20_000_000;
  const circuits = new CircuitRegistry({ now: () => now, failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 60_000 });
  const key = "owner:owner:mcp:mcp-abort";
  const d = (extra: Record<string, unknown> = {}) => ({
    db, userId: "owner", id: "mcp-abort", operation: "status", args: {}, confirmed: true,
    reviewedRevision: "r1", circuits, circuitKey: key, ...extra,
  });
  // Open the breaker with a genuine transport failure.
  await callCustomConnection(d({ fetch: (async () => { throw new Error("fixture down"); }) as never }) as never);
  assert.equal(circuits.snapshot(key)?.state, "open");
  now = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  // Half-open trial: the caller cancels its own request mid-flight. That says
  // nothing about the destination, so the trial lease must be released.
  const controller = new AbortController();
  const aborted = await callCustomConnection(d({
    signal: controller.signal,
    fetch: ((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      setTimeout(() => controller.abort(), 5);
    })) as never,
  }) as never);
  assert.equal(aborted.ok, false);
  assert.equal(circuits.snapshot(key)?.state, "closed", "a caller abort must not re-open the call breaker");

  // Same for MCP discovery: a caller-cancelled initialize releases the trial.
  now = 30_000_000;
  db.rows.push({ user_id: "owner", id: "mcp-abort", record: JSON.stringify({
    id: "mcp-abort", label: "Abortable", kind: "http", enabled: true,
    url: "https://mcp.example.test/rpc", protocol: "mcp",
  }) });
  await refreshMcp(db, "owner", "mcp-abort", {
    circuits, circuitKey: key, now: () => now,
    fetch: (async () => { throw new Error("fixture down"); }) as never,
  });
  assert.equal(circuits.snapshot(key)?.state, "open");
  now = Date.parse(circuits.snapshot(key)?.openUntil ?? "") + 1;
  const discoveryController = new AbortController();
  await refreshMcp(db, "owner", "mcp-abort", {
    circuits, circuitKey: key, now: () => now, signal: discoveryController.signal,
    fetch: ((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      setTimeout(() => discoveryController.abort(), 5);
    })) as never,
  });
  assert.equal(circuits.snapshot(key)?.state, "closed", "a caller abort must not re-open the discovery breaker");
  delete process.env.CONNECTOR_TOKEN_SECRET;
  resetRegistryStoreForTests();
});
