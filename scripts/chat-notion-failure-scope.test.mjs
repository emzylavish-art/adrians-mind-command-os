import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const file = ts.createSourceFile("command-app.tsx", readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let fn;
function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === "askNotion") fn = node; if (!fn) ts.forEachChild(node, visit); }
visit(file); assert.ok(fn);
const js = ts.transpileModule(`const target = ${fn.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

test("late Notion failures cannot surface retry controls after the original scope changes", async () => {
  for (const scenario of ["same", "workspace-changed", "disconnected", "chat-deleted", "owner-changed"]) {
    let rejectRequest;
    const response = new Promise((_, reject) => { rejectRequest = reject; });
    const turnOwner = { current: "owner" }, notionEpoch = { current: 0 };
    const wsRef = { current: { chats: [{ id: "chat", notionWorkspaceId: "workspace" }] } };
    const failures = [], busy = [];
    const context = {
      turnOwner, draftOwner: "owner", wsRef, notionEpoch,
      notionSearchRequest: { current: { picker: 0 } }, currentVoiceScope: { current: "chat" },
      setBusy: value => busy.push(value), setError: () => {}, notionCommand: () => response,
      emitFailure: (...args) => { failures.push(args); return true; }, mountFailure: (failure, retry) => ({ ...failure, retry }),
    };
    const run = new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context));
    const request = run({ id: "chat", notionWorkspaceId: "workspace" }, "read this page", false, null, "workspace");
    if (scenario === "workspace-changed") wsRef.current.chats[0].notionWorkspaceId = "other";
    if (scenario === "disconnected") notionEpoch.current++;
    if (scenario === "chat-deleted") wsRef.current.chats = [];
    if (scenario === "owner-changed") turnOwner.current = "other";
    rejectRequest(Error("connection lost")); await request;
    if (scenario === "same") {
      assert.equal(failures.length, 1); assert.match(failures[0][1].message, /No write was confirmed/);
      assert.equal(typeof failures[0][1].retry, "function"); assert.deepEqual(busy, [true, false]);
    } else assert.equal(failures.length, 0, scenario);
  }
});

test("a failed workspace discovery still reports its error when no workspace was selected", async () => {
  const failures = [];
  const context = {
    turnOwner: { current: "owner" }, draftOwner: "owner", wsRef: { current: { chats: [{ id: "chat", notionWorkspaceId: null }] } },
    notionEpoch: { current: 0 }, notionSearchRequest: { current: { picker: 0 } }, currentVoiceScope: { current: "chat" },
    setBusy: () => {}, setError: () => {}, listNotionWorkspaces: async () => { throw Error("connection lost"); },
    emitFailure: (...args) => { failures.push(args); return true; }, mountFailure: (failure, retry) => ({ ...failure, retry }),
  };
  const run = new Function(...Object.keys(context), `${js}; return target;`)(...Object.values(context));
  await run({ id: "chat", notionWorkspaceId: null }, "find page");
  assert.equal(failures.length, 1); assert.match(failures[0][1].message, /Notion could not be reached/);
});
