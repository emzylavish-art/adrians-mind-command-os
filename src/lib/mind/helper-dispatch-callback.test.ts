import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { routeSelectedModel, callConfiguredProvider } from "./provider-call.ts";
import { CircuitRegistry } from "./integration-resilience.ts";
import { readModelPayload } from "./stream.ts";

// Execute the checked-in askConnectedModule helper with the real provider
// routing helpers, so the local dispatch-callback boundary stays covered.
const source = readFileSync(new URL("./turn.server.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("turn.server.ts", source, ts.ScriptTarget.Latest, true);
function declaration(name: string) {
  const node = ast.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
  assert.ok(node, `Missing actual ${name} helper`);
  return node.getText(ast);
}
const code = ts.transpileModule(`${declaration("askConnectedModule")}\nexports.ask = askConnectedModule;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function harness(env: Record<string, string | undefined>) {
  const exported: { ask?: (userId: string, id: string, text: string, onDispatch: () => void, signal: AbortSignal, options?: { freeOnly?: boolean; model?: string }) => Promise<{ ok: boolean; text: string; error?: string; dispatched?: boolean; provider?: string }> } = {};
  let fetches = 0;
  const circuits = new CircuitRegistry();
  runInNewContext(code, {
    exports: exported,
    Response, Headers, AbortSignal, AbortController, URL, console,
    require: (specifier: string) => { throw new Error(`Unexpected dependency ${specifier}`); },
    fetch: async () => { fetches++; return Response.json({ choices: [{ message: { content: "must not be reached" } }] }); },
    process: { env },
    ADRIAN_MIND_IDENTITY: "fixture coordinator",
    sharedProviderCircuits: circuits,
    parseCustomProviderChoice: (id: string) => ({ ok: true as const, id: id.slice("custom:".length), model: "fixture" }),
    executeCustomChat: async () => ({ ok: false, error: "unused in this fixture" }),
    resolveXaiInferenceApiKey: () => ({ ok: true as const, key: "fixture-xai-key" }),
    readModelPayload,
    selectProvider: () => ({ ok: true as const, id: "openai", model: "fixture-openai" }),
    routeSelectedModel, callConfiguredProvider,
  });
  assert.equal(typeof exported.ask, "function");
  return { ask: exported.ask!, circuits, fetches: () => fetches };
}

test("a local helper dispatch callback throw is a refusal, not a routed provider outage", async () => {
  const h = harness({ OPENROUTER_API_KEY: "fixture-openrouter-key", OPENAI_API_KEY: "fixture-openai-key" });
  const signal = new AbortController().signal;
  const throwing = () => { throw new Error("usage journal unavailable"); };
  const result = await h.ask("owner", "nemotron", "fixture question", throwing, signal, {});
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /could not be recorded locally/, "a local callback throw is a local refusal");
  assert.equal(h.fetches(), 0, "no provider request is sent after a local callback throw");
  assert.equal(h.circuits.snapshot("owner:owner:nemotron")?.state, "closed", "a local callback throw must not open the routed breaker");

  const grok = await h.ask("owner", "grok", "fixture question", throwing, signal, {});
  assert.equal(grok.ok, false);
  assert.match(grok.error ?? "", /could not be recorded locally/);
  assert.equal(h.fetches(), 0, "the grok helper sends nothing after a local callback throw");

  const configured = await h.ask("owner", "openai", "fixture question", throwing, signal, {});
  assert.equal(configured.ok, false);
  assert.match(configured.error ?? "", /could not be recorded locally/);
  assert.equal(h.fetches(), 0, "a configured helper sends nothing after a local callback throw");
  assert.equal(h.circuits.snapshot("owner:owner:openai")?.state, "closed");
});
