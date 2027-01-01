import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTrimmedHarnessEnv,
  classifyClaudeAuthOutput,
  classifyCodexLoginOutput,
  isLocalHarnessHostAvailable,
  probeInstalledHarnesses,
} from "./subscription-harnesses.ts";

test("classifiers categorize codex and claude status outputs without keeping raw text", () => {
  assert.equal(classifyCodexLoginOutput(0, "Logged in using ChatGPT"), "signed_in");
  assert.equal(classifyCodexLoginOutput(0, "Logged in using API key sk-123"), "api_key_only");
  assert.equal(classifyCodexLoginOutput(1, "Not logged in"), "signed_out");
  assert.equal(classifyClaudeAuthOutput(0, '{"loggedIn":true,"email":"a@b.c"}'), "signed_in");
  assert.equal(classifyClaudeAuthOutput(0, '{"loggedIn":false}'), "signed_out");
});

test("buildTrimmedHarnessEnv strips all API keys and secrets", () => {
  const trimmed = buildTrimmedHarnessEnv({
    HOME: "/home/u",
    PATH: "/usr/bin",
    OPENAI_API_KEY: "sk-secret",
    GEMINI_API_KEY: "AIzaSecret",
    AWS_SECRET_ACCESS_KEY: "nope",
  });
  assert.equal(trimmed.HOME, "/home/u");
  assert.equal(trimmed.OPENAI_API_KEY, undefined);
  assert.equal(trimmed.GEMINI_API_KEY, undefined);
  assert.equal(trimmed.AWS_SECRET_ACCESS_KEY, undefined);
});

test("isLocalHarnessHostAvailable returns false on Vercel serverless", () => {
  assert.equal(isLocalHarnessHostAvailable({ VERCEL: "1" }), false);
  assert.equal(isLocalHarnessHostAvailable({}), true);
});

test("probeInstalledHarnesses classifies mock runner results and official API presets", async () => {
  const results = await probeInstalledHarnesses(async (binary) => {
    if (binary === "codex") return { exitCode: 0, stdout: "Logged in using ChatGPT" };
    if (binary === "claude") return { exitCode: 0, stdout: '{"loggedIn":false}' };
    return { exitCode: 127, stdout: "", notFound: true };
  });
  const byId = Object.fromEntries(results.map((r) => [r.id, r]));
  assert.equal(byId.codex.status, "signed_in");
  assert.equal(byId.claude.status, "signed_out");
  assert.equal(byId.gemini.status, "missing");
  assert.equal(byId.xai.status, "api_preset");
  assert.equal(byId.deepseek.status, "api_preset");
});
