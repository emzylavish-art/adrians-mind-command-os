import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  INITIATIVE_EXECUTION_CONFIG,
  ROUTER_CLASSIFIER_SYSTEM_PROMPT,
  assertFlagWarningsPresent,
  buildClassificationLogRecord,
  buildRoutedPersonaSection,
  classifyMessageLocal,
  classifyPersonaRoute,
  detectRiskFlags,
  formatFlagWarning,
  modulesForLabel,
  parseManualOverride,
} from "./persona-router.ts";
import { assembleTurn } from "./prompt.ts";
import { derivePriorPersonaLabels, recordRouterClassification } from "./persona-router.server.ts";
import { BUNDLED_SKILLS } from "./skill-catalog.generated.ts";
import { listInstructionMetadata } from "./skill-instructions.server.ts";

describe("initiative-execution config & skill catalog", () => {
  it("loads valid config with populated activation arrays and production guards", () => {
    assert.equal(INITIATIVE_EXECUTION_CONFIG.module, "initiative-execution");
    assert.equal(INITIATIVE_EXECUTION_CONFIG.load_order, 2);
    assert.equal(INITIATIVE_EXECUTION_CONFIG.position, "after_base_persona");
    assert.ok(INITIATIVE_EXECUTION_CONFIG.activation.router_signals.includes("hybrid"));
    assert.ok(INITIATIVE_EXECUTION_CONFIG.activation.semantic_patterns.includes("what if"));
    assert.ok(INITIATIVE_EXECUTION_CONFIG.activation.silent_on.includes("execution"));
    assert.equal(INITIATIVE_EXECUTION_CONFIG.prior_labels_window, 2);
    assert.equal(INITIATIVE_EXECUTION_CONFIG.memory_injection.cap_tokens, 2000);
    assert.equal(INITIATIVE_EXECUTION_CONFIG.logging.store_raw_message, false);
    assert.equal(INITIATIVE_EXECUTION_CONFIG.circuit_breaker.fail_mode, "silent_base_only");
    assert.match(ROUTER_CLASSIFIER_SYSTEM_PROMPT, /prior_labels/);
  });

  it("exposes all four persona SKILL.md files with matching bundled revisions", async () => {
    const live = await listInstructionMetadata();
    for (const id of ["base-persona", "initiative", "careful-coding", "initiative-execution"]) {
      const fromDisk = live.find((item) => item.id === id);
      const fromBundle = BUNDLED_SKILLS.find((item) => item.id === id);
      assert.ok(fromDisk, `missing disk skill ${id}`);
      assert.ok(fromBundle, `missing bundled skill ${id}`);
      assert.equal(fromDisk.revision, fromBundle.revision, `revision mismatch for ${id}`);
    }
  });
});

describe("persona router classification", () => {
  it("routes execution, initiative, hybrid, and silent accurately", () => {
    const exec = classifyMessageLocal("Fix the bug in src/lib/mind/prompt.ts and run tests");
    assert.equal(exec.label, "execution");
    assert.deepEqual(exec.modules, ["base-persona", "careful-coding"]);
    assert.ok(exec.confidence >= 0.8);

    const init = classifyMessageLocal("What if we redesign the routing architecture?");
    assert.equal(init.label, "initiative");
    assert.deepEqual(init.modules, ["base-persona", "initiative"]);

    const hybrid = classifyMessageLocal("What if we split the cache layer, then build and test it?");
    assert.equal(hybrid.label, "hybrid");
    assert.deepEqual(hybrid.modules, [
      "base-persona",
      "initiative",
      "careful-coding",
      "initiative-execution",
    ]);

    const silent = classifyMessageLocal("Good morning");
    assert.equal(silent.label, "silent");
    assert.deepEqual(silent.modules, ["base-persona"]);
  });

  it("handles edge cases: bare listen, bare code paste, meta-evaluation", () => {
    const listen = classifyMessageLocal("listen, listen");
    assert.equal(listen.label, "silent");
    assert.equal(listen.confidence, 0.9);

    const paste = classifyMessageLocal("TypeError: Cannot read properties of undefined (reading 'id')\n  at foo (src/a.ts:10:5)");
    assert.equal(paste.label, "execution");
    assert.equal(paste.confidence, 0.85);

    const meta = classifyMessageLocal("Compare models and evaluate prompts for Mind OS");
    assert.equal(meta.label, "initiative");
    assert.equal(meta.confidence, 0.9);
  });

  it("Fix #1: uses rolling priorLabels (capped at 2) for short fragment follow-ups", () => {
    const decision = classifyMessageLocal("and the second half too", {
      priorLabels: ["silent", "silent", "execution"],
    });
    assert.deepEqual(decision.priorLabels, ["silent", "execution"]);
    assert.equal(decision.label, "execution");
    assert.equal(decision.uncertain, true);
  });

  it("Fix #2: honors manual prefix overrides and strips the prefix", () => {
    const parsed = parseManualOverride("/init fix the sidebar spacing");
    assert.equal(parsed.label, "initiative");
    assert.equal(parsed.strippedMessage, "fix the sidebar spacing");

    const forcedExec = classifyMessageLocal("/exec what if we used sqlite?");
    assert.equal(forcedExec.label, "execution");
    assert.equal(forcedExec.manualOverride, true);
    assert.equal(forcedExec.confidence, 1);
    assert.equal(forcedExec.effectiveMessage, "what if we used sqlite?");

    const forcedHybrid = classifyMessageLocal("/hybrid hello");
    assert.equal(forcedHybrid.label, "hybrid");
    assert.deepEqual(forcedHybrid.modules, [
      "base-persona",
      "initiative",
      "careful-coding",
      "initiative-execution",
    ]);
  });

  it("Fix #3: always loads base-persona with behavioral hooks even on silent", () => {
    assert.deepEqual(modulesForLabel("silent"), ["base-persona"]);
    const built = buildRoutedPersonaSection(classifyMessageLocal("hi"));
    assert.match(built.text, /listen, listen/);
    assert.match(built.text, /I love this/);
    assert.match(built.text, /Flat "no"/);
    assert.doesNotMatch(built.text, /persona-module:initiative/);
    assert.doesNotMatch(built.text, /persona-module:careful-coding/);
  });

  it("Fix #4: circuit breaker fails closed to base-persona only on error, timeout, or bad schema", async () => {
    const errored = await classifyPersonaRoute("What if we redesign everything?", {
      llmClassify: async () => {
        throw new Error("upstream 503");
      },
    });
    assert.equal(errored.label, "silent");
    assert.equal(errored.degraded, true);
    assert.equal(errored.needsReview, true);
    assert.deepEqual(errored.modules, ["base-persona"]);
    assert.match(buildRoutedPersonaSection(errored).text, /router degraded/i);

    const timedOut = await classifyPersonaRoute("Build the API", {
      timeoutMs: 25,
      llmClassify: async (_input, signal) =>
        await new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => resolve("{}"), 500);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          });
        }),
    });
    assert.equal(timedOut.degraded, true);
    assert.equal(timedOut.label, "silent");
    assert.deepEqual(timedOut.modules, ["base-persona"]);

    const invalid = await classifyPersonaRoute("Build the API", {
      llmClassify: async () => "not-json-at-all",
    });
    assert.equal(invalid.degraded, true);
    assert.deepEqual(invalid.modules, ["base-persona"]);
  });

  it("enforces confidence bands (< 0.5 downgrades to silent; 0.5..0.8 flags uncertain)", async () => {
    const low = await classifyPersonaRoute("maybe something", {
      llmClassify: async () => ({
        label: "hybrid",
        confidence: 0.35,
        modules: ["base-persona", "initiative", "careful-coding", "initiative-execution"],
        reason: "Very ambiguous.",
        flags: [],
      }),
    });
    assert.equal(low.label, "silent");
    assert.equal(low.needsReview, true);
    assert.deepEqual(low.modules, ["base-persona"]);

    const mid = await classifyPersonaRoute("maybe tweak layout", {
      llmClassify: async () => ({
        label: "execution",
        confidence: 0.65,
        modules: ["base-persona", "careful-coding"],
        reason: "Likely a code edit.",
        flags: [],
      }),
    });
    assert.equal(mid.label, "execution");
    assert.equal(mid.uncertain, true);
    assert.equal(mid.needsReview, false);
    assert.match(buildRoutedPersonaSection(mid).text, /ROUTER UNCERTAIN/);
  });

  it("Fix #5: detects all risk flags and throws if mandatory warning is missing", () => {
    const flags = detectRiskFlags(
      "Update auth tokens, KYC legal privacy checks, Stripe naira billing, and Alpaca orders.",
    );
    assert.deepEqual(flags.sort(), ["compliance", "payment", "security", "trading"]);
    assert.throws(
      () => assertFlagWarningsPresent("system prompt without warnings", ["payment"]),
      /missing mandatory warning for flag "payment"/,
    );
    const built = buildRoutedPersonaSection(
      classifyMessageLocal("Refactor Stripe webhook handling"),
    );
    for (const flag of built.receipt.flags) {
      assert.ok(built.text.includes(formatFlagWarning(flag)));
    }
  });

  it("caps injected open-thread memory at 2000 tokens", () => {
    const longThreads = "open thread context ".repeat(1500);
    const built = buildRoutedPersonaSection(classifyMessageLocal("What if we refactor?"), {
      openThreadsMemory: longThreads,
      memoryTokenCap: 2000,
    });
    assert.equal(built.receipt.memoryTruncated, true);
    assert.ok(built.receipt.memoryTokensIncluded <= 2000);
    assert.match(built.text, /capped at 2000 tokens, truncated/);
  });

  it("builds SHA-256 16-char hash log records with no raw message body", async () => {
    const secret = "super-sensitive-user-message-text";
    const decision = classifyMessageLocal(secret);
    const record = await buildClassificationLogRecord(
      secret,
      decision,
      "2026-12-15T12:00:00.000Z",
    );
    assert.match(record.messageHash, /^[0-9a-f]{16}$/);
    assert.equal(JSON.stringify(record).includes(secret), false);
    assert.equal(record.timestamp, "2026-12-15T12:00:00.000Z");
  });

  it("wires cleanly into assembleTurn without leaking open-thread memory when memory is off", () => {
    const off = assembleTurn({
      memory: "off",
      history: [],
      text: "Fix Stripe auth token parsing in src/lib/auth/bearer.ts",
      memoryContext: [],
      personaRouting: { openThreadsMemory: "SHOULD_NOT_APPEAR" },
    });
    assert.equal(off.ok, true);
    if (off.ok) {
      const system = String(off.messages[0]?.content);
      assert.equal(off.personaRoute?.label, "execution");
      assert.ok(off.personaRoute?.flags.includes("security"));
      assert.ok(off.personaRoute?.flags.includes("payment"));
      assert.ok(system.includes(formatFlagWarning("security")));
      assert.ok(system.includes(formatFlagWarning("payment")));
      assert.equal(system.includes("SHOULD_NOT_APPEAR"), false);
      assert.match(system, /persona-module:base-persona/);
      assert.match(system, /persona-module:careful-coding/);
      assert.doesNotMatch(system, /persona-module:initiative-execution/);
    }

    const on = assembleTurn({
      memory: "on",
      history: [],
      text: "What if we map out a new billing flow?",
      memoryContext: [],
      personaRouting: { openThreadsMemory: "THREAD_ALPHA_OPEN" },
    });
    assert.equal(on.ok, true);
    if (on.ok) {
      const system = String(on.messages[0]?.content);
      assert.equal(on.personaRoute?.label, "initiative");
      assert.match(system, /THREAD_ALPHA_OPEN/);
      assert.ok(system.includes(formatFlagWarning("payment")));
    }

    const baseline = assembleTurn({
      memory: "off",
      history: [],
      text: "Hello",
      memoryContext: [],
    });
    assert.equal(baseline.ok, true);
    if (baseline.ok) {
      assert.equal(baseline.personaRoute, undefined);
      assert.doesNotMatch(String(baseline.messages[0]?.content), /persona-module:/);
    }
  });

  it("derives rolling priorLabels from history and logs SHA-256 hash only (fail-soft)", async () => {
    const derived = derivePriorPersonaLabels([
      { role: "user", content: "Good morning" },
      { role: "assistant", content: "Morning." },
      { role: "user", content: "Fix src/lib/mind/prompt.ts" },
      { role: "user", content: "What if we split the router?" },
    ]);
    assert.deepEqual(derived, ["execution", "initiative"]);

    const explicit = derivePriorPersonaLabels(
      [{ role: "user", content: "Good morning" }],
      ["hybrid", "silent", "execution"],
    );
    assert.deepEqual(explicit, ["silent", "execution"]);

    const secret = "private-prompt-never-persisted";
    const captured: { query: string; params: unknown[] }[] = [];
    const fakeDb = {
      query: async (query: string, params?: unknown[]) => {
        captured.push({ query, params: params ?? [] });
        return [];
      },
    };
    const assembled = assembleTurn({
      memory: "off",
      history: [],
      text: secret,
      memoryContext: [],
      personaRouting: {},
    });
    assert.equal(assembled.ok, true);
    if (assembled.ok) {
      const res = await recordRouterClassification("owner-1", secret, assembled.personaRoute, fakeDb as never);
      assert.equal(res.logged, true);
      assert.match(res.messageHash ?? "", /^[0-9a-f]{16}$/);
      assert.equal(captured.length, 1);
      assert.match(captured[0].query, /insert into router_classifications/);
      assert.equal(JSON.stringify(captured[0].params).includes(secret), false);
    }

    const brokenDb = {
      query: async () => {
        throw new Error("relation router_classifications does not exist");
      },
    };
    const soft = await recordRouterClassification("owner-1", secret, assembled.ok ? assembled.personaRoute : undefined, brokenDb as never);
    assert.deepEqual(soft, { logged: false });
  });
});
