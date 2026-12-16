import { Download, Plus, Scale, ShieldCheck, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { rankModelsWithFdrAbstention } from "@/lib/mind/frontier/conformal-calibrator";

type CandidateModel = {
  name: string;
  tier: string;
  costPer1k: string;
  scoresCsv: string;
};

const INITIAL_MODELS: CandidateModel[] = [
  { name: "Tier1-Local", tier: "Local ~300 MB", costPer1k: "$0.000", scoresCsv: "0.71, 0.74, 0.69, 0.72, 0.73, 0.70" },
  { name: "Tier2-7B", tier: "Local 4-bit", costPer1k: "$0.000", scoresCsv: "0.72, 0.75, 0.68, 0.73, 0.71, 0.72" },
  { name: "Tier3-Cloud", tier: "Frontier BYOK", costPer1k: "$0.006", scoresCsv: "0.88, 0.90, 0.87, 0.91, 0.89, 0.90" },
];

function parseScores(csv: string): number[] {
  return csv
    .split(/[,\s]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 1);
}

export function FrontierArenaPanel() {
  const [models, setModels] = useState<CandidateModel[]>(INITIAL_MODELS);
  const [fdrQ, setFdrQ] = useState(0.2);
  const [newName, setNewName] = useState("");
  const [newCost, setNewCost] = useState("$0.002");

  const comparisons = useMemo(
    () =>
      rankModelsWithFdrAbstention(
        models.map((m) => ({ name: m.name, scores: parseScores(m.scoresCsv) })),
        fdrQ,
      ),
    [models, fdrQ],
  );

  const addModel = () => {
    const clean = newName.trim().slice(0, 32);
    if (!clean || models.some((m) => m.name.toLowerCase() === clean.toLowerCase())) return;
    setModels((cur) => [...cur, { name: clean, tier: "Custom candidate", costPer1k: newCost.trim() || "$0.000", scoresCsv: "0.80, 0.82, 0.79, 0.81" }]);
    setNewName("");
  };

  const exportArenaJson = () => {
    const payload = {
      schema: "adrians-mind-arena/v1",
      exportedAt: new Date().toISOString(),
      fdrQ,
      models: models.map((m) => ({ ...m, parsedScores: parseScores(m.scoresCsv) })),
      comparisons,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `adrian-model-arena-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section role="tabpanel" aria-label="Multi-Model Comparison Arena" className="space-y-4">
      <div className="os-glass-card p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-violet-300">BH-FDR Controlled Model Ranking</p>
            <h2 className="text-base font-bold flex items-center gap-2">
              <Scale size={16} /> Multi-Model Comparison &amp; Abstention Arena
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs flex items-center gap-2 text-muted">
              FDR q = <strong className="text-fg font-mono">{fdrQ.toFixed(2)}</strong>
              <input
                type="range"
                min={0.05}
                max={0.4}
                step={0.05}
                value={fdrQ}
                onChange={(e) => setFdrQ(Number(e.target.value))}
                aria-label="False discovery rate q threshold"
              />
            </label>
            <button
              type="button"
              onClick={exportArenaJson}
              data-testid="arena-export-json"
              className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-line px-2.5 text-xs hover:border-violet-400/50"
            >
              <Download size={12} /> JSON
            </button>
          </div>
        </div>
        <p className="text-xs text-muted">
          <ShieldCheck size={12} style={{ display: "inline", verticalAlign: "-2px", marginRight: 5 }} />
          Paste real eval trial scores (`0..1`) from your BYOK runs or `0042` logs. Benjamini–Hochberg FDR refuses to declare a winner when score distributions overlap — preventing provider thrashing on noise.
        </p>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            maxLength={32}
            placeholder="Add model name (e.g. Grok-4.5)"
            aria-label="New candidate model name"
            className="min-h-8 rounded-lg border border-line bg-bg px-2.5 text-xs"
          />
          <input
            value={newCost}
            onChange={(e) => setNewCost(e.target.value)}
            maxLength={12}
            placeholder="$0.002"
            aria-label="Cost per 1k tokens"
            className="w-24 min-h-8 rounded-lg border border-line bg-bg px-2.5 text-xs font-mono"
          />
          <button
            type="button"
            onClick={addModel}
            data-testid="arena-add-model"
            className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-violet-400/45 bg-violet-500/15 px-3 text-xs font-medium text-violet-200 hover:bg-violet-500/25"
          >
            <Plus size={12} /> Add Model
          </button>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {models.map((model, idx) => {
          const parsed = parseScores(model.scoresCsv);
          const mean = parsed.length ? parsed.reduce((a, b) => a + b, 0) / parsed.length : 0;
          return (
            <article key={model.name} className="os-glass-card p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-sm">{model.name}</strong>
                <div className="flex items-center gap-1.5">
                  <span className="rounded-full border border-line px-2 py-0.5 font-mono text-[10px] text-muted">{model.costPer1k}/1k</span>
                  {models.length > 2 && (
                    <button
                      type="button"
                      aria-label={`Remove ${model.name}`}
                      onClick={() => setModels((cur) => cur.filter((_, i) => i !== idx))}
                      className="rounded border border-line p-1 text-muted hover:text-rose-300"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
              </div>
              <p className="text-muted">{model.tier}</p>
              <div className="text-2xl font-bold font-mono tabular-nums text-sky-300">
                {(mean * 100).toFixed(1)}%
              </div>
              {parsed.length < 2 && (
                <p className="text-[10px] text-amber-300" role="alert">Enter at least 2 numeric scores between 0 and 1.</p>
              )}
              <label className="block space-y-1">
                <span className="text-[10px] uppercase tracking-wider text-muted">Eval scores (0..1)</span>
                <input
                  value={model.scoresCsv}
                  onChange={(e) =>
                    setModels((cur) => cur.map((m, i) => (i === idx ? { ...m, scoresCsv: e.target.value } : m)))
                  }
                  className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 font-mono text-[11px]"
                />
              </label>
            </article>
          );
        })}
      </div>

      <div className="os-glass-card p-4 space-y-2">
        <h3 className="text-sm font-semibold">Pairwise Statistical Decisions</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-line text-left text-muted">
                <th className="py-2 pr-3">Comparison</th>
                <th className="py-2 pr-3">Δ Mean</th>
                <th className="py-2 pr-3">Raw p</th>
                <th className="py-2 pr-3">BH Adj p</th>
                <th className="py-2">Verdict</th>
              </tr>
            </thead>
            <tbody>
              {comparisons.map((row) => (
                <tr key={row.pairId} className="border-b border-line/50">
                  <td className="py-2 pr-3 font-medium">
                    {row.modelA} vs {row.modelB}
                  </td>
                  <td className="py-2 pr-3 font-mono tabular-nums">{(row.meanDiff * 100).toFixed(1)}%</td>
                  <td className="py-2 pr-3 font-mono tabular-nums">{row.pValue.toFixed(4)}</td>
                  <td className="py-2 pr-3 font-mono tabular-nums">{row.adjustedP.toFixed(4)}</td>
                  <td className="py-2">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        row.decision === "abstain_tie"
                          ? "border-amber-400/40 bg-amber-500/10 text-amber-200"
                          : "border-emerald-400/40 bg-emerald-500/10 text-emerald-200"
                      }`}
                    >
                      {row.decision === "abstain_tie"
                        ? "Abstain (statistically tied)"
                        : row.decision === "declare_A_better"
                          ? `${row.modelA} wins`
                          : `${row.modelB} wins`}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
