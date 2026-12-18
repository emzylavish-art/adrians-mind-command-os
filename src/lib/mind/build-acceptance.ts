/**
 * Build Engine 10-step hosted acceptance sequence (Roadmap System 3, proof/build-order-roadmap.pdf):
 *  1. open_project    — open a test project in the isolated hosted workspace
 *  2. read_file       — read a file through the Permission Center gate
 *  3. introduce_error — change the file to introduce a real build error
 *  4. run_build       — run the build and capture the non-zero failure
 *  5. find_error      — locate and verify the exact error that change introduced
 *  6. fix_file        — fix the introduced error through the Permission Center gate
 *  7. run_tests       — run tests against the fixed code and confirm pass
 *  8. launch_preview  — launch a local ephemeral HTTP preview server
 *  9. verify_preview  — fetch the preview URL and verify the rendered result
 * 10. save_project    — save the final verified receipt in the hosted workspace
 *
 * Also verifies:
 *  - unified AI Hub router check (Grok route status + missing provider reported unavailable)
 *  - denied file_delete action executes nothing (Permission Center proof)
 *  - emergency stop blocks the sequence completely
 *
 * All file and terminal operations pass through the unified Permission Center
 * requiring exact owner approval per action and refusing while halted.
 */

import http from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import {
  defaultAiHubGuardrails,
  evaluateHubProvider,
  type AiHubGuardrails,
  type HubProviderStatus,
} from "./ai-hub-policy.ts";
import { createXaiLiveBrainAdapter, DEFAULT_XAI_MODEL, type LiveReplyProof } from "./ai-hub-live-adapter.ts";
import { createRoadmapAiHubRouter } from "./ai-hub-router.ts";
import { DryRunBrainAdapter } from "./provider-brain.ts";
import { resolveXaiInferenceApiKey } from "./media/xai-key.ts";
import { runHostedFileOperation } from "./kimi/hosted-files.server.ts";
import { createHostedTerminalApproval, runHostedTerminal } from "./kimi/hosted/shell.server.ts";
import {
  approvePermission,
  authorizeAndRun,
  createPermissionCenterState,
  denyPermission,
  requestPermission,
  type PermissionActionKind,
  type PermissionCenterState,
} from "./permission-center.ts";

export const BUILD_ACCEPTANCE_STEPS = [
  "open_project",
  "read_file",
  "introduce_error",
  "run_build",
  "find_error",
  "fix_file",
  "run_tests",
  "launch_preview",
  "verify_preview",
  "save_project",
] as const;

export type BuildAcceptanceStepId = (typeof BUILD_ACCEPTANCE_STEPS)[number];

export interface BuildAcceptanceStepResult {
  step: BuildAcceptanceStepId;
  ok: boolean;
  detail: string;
}

export type BuildAcceptanceHubMode = "dry-run" | "live";

export interface BuildAcceptanceReport {
  ok: boolean;
  workspace: string;
  steps: BuildAcceptanceStepResult[];
  detectedError: string;
  previewStatus: number;
  savedReceiptPath: string;
  deniedDeleteChecked: boolean;
  hubMode: BuildAcceptanceHubMode;
  liveReplyProof: LiveReplyProof;
  hubRoute: HubProviderStatus;
  missingProviderCheck: HubProviderStatus;
  permissionState: PermissionCenterState;
}

const INITIAL_SOURCE = `export function greeting(name = "Adrian") {\n  return "Hello, " + name + " — Build Engine ready";\n}\n`;
const BROKEN_SOURCE = `export function greeting(name = "Adrian") {\n  return "Hello, " + name + ;\n}\n`;
const FIXED_SOURCE = `export function greeting(name = "Adrian") {\n  return "Hello, " + name + " — Build Engine verified";\n}\n`;
const TEST_SOURCE = `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { greeting } from "./app.mjs";\ntest("greeting returns verified output", () => {\n  assert.equal(greeting("Adrian"), "Hello, Adrian — Build Engine verified");\n});\n`;

async function runGated<T>(
  state: PermissionCenterState,
  input: { requester: string; action: PermissionActionKind; target: string; approve?: boolean },
  executor: () => Promise<T>,
): Promise<{ ok: true; value: T; state: PermissionCenterState } | { ok: false; reason: string; state: PermissionCenterState }> {
  const req = requestPermission(state, {
    requester: input.requester,
    action: input.action,
    target: input.target,
  });
  let current = req.state;
  if (input.approve !== false) {
    const approved = approvePermission(current, {
      id: req.record.id,
      actor: "owner",
      exactAction: req.record.exactAction,
    });
    if (!approved.ok) return { ok: false, reason: approved.reason, state: approved.state };
    current = approved.state;
  }
  const executed = await authorizeAndRun(
    current,
    { id: req.record.id, exactAction: req.record.exactAction },
    executor,
  );
  if (!executed.ran) return { ok: false, reason: executed.reason, state: executed.state };
  return { ok: true, value: executed.value, state: executed.state };
}

export async function runBuildEngineAcceptanceSequence(options: {
  root?: string;
  ownerId?: string;
  permissionState?: PermissionCenterState;
  guardrails?: AiHubGuardrails;
  keepWorkspace?: boolean;
  hubMode?: BuildAcceptanceHubMode;
  xaiApiKey?: string | null;
  xaiFetchImpl?: typeof fetch;
} = {}): Promise<BuildAcceptanceReport> {
  const ownerId = options.ownerId ?? "dev-user";
  const hubMode: BuildAcceptanceHubMode = options.hubMode === "live" ? "live" : "dry-run";
  const ownsRoot = !options.root;
  const root = options.root ?? join(tmpdir(), `adrian-build-acceptance-${Date.now()}-${randomUUID().slice(0, 8)}`);
  let state = options.permissionState ?? createPermissionCenterState();
  if (state.emergencyStopOn) {
    throw new Error("Emergency stop is on. Build acceptance cannot run.");
  }
  const guardrails = options.guardrails ?? defaultAiHubGuardrails();
  const steps: BuildAcceptanceStepResult[] = [];
  let server: http.Server | null = null;
  let detectedError = "";
  let previewStatus = 0;
  let deniedDeleteChecked = false;
  const savedReceiptPath = "build-acceptance-receipt.json";
  const prevWorkspace = process.env.ADRIAN_BUILD_WORKSPACE;

  // Verify AI Hub routing policy explicitly separating dry-run from live provider probes.
  const configuredKey = options.xaiApiKey !== undefined ? options.xaiApiKey?.trim() || undefined : resolveXaiInferenceApiKey();
  const hasXaiKey = Boolean(configuredKey);
  const hubRoute = evaluateHubProvider(
    {
      id: "grok",
      label: "Grok (xAI)",
      hasKey: hasXaiKey,
      paid: false,
      selectedModel: hasXaiKey ? DEFAULT_XAI_MODEL : null,
      testEvidence: null,
    },
    guardrails,
  );
  const missingProviderCheck = evaluateHubProvider(
    {
      id: "missing-provider",
      label: "Unconfigured Provider",
      hasKey: false,
      paid: true,
      selectedModel: null,
      testEvidence: null,
    },
    guardrails,
  );
  const liveAdapter = hubMode === "live"
    ? createXaiLiveBrainAdapter({ apiKey: configuredKey ?? "", fetchImpl: options.xaiFetchImpl })
    : null;
  if (hubMode === "live" && !hasXaiKey) {
    throw new Error("Live Grok AI Hub check failed: XAI_API_KEY is not configured — provider is unavailable.");
  }
  // Instantiate the unified Roadmap AI Hub router. Live mode never falls back to DryRunBrainAdapter.
  const hubRuntime = createRoadmapAiHubRouter({
    ownerId,
    adapters: [
      {
        id: "grok",
        adapter: liveAdapter ?? new DryRunBrainAdapter({ dispatch: { ok: true, cost: 0, currency: "USD", rawResponse: { text: "hub-ok" } } }),
      },
    ],
    fallbacks: { read: ["grok"] },
    currency: "USD",
    dailyCeiling: 100,
    guardrails,
  });
  await hubRuntime.wakeAll();
  const hubCheck = await hubRuntime.router.dispatch({
    id: `build-hub-check-${Date.now()}`,
    ownerId,
    taskType: "read",
    prompt: hubMode === "live" ? "Reply with OK." : "Verify unified AI Hub route for hosted Build Engine acceptance.",
    providerId: "grok",
    riskTier: "low",
    sessionId: "build-acceptance",
    policyVersion: 1,
  });
  const liveReplyProof: LiveReplyProof = liveAdapter
    ? (liveAdapter.lastProof() ?? {
      verified: false,
      provider: "grok",
      model: DEFAULT_XAI_MODEL,
      httpStatus: null,
      latencyMs: null,
      preview: null,
      reason: `Live Grok router check did not complete (${hubCheck.reason ?? hubCheck.status}).`,
    })
    : {
      verified: false,
      provider: "grok",
      model: null,
      httpStatus: null,
      latencyMs: null,
      preview: null,
      reason: "Dry-run mode — no live provider request was sent.",
    };
  if (hubCheck.status !== "completed" || (hubMode === "live" && !liveReplyProof.verified)) {
    throw new Error(
      hubMode === "live"
        ? `Live Grok AI Hub check failed: ${liveReplyProof.reason}`
        : `AI Hub router check failed: ${hubCheck.reason ?? hubCheck.status}`,
    );
  }

  try {
    // 1. Open test project
    mkdirSync(root, { recursive: true });
    process.env.ADRIAN_BUILD_WORKSPACE = root;
    writeFileSync(join(root, "app.mjs"), INITIAL_SOURCE, "utf8");
    writeFileSync(join(root, "app.test.mjs"), TEST_SOURCE, "utf8");
    steps.push({ step: "open_project", ok: true, detail: `Opened isolated hosted project (AI Hub route: ${hubRoute.status}; missing provider: ${missingProviderCheck.status}).` });

    // 2. Read file (gated via Permission Center)
    const readRes = await runGated(
      state,
      { requester: "build-engine", action: "file_read", target: "app.mjs" },
      async () => {
        const response = await runHostedFileOperation({ operation: "read", path: "app.mjs" }, "dev-user", { root });
        return (await response.json()) as { ok?: boolean; content?: string; revision?: string; error?: string };
      },
    );
    if (!readRes.ok || !readRes.value.ok || !readRes.value.content?.includes("Build Engine ready")) {
      throw new Error(!readRes.ok ? readRes.reason : readRes.value.error || "Read step failed");
    }
    state = readRes.state;
    const initialRevision = readRes.value.revision;
    steps.push({ step: "read_file", ok: true, detail: "Read app.mjs through Permission Center and hosted file service." });

    // Verify a denied file_delete action executes nothing and leaves app.mjs intact.
    const delReq = requestPermission(state, {
      requester: "build-engine",
      action: "file_delete",
      target: "app.mjs",
      reason: "Acceptance proof: denied delete must do nothing.",
    });
    const delDenied = denyPermission(delReq.state, { id: delReq.record.id, actor: "owner", reason: "Denied during acceptance proof." });
    if (!delDenied.ok) throw new Error(delDenied.reason);
    let deleteExecuted = 0;
    const delRun = await authorizeAndRun(
      delDenied.state,
      { id: delReq.record.id, exactAction: delReq.record.exactAction },
      async () => {
        deleteExecuted += 1;
        return runHostedFileOperation({ operation: "delete", path: "app.mjs", confirm: true, expectedRevision: initialRevision }, "dev-user", { root });
      },
    );
    if (delRun.ran || deleteExecuted !== 0 || !existsSync(join(root, "app.mjs"))) {
      throw new Error("Denied file_delete ran or removed app.mjs.");
    }
    state = delRun.state;
    deniedDeleteChecked = true;

    // 3. Change file to introduce an error
    const breakRes = await runGated(
      state,
      { requester: "build-engine", action: "file_write", target: "app.mjs" },
      async () => {
        const response = await runHostedFileOperation(
          { operation: "write", path: "app.mjs", content: BROKEN_SOURCE, expectedRevision: initialRevision },
          "dev-user",
          { root },
        );
        return (await response.json()) as { ok?: boolean; revision?: string; error?: string };
      },
    );
    if (!breakRes.ok || !breakRes.value.ok) {
      throw new Error(!breakRes.ok ? breakRes.reason : breakRes.value.error || "Introduce-error step failed");
    }
    state = breakRes.state;
    const brokenRevision = breakRes.value.revision;
    steps.push({ step: "introduce_error", ok: true, detail: "Updated app.mjs with a deliberate syntax error." });

    // 4. Run build (expected to fail)
    const buildCmd = "node --check app.mjs";
    const buildRes = await runGated(
      state,
      { requester: "build-engine", action: "terminal", target: buildCmd },
      async () => {
        const approval = createHostedTerminalApproval(buildCmd);
        return runHostedTerminal({ id: approval.id, token: approval.token, command: buildCmd });
      },
    );
    if (!buildRes.ok) throw new Error(buildRes.reason);
    state = buildRes.state;
    if (buildRes.value.ok) throw new Error("Expected build check to fail on introduced syntax error, but it passed.");
    steps.push({ step: "run_build", ok: true, detail: "Build check failed as expected on the broken edit." });

    // 5. Find the error that change introduced
    detectedError = buildRes.value.text || buildRes.value.error || "";
    if (!/SyntaxError|Unexpected token/i.test(detectedError)) {
      throw new Error(`Expected SyntaxError diagnostic, got: ${detectedError.slice(0, 200)}`);
    }
    steps.push({ step: "find_error", ok: true, detail: `Identified introduced error: ${detectedError.split("\n").find((line) => /SyntaxError|Unexpected token/.test(line)) ?? "SyntaxError"}` });

    // 6. Fix it
    const fixRes = await runGated(
      state,
      { requester: "build-engine", action: "file_write", target: "app.mjs" },
      async () => {
        const response = await runHostedFileOperation(
          { operation: "write", path: "app.mjs", content: FIXED_SOURCE, expectedRevision: brokenRevision },
          "dev-user",
          { root },
        );
        return (await response.json()) as { ok?: boolean; revision?: string; error?: string };
      },
    );
    if (!fixRes.ok || !fixRes.value.ok) {
      throw new Error(!fixRes.ok ? fixRes.reason : fixRes.value.error || "Fix step failed");
    }
    state = fixRes.state;
    steps.push({ step: "fix_file", ok: true, detail: "Fixed syntax error in app.mjs through Permission Center." });

    // 7. Run tests
    const testCmd = "node --check app.mjs && node --test app.test.mjs";
    const testRes = await runGated(
      state,
      { requester: "build-engine", action: "terminal", target: testCmd },
      async () => {
        const approval = createHostedTerminalApproval(testCmd);
        return runHostedTerminal({ id: approval.id, token: approval.token, command: testCmd });
      },
    );
    if (!testRes.ok || !testRes.value.ok) {
      throw new Error(!testRes.ok ? testRes.reason : testRes.value.text || testRes.value.error || "Tests failed");
    }
    state = testRes.state;
    steps.push({ step: "run_tests", ok: true, detail: "Build check and unit test passed on fixed app.mjs." });

    // 8. Launch preview
    const modUrl = `${pathToFileURL(join(root, "app.mjs")).href}?t=${Date.now()}`;
    const mod = (await import(/* @vite-ignore */ modUrl)) as { greeting: (name?: string) => string };
    const escapeHtml = (value: string) =>
      value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    const html = `<!doctype html><html><body><main>${escapeHtml(String(mod.greeting("Adrian")))}</main></body></html>`;
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff" });
      res.end(html);
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Preview server failed to bind an ephemeral port.");
    const previewUrl = `http://127.0.0.1:${address.port}/`;
    steps.push({ step: "launch_preview", ok: true, detail: `Preview launched at ${previewUrl}` });

    // 9. Verify the result
    const response = await fetch(previewUrl, { redirect: "error", signal: AbortSignal.timeout(5_000) });
    previewStatus = response.status;
    const body = await response.text();
    if (previewStatus !== 200 || !body.includes("Hello, Adrian — Build Engine verified")) {
      throw new Error(`Preview verification failed (HTTP ${previewStatus}): ${body.slice(0, 200)}`);
    }
    steps.push({ step: "verify_preview", ok: true, detail: "Preview responded HTTP 200 with verified rendered content." });

    // 10. Save it (write durable receipt in hosted workspace)
    const receipt = JSON.stringify(
      {
        ok: true,
        sequence: BUILD_ACCEPTANCE_STEPS,
        detectedError: detectedError.slice(0, 400),
        previewStatus,
        deniedDeleteChecked,
        hubMode,
        liveReplyProof,
        hubRoute: { id: hubRoute.id, status: hubRoute.status },
        missingProviderCheck: { id: missingProviderCheck.id, status: missingProviderCheck.status },
        verifiedAt: new Date().toISOString(),
        scope: "isolated-hosted-workspace",
      },
      null,
      2,
    );
    const saveRes = await runGated(
      state,
      { requester: "build-engine", action: "file_write", target: savedReceiptPath },
      async () => {
        const res = await runHostedFileOperation(
          { operation: "write", path: savedReceiptPath, content: receipt, expectedMissing: true },
          "dev-user",
          { root },
        );
        return (await res.json()) as { ok?: boolean; error?: string };
      },
    );
    if (!saveRes.ok || !saveRes.value.ok) {
      throw new Error(!saveRes.ok ? saveRes.reason : saveRes.value.error || "Save step failed");
    }
    state = saveRes.state;
    steps.push({ step: "save_project", ok: true, detail: `Saved ${savedReceiptPath} in the hosted workspace.` });

    return {
      ok: true,
      workspace: root,
      steps,
      detectedError,
      previewStatus,
      savedReceiptPath,
      deniedDeleteChecked,
      hubMode,
      liveReplyProof,
      hubRoute,
      missingProviderCheck,
      permissionState: state,
    };
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (prevWorkspace === undefined) delete process.env.ADRIAN_BUILD_WORKSPACE;
    else process.env.ADRIAN_BUILD_WORKSPACE = prevWorkspace;
    if (ownsRoot && !options.keepWorkspace) {
      rmSync(root, { recursive: true, force: true });
    }
  }
}
