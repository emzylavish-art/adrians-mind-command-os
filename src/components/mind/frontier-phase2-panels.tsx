import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { addSchedule, setScheduleEnabled } from "@/lib/mind/fleet";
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
import { addMemory } from "@/lib/mind/workspace";

export function FrontierBriefBanner({ snapshot }: { snapshot: FrontierSnapshot }) {
  const [copied, setCopied] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const brief = useMemo(() => buildFrontierVoiceBrief(snapshot), [snapshot]);

  useEffect(() => () => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  const copyBrief = async () => {
    try {
      await navigator.clipboard.writeText(brief.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const toggleSpeak = () => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    if (speaking) {
      window.speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(brief.text);
    utter.rate = 1.02;
    utter.onend = () => setSpeaking(false);
    utter.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(utter);
  };

  return (
    <div className="rounded-2xl border border-sky-500/30 bg-gradient-to-r from-sky-500/10 via-indigo-500/5 to-transparent p-4 text-xs shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-sky-300">
          Executive Voice Brief · {speaking ? "Speaking (Browser Speech)" : "Ready to read aloud"}
        </span>
        <div className="flex gap-2">
          <button type="button" onClick={toggleSpeak} className="min-h-8 rounded-lg border border-sky-400/40 bg-sky-500/10 px-2.5 text-[11px] font-medium text-sky-100 hover:bg-sky-500/20">
            {speaking ? "Stop audio" : "Speak brief"}
          </button>
          <button type="button" onClick={copyBrief} className="min-h-8 rounded-lg border border-line px-2.5 text-[11px] text-fg/85 hover:bg-white/5">
            {copied ? "Copied" : "Copy brief"}
          </button>
        </div>
      </div>
      {copied && <span role="status" className="sr-only">Executive voice brief copied to clipboard.</span>}
      <p className="mt-2 leading-relaxed text-fg/90">{brief.text}</p>
    </div>
  );
}

export function FrontierBlueprintPanel({
  ws,
  setWs,
  capturedNow,
}: {
  ws: Workspace;
  setWs?: Dispatch<SetStateAction<Workspace>>;
  capturedNow: string;
}) {
  const [goal, setGoal] = useState("Every morning search my notes and research market news then summarize a brief");
  const [intervalOverride, setIntervalOverride] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const blueprint = useMemo(() => {
    const parsed = Number(intervalOverride);
    return generateWorkflowBlueprint(goal, ws, {
      now: capturedNow,
      intervalMinutes: intervalOverride.trim() && Number.isFinite(parsed) && parsed >= 15 ? parsed : undefined,
    });
  }, [goal, ws, capturedNow, intervalOverride]);

  const savePausedDraft = () => {
    if (!setWs) return;
    const instruction = `Blueprint draft (${blueprint.steps.length} steps): ${blueprint.steps.map((s, i) => `${i + 1}. [${s.tool}] ${s.title}`).join("; ")}. Requires owner review before enabling.`;
    setWs((cur) => {
      const added = addSchedule(cur, blueprint.title, null, blueprint.intervalMinutes, capturedNow, "UTC", null, 0, instruction.slice(0, 1950));
      if (!added.ok) {
        setStatus(added.error);
        return cur;
      }
      const newest = added.ws.schedules[0];
      if (!newest) return added.ws;
      setStatus(`Saved "${blueprint.title}" as a paused Fleet draft (disabled, requires review).`);
      return setScheduleEnabled(added.ws, newest.id, false, capturedNow);
    });
  };

  const exportBlueprintJson = () => {
    const payload = {
      schema: "adrians-mind-blueprint/v1",
      capturedAt: capturedNow,
      goal,
      title: blueprint.title,
      intervalMinutes: blueprint.intervalMinutes,
      requiresApproval: blueprint.requiresApproval,
      steps: blueprint.steps,
      twinPreview: blueprint.twinPreview,
      councilVerdict: blueprint.council.verdict,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `adrian-blueprint-${capturedNow.slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatus(`Exported "${blueprint.title}" blueprint JSON.`);
  };

  const copyBlueprintMarkdown = async () => {
    const md = [
      `# ${blueprint.title}`,
      `- Cadence: ${blueprint.intervalMinutes} min`,
      `- Approval required: ${blueprint.requiresApproval ? "yes" : "no"}`,
      `- Twin risk: ${blueprint.twinPreview.baselineRisk} → ${blueprint.twinPreview.counterfactualRisk}/100`,
      `- Council: ${blueprint.council.verdict}`,
      "",
      ...blueprint.steps.map((s, i) => `${i + 1}. **[${s.tool}]** ${s.title} — ${s.reason}`),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(md);
      setStatus("Copied blueprint Markdown steps to clipboard.");
    } catch {
      setStatus("Clipboard unavailable; use Export JSON instead.");
    }
  };

  return (
    <div aria-label="Workflow blueprint generator" className="grid gap-4 md:grid-cols-2">
      <div className="space-y-3 rounded-2xl border border-line bg-white/[0.02] p-4 text-xs">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Workflow Blueprint Generator</h2>
        <label className="block">
          <span className="text-muted">Describe desired workflow in plain language</span>
          <textarea
            rows={4}
            value={goal}
            onChange={(e) => { setGoal(e.target.value); setStatus(null); }}
            className="mt-1 w-full rounded-lg border border-line bg-bg p-2.5 text-xs"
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
            className="mt-1 min-h-9 w-full rounded-lg border border-line bg-bg px-2.5 text-xs"
          />
        </label>
        <p className="text-[11px] text-muted">Maps exclusively to registered Fleet tools. Saving always creates a paused draft (`enabled: false`).</p>
      </div>
      <div className="space-y-3 rounded-2xl border border-line bg-white/[0.02] p-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{blueprint.title}</h3>
          <span className="rounded-full border border-line px-2 py-0.5 text-[10px] uppercase text-muted">
            {blueprint.intervalMinutes}m · {blueprint.requiresApproval ? "approval required" : "read-only"}
          </span>
        </div>
        <ol className="space-y-2">
          {blueprint.steps.map((step, idx) => (
            <li key={step.id} className="rounded-lg border border-line/70 bg-bg/40 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{idx + 1}. {step.title}</span>
                <code className="rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-200">{step.tool}</code>
              </div>
              <p className="mt-0.5 text-muted">{step.reason}{step.dependsOn.length ? ` (after ${step.dependsOn.join(", ")})` : ""}</p>
            </li>
          ))}
        </ol>
        <div className="grid grid-cols-2 gap-2 border-t border-line pt-2.5 text-[11px]">
          <div><span className="text-muted">Twin risk:</span> <span className="font-medium tabular-nums">{blueprint.twinPreview.baselineRisk} → {blueprint.twinPreview.counterfactualRisk}/100</span></div>
          <div><span className="text-muted">Council:</span> <span className="font-medium">{blueprint.council.verdict.replace(/_/g, " ")}</span></div>
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          <button type="button" onClick={exportBlueprintJson} data-testid="blueprint-export-json" className="min-h-8 rounded-lg border border-sky-400/35 bg-sky-500/10 px-2.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20">
            Export JSON
          </button>
          <button type="button" onClick={() => void copyBlueprintMarkdown()} className="min-h-8 rounded-lg border border-line px-2.5 text-[11px] hover:bg-white/5">
            Copy Markdown
          </button>
        </div>
        {setWs ? (
          <div className="space-y-2 pt-1">
            <button type="button" onClick={savePausedDraft} className="min-h-9 w-full rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20">
              Save as paused Fleet draft
            </button>
            {status && <p role="status" className="text-[11px] text-emerald-300">{status}</p>}
          </div>
        ) : (
          status && <p role="status" className="text-[11px] text-emerald-300">{status}</p>
        )}
      </div>
    </div>
  );
}

export function FrontierShortestPathTool({ graph, focusId }: { graph: WorkspaceKnowledgeGraph; focusId: string | null }) {
  const [targetId, setTargetId] = useState("");
  const effectiveTarget = targetId && graph.nodes.some((n) => n.id === targetId)
    ? targetId
    : graph.nodes.find((n) => n.id !== focusId)?.id ?? "";
  const nodeLabelById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n.label])), [graph.nodes]);
  const result = useMemo(
    () => (focusId && effectiveTarget ? findShortestPath(graph, focusId, effectiveTarget) : null),
    [graph, focusId, effectiveTarget],
  );
  if (graph.nodes.length < 2 || !focusId) return null;

  return (
    <div className="rounded-2xl border border-line bg-white/[0.02] p-4 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="frontier-target" className="text-xs font-semibold uppercase tracking-wider text-muted">Shortest Causal Path to:</label>
        <select
          id="frontier-target"
          value={effectiveTarget}
          onChange={(e) => setTargetId(e.target.value)}
          className="min-h-8 rounded-lg border border-line bg-bg px-2 text-xs text-fg"
        >
          {graph.nodes.filter((n) => n.id !== focusId).slice(0, 60).map((n) => (
            <option key={n.id} value={n.id}>[{n.kind}] {n.label}</option>
          ))}
        </select>
      </div>
      {result?.found ? (
        <p className="mt-2 text-muted">
          {result.nodeIds.length - 1} hop(s): <span className="text-fg">{result.nodeIds.map((id) => nodeLabelById.get(id) ?? id).join(" → ")}</span>
        </p>
      ) : (
        <p className="mt-2 text-muted">No connected path between those two entities in the active graph.</p>
      )}
    </div>
  );
}

export function DecisionMemoryCopyButton({
  decision,
  capturedNow,
  setWs,
}: {
  decision: CouncilDecision;
  capturedNow: string;
  setWs?: Dispatch<SetStateAction<Workspace>>;
}) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);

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

  const commitToMemory = () => {
    if (!setWs) return;
    const draft = buildDecisionMemoryDraft(decision, { now: capturedNow, authority: "owner-approved" });
    setWs((cur) => addMemory(cur, { scope: "global", text: draft.text, source: "frontier-decision-council", projectId: null, chatId: null }));
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2400);
  };

  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={copyDraft} className="min-h-8 rounded-lg border border-line px-2.5 text-[11px] hover:bg-white/5">
        {copied ? "Memory draft copied" : "Copy memory note"}
      </button>
      {setWs && (
        <button type="button" onClick={commitToMemory} className="min-h-8 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20">
          {saved ? "Saved to Memory" : "Save to Memory"}
        </button>
      )}
    </div>
  );
}
