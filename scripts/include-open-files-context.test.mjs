import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("includeOpenFilesInContext is wired into projectContext through policy-validated knowledge helper", async () => {
  const [knowledge, commandApp, firstSteps] = await Promise.all([
    readFile("src/lib/mind/knowledge.ts", "utf8"),
    readFile("src/components/mind/command-app.tsx", "utf8"),
    readFile("src/components/mind/first-steps.tsx", "utf8"),
  ]);

  // Helper exists and enforces all existing disclosure/policy caps
  assert.match(knowledge, /export async function includeOpenFilePassage\(/);
  const fnStart = knowledge.indexOf("export async function includeOpenFilePassage(");
  const fnEnd = knowledge.indexOf("export async function validateProjectPassages(");
  assert.ok(fnStart >= 0 && fnEnd > fnStart, "includeOpenFilePassage precedes validateProjectPassages");
  const helper = knowledge.slice(fnStart, fnEnd);
  assert.match(helper, /effectiveContextPolicy\(chat\)\.projectDocuments/);
  assert.match(helper, /candidate\.projectId === chat\.projectId/);
  assert.match(helper, /!candidate\.archived && !candidate\.retrievalDisabled/);
  assert.match(helper, /MAX_PROJECT_PASSAGES/);
  assert.match(helper, /MAX_PROJECT_CONTEXT_CHARS/);
  assert.match(helper, /sha256\(file\.text\)/);
  assert.match(helper, /validatedPdfEvidence\(/);

  // command-app.tsx imports and invokes helper in deliver() before chatTurnBody()
  assert.match(commandApp, /import\s*\{[^}]*\bincludeOpenFilePassage\b[^}]*\}\s*from\s*"@\/lib\/mind\/knowledge"/);
  assert.match(commandApp, /if\s*\(includeOpenFilesInContext && openFileId\)\s*\{\s*projectContext = await includeOpenFilePassage\(source, chat, openFileId, projectContext\);/);
  const callIdx = commandApp.indexOf("includeOpenFilePassage(source, chat, openFileId, projectContext)");
  const bodyIdx = commandApp.indexOf("body: chatTurnBody({");
  assert.ok(callIdx >= 0 && bodyIdx > callIdx, "open file passage is attached before chatTurnBody builds request payload");

  // UI toggle in first-steps.tsx remains wired
  assert.match(firstSteps, /Include open files in context/);
  assert.match(firstSteps, /checked=\{includeOpenFiles\}/);
  assert.match(firstSteps, /onToggleIncludeOpenFiles\?\.\(\)/);
});
