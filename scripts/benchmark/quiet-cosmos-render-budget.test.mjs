import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRunOrder,
  isSoftwareRenderer,
  parseArgs,
  summarizeIntervals,
} from "./quiet-cosmos-render-budget.mjs";

const baseArgs = [
  "--baseline-url", "http://127.0.0.1:8081/dashboard",
  "--v22-url", "http://127.0.0.1:8082/dashboard",
  "--out", "/tmp/cosmos-benchmark.json",
  "--gpu-attestation", "Physical NVIDIA GPU runner, model and driver recorded by operator",
];

test("alternates paired order to reduce warm-up and thermal-order bias", () => {
  assert.deepEqual(buildRunOrder(1), ["baseline", "v22"]);
  assert.deepEqual(buildRunOrder(4), ["baseline", "v22", "v22", "baseline", "baseline", "v22", "v22", "baseline"]);
});

test("rejects known software WebGL renderers", () => {
  for (const renderer of [
    "ANGLE (Google, Vulkan, SwiftShader Device)",
    "llvmpipe (LLVM 17.0.0, 256 bits)",
    "Mesa softpipe",
    "Software Rasterizer",
  ]) assert.equal(isSoftwareRenderer(renderer), true, renderer);
  assert.equal(isSoftwareRenderer("ANGLE (NVIDIA, Vulkan, GeForce RTX 4090)"), false);
  assert.equal(isSoftwareRenderer(null), false);
});

test("summarizes frame intervals with p95/p99 and fixed-refresh miss fractions", () => {
  const summary = summarizeIntervals([8, 16, 24, 32], 60);
  assert.equal(summary.frames, 4);
  assert.equal(summary.meanMs, 20);
  assert.equal(summary.medianMs, 16);
  assert.equal(summary.p95Ms, 32);
  assert.equal(summary.p99Ms, 32);
  assert.equal(summary.percentOverRefreshBudget, 50);
  assert.equal(summary.percentOverDoubleBudget, 0);
  assert.equal(summarizeIntervals([8, 16, 24, 32], 144).percentOverRefreshBudget, 100);
  assert.throws(() => summarizeIntervals([16], 0), /positive finite/);
});

test("requires an explicit GPU runner attestation for decision-grade runs", () => {
  assert.throws(
    () => parseArgs(baseArgs.filter((arg) => arg !== "--gpu-attestation" && arg !== "Physical NVIDIA GPU runner, model and driver recorded by operator")),
    /--gpu-attestation/,
  );
  const options = parseArgs(baseArgs);
  assert.equal(options.smoke, false);
  assert.equal(options.pairs, 5);
  assert.equal(options.sampleMs, 30_000);
  assert.equal(options.refreshHz, 60);
  assert.equal(options.gpuAttestation.startsWith("Physical NVIDIA"), true);
  const highRefreshOptions = parseArgs([...baseArgs, "--refresh-hz", "144"]);
  assert.equal(highRefreshOptions.refreshHz, 144);
  assert.throws(() => parseArgs([...baseArgs, "--gpu-attestation", "<GPU model>"]), /real --gpu-attestation/);
  assert.throws(() => parseArgs([...baseArgs, "--viewport", "0x1024"]), /dimensions must be positive/);
});

test("smoke mode is short, permits a repeated URL, and cannot claim GPU evidence", () => {
  const args = [
    "--baseline-url", "http://127.0.0.1:8080/dashboard",
    "--v22-url", "http://127.0.0.1:8080/dashboard",
    "--out", "/tmp/cosmos-smoke.json",
    "--smoke",
  ];
  const options = parseArgs(args);
  assert.equal(options.smoke, true);
  assert.equal(options.pairs, 1);
  assert.equal(options.warmupMs, 500);
  assert.equal(options.sampleMs, 2_000);
  assert.throws(() => parseArgs(args.filter((arg) => arg !== "--smoke")), /must differ/);
});

test("rejects too-short decision-grade measurements", () => {
  assert.throws(() => parseArgs([...baseArgs, "--sample-ms", "9999"]), /at least 5000 ms warm-up and 10000 ms sampling/);
});
