import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const file = ts.createSourceFile("command-app.tsx", readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let fn; function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "runWebResearch") fn = node; if (!fn) ts.forEachChild(node, visit); } visit(file); assert.ok(fn);
const js = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

test("a lost research response does not claim that server-side citations were never saved", async () => {
  for (const scenario of ["same-owner", "owner-changed", "chat-deleted"]) {
    let rejectFetch; const response = new Promise((_, reject) => { rejectFetch = reject; });
    const turnOwner = { current: "owner" }, wsRef = { current: { chats: [{ id: "chat" }] } }, failures = [], records = [], notes = [], busy = [];
    const context = { turnOwner, draftOwner: "owner", wsRef, setBusy: value => busy.push(value), setError: () => {}, searchWeb: () => response, researchFreeOnly: false, reportFailure: (...args) => failures.push(args), recordToolTurn: (...args) => records.push(args), setResearchNote: value => notes.push(value), setResearchCitations: () => {}, setResearchReportQuestion: () => {}, setNotice: () => {} };
    const run = new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context));
    const promise = run({ id: "chat", projectId: null, temporary: false }, "question", "chat", "operation");
    if (scenario === "owner-changed") turnOwner.current = "other";
    if (scenario === "chat-deleted") wsRef.current.chats = [];
    rejectFetch(Error("connection lost")); await promise;
    if (scenario === "same-owner") {
      assert.equal(records.length, 1); assert.equal(failures.length, 1); assert.equal(notes.length, 1);
      assert.match(records[0][2], /outcome|response could not be confirmed/i);
      assert.match(records[0][2], /citations may have been saved/);
      assert.doesNotMatch(records[0][2], /No citations were created/);
      assert.equal(failures[0][6].outcome, "unknown"); assert.deepEqual(busy, [true, false]);
    } else { assert.equal(records.length, 0); assert.equal(failures.length, 0); assert.equal(notes.length, 0); }
  }
});
