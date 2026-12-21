import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/components/mind/nuance-call.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("nuance-call.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(name) { let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn); return fn.getText(file); }
const js = ts.transpileModule(`${find("hangUp")}\n${find("checkStatus")}\n${find("start")}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

test("canceling an in-flight video session requires a fresh check after the request settles", async () => {
  let resolveFetch; const fetchPromise = new Promise(resolve => { resolveFetch = resolve; });
  let requests = 0, status = "", ready = true, settling = false;
  const generation = { current: 0 }, mintOnce = { current: false }, tokenIssued = { current: false }, mintPending = { current: false }, conversationRef = { current: null };
  const conversation = { id: null, disconnect: async () => {}, onInterfaceEvent: () => {}, onChange: () => {}, user: {}, avatar: {} };
  const context = {
    generation, mintOnce, tokenIssued, mintPending, conversationRef, statusRequest: { current: 0 },
    props: { halted: false }, providerReady: true, saving: { current: false }, live: false,
    personas: [{ id: "sonia", name: "Sonia", available: true }], persona: "sonia",
    setStatus: value => { status = value; }, setProviderReady: value => { ready = value; }, setSettlingSession: value => { settling = value; },
    setOpeningMic: () => {}, setLive: () => {}, setMuted: () => {}, setChangingMic: () => {}, setMic: () => {}, setChecking: () => {},
    openMicrophone: async () => ({ ok: true, deviceId: "", stop() {} }),
    loadSdk: async () => ({ createNuanceConversation: opts => { conversation.connect = () => opts.token(); return conversation; } }),
    callHeaders: () => ({}), fetch: () => { requests++; return fetchPromise; }, releaseServerCall: async () => false,
  };
  const api = new Function(...Object.keys(context), `${js}; return { start, hangUp, checkStatus };`)(...Object.values(context));
  const pending = api.start();
  while (!mintPending.current) await Promise.resolve();
  assert.equal(requests, 1); assert.equal(settling, true);
  assert.equal(context.statusRequest.current, 1, "older readiness checks cannot re-enable start after mint begins");
  await api.hangUp();
  assert.equal(ready, false); assert.match(status, /still pending/);
  await api.checkStatus(); assert.equal(requests, 1, "status must not be treated as final while mint is in flight");
  resolveFetch({ ok: true, json: async () => ({ token: "fixture" }) });
  await pending;
  assert.equal(settling, false); assert.equal(ready, false); assert.match(status, /Check key and call status/);
});

test("a completed video session cannot start again without rechecking provider status", async () => {
  let status = "", ready = true;
  const context = { generation: { current: 0 }, conversationRef: { current: { disconnect: async () => {} } }, mintOnce: { current: true }, tokenIssued: { current: true }, mintPending: { current: false }, setProviderReady: value => { ready = value; }, setStatus: value => { status = value; }, setOpeningMic: () => {}, setLive: () => {}, setMuted: () => {}, setChangingMic: () => {}, setMic: () => {} };
  const code = ts.transpileModule(`const target = ${find("hangUp")};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const hangUp = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
  await hangUp(); assert.equal(ready, false); assert.match(status, /Check key and call status/);
});
