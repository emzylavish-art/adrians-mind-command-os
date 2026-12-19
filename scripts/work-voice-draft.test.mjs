import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/components/mind/build-workspace.tsx", import.meta.url), "utf8");
test("a hosted voice transcript cannot silently replace an existing coding task", () => {
  const start = source.indexOf('if (runtimeChoice && runtimeChoice === companion.hostedBuild?.id) {', source.indexOf('async function submitVoice()'));
  const end = source.indexOf('    const instructions =', start);
  assert.ok(start >= 0 && end > start);
  const hosted = source.slice(start, end);
  assert.match(hosted, /if \(prompt\.trim\(\)\) \{ setNotice\("Your current Coding task was kept\.[^"]*"\); return; \}/);
  assert.match(hosted, /setPrompt\(transcript\.trim\(\)\)/);
  assert.ok(hosted.indexOf('if (prompt.trim())') < hosted.indexOf('setPrompt(transcript.trim())'));
});
