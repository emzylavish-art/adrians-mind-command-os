import { useMemo, useState } from "react";
import {
  buildDecisionMemoryDraft,
  buildFrontierVoiceBrief,
  findShortestPath,
  generateWorkflowBlueprint,
  type CouncilDecision,
  type FrontierSnapshot,
  type WorkspaceKnowledgeGraph,
} from "@/lib/mind/frontier";
import type { Workspace } from "@/lib/mind/types";

export function FrontierBriefBanner({ snapshot }: { snapshot: FrontierSnapshot }) {
  const [copied, setCopied] = useState(false);
  const brief = useMemo(() => buildFrontierVoiceBrief(snapshot), [snapshot]);

  const copyBrief = async () => {
    try {
      await navigator.clipboard.writeText(brief.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="rounded-panel border border-sky-500/25 bg-sky-500/5 p-3.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-sky-300">Executive Voice Brief · Ready to read aloud</span>
        <button type="button" onClick={copyBrief} className="min-h-8 rounded border border-sky-500/35 px-2.5 text-[11px] text-sky-200 hover:bg-sky-500/10">
          {copied ? "Copied" : "Copy brief"}
        </button>
      </div>
      <p className="mt-1.5 leading-relaxed text-fg/90">{brief.text}</p>
    </div>
  );
}

export function FrontierBlueprintPanel({ ws, capturedNow }: { ws: Workspace; capturedNow: string }) {
  const [goal, setGoal] = useState("Every morning search my notes and research market news then summarize a brief");
  const [intervalOverride, setIntervalOverride] = useState("");
  const blueprint = useMemo(() => {
    const parsed = Number(intervalOverride);
    return generateWorkflowBlueprint(goal, ws, {
      now: capturedNow,
      intervalMinutes: intervalOverride.trim() && Number.isFinite(parsed) && parsed >= 15 ? parsed : undefined,
    });
  }, [goal, ws, capturedNow, intervalOverride]);

  return (
    <section role="tabpanel" aria-label="Workflow blueprint generator" className="grid gap-4 md:grid-cols-2">
      <div className="space-y-3 rounded-panel border border-line p-4 text-xs">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Workflow Blueprint Generator (Dry-Run Only)</h2>
        <label className="block">
          <span className="text-muted">Describe desired workflow in plain language</span>
          <textarea
            rows={4}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            className="mt-1 w-full rounded border border-line bg-bg p-2 text-xs"
            placeholder="e.g. Daily search my notes, inspect active projects, and summarize a morning brief"
          />
        </label>
        <label className="block">
          <span className="text-muted">Override cadence (minutes, optional)</span>
          <input
            type="number"
            min={15}
            max={10080}
            value={intervalOverride}
            onChange={(e) => setIntervalOverride(e.target.value)}
            placeholder={`Auto-detected: ${blueprint.intervalMinutes} min`}
            className="mt-1 min-h-9 w-full rounded border border-line bg-bg px-2 text-xs"
          />
        </label>
        <p className="text-[11px] text-muted">
          Maps exclusively to registered Fleet tools. Nothing is scheduled or executed automatically.
        </p>
      </div>
      <div className="space-y-3 rounded-panel border border-line p-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{blueprint.title}</h3>
          <span className="rounded border border-line px-2 py-0.5 text-[10px] uppercase text-muted">
            {blueprint.intervalMinutes}m · {blueprint.requiresApproval ? "approval required" : "read-only"}
          </span>
        </div>
        <ol className="space-y-2">
          {blueprint.steps.map((step, idx) => (
            <li key={step.id} className="rounded border border-line/70 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{idx + 1}. {step.title}</span>
                <code className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-sky-200">{step.tool}</code>
              </div>
              <p className="mt-0.5 text-muted">{step.reason}{step.dependsOn.length ? ` (after ${step.dependsOn.join(", ")})` : ""}</p>
            </li>
          ))}
        </ol>
        <div className="grid grid-cols-2 gap-2 border-t border-line pt-2.5 text-[11px]">
          <div><span className="text-muted">Twin risk:</span> <span className="font-medium tabular-nums">{blueprint.twinPreview.baselineRisk} → {blueprint.twinPreview.counterfactualRisk}/100</span></div>
          <div><span className="text-muted">Council:</span> <span className="font-medium">{blueprint.council.verdict.replace(/_/g, " ")}</span></div>
        </div>
      </div>
    </section>
  );
}

export function FrontierShortestPathTool({ graph, focusId }: { graph: WorkspaceKnowledgeGraph; focusId: string | null }) {
  const [targetId, setTargetId] = useState("");
  const effectiveTarget = targetId && graph.nodes.some((n) => n.id === targetId)
    ? targetId
    : graph.nodes.find((n) => n.id !== focusId)?.id ?? "";
  const result = useMemo(
    () => (focusId && effectiveTarget ? findShortestPath(graph, focusId, effectiveTarget) : null),
    [graph, focusId, effectiveTarget],
  );
  if (graph.nodes.length < 2 || !focusId) return null;

  return (
    <div className="rounded-panel border border-line p-4 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="frontier-target" className="text-xs font-semibold uppercase tracking-wider text-muted">Shortest Causal Path to:</label>
        <select
          id="frontier-target"
          value={effectiveTarget}
          onChange={(e) => setTargetId(e.target.value)}
          className="min-h-8 rounded border border-line bg-bg px-2 text-xs text-fg"
        >
          {graph.nodes.filter((n) => n.id !== focusId).slice(0, 60).map((n) => (
            <option key={n.id} value={n.id}>[{n.kind}] {n.label}</option>
          ))}
        </select>
      </div>
      {result?.found ? (
        <p className="mt-2 text-muted">
          {result.nodeIds.length - 1} hop(s): <span className="text-fg">{result.nodeIds.join(" → ")}</span>
        </p>
      ) : (
        <p className="mt-2 text-muted">No connected path between those two entities in the active graph.</p>
      )}
    </div>
  );
}

export function DecisionMemoryCopyButton({ decision, capturedNow }: { decision: CouncilDecision; capturedNow: string }) {
  const [copied, setCopied] = useState(false);
  const copyDraft = async () => {
    const draft = buildDecisionMemoryDraft(decision, { now: capturedNow });
    try {
      await navigator.clipboard.writeText(draft.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };
  return (
    <button type="button" onClick={copyDraft} className="min-h-8 rounded border border-line px-2.5 text-[11px] hover:bg-white/5">
      {copied ? "Memory draft copied" : "Copy as institutional memory note"}
    </button>
  );
}
