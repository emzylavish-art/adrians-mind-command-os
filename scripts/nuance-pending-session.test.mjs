import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const safePreflight = () => ({ snapshot: () => ({ opening: false, pendingShutdown: false }), open: async () => ({ ok: true, deviceId: "" }), release: () => true });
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
    nuanceMicrophonePreflight: safePreflight(), generation, mintOnce, tokenIssued, mintPending, conversationRef, endingRef: { current: false }, micShutdownUnconfirmed: { current: false }, statusRequest: { current: 0 },
    props: { halted: false }, providerReady: true, saving: { current: false }, live: false,
    personas: [{ id: "sonia", name: "Sonia", available: true }], persona: "sonia",
    setStatus: value => { status = value; }, setProviderReady: value => { ready = value; }, setSettlingSession: value => { settling = value; },
    setOpeningMic: () => {}, setLive: () => {}, setMuted: () => {}, setChangingMic: () => {}, setMic: () => {}, setChecking: () => {}, setEndingCall: () => {},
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
  const context = { nuanceMicrophonePreflight: safePreflight(), generation: { current: 0 }, conversationRef: { current: { disconnect: async () => {} } }, mintOnce: { current: true }, tokenIssued: { current: true }, mintPending: { current: false }, endingRef: { current: false }, micShutdownUnconfirmed: { current: false }, setEndingCall: () => {}, setProviderReady: value => { ready = value; }, setStatus: value => { status = value; }, setOpeningMic: () => {}, setLive: () => {}, setMuted: () => {}, setChangingMic: () => {}, setMic: () => {} };
  const code = ts.transpileModule(`const target = ${find("hangUp")};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const hangUp = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
  await hangUp(); assert.equal(ready, false); assert.match(status, /Check key and call status/);
});

test("disconnecting blocks status checks and does not claim the microphone is off prematurely", async () => {
  let resolve; const wait = new Promise(r => { resolve = r; });
  let status = "", mic = "", ending = false, calls = 0;
  const context = { nuanceMicrophonePreflight: safePreflight(), generation: { current: 0 }, conversationRef: { current: { disconnect: () => wait } }, mintOnce: { current: true }, tokenIssued: { current: true }, mintPending: { current: false }, endingRef: { current: false }, micShutdownUnconfirmed: { current: false }, setEndingCall: value => { ending = value; }, setProviderReady: () => {}, setStatus: value => { status = value; }, setOpeningMic: () => {}, setLive: () => {}, setMuted: () => {}, setChangingMic: () => {}, setMic: value => { mic = value; }, fetch: () => { calls++; } };
  const both = ts.transpileModule(`${find("hangUp")}\n${find("checkStatus")}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const api = new Function(...Object.keys(context), `${both}; return { hangUp, checkStatus };`)(...Object.values(context));
  const pending = api.hangUp();
  assert.equal(ending, true); assert.match(mic, /shutdown is in progress/);
  await api.checkStatus(); assert.equal(calls, 0); assert.match(status, /still disconnecting/);
  await api.hangUp(); // Repeated cleanup must not invalidate the pending completion.
  resolve(); await pending;
  assert.equal(ending, false); assert.equal(mic, "Microphone is off."); assert.match(status, /Check key and call status/);
});

test("failed local disconnect reports both local and server outcomes accurately", async () => {
  for (const serverEnded of [true, false]) {
    let mic = "", status = "", ready = true;
    const context = { nuanceMicrophonePreflight: safePreflight(), generation: { current: 0 }, conversationRef: { current: { id: "call", disconnect: async () => { throw Error("failure"); } } }, mintOnce: { current: true }, tokenIssued: { current: true }, mintPending: { current: false }, endingRef: { current: false }, micShutdownUnconfirmed: { current: false }, setEndingCall: () => {}, setProviderReady: value => { ready = value; }, setStatus: value => { status = value; }, setOpeningMic: () => {}, setLive: () => {}, setMuted: () => {}, setChangingMic: () => {}, setMic: value => { mic = value; }, releaseServerCall: async () => serverEnded };
    const code = ts.transpileModule(`const target = ${find("hangUp")};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const hangUp = new Function(...Object.keys(context), `${code}; return target;`)(...Object.values(context));
    await hangUp();
    assert.match(mic, /shutdown could not be confirmed/);
    assert.match(status, serverEnded ? /server accepted the end request, but local disconnect could not be confirmed/ : /Local disconnect and the provider call ending could not be confirmed/);
    assert.doesNotMatch(status, /connection closed|call disconnected|call ended\./i);
    assert.equal(ready, false);
    await hangUp();
    assert.match(mic, /shutdown could not be confirmed/, "repeated cleanup must not claim an uncertain microphone is off");
    context.conversationRef.current = { disconnect: async () => {} };
    await hangUp();
    assert.match(mic, /shutdown could not be confirmed/, "disconnecting a later call cannot confirm an earlier microphone stopped");
  }
});

test("cancelled delayed permission releases its tracks and never creates a video session", async () => {
  let resolve; const permission = new Promise(r => { resolve = r; });
  let releases = 0, sessions = 0;
  const context = {
    nuanceMicrophonePreflight: { snapshot: () => ({ opening: false, pendingShutdown: false }), open: () => permission, release: () => { releases++; return false; } },
    generation: { current: 0 }, mintOnce: { current: false }, tokenIssued: { current: false }, mintPending: { current: false }, conversationRef: { current: null }, endingRef: { current: false }, micShutdownUnconfirmed: { current: false },
    props: { halted: false }, providerReady: true, saving: { current: false }, live: false, personas: [{ id: "sonia", name: "Sonia", available: true }], persona: "sonia",
    setStatus: () => {}, setOpeningMic: () => {}, setLive: () => {}, setMuted: () => {}, setChangingMic: () => {}, setMic: () => {},
    loadSdk: async () => { sessions++; throw Error("must not create session"); },
  };
  const api = new Function(...Object.keys(context), `${js}; return { start, hangUp };`)(...Object.values(context));
  const pending = api.start(); await api.hangUp(); resolve({ ok: true, deviceId: "device" }); await pending;
  assert.equal(releases, 1); assert.equal(sessions, 0);
});
