import assert from "node:assert/strict";
import { test } from "node:test";
import { invokeProviderRouter, loadProviderStatus, runLogicRoute } from "./logic-route-adapter.server.ts";
import { modelGenerateArgs } from "./logic-routes.ts";

test("loadProviderStatus fails closed when stdout leaks a secret env var", async () => {
  await assert.rejects(
    () => loadProviderStatus(
      { OPENAI_API_KEY: "sk-secret-value-123456" },
      async () => ({ code: 0, stdout: '{"leak":"sk-secret-value-123456"}', stderr: "", timedOut: false }),
    ),
    /could not be read/,
  );
});

test("invokeProviderRouter blocks secret leaks, route substitution, and empty replies", async () => {
  const spec = modelGenerateArgs("astra", [{ role: "user", content: "hi" }], "astra-1");
  const leaked = await invokeProviderRouter({
    spec,
    env: { ASTRA_API_KEY: "astra-secret-987654321" },
    spawnImpl: async () => ({ code: 0, stdout: "astra-secret-987654321", stderr: "", timedOut: false }),
  });
  assert.equal(leaked.ok, false);
  assert.match(leaked.error, /unsafe response/i);

  const substituted = await invokeProviderRouter({
    spec,
    spawnImpl: async () => ({ code: 0, stdout: JSON.stringify({ provider: "sol", model: "sol-1", content: "hi" }), stderr: "", timedOut: false }),
  });
  assert.equal(substituted.ok, false);
  assert.match(substituted.error, /ran sol/i);

  const empty = await invokeProviderRouter({
    spec,
    spawnImpl: async () => ({ code: 0, stdout: JSON.stringify({ provider: "astra", model: "astra-1", content: "   " }), stderr: "", timedOut: false }),
  });
  assert.equal(empty.ok, false);

  const valid = await invokeProviderRouter({
    spec,
    spawnImpl: async () => ({ code: 0, stdout: JSON.stringify({ provider: "astra", model: "astra-1", content: "ready" }), stderr: "", timedOut: false }),
  });
  assert.equal(valid.ok, true);
  if (valid.ok) assert.equal(valid.content, "ready");
});

test("runLogicRoute refuses dispatch when route is not ready", async () => {
  let invokeCalls = 0;
  const res = await runLogicRoute({
    route: "astra",
    messages: [{ role: "user", content: "hello" }],
    inspect: async () => [{ id: "astra", label: "Astra", state: "needs-config", ready: false, model: null, endpoint: null, credential: null, credentialFallback: null, missing: ["ASTRA_API_KEY"], reason: "Not configured" }],
    invoke: async () => { invokeCalls++; throw new Error("must not invoke"); },
  });
  assert.equal(res.ok, false);
  assert.equal(res.called, false);
  assert.equal(invokeCalls, 0);
});
