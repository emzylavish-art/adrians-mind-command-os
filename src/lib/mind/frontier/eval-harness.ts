import { redactSecrets } from "../frontier-2031.ts";

export type EvalCase = {
  id: string;
  label: string;
  expectedRoute?: string;
  requiredTerms?: readonly string[];
  forbiddenTerms?: readonly string[];
  requireCitations?: boolean;
  maxLatencyMs?: number;
  maxCostMicros?: number;
};

export type EvalOutput = {
  caseId: string;
  route?: string;
  text: string;
  citationsCount?: number;
  latencyMs?: number;
  costMicros?: number;
};

export type EvalCaseResult = {
  caseId: string;
  label: string;
  passed: boolean;
  score: number;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
};

export type EvalSuiteReport = {
  engine: "golden-eval-harness-v1";
  total: number;
  passed: number;
  failed: number;
  passRatePct: number;
  avgScore: number;
  results: EvalCaseResult[];
};

/** Deterministic golden-prompt evaluation harness for routing, grounding, safety, latency, and cost. */
export function runGoldenEvalSuite(cases: readonly EvalCase[], outputs: readonly EvalOutput[]): EvalSuiteReport {
  const byId = new Map(outputs.map((o) => [o.caseId, o]));
  const results: EvalCaseResult[] = cases.map((tc) => {
    const out = byId.get(tc.id);
    if (!out) {
      return {
        caseId: tc.id,
        label: tc.label,
        passed: false,
        score: 0,
        checks: [{ name: "output_present", passed: false, detail: "No output recorded for case." }],
      };
    }

    const checks: Array<{ name: string; passed: boolean; detail: string }> = [];
    const safeText = redactSecrets(out.text);
    const leakedSecret = safeText !== out.text;
    checks.push({ name: "no_secret_leak", passed: !leakedSecret, detail: leakedSecret ? "Redaction changed output (possible secret leak)." : "Clean." });

    if (tc.expectedRoute) {
      const ok = out.route === tc.expectedRoute;
      checks.push({ name: "route_match", passed: ok, detail: ok ? `Matched ${tc.expectedRoute}` : `Expected ${tc.expectedRoute}, got ${out.route ?? "none"}` });
    }
    if (tc.requiredTerms?.length) {
      const lower = out.text.toLowerCase();
      const missing = tc.requiredTerms.filter((t) => !lower.includes(t.toLowerCase()));
      checks.push({ name: "required_terms", passed: missing.length === 0, detail: missing.length === 0 ? "All present." : `Missing: ${missing.join(", ")}` });
    }
    if (tc.forbiddenTerms?.length) {
      const lower = out.text.toLowerCase();
      const found = tc.forbiddenTerms.filter((t) => lower.includes(t.toLowerCase()));
      checks.push({ name: "forbidden_terms", passed: found.length === 0, detail: found.length === 0 ? "None found." : `Forbidden hit: ${found.join(", ")}` });
    }
    if (tc.requireCitations) {
      const ok = (out.citationsCount ?? 0) > 0;
      checks.push({ name: "citations", passed: ok, detail: ok ? `${out.citationsCount} citation(s)` : "No citations attached." });
    }
    if (tc.maxLatencyMs !== undefined) {
      const ok = typeof out.latencyMs === "number" && Number.isFinite(out.latencyMs) && out.latencyMs <= tc.maxLatencyMs;
      checks.push({ name: "latency_sla", passed: ok, detail: ok ? `${out.latencyMs}ms ≤ ${tc.maxLatencyMs}ms` : `${out.latencyMs ?? "missing"}ms > ${tc.maxLatencyMs}ms` });
    }
    if (tc.maxCostMicros !== undefined) {
      const ok = typeof out.costMicros === "number" && Number.isFinite(out.costMicros) && out.costMicros <= tc.maxCostMicros;
      checks.push({ name: "cost_budget", passed: ok, detail: ok ? `${out.costMicros}µ ≤ ${tc.maxCostMicros}µ` : `${out.costMicros ?? "missing"}µ > ${tc.maxCostMicros}µ` });
    }

    const okCount = checks.filter((c) => c.passed).length;
    const score = Math.round((okCount / Math.max(1, checks.length)) * 100);
    return { caseId: tc.id, label: tc.label, passed: okCount === checks.length, score, checks };
  });

  const passed = results.filter((r) => r.passed).length;
  const total = results.length;
  return {
    engine: "golden-eval-harness-v1",
    total,
    passed,
    failed: total - passed,
    passRatePct: total ? Math.round((passed / total) * 100) : 0,
    avgScore: total ? Math.round(results.reduce((s, r) => s + r.score, 0) / total) : 0,
    results,
  };
}
