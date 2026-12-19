import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRunOrder,
  isSoftwareRenderer,
  parseArgs,
  summarizeIntervals,
  summarizePairedRuns,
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
  assert.throws(() => summarizeIntervals([0, 16]), /Frame intervals must be positive finite/);
  assert.throws(() => summarizeIntervals([16, Number.NaN]), /Frame intervals must be positive finite/);
});

test("reports paired metric deltas and run-to-run spread in both counterbalanced orders", () => {
  const run = (revision, runIndex, values) => ({
    revision,
    runIndex,
    statistics: {
      medianMs: values[0],
      p95Ms: values[1],
      p99Ms: values[2],
      percentOverRefreshBudget: values[3],
      percentOverDoubleBudget: values[4],
    },
  });
  const summary = summarizePairedRuns([
    run("baseline", 1, [16, 30, 50, 25, 5]),
    run("v22", 2, [20, 38, 60, 30, 10]),
    run("v22", 3, [19, 35, 56, 20, 8]),
    run("baseline", 4, [18, 33, 55, 18, 7]),
  ]);

  assert.deepEqual(summary.pairs.map((pair) => pair.order), [["baseline", "v22"], ["v22", "baseline"]]);
  assert.deepEqual(summary.pairs.map((pair) => pair.deltaV22MinusBaseline.medianMs), [4, 1]);
  assert.deepEqual(summary.spread.medianMs, {
    mean: 2.5,
    median: 2.5,
    min: 1,
    max: 4,
    sampleStdDev: Math.sqrt(4.5),
  });
  const singlePair = summarizePairedRuns([
    run("baseline", 1, [16, 30, 50, 25, 5]),
    run("v22", 2, [20, 38, 60, 30, 10]),
  ]);
  assert.equal(singlePair.spread.medianMs.sampleStdDev, null);
  assert.throws(() => summarizePairedRuns([]), /nonempty, even number/);
  assert.throws(() => summarizePairedRuns([run("baseline", 1, [16, 30, 50, 25, 5]), run("baseline", 2, [17, 31, 52, 26, 6])]), /one baseline and one v22/);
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
  assert.equal(options.baselineSha, "2332fecfbd76d496d9251795b9399ee7f11002f3");
  assert.equal(options.v22Sha, "dab0711d874d373afcf47470a7ac48b9b648ea7d");
  assert.equal(options.gpuAttestation.startsWith("Physical NVIDIA"), true);
  const highRefreshOptions = parseArgs([...baseArgs, "--refresh-hz", "144"]);
  assert.equal(highRefreshOptions.refreshHz, 144);
  assert.throws(() => parseArgs([...baseArgs, "--gpu-attestation", "<GPU model>"]), /real --gpu-attestation/);
  assert.throws(() => parseArgs([...baseArgs, "--viewport", "0x1024"]), /dimensions must be positive/);
  assert.throws(() => parseArgs([...baseArgs, "--viewport", "999999999999999999999x1024"]), /positive safe integers/);
  assert.throws(() => parseArgs([...baseArgs, "--pairs", "9007199254740992"]), /positive safe integer/);
});

test("requires distinct full revision SHAs, distinct HTTP resources, and five decision-grade pairs", () => {
  assert.throws(() => parseArgs([...baseArgs, "--baseline-sha", "v22"]), /full 40-character hexadecimal commit IDs/);
  const sameSha = "a".repeat(40);
  assert.throws(() => parseArgs([...baseArgs, "--baseline-sha", sameSha, "--v22-sha", sameSha]), /commit IDs must differ/);
  assert.throws(() => parseArgs([...baseArgs, "--pairs", "4"]), /at least 5 paired repetitions/);
  assert.equal(parseArgs([...baseArgs, "--pairs", "5"]).pairs, 5);

  const fragmentOnlyDifference = [
    "--baseline-url", "http://127.0.0.1:8081/dashboard#baseline",
    "--v22-url", "http://127.0.0.1:8081/dashboard#v22",
    "--out", "/tmp/cosmos-fragment.json",
    "--gpu-attestation", "Physical GPU model and runner verified by operator",
  ];
  assert.throws(() => parseArgs(fragmentOnlyDifference), /distinct HTTP resources/);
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
  assert.throws(() => parseArgs(args.filter((arg) => arg !== "--smoke")), /distinct HTTP resources/);
});

test("rejects too-short decision-grade measurements", () => {
  assert.throws(() => parseArgs([...baseArgs, "--sample-ms", "9999"]), /at least 5000 ms warm-up and 10000 ms sampling/);
});
