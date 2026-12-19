#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const DEFAULT_BASELINE_SHA = "2332fecfbd76d496d9251795b9399ee7f11002f3";
const DEFAULT_V22_SHA = "dab0711d874d373afcf47470a7ac48b9b648ea7d";
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|swrast|lavapipe|software(?: rasterizer| renderer)?|basic render driver/i;
const MIN_DECISION_PAIRS = 5;
const FULL_GIT_SHA = /^[a-f\d]{40}$/i;
const HIDE_STAGE_OVERLAYS = `
  .nexus-stage > :not(.nexus-canvas) { display: none !important; }
  .nexus-stage::before, .nexus-stage::after,
  .nexus-scene::before, .nexus-scene::after { display: none !important; }
  .nexus-stage { background: #000 !important; box-shadow: none !important; border: 0 !important; }
`;

export class BenchmarkBlockedError extends Error {
  constructor(message, probe) {
    super(message);
    this.name = "BenchmarkBlockedError";
    this.probe = probe;
  }
}

export function parseArgs(argv) {
  const options = {
    pairs: 5,
    warmupMs: 10_000,
    sampleMs: 30_000,
    width: 576,
    height: 1024,
    refreshHz: 60,
    headful: false,
    smoke: false,
    baselineSha: DEFAULT_BASELINE_SHA,
    v22Sha: DEFAULT_V22_SHA,
    gpuAttestation: null,
  };
  const names = new Map([
    ["--baseline-url", "baselineUrl"], ["--v22-url", "v22Url"], ["--out", "out"],
    ["--pairs", "pairs"], ["--warmup-ms", "warmupMs"], ["--sample-ms", "sampleMs"],
    ["--viewport", "viewport"], ["--baseline-sha", "baselineSha"], ["--v22-sha", "v22Sha"],
    ["--gpu-attestation", "gpuAttestation"], ["--refresh-hz", "refreshHz"],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { ...options, help: true };
    if (arg === "--smoke") { options.smoke = true; continue; }
    if (arg === "--headful") { options.headful = true; continue; }
    const key = names.get(arg);
    if (!key) throw new Error(`Unknown option: ${arg}`);
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
    i += 1;
    if (key === "viewport") {
      const match = /^(\d+)x(\d+)$/i.exec(value);
      if (!match) throw new Error("--viewport must be WIDTHxHEIGHT, for example 576x1024");
      options.width = Number(match[1]);
      options.height = Number(match[2]);
    } else if (key === "pairs" || key === "warmupMs" || key === "sampleMs" || key === "refreshHz") {
      const number = Number(value);
      if (!Number.isSafeInteger(number) || number < 1) throw new Error(`${arg} must be a positive safe integer`);
      options[key] = number;
    } else {
      options[key] = value;
    }
  }
  if (!Number.isSafeInteger(options.width) || !Number.isSafeInteger(options.height) || options.width < 1 || options.height < 1) {
    throw new Error("--viewport dimensions must be positive safe integers");
  }
  if (!options.baselineUrl || !options.v22Url || !options.out) {
    throw new Error("--baseline-url, --v22-url, and --out are required (use --help for details)");
  }
  for (const key of ["baselineUrl", "v22Url"]) {
    const parsed = new URL(options[key]);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error(`${key} must use HTTP or HTTPS`);
    if (parsed.username || parsed.password) throw new Error(`${key} must not contain embedded credentials`);
    options[key] = parsed.toString();
  }
  if (!options.smoke) {
    const withoutFragment = (value) => {
      const parsed = new URL(value);
      parsed.hash = "";
      return parsed.toString();
    };
    if (withoutFragment(options.baselineUrl) === withoutFragment(options.v22Url)) {
      throw new Error("Baseline and v22 URLs must identify distinct HTTP resources outside --smoke mode");
    }
    if (!FULL_GIT_SHA.test(options.baselineSha) || !FULL_GIT_SHA.test(options.v22Sha)) {
      throw new Error("Decision-grade mode requires full 40-character hexadecimal commit IDs for both revisions");
    }
    if (options.baselineSha.toLowerCase() === options.v22Sha.toLowerCase()) {
      throw new Error("Baseline and v22 commit IDs must differ outside --smoke mode");
    }
    if (options.pairs < MIN_DECISION_PAIRS) {
      throw new Error(`Decision-grade mode requires at least ${MIN_DECISION_PAIRS} paired repetitions; use --smoke only to validate the harness`);
    }
  }
  const gpuAttestation = options.gpuAttestation?.trim() ?? "";
  if (!options.smoke && (!gpuAttestation || /^(?:<.*>|todo|unknown|placeholder)$/i.test(gpuAttestation))) {
    throw new Error("Decision-grade mode requires a real --gpu-attestation value with the physical/dedicated GPU model and runner description");
  }
  options.gpuAttestation = gpuAttestation || null;
  if (options.smoke) {
    options.pairs = 1;
    options.warmupMs = 500;
    options.sampleMs = 2_000;
  } else if (options.sampleMs < 10_000 || options.warmupMs < 5_000) {
    throw new Error("Decision-grade mode requires at least 5000 ms warm-up and 10000 ms sampling; use --smoke only to validate the harness");
  }
  return options;
}

export function isSoftwareRenderer(renderer) {
  return SOFTWARE_RENDERER.test(renderer ?? "");
}

export function buildRunOrder(pairs) {
  const order = [];
  for (let pair = 0; pair < pairs; pair += 1) {
    order.push(...(pair % 2 === 0 ? ["baseline", "v22"] : ["v22", "baseline"]));
  }
  return order;
}

export function summarizeIntervals(intervals, refreshHz = 60) {
  if (!intervals.length) throw new Error("Cannot summarize an empty frame interval sample");
  if (!intervals.every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error("Frame intervals must be positive finite numbers");
  }
  if (!Number.isFinite(refreshHz) || refreshHz <= 0) throw new Error("refreshHz must be a positive finite number");
  const sorted = [...intervals].sort((a, b) => a - b);
  const percentile = (fraction) => sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
  const meanMs = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
  const frameBudgetMs = 1000 / refreshHz;
  return {
    frames: intervals.length,
    meanMs,
    medianMs: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
    estimatedFpsFromMean: 1000 / meanMs,
    percentOverRefreshBudget: 100 * intervals.filter((value) => value > frameBudgetMs).length / intervals.length,
    percentOverDoubleBudget: 100 * intervals.filter((value) => value > frameBudgetMs * 2).length / intervals.length,
    refreshHz,
    frameBudgetMs,
  };
}

function helpText() {
  return `Usage:
  node scripts/benchmark/quiet-cosmos-render-budget.mjs \\
    --baseline-url http://127.0.0.1:8081/dashboard \\
    --v22-url http://127.0.0.1:8082/dashboard \\
    --out /tmp/cosmos-render-budget.json

Options:
  --pairs N          Paired repetitions; default/minimum 5 outside --smoke (alternating AB / BA order)
  --warmup-ms N      Warm-up per run; default 10000
  --sample-ms N      rAF sample duration per run; default 30000
  --viewport WxH     Fixed viewport; default 576x1024; deviceScaleFactor is 1
  --refresh-hz N     Display refresh rate used for missed-frame thresholds; default 60
  --baseline-sha SHA Recorded baseline revision; default ${DEFAULT_BASELINE_SHA}
  --v22-sha SHA      Recorded v22 source revision; default ${DEFAULT_V22_SHA}
  --gpu-attestation  Physical/dedicated GPU model and runner; required outside --smoke
  --headful          Launch a visible Chromium window (requires a display)
  --smoke            1 short pair; permits software renderer and always marks output invalid for decisions
  --help             Show this message

Decision-grade runs require distinct HTTP resources and full distinct Git commit IDs. They fail closed
on software/unknown WebGL renderer, incorrect Cosmos state, hidden pages, canvas visibility below 98%,
invalid samples, or browser/page errors. JSON schema v2 includes per-pair deltas and cross-pair spread. The script measures rAF pacing, not direct GPU time.`;
}

async function inspectScene(page) {
  await page.locator(".nexus-stage").scrollIntoViewIfNeeded();
  await page.locator('[data-testid="nexus-canvas"]').scrollIntoViewIfNeeded();
  await page.addStyleTag({ content: HIDE_STAGE_OVERLAYS });
  await page.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
  return page.evaluate(() => {
    const stage = document.querySelector(".nexus-stage");
    const holder = document.querySelector('[data-testid="nexus-canvas"]');
    const canvas = holder?.querySelector("canvas");
    const stageRect = stage?.getBoundingClientRect();
    const holderRect = holder?.getBoundingClientRect();
    const canvasRect = canvas?.getBoundingClientRect();
    const intersection = (rect) => {
      if (!rect) return { ratio: 0, visibleWidth: 0, visibleHeight: 0 };
      const visibleWidth = Math.max(0, Math.min(rect.right, innerWidth) - Math.max(rect.left, 0));
      const visibleHeight = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
      const area = rect.width * rect.height;
      return { ratio: area > 0 ? (visibleWidth * visibleHeight) / area : 0, visibleWidth, visibleHeight };
    };
    let gl = canvas?.getContext("webgl2") ?? canvas?.getContext("webgl");
    canvas?.addEventListener("webglcontextlost", () => {
      canvas.dataset.benchmarkContextLost = "true";
    }, { once: true });
    const debug = gl?.getExtension("WEBGL_debug_renderer_info");
    const renderer = debug
      ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
      : gl?.getParameter(gl.RENDERER) ?? null;
    const vendor = debug
      ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL)
      : gl?.getParameter(gl.VENDOR) ?? null;
    const visibleSiblings = [...(stage?.children ?? [])]
      .filter((child) => child !== holder && getComputedStyle(child).display !== "none")
      .map((child) => `${child.tagName}.${String(child.className)}`);
    return {
      style: holder?.dataset.spatialStyle ?? null,
      shape: holder?.dataset.spatialShape ?? null,
      active: stage?.dataset.spatialActive ?? null,
      stageRect: stageRect?.toJSON() ?? null,
      holderRect: holderRect?.toJSON() ?? null,
      canvasRect: canvasRect?.toJSON() ?? null,
      canvasWidth: canvas?.width ?? 0,
      canvasHeight: canvas?.height ?? 0,
      visibleCanvasRatio: intersection(canvasRect).ratio,
      visibleStageRatio: intersection(stageRect).ratio,
      visibleNonCanvasSiblings: visibleSiblings,
      webglAvailable: Boolean(gl),
      webglContextLost: Boolean(gl?.isContextLost()) || canvas?.dataset.benchmarkContextLost === "true",
      renderer,
      vendor,
      pageVisibility: document.visibilityState,
      hasUnmaskedRenderer: Boolean(debug),
      browserUserAgent: navigator.userAgent,
    };
  });
}

async function waitFrames(page, durationMs) {
  return page.evaluate((duration) => new Promise((resolveSample, rejectSample) => {
    const intervals = [];
    const started = performance.now();
    let previous = null;
    let finished = false;
    const finish = (error) => {
      if (finished) return;
      finished = true;
      document.removeEventListener("visibilitychange", checkVisibility);
      if (error) rejectSample(error);
      else resolveSample(intervals);
    };
    const checkVisibility = () => {
      if (document.visibilityState !== "visible") finish(new Error("Document became hidden during frame-pacing measurement"));
    };
    const tick = (now) => {
      checkVisibility();
      if (finished) return;
      if (previous !== null) intervals.push(now - previous);
      previous = now;
      if (now - started >= duration) finish();
      else requestAnimationFrame(tick);
    };
    document.addEventListener("visibilitychange", checkVisibility);
    checkVisibility();
    if (!finished) requestAnimationFrame(tick);
  }), durationMs);
}

async function ensureWebGLContextAlive(page, phase) {
  const context = await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="nexus-canvas"] canvas');
    const gl = canvas?.getContext("webgl2") ?? canvas?.getContext("webgl");
    return {
      available: Boolean(gl),
      lost: Boolean(gl?.isContextLost()) || canvas?.dataset.benchmarkContextLost === "true",
    };
  });
  if (!context.available || context.lost) {
    throw new Error(`WebGL context ${context.lost ? "was lost" : "became unavailable"} during ${phase}`);
  }
  return context;
}

async function runOne({ browser, options, revision, url, runIndex, totalRuns }) {
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.height },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${String(error)}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180_000 });
    await page.waitForSelector('[data-testid="command-nexus"]', { timeout: 120_000 });
    await page.waitForSelector('[data-testid="nexus-canvas"] canvas', { timeout: 90_000 });
    await page.waitForFunction(() => {
      const holder = document.querySelector('[data-testid="nexus-canvas"]');
      const stage = holder?.closest(".nexus-stage");
      return holder?.dataset.spatialStyle === "quiet-cosmos"
        && holder.dataset.spatialShape === "s:cosmos"
        && stage?.dataset.spatialActive === "true";
    }, null, { timeout: 60_000 });
    const probe = await inspectScene(page);
    if (probe.pageVisibility !== "visible") throw new Error(`Document is not visible before measurement (${probe.pageVisibility})`);
    if (!probe.webglAvailable || probe.canvasWidth < 1 || probe.canvasHeight < 1) {
      throw new Error("Canvas did not provide a nonzero WebGL drawing buffer");
    }
    if (probe.webglContextLost) throw new Error("WebGL context was already lost before measurement");
    if (probe.visibleCanvasRatio < 0.98) {
      throw new Error(`Canvas is not sufficiently visible (${(probe.visibleCanvasRatio * 100).toFixed(1)}%); adjust the fixed viewport/scroll before benchmarking`);
    }
    if (probe.visibleNonCanvasSiblings.length) {
      throw new Error(`Overlay suppression left visible stage siblings: ${probe.visibleNonCanvasSiblings.join(", ")}`);
    }
    const softwareRenderer = isSoftwareRenderer(probe.renderer);
    if (!options.smoke && (!probe.hasUnmaskedRenderer || softwareRenderer)) {
      throw new BenchmarkBlockedError(
        `Refusing decision-grade timing: WebGL renderer is ${probe.renderer ?? "unknown"}${probe.hasUnmaskedRenderer ? "" : " (unmasked renderer unavailable)"}`,
        probe,
      );
    }
    if (errors.length) throw new Error(`Browser emitted errors before warm-up: ${errors.join(" | ")}`);
    await waitFrames(page, options.warmupMs);
    await ensureWebGLContextAlive(page, "warm-up");
    const intervals = await waitFrames(page, options.sampleMs);
    await ensureWebGLContextAlive(page, "sampling");
    if (errors.length) throw new Error(`Browser emitted errors during measurement: ${errors.join(" | ")}`);
    const sanitizedUrl = new URL(url);
    return {
      runIndex,
      totalRuns,
      revision,
      site: `${sanitizedUrl.origin}${sanitizedUrl.pathname}`,
      measuredAt: new Date().toISOString(),
      viewport: { width: options.width, height: options.height, deviceScaleFactor: 1 },
      warmupMs: options.warmupMs,
      sampleMs: options.sampleMs,
      probe,
      softwareRenderer,
      pageErrors: errors,
      statistics: summarizeIntervals(intervals, options.refreshHz),
      rawFrameIntervalsMs: intervals,
    };
  } finally {
    await context.close();
  }
}

function groupSummary(runs, revision) {
  const matching = runs.filter((run) => run.revision === revision);
  const meanOf = (key) => matching.reduce((sum, run) => sum + run.statistics[key], 0) / matching.length;
  return {
    runs: matching.length,
    meanRunMedianMs: meanOf("medianMs"),
    meanRunP95Ms: meanOf("p95Ms"),
    meanRunP99Ms: meanOf("p99Ms"),
    meanPercentOverRefreshBudget: meanOf("percentOverRefreshBudget"),
    meanPercentOverDoubleBudget: meanOf("percentOverDoubleBudget"),
  };
}

const DELTA_METRICS = [
  "medianMs",
  "p95Ms",
  "p99Ms",
  "percentOverRefreshBudget",
  "percentOverDoubleBudget",
];

function summarizeDeltaValues(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const sampleStdDev = values.length > 1
    ? Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1))
    : null;
  return {
    mean,
    median: sorted[Math.floor((sorted.length - 1) / 2)] / 2 + sorted[Math.ceil((sorted.length - 1) / 2)] / 2,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    sampleStdDev,
  };
}

export function summarizePairedRuns(runs) {
  if (!Array.isArray(runs) || runs.length === 0 || runs.length % 2 !== 0) {
    throw new Error("Paired run summaries require a nonempty, even number of runs");
  }
  const pairs = [];
  for (let start = 0; start < runs.length; start += 2) {
    const pairRuns = runs.slice(start, start + 2);
    const baseline = pairRuns.find((run) => run.revision === "baseline");
    const v22 = pairRuns.find((run) => run.revision === "v22");
    if (!baseline || !v22) throw new Error(`Run pair ${start / 2 + 1} must contain one baseline and one v22 run`);
    const deltaV22MinusBaseline = Object.fromEntries(DELTA_METRICS.map((metric) => {
      const baselineValue = baseline.statistics?.[metric];
      const v22Value = v22.statistics?.[metric];
      if (!Number.isFinite(baselineValue) || !Number.isFinite(v22Value)) {
        throw new Error(`Run pair ${start / 2 + 1} has invalid ${metric} statistics`);
      }
      return [metric, v22Value - baselineValue];
    }));
    pairs.push({
      pairIndex: start / 2 + 1,
      order: pairRuns.map((run) => run.revision),
      runIndices: { baseline: baseline.runIndex, v22: v22.runIndex },
      deltaV22MinusBaseline,
    });
  }
  const spread = Object.fromEntries(DELTA_METRICS.map((metric) => [
    metric,
    summarizeDeltaValues(pairs.map((pair) => pair.deltaV22MinusBaseline[metric])),
  ]));
  return { pairs, spread };
}

async function writeReport(path, report) {
  const outputPath = resolve(path);
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return outputPath;
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`[cosmos-benchmark] ${error.message}`);
    console.error("Run with --help for usage.");
    return 2;
  }
  if (options.help) {
    console.log(helpText());
    return 0;
  }

  const startedAt = new Date().toISOString();
  const report = {
    schemaVersion: 2,
    status: "running",
    validForPhysicalGpuComparison: false,
    mode: options.smoke ? "smoke-only" : "paired-renderer-gated-and-attested",
    startedAt,
    revisions: { baseline: options.baselineSha, v22: options.v22Sha },
    config: {
      pairs: options.pairs,
      warmupMs: options.warmupMs,
      sampleMs: options.sampleMs,
      refreshHz: options.refreshHz,
      viewport: { width: options.width, height: options.height, deviceScaleFactor: 1 },
      headful: options.headful,
      gpuAttestation: options.gpuAttestation,
      rAFMetricCaveat: "requestAnimationFrame pacing proxy; not direct GPU timer-query time",
    },
    browser: null,
    runs: [],
    blocker: null,
  };
  let browser;
  try {
    browser = await chromium.launch({ headless: !options.headful });
    report.browser = { version: browser.version() };
    const order = buildRunOrder(options.pairs);
    for (let index = 0; index < order.length; index += 1) {
      const revision = order[index];
      const url = revision === "baseline" ? options.baselineUrl : options.v22Url;
      const sha = revision === "baseline" ? options.baselineSha : options.v22Sha;
      console.log(`[cosmos-benchmark] ${index + 1}/${order.length}: ${revision} (${sha.slice(0, 12)})`);
      const run = await runOne({ browser, options, revision, url, runIndex: index + 1, totalRuns: order.length });
      report.runs.push(run);
    }
    report.status = options.smoke ? "smoke-complete-not-valid-for-performance-decisions" : "complete";
    report.validForPhysicalGpuComparison = !options.smoke
      && Boolean(options.gpuAttestation?.trim())
      && report.runs.length === order.length
      && report.runs.every((run) => !run.softwareRenderer && run.probe.hasUnmaskedRenderer);
    const baselineSummary = groupSummary(report.runs, "baseline");
    const v22Summary = groupSummary(report.runs, "v22");
    const pairedRunDeltas = summarizePairedRuns(report.runs);
    report.summary = {
      baseline: baselineSummary,
      v22: v22Summary,
      pairedDeltaV22MinusBaseline: {
        meanRunMedianMs: pairedRunDeltas.spread.medianMs.mean,
        meanRunP95Ms: pairedRunDeltas.spread.p95Ms.mean,
        meanRunP99Ms: pairedRunDeltas.spread.p99Ms.mean,
        meanPercentOverRefreshBudget: pairedRunDeltas.spread.percentOverRefreshBudget.mean,
        meanPercentOverDoubleBudget: pairedRunDeltas.spread.percentOverDoubleBudget.mean,
      },
      pairedRunDeltas,
    };
    if (options.smoke) report.blocker = "Harness smoke only; software-renderer results are not GPU evidence and must not inform rendering changes.";
  } catch (error) {
    report.status = error instanceof BenchmarkBlockedError ? "blocked-renderer-gate" : "failed";
    report.blocker = error.message;
    if (error.probe) report.rendererProbe = error.probe;
  } finally {
    await browser?.close();
  }

  report.finishedAt = new Date().toISOString();
  const outputPath = await writeReport(options.out, report);
  console.log(`[cosmos-benchmark] status=${report.status}; physicalGpuValid=${report.validForPhysicalGpuComparison}; report=${outputPath}`);
  if (report.status === "blocked-renderer-gate") console.error(`[cosmos-benchmark] ${report.blocker}`);
  if (report.status === "failed") console.error(`[cosmos-benchmark] ${report.blocker}`);
  if (report.status === "smoke-complete-not-valid-for-performance-decisions") console.warn(`[cosmos-benchmark] ${report.blocker}`);
  return (report.status === "complete" && report.validForPhysicalGpuComparison)
    || report.status === "smoke-complete-not-valid-for-performance-decisions" ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
