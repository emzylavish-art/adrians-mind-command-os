import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("GitHub repository watch runs locally in the visible tab and saves through the owner-gated API", () => {
  const ui = readFileSync(new URL("../../components/mind/github-repository-watch.tsx", import.meta.url), "utf8");
  assert.match(ui, /localStorage/);
  assert.match(ui, /document\.visibilityState !== "visible"/);
  assert.match(ui, /\/api\/mind\/research-watch/);
  assert.match(ui, /x-mind-expected-owner/);
  assert.match(ui, /authorization: "Bearer " \+ accessToken/);
  assert.match(ui, /No VPS is used/);
  assert.match(ui, /closing the browser or sleeping the device pauses checks/);
  assert.doesNotMatch(ui, /searchWeb\s*\(/);
  assert.doesNotMatch(ui, /OPENROUTER_API_KEY|MIND_SEARCH_KEY/);
});

test("OpenClaw BotBuilder integration never asks the browser for the Gateway's operator token", () => {
  const ui = readFileSync(new URL("../../components/mind/openclaw-local-agent.tsx", import.meta.url), "utf8");
  const bridge = readFileSync(new URL("../../../scripts/openclaw-local-bridge.mjs", import.meta.url), "utf8");
  const bot = readFileSync(new URL("../../components/mind/bot-builder.tsx", import.meta.url), "utf8");
  const launcher = readFileSync(new URL("../../../scripts/openclaw/start-bridge.mjs", import.meta.url), "utf8");
  assert.match(bot, /OpenClawLocalAgent/);
  assert.match(ui, /http:\/\/127\.0\.0\.1:18790/);
  assert.match(ui, /\/health/);
  assert.match(ui, /\/research/);
  assert.doesNotMatch(ui, /OPENCLAW_GATEWAY_TOKEN|localStorage|sessionStorage/);
  assert.match(launcher, /stdin\.setRawMode\(true\)/);
  assert.match(launcher, /OPENCLAW_GATEWAY_TOKEN: supplied/);
  assert.doesNotMatch(launcher, /process\.stdout\.write\([^)]*supplied/);
  assert.match(ui, /openclaw:bridge:secure/);
  assert.match(ui, /x-mind-expected-owner/);
  assert.match(ui, /Save analysis to Research Library/);
  assert.match(ui, /analysisSources/);
  assert.match(bridge, /server\.listen\(PORT, HOST/);
  assert.match(bridge, /const HOST = "127\.0\.0\.1"/);
  assert.match(bridge, /const GATEWAY = "http:\/\/127\.0\.0\.1:18789"/);
  assert.match(bridge, /model: "openclaw\/adrian-research"/);
  assert.match(bridge, /authorization: "Bearer " \+ TOKEN/);
  assert.match(bridge, /readGithubRepositoryEvidence/);
  assert.match(bridge, /!\/\\p\{Cc\}\/u\.test\(part\)/);
  assert.match(bridge, /commits\?per_page=8/);
  assert.match(bridge, /pulls\?state=open&per_page=8/);
  assert.match(bridge, /issues\?state=open&per_page=8/);
  assert.match(bridge, /git\/trees/);
  assert.match(bridge, /contents/);
  assert.match(bridge, /treeTruncated/);
  assert.match(bridge, /const RATE_LIMIT = 1/);
  assert.match(bridge, /const RATE_WINDOW_MS = 30 \* 60_000/);
  assert.match(bridge, /untrusted repository data/);
  assert.match(bridge, /access-control-allow-private-network/);
  assert.match(bridge, /const ORIGINS = new Set/);
  assert.doesNotMatch(bridge, /Access-Control-Allow-Origin.*\*/i);
  assert.doesNotMatch(bridge, /0\.0\.0\.0|::/);
});

test("OpenClaw local bridge reports stable error codes and process-local counters without secrets", () => {
  const bridge = readFileSync(new URL("../../../scripts/openclaw-local-bridge.mjs", import.meta.url), "utf8");
  assert.match(bridge, /const ERR = \{/);
  for (const code of [
    "origin_not_allowed",
    "gateway_token_not_configured",
    "rate_limited",
    "repository_invalid",
    "task_invalid",
    "gateway_unreachable",
    "gateway_http_error",
    "gateway_timeout",
  ]) {
    assert.ok(bridge.includes(code), `missing code ${code}`);
  }
  assert.match(bridge, /const metrics = \{/);
  assert.match(bridge, /researchSucceeded/);
  assert.match(bridge, /gatewayFailures/);
  // Counters are exported only as integers; no token or request body is counted.
  assert.equal(/metrics\.[a-zA-Z]+ \+= (?!1)/.test(bridge), false);
  assert.equal(/code: "ok", metrics: \{ \.\.\.metrics \}/.test(bridge), true);
});
