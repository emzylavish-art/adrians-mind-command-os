import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { addCustomAgent } from "../../lib/mind/fleet.ts";
import { emptyWorkspace } from "../../lib/mind/workspace.ts";
import { BotBuilder } from "./bot-builder.tsx";

const NOW = "2026-12-16T12:00:00.000Z";
const source = readFileSync(new URL("./bot-builder.tsx", import.meta.url), "utf8");

test("bot card renders the saved concurrent-run limit", () => {
  const created = addCustomAgent(emptyWorkspace(), {
    name: "Bounded bot", instructions: "Read only", tools: ["list_projects"], maxConcurrentRuns: 3,
  }, NOW);
  assert.ok(created.ok);
  if (!created.ok) return;
  const markup = renderToStaticMarkup(createElement(BotBuilder, { ws: created.ws, setWs: () => {} }));
  assert.match(markup, /up to 3 active runs/);
});

test("bot editor exposes only bounded concurrency choices and preserves the saved limit", () => {
  assert.match(source, /aria-label="Maximum concurrent runs"/);
  assert.match(source, /Array\.from\(\{ length: MAX_AGENT_CONCURRENT_RUNS \}/);
  assert.match(source, /maxConcurrentRuns: Number\(event\.target\.value\)/);
  assert.match(source, /maxConcurrentRuns: bot\.maxConcurrentRuns \?\? 1/);
  assert.match(source, /up to \{bot\.maxConcurrentRuns\} active run/);
  assert.match(source, /Extra work stays queued until a slot is free/);
});
