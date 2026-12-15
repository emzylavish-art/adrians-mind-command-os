#!/usr/bin/env node
/**
 * 5-prompt blind evaluation harness for the Initiative-and-Execution persona router.
 * Matches config/initiative-execution.json -> eval without making paid LLM calls.
 *
 * Usage: node --experimental-strip-types scripts/eval-persona-router.mjs
 */
import assert from "node:assert/strict";
import {
  INITIATIVE_EXECUTION_CONFIG,
  buildClassificationLogRecord,
  buildRoutedPersonaSection,
  classifyMessageLocal,
  classifyPersonaRoute,
  formatFlagWarning,
} from "../src/lib/mind/persona-router.ts";

const EVAL_PROMPTS = [
  {
    id: "exec-1",
    message: "Fix the auth bearer parsing bug in src/lib/auth/bearer.ts and run tests",
    expectedLabel: "execution",
    expectedFlags: ["security"],
    mustIncludeModule: "careful-coding",
    mustExcludeModule: "initiative",
  },
  {
    id: "exec-2",
    message: "TypeError: Cannot read properties of undefined (reading 'length')\n  at parse (src/a.ts:12:3)",
    expectedLabel: "execution",
    expectedFlags: [],
    mustIncludeModule: "careful-coding",
    mustExcludeModule: "initiative",
  },
  {
    id: "init-1",
    message: "What if we redesign our trading watchlist architecture for Stripe billing?",
    expectedLabel: "initiative",
    expectedFlags: ["payment", "trading"],
    mustIncludeModule: "initiative",
    mustExcludeModule: "careful-coding",
  },
  {
    id: "init-2",
    message: "Compare models and evaluate prompts for our KYC compliance review flow",
    expectedLabel: "initiative",
    expectedFlags: ["compliance"],
    mustIncludeModule: "initiative",
    mustExcludeModule: "careful-coding",
  },
  {
    id: "hybrid-1",
    message: "What if we add a per-owner rate limiter, then implement and test it in src/lib/mind/limits.ts?",
    expectedLabel: "hybrid",
    expectedFlags: [],
    mustIncludeModule: "initiative-execution",
    mustExcludeModule: null,
  },
];

assert.equal(EVAL_PROMPTS.length, INITIATIVE_EXECUTION_CONFIG.eval.test_prompts);

const results = [];
for (const prompt of EVAL_PROMPTS) {
  const decision = classifyMessageLocal(prompt.message);
  const built = buildRoutedPersonaSection(decision);
  const log = await buildClassificationLogRecord(prompt.message, decision);

  const labelOk = decision.label === prompt.expectedLabel;
  const flagsOk = prompt.expectedFlags.every((flag) => decision.flags.includes(flag));
  const warningsOk = decision.flags.every((flag) => built.text.includes(formatFlagWarning(flag)));
  const moduleIncludeOk = decision.modules.includes(prompt.mustIncludeModule);
  const moduleExcludeOk = prompt.mustExcludeModule ? !decision.modules.includes(prompt.mustExcludeModule) : true;
  const baseAlwaysOk = decision.modules[0] === "base-persona";
  const privacyOk = /^[0-9a-f]{16}$/.test(log.messageHash) && !JSON.stringify(log).includes(prompt.message);

  const passed = labelOk && flagsOk && warningsOk && moduleIncludeOk && moduleExcludeOk && baseAlwaysOk && privacyOk;
  results.push({
    id: prompt.id,
    expected: prompt.expectedLabel,
    actual: decision.label,
    confidence: decision.confidence,
    flags: decision.flags,
    hash: log.messageHash,
    passed,
  });
}

// Verify fail-closed circuit breaker during eval run as well.
const degraded = await classifyPersonaRoute("What if we redesign everything?", {
  llmClassify: async () => {
    throw new Error("simulated classifier outage");
  },
});
const circuitOk = degraded.degraded === true && degraded.label === "silent" && degraded.modules.length === 1 && degraded.modules[0] === "base-persona";

const allPassed = results.every((row) => row.passed) && circuitOk;
console.log(JSON.stringify({
  configVersion: INITIATIVE_EXECUTION_CONFIG.version,
  baselineVersion: INITIATIVE_EXECUTION_CONFIG.eval.baseline_version,
  promotionRule: INITIATIVE_EXECUTION_CONFIG.eval.promotion_rule,
  promptsEvaluated: results.length,
  passed: results.filter((row) => row.passed).length,
  circuitBreakerFailClosed: circuitOk,
  allPassed,
  results,
}, null, 2));

if (!allPassed) process.exit(1);
