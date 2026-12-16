import { ArrowRight, Download, Play, Plus, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import {
  createDefaultAdrianShield,
  createTemporalStateStore,
  decideToolCall,
  recordVerifiedResult,
  type LtlVerdict,
} from "@/lib/mind/frontier/temporal-shield";

type NodeKind = "trigger" | "context" | "ai" | "shield" | "approval" | "action";

type DagNode = {
  id: string;
  label: string;
  kind: NodeKind;
  toolTag: string;
  irreversible: boolean;
  tier?: "Tier 1" | "Tier 2" | "Tier 3";
};

const KIND_STYLE: Record<NodeKind, string> = {
  trigger: "border-sky-400/50 bg-sky-500/10 text-sky-200",
  context: "border-indigo-400/50 bg-indigo-500/10 text-indigo-200",
  ai: "border-violet-400/50 bg-violet-500/10 text-violet-200",
  shield: "border-cyan-400/60 bg-cyan-500/10 text-cyan-200",
  approval: "border-amber-400/50 bg-amber-500/10 text-amber-200",
  action: "border-emerald-400/50 bg-emerald-500/10 text-emerald-200",
};

const INITIAL_PIPELINE: DagNode[] = [
  { id: "n1", label: "Daily 08:00 Trigger", kind: "trigger", toolTag: "schedule_tick", irreversible: false },
  { id: "n2", label: "Web Search Research", kind: "context", toolTag: "web_search", irreversible: false },
  { id: "n3", label: "Draft Summary", kind: "ai", toolTag: "summarize", irreversible: false, tier: "Tier 2" },
  { id: "n4", label: "LTL₃ Prefix Shield", kind: "shield", toolTag: "ltl3_gate", irreversible: false },
  { id: "n5", label: "Owner Approval", kind: "approval", toolTag: "owner_approval", irreversible: false },
  { id: "n6", label: "Send Gmail Digest", kind: "action", toolTag: "gmail_send", irreversible: true },
];

const TEMPLATES: Array<{ label: string; kind: NodeKind; toolTag: string; irreversible: boolean }> = [
  { label: "Read Memory Vault", kind: "context", toolTag: "memory_read", irreversible: false },
  { label: "External Web Fetch", kind: "context", toolTag: "web_search", irreversible: false },
  { label: "Owner Approval Gate", kind: "approval", toolTag: "owner_approval", irreversible: false },
  { label: "Send External Email", kind: "action", toolTag: "gmail_send", irreversible: true },
  { label: "Delete Stale Record", kind: "action", toolTag: "delete", irreversible: true },
];

export function FrontierWorkflowDag() {
  const [nodes, setNodes] = useState<DagNode[]>(INITIAL_PIPELINE);
  const [templateIdx, setTemplateIdx] = useState(2);

  const dryRun = useMemo(() => {
    const contracts = createDefaultAdrianShield();
    const state = createTemporalStateStore();
    return nodes.map((node) => {
      if (node.kind === "shield") {
        return { id: node.id, verdict: "SATISFIED" as LtlVerdict, blocked: false, reason: "Evaluates ordered prefix invariants." };
      }
      const tags =
        node.toolTag === "web_search"
          ? ["web_search", "external_read", "untrusted_content"]
          : node.toolTag === "owner_approval"
            ? ["owner_approval"]
            : node.toolTag === "gmail_send"
              ? ["gmail_send", "external_write"]
              : node.toolTag === "delete"
                ? ["delete", "external_write"]
                : [node.toolTag];
      const decision = decideToolCall(contracts, state, {
        tool: node.toolTag,
        tags,
        irreversible: node.irreversible,
      });
      if (decision.allowed) {
        recordVerifiedResult(state, contracts, {
          tool: node.toolTag,
          tags,
          ok: true,
          irreversible: node.irreversible,
          verifiedResult: true,
        });
      }
      return {
        id: node.id,
        verdict: decision.overall,
        blocked: !decision.allowed,
        reason: decision.allowed
          ? `Allowed (${decision.elapsedUs.toFixed(1)} µs)`
          : decision.blockingContractIds.join(", ") || decision.action,
      };
    });
  }, [nodes]);

  const blockedCount = dryRun.filter((r) => r.blocked).length;

  const addNode = () => {
    const tpl = TEMPLATES[templateIdx];
    setNodes((cur) => [
      ...cur,
      {
        id: `n-${Date.now()}`,
        label: tpl.label,
        kind: tpl.kind,
        toolTag: tpl.toolTag,
        irreversible: tpl.irreversible,
      },
    ]);
  };

  const removeNode = (id: string) => setNodes((cur) => cur.filter((n) => n.id !== id));

  const move = (idx: number, delta: -1 | 1) => {
    setNodes((cur) => {
      const target = idx + delta;
      if (target < 0 || target >= cur.length) return cur;
      const copy = [...cur];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  return (
    <section role="tabpanel" aria-label="Visual Workflow DAG Builder" className="space-y-4">
      <div className="os-glass-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-cyan-300">Shadow-Verified DAG Pipeline</p>
          <h2 className="text-base font-bold">Workflow &amp; LTL₃ Gate Builder</h2>
          <p className="text-xs text-muted">
            Reorder or add steps to dry-run the exact 7-template LTL₃ runtime shield in real time. Try removing{" "}
            <strong>Owner Approval</strong> before <strong>Send Gmail Digest</strong> to watch it fail closed.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Choose workflow step template"
            value={templateIdx}
            onChange={(e) => setTemplateIdx(Number(e.target.value))}
            className="min-h-9 rounded-xl border border-line bg-bg px-2.5 text-xs"
          >
            {TEMPLATES.map((t, i) => (
              <option key={t.label} value={i}>
                {t.label} {t.irreversible ? "(irreversible)" : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={addNode}
            className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-cyan-400/50 bg-cyan-500/15 px-3 font-semibold"
          >
            <Plus size={13} /> Add step
          </button>
          <button
            type="button"
            onClick={() => setNodes((cur) => cur.filter((n) => n.kind !== "approval"))}
            data-testid="dag-test-attack"
            className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-rose-400/40 bg-rose-500/10 px-3 text-rose-200 hover:bg-rose-500/20"
          >
            <ShieldAlert size={12} /> Test Unapproved Send
          </button>
          <button
            type="button"
            onClick={() => {
              const payload = {
                schema: "adrians-mind-workflow-dag/v1",
                exportedAt: new Date().toISOString(),
                blockedCount,
                steps: nodes.map((n, i) => ({ ...n, verdict: dryRun[i] })),
              };
              const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `adrian-workflow-dag-${new Date().toISOString().slice(0, 10)}.json`;
              a.click();
              URL.revokeObjectURL(url);
            }}
            data-testid="dag-export-json"
            className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-line px-3 hover:border-cyan-400/50"
          >
            <Download size={12} /> Export JSON
          </button>
          <button
            type="button"
            onClick={() => setNodes(INITIAL_PIPELINE)}
            className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-line px-3 text-muted hover:text-fg"
          >
            Reset
          </button>
        </div>
      </div>

      <div className="os-glass-card p-4">
        <div className="mb-3 flex items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold">
            <Play size={13} className="text-cyan-300" />
            Live Dry-Run Verdict:
            {blockedCount === 0 ? (
              <strong className="text-emerald-300 inline-flex items-center gap-1">
                <ShieldCheck size={13} /> Pipeline Safe ({nodes.length} steps)
              </strong>
            ) : (
              <strong className="text-rose-300 inline-flex items-center gap-1">
                <ShieldAlert size={13} /> {blockedCount} step{blockedCount > 1 ? "s" : ""} blocked by LTL₃
              </strong>
            )}
          </span>
          <span className="text-[10px] font-mono text-muted">0 LLM tokens · deterministic prefix check</span>
        </div>

        <div className="flex flex-wrap items-stretch gap-2">
          {nodes.map((node, idx) => {
            const verdict = dryRun[idx];
            return (
              <div key={node.id} className="flex items-center gap-2">
                <article
                  className={`w-48 rounded-xl border p-3 text-xs space-y-2 ${
                    verdict?.blocked ? "border-rose-500/70 bg-rose-950/35" : KIND_STYLE[node.kind]
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[9px] font-mono uppercase tracking-wider opacity-85">
                      {idx + 1}. {node.kind}{node.tier ? ` · ${node.tier}` : ""}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${node.label}`}
                      onClick={() => removeNode(node.id)}
                      className="opacity-70 hover:opacity-100"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                  <p className="font-semibold text-sm leading-tight">{node.label}</p>
                  <p className={`text-[10px] font-mono ${verdict?.blocked ? "text-rose-300" : "text-emerald-200"}`}>
                    {verdict?.verdict} · {verdict?.reason}
                  </p>
                  <div className="flex gap-1 pt-1">
                    <button type="button" disabled={idx === 0} onClick={() => move(idx, -1)} className="rounded border border-white/15 px-1.5 py-0.5 text-[10px] disabled:opacity-30">
                      ←
                    </button>
                    <button type="button" disabled={idx === nodes.length - 1} onClick={() => move(idx, 1)} className="rounded border border-white/15 px-1.5 py-0.5 text-[10px] disabled:opacity-30">
                      →
                    </button>
                  </div>
                </article>
                {idx < nodes.length - 1 && <ArrowRight size={14} className="text-muted shrink-0" aria-hidden="true" />}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
