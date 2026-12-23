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
    name: "Bounded bot", instructions: "Read only", tools: ["list_projects", "delegate"], maxConcurrentRuns: 3, maxDelegatedChildren: 1,
  }, NOW);
  assert.ok(created.ok);
  if (!created.ok) return;
  const markup = renderToStaticMarkup(createElement(BotBuilder, { ws: created.ws, setWs: () => {} }));
  assert.match(markup, /up to 3 active runs/);
  assert.match(markup, /up to 1 delegated child run/);
});

test("bot editor exposes only bounded concurrency choices and preserves the saved limit", () => {
  assert.match(source, /aria-label="Maximum concurrent runs"/);
  assert.match(source, /Array\.from\(\{ length: MAX_AGENT_CONCURRENT_RUNS \}/);
  assert.match(source, /maxConcurrentRuns: Number\(event\.target\.value\)/);
  assert.match(source, /maxConcurrentRuns: bot\.maxConcurrentRuns \?\? 1/);
  assert.match(source, /up to \{bot\.maxConcurrentRuns\} active run/);
  assert.match(source, /aria-label="Maximum delegated child runs"/);
  assert.match(source, /Array\.from\(\{ length: MAX_AGENT_DELEGATED_CHILDREN \}/);
  assert.match(source, /maxDelegatedChildren: Number\(event\.target\.value\)/);
  assert.match(source, /maxDelegatedChildren: bot\.maxDelegatedChildren \?\? MAX_AGENT_DELEGATED_CHILDREN/);
  assert.match(source, /up to \$\{bot\.maxDelegatedChildren\} delegated child run/);
  assert.match(source, /Caps the child runs created by one delegation step/);
  assert.match(source, /Extra work stays queued until a slot is free/);
});
