import assert from "node:assert/strict";
import test from "node:test";
import {
  applyComposerTriggerSelection,
  detectComposerTrigger,
  filterComposerTriggers,
} from "./composer-triggers.ts";

test("detectComposerTrigger detects /vercel and @drive but ignores URLs and emails", () => {
  const slash = detectComposerTrigger("Deploy this /ver", "Deploy this /ver".length);
  assert.deepEqual(slash, { mode: "slash", query: "ver", start: 12, end: 16 });

  const mention = detectComposerTrigger("Sync with @dri", "Sync with @dri".length);
  assert.deepEqual(mention, { mode: "mention", query: "dri", start: 10, end: 14 });

  assert.equal(detectComposerTrigger("Visit https://adrians-mind.vercel.app/home", 42), null);
  assert.equal(detectComposerTrigger("Contact adrien@example.com", 26), null);
});

test("filterComposerTriggers matches /vercel skills and @Google Drive mentions in priority order", () => {
  const vercelMatches = filterComposerTriggers("slash", "vercel");
  assert.ok(vercelMatches.length >= 3);
  assert.equal(vercelMatches[0]?.label, "/vercel-agent");
  assert.ok(vercelMatches.some((item) => item.label === "/vercel-cli"));
  assert.ok(vercelMatches.some((item) => item.label === "/vercel-connect"));

  const driveMatches = filterComposerTriggers("mention", "drive");
  assert.equal(driveMatches[0]?.label, "@Google Drive");
});

test("applyComposerTriggerSelection replaces only the active token and preserves surrounding text", () => {
  const source = "Please check /ver now";
  const match = detectComposerTrigger(source, 17);
  assert.ok(match);
  const items = filterComposerTriggers(match.mode, match.query);
  const applied = applyComposerTriggerSelection(source, match, items[0]!);
  assert.equal(applied.nextText, "Please check /vercel-agent  now");
  assert.equal(applied.nextCursor, "Please check /vercel-agent ".length);
});
