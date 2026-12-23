import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { companionStatusLabel, parseCompanionStatus } from "../src/components/mind/companion-presentation.ts";

const agent = { id: "pc", label: "Computer", lastSeenAt: "2026-01-01T00:00:00Z" };
test("companion status distinguishes checking, unavailable and reported presence", () => {
  assert.equal(companionStatusLabel({}).badge, "Checking status");
  for (const [http, body] of [[false, { ok: true, agents: [agent], onlineAgentIds: ["pc"] }], [true, null], [true, { ok: false }], [true, { ok: true, agents: [], onlineAgentIds: ["pc"] }], [true, { ok: true, agents: [agent], onlineAgentIds: "pc" }], [true, { ok: true, agents: [{}], onlineAgentIds: [] }], [true, { ok: true, agents: [], onlineAgentIds: [], hostedBuild: { ready: true } }], [true, { ok: true, agents: [], onlineAgentIds: [], hostedBuild: { id: "worker", label: "Worker", online: false, ready: true } }]]) {
    const result = companionStatusLabel(parseCompanionStatus(http, body)); assert.equal(result.badge, "Status unavailable"); assert.equal(result.online, false);
  }
  const offline = companionStatusLabel(parseCompanionStatus(true, { ok: true, agents: [agent], onlineAgentIds: [] }));
  assert.equal(offline.badge, "No agent reported online"); assert.match(offline.detail, /last check/);
  const online = companionStatusLabel(parseCompanionStatus(true, { ok: true, agents: [agent], onlineAgentIds: ["pc"] }));
  assert.equal(online.badge, "Reported online"); assert.equal(online.online, true); assert.match(online.detail, /Availability may change/);
});

test("late or failed companion checks cannot restore an older connected snapshot", async () => {
  const file = ts.createSourceFile("build-workspace.tsx", readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "refreshCompanion") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const js = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const resolvers = [], states = [];
  const context = { companionRequest: { current: 0 }, props: { ownerId: "owner" }, mounted: { current: true }, planOwner: { current: "owner" }, parseCompanionStatus, setCompanion: value => states.push(value), fetch: () => new Promise(resolve => resolvers.push(resolve)) };
  const refresh = new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context));
  const first = refresh(), second = refresh();
  resolvers[1]({ ok: false, json: async () => ({ ok: true, agents: [agent], onlineAgentIds: ["pc"] }) }); await second;
  resolvers[0]({ ok: true, json: async () => ({ ok: true, agents: [agent], onlineAgentIds: ["pc"] }) }); await first;
  assert.equal(states.length, 1); assert.equal(companionStatusLabel(states[0]).badge, "Status unavailable");
  const third = refresh(); context.planOwner.current = "other"; resolvers[2]({ ok: true, json: async () => ({ ok: true, agents: [agent], onlineAgentIds: ["pc"] }) }); await third;
  assert.equal(states.length, 1, "the old owner cannot update the new owner's status");
});

test("unknown companion status cannot silently choose the default Build runtime", () => {
  const file = ts.createSourceFile("build-workspace.tsx", readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "runBuild") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const guard = fn.body.statements.find(node => ts.isIfStatement(node) && node.expression.getText(file) === "!selectedBuffer && !runtimeChoice && companion.ok !== true"); assert.ok(guard);
  const js = ts.transpileModule(`const target = () => { ${guard.getText(file)} return "continue"; };`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const [selectedBuffer, runtimeChoice, ok, blocked] of [[null, "", undefined, true], [null, "", false, true], [null, "", true, false], [null, "hosted", false, false], [{ workspace: "pc" }, "", false, false]]) {
    let notice = ""; const flight = { current: true };
    const run = new Function("selectedBuffer", "runtimeChoice", "companion", "submittingBuild", "setNotice", `${js}; return target;`)(selectedBuffer, runtimeChoice, { ok }, flight, value => { notice = value; });
    const result = run();
    if (blocked) { assert.equal(result, undefined); assert.equal(flight.current, false); assert.match(notice, /explicitly select the intended runtime/); }
    else { assert.equal(result, "continue"); assert.equal(flight.current, true); }
  }
  assert.match(file.text, /Hosted worker status could not be confirmed/);
  assert.match(file.text, /No dedicated hosted coding worker was reported at the last check/);
});

test("a disappeared runtime remains visible and cannot silently dispatch as another target", () => {
  const file = ts.createSourceFile("build-workspace.tsx", readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "runBuild") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
  const guard = fn.body.statements.find(node => ts.isIfStatement(node) && node.expression.getText(file) === '!selectedBuffer && runtimeChoice && runtimeChoice !== "hosted" && runtimeChoice !== companion.hostedBuild?.id && !companion.onlineAgentIds?.includes(runtimeChoice)'); assert.ok(guard);
  const js = ts.transpileModule(`const target = () => { ${guard.getText(file)} return "continue"; };`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const [selectedBuffer, runtimeChoice, companion, blocked] of [[null, 'pc-old', {ok:false}, true], [null, 'pc-old', {ok:true,onlineAgentIds:['pc-new']}, true], [null, 'pc-old', {ok:true,onlineAgentIds:['pc-old']}, false], [null, 'hosted', {ok:false}, false], [null, 'worker', {ok:true,hostedBuild:{id:'worker'}}, false], [{workspace:'pc-old'}, 'pc-old', {ok:false}, false]]) {
    let notice = ''; const flight = {current:true}; const run = new Function('selectedBuffer','runtimeChoice','companion','submittingBuild','setNotice',`${js}; return target;`)(selectedBuffer,runtimeChoice,companion,flight,value=>{notice=value});
    assert.equal(run(), blocked ? undefined : 'continue'); assert.equal(flight.current, !blocked); if (blocked) assert.match(notice, /selected runtime is no longer confirmed/);
  }
  assert.match(file.text, /Selected runtime \{runtimeChoice\} · status unconfirmed/);
});
