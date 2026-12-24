import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../src/components/mind/chat-retry-review.tsx", import.meta.url), "utf8");
const ast = ts.createSourceFile("review.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function get(name) { const node = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === name); assert.ok(node); return node.getText(ast).replace(/^export\s+/, ""); }
const js = ts.transpileModule(["retryReviewTarget", "retryTargetMatches"].map(get).join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const { retryReviewTarget, retryTargetMatches } = new Function(`${js}; return { retryReviewTarget, retryTargetMatches };`)();
const user = { id: "user-1", role: "user", content: "original request", at: "", delivery: "unconfirmed", deliveryOperationId: "op-1" };
const error = { id: "error-1", role: "assistant", kind: "error", content: "not completed", at: "" };

test("only the latest error directly after a user message is eligible", () => {
  const messages = [user, error];
  assert.ok(retryReviewTarget("chat", messages, error.id));
  assert.equal(retryReviewTarget("chat", [...messages, { ...user, id: "newer" }], error.id), null);
  assert.equal(retryReviewTarget("chat", [error], error.id), null);
  assert.equal(retryReviewTarget("chat", [{ ...user, role: "assistant" }, error], error.id), null);
  assert.equal(retryReviewTarget("chat", [user, { ...error, kind: undefined }], error.id), null);
  assert.equal(retryReviewTarget("", messages, error.id), null);
});

test("confirmation rejects changed chat, error, request, operation, attachments and history", () => {
  const messages = [user, error]; const target = retryReviewTarget("chat", messages, error.id);
  assert.equal(retryTargetMatches("chat", messages, target), true);
  assert.equal(retryTargetMatches("other", messages, target), false);
  assert.equal(retryTargetMatches(null, messages, target), false);
  assert.equal(retryTargetMatches("chat", [{ ...user, content: "changed" }, error], target), false);
  assert.equal(retryTargetMatches("chat", [{ ...user, deliveryOperationId: "other" }, error], target), false);
  assert.equal(retryTargetMatches("chat", [{ ...user, images: [{ name: "new.png" }] }, error], target), false);
  assert.equal(retryTargetMatches("chat", [user, { ...error, content: "different" }], target), false);
  assert.equal(retryTargetMatches("chat", [user, error, { ...error, id: "other" }], target), false);
});

test("integration rechecks current workspace before calling the shared retry control", () => {
  const app = readFileSync(new URL("../src/components/mind/command-app.tsx", import.meta.url), "utf8");
  const pane = readFileSync(new URL("../src/components/mind/chat-pane.tsx", import.meta.url), "utf8");
  assert.match(app, /retryTargetMatches\(activeId, wsRef\.current\.chats\.find\(chat => chat\.id === activeId\)\?\.messages \?\? \[\], target\)/);
  assert.match(pane, /<ChatRetryReview key=/);
  assert.doesNotMatch(pane, /onClick=\{onRetry\}>Retry/);
  assert.match(source, /cannot guarantee that an earlier provider or tool action did not already happen/);
  assert.match(source, /submittedRef\.current = true/);
});
