import { Download, Lock, ShieldCheck, Square, Volume2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { exportEncryptedBrainBackup } from "@/lib/mind/frontier/brain-export";
import { detectWorkspaceContradictions } from "@/lib/mind/frontier/contradiction-detector";
import { forecastProjectMilestones } from "@/lib/mind/frontier/goal-forecast";
import type { Workspace } from "@/lib/mind/types";

type Props = {
  ws: Workspace;
  ownerId: string | null;
};

export function FrontierSovereigntyPanel({ ws, ownerId }: Props) {
  const lockKey = `adrian:local-only-projects:${ownerId ?? "public"}`;
  const [lockedIds, setLockedIds] = useState<string[]>([]);
  const [passphrase, setPassphrase] = useState("");
  const [backupStatus, setBackupStatus] = useState("");
  const [speaking, setSpeaking] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(lockKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setLockedIds(parsed.filter((v): v is string => typeof v === "string"));
      }
    } catch {
      // storage unavailable
    }
    return () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [lockKey]);

  const toggleProjectLock = (id: string) => {
    setLockedIds((cur) => {
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
      try {
        localStorage.setItem(lockKey, JSON.stringify(next));
      } catch {
        // storage unavailable
      }
      return next;
    });
  };

  const contradictions = useMemo(() => detectWorkspaceContradictions(ws, 12), [ws]);
  const forecasts = useMemo(() => forecastProjectMilestones(ws, { windowDays: 14 }), [ws]);
  const activeRuns = ws.runs.filter((r) => r.state === "running" || r.state === "queued").length;
  const openTasks = ws.projects.flatMap((p) => p.tasks ?? []).filter((t) => t.status !== "done").length;

  const briefText = useMemo(() => {
    const topForecast = forecasts.find((f) => f.confidence === "observed" && f.remainingTasks > 0);
    return `Daily Command Brief. ${openTasks} open task${openTasks === 1 ? "" : "s"}, ${activeRuns} active or queued agent run${activeRuns === 1 ? "" : "s"}, ${contradictions.length} potential memory contradiction${contradictions.length === 1 ? "" : "s"}. ${lockedIds.length} project${lockedIds.length === 1 ? " is" : "s are"} marked Local-Only. ${topForecast ? `Active forecast for ${topForecast.projectName}: ${topForecast.summary}` : "No milestone ETA issued until sufficient completed tasks are recorded."}`;
  }, [openTasks, activeRuns, contradictions.length, lockedIds.length, forecasts]);

  const toggleSpeak = () => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setBackupStatus("Browser speech synthesis unavailable on this device.");
      return;
    }
    if (speaking) {
      window.speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    const utter = new SpeechSynthesisUtterance(briefText);
    utter.onend = () => setSpeaking(false);
    utter.onerror = () => setSpeaking(false);
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utter);
    setSpeaking(true);
  };

  const runEncryptedBackup = async () => {
    setBackupStatus("");
    try {
      const backup = await exportEncryptedBrainBackup(ws, passphrase);
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `adrian-brain-backup-${backup.createdAt.slice(0, 10)}.aes.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setBackupStatus(`Encrypted backup exported (${backup.stats.memories} memories, ${backup.stats.projects} projects, SHA-256 ${backup.sha256.slice(0, 10)}…).`);
      setPassphrase("");
    } catch (err) {
      setBackupStatus(err instanceof Error ? err.message : "Could not export backup.");
    }
  };

  return (
    <section role="tabpanel" aria-label="Privacy, Daily Brief and Data Sovereignty" className="space-y-4">
      {/* Daily Command Brief + Audio Brief */}
      <article className="os-glass-card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-emerald-300">Evidence-Grounded Audio &amp; Text Brief</p>
            <h2 className="text-base font-bold">Daily Command Brief</h2>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                const md = `# Adrian's Mind OS — Daily Command Brief (${new Date().toISOString().slice(0, 10)})\n\n${briefText}\n\n- Open tasks: ${openTasks}\n- Active/queued runs: ${activeRuns}\n- Contradictions: ${contradictions.length}\n- Local-Only locks: ${lockedIds.length}\n`;
                const blob = new Blob([md], { type: "text/markdown" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `adrian-daily-brief-${new Date().toISOString().slice(0, 10)}.md`;
                a.click();
                URL.revokeObjectURL(url);
              }}
              data-testid="brief-download-md"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-line px-3 text-xs font-medium hover:border-emerald-400/50"
            >
              <Download size={12} /> Download MD
            </button>
            <button
              type="button"
              onClick={toggleSpeak}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-emerald-400/45 bg-emerald-500/15 px-3 text-xs font-semibold text-emerald-200"
            >
              {speaking ? <Square size={12} /> : <Volume2 size={13} />}
              {speaking ? "Stop audio" : "Play brief (local TTS)"}
            </button>
          </div>
        </div>
        <p className="text-sm text-fg/90 leading-relaxed">{briefText}</p>
        <div className="grid gap-2 sm:grid-cols-4 text-xs">
          <div className="rounded-xl border border-line bg-bg/50 p-3">
            <span className="text-muted block">Open tasks</span>
            <strong className="text-lg font-mono tabular-nums">{openTasks}</strong>
          </div>
          <div className="rounded-xl border border-line bg-bg/50 p-3">
            <span className="text-muted block">Active/queued runs</span>
            <strong className="text-lg font-mono tabular-nums">{activeRuns}</strong>
          </div>
          <div className="rounded-xl border border-line bg-bg/50 p-3">
            <span className="text-muted block">Contradictions</span>
            <strong className="text-lg font-mono tabular-nums text-amber-200">{contradictions.length}</strong>
          </div>
          <div className="rounded-xl border border-line bg-bg/50 p-3">
            <span className="text-muted block">Local-Only locks</span>
            <strong className="text-lg font-mono tabular-nums text-cyan-200">{lockedIds.length}</strong>
          </div>
        </div>
      </article>

      {/* SVG Data Sovereignty Boundary Flow Map */}
      <article className="os-glass-card p-5 space-y-3">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-sky-300">Single-Pane Privacy Architecture</p>
          <h2 className="text-base font-bold flex items-center gap-2">
            <ShieldCheck size={16} /> Data Sovereignty Flow Map
          </h2>
        </div>
        <div className="overflow-x-auto">
          <svg viewBox="0 0 760 150" className="w-full min-w-[560px]" role="img" aria-label="Data boundary flow from Browser to Postgres RLS to External Connectors and Cloud LLMs">
            <defs>
              <linearGradient id="edgeFlow" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#34d399" />
                <stop offset="50%" stopColor="#38bdf8" />
                <stop offset="100%" stopColor="#a78bfa" />
              </linearGradient>
            </defs>
            <path d="M180 75 L230 75 M390 75 L440 75 M590 75 L630 75" stroke="url(#edgeFlow)" strokeWidth="2.5" strokeDasharray="5 4" />
            <rect x="10" y="24" width="170" height="102" rx="14" fill="rgba(16,185,129,0.12)" stroke="#34d399" />
            <text x="95" y="54" textAnchor="middle" fill="#6ee7b7" fontSize="11" fontWeight="700">1. IN-BROWSER LOCAL</text>
            <text x="95" y="76" textAnchor="middle" fill="#e2e8f0" fontSize="10">Workspace Drafts · Diff</text>
            <text x="95" y="92" textAnchor="middle" fill="#e2e8f0" fontSize="10">Frontier Engines ($0)</text>
            <text x="95" y="108" textAnchor="middle" fill="#94a3b8" fontSize="9">AES-GCM-256 Backup</text>

            <rect x="230" y="24" width="160" height="102" rx="14" fill="rgba(56,189,248,0.12)" stroke="#38bdf8" />
            <text x="310" y="54" textAnchor="middle" fill="#7dd3fc" fontSize="11" fontWeight="700">2. POSTGRES RLS</text>
            <text x="310" y="76" textAnchor="middle" fill="#e2e8f0" fontSize="10">Owner-scoped tables</text>
            <text x="310" y="92" textAnchor="middle" fill="#e2e8f0" fontSize="10">Encrypted API Keys</text>
            <text x="310" y="108" textAnchor="middle" fill="#94a3b8" fontSize="9">0042 hash-only logs</text>

            <rect x="440" y="24" width="150" height="102" rx="14" fill="rgba(251,191,36,0.12)" stroke="#fbbf24" />
            <text x="515" y="54" textAnchor="middle" fill="#fcd34d" fontSize="11" fontWeight="700">3. LTL₃ + DCA</text>
            <text x="515" y="76" textAnchor="middle" fill="#e2e8f0" fontSize="10">Prefix Shield Gate</text>
            <text x="515" y="92" textAnchor="middle" fill="#e2e8f0" fontSize="10">Beta Trust Quarantine</text>
            <text x="515" y="108" textAnchor="middle" fill="#94a3b8" fontSize="9">Server receipts only</text>

            <rect x="630" y="24" width="120" height="102" rx="14" fill="rgba(167,139,250,0.12)" stroke="#a78bfa" />
            <text x="690" y="54" textAnchor="middle" fill="#c4b5fd" fontSize="11" fontWeight="700">4. EXTERNAL</text>
            <text x="690" y="76" textAnchor="middle" fill="#e2e8f0" fontSize="10">BYOK LLMs</text>
            <text x="690" y="92" textAnchor="middle" fill="#e2e8f0" fontSize="10">OAuth / MCP</text>
            <text x="690" y="108" textAnchor="middle" fill="#94a3b8" fontSize="9">Explicit opt-in</text>
          </svg>
        </div>
      </article>

      <div className="grid gap-4 md:grid-cols-2">
        {/* Per-Project Local-Only Lock */}
        <article className="os-glass-card p-5 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Lock size={14} className="text-cyan-300" /> Per-Project Local-Only Locks
          </h3>
          <p className="text-xs text-muted">
            Local-only preferences persist per account in this browser. Live server enforcement hooks in once persisted to account settings.
          </p>
          {ws.projects.length === 0 ? (
            <p className="text-xs text-muted">No projects saved yet.</p>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {ws.projects.slice(0, 8).map((project) => {
                const locked = lockedIds.includes(project.id);
                return (
                  <li key={project.id} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-bg/50 px-3 py-2">
                    <span className="font-medium truncate">{project.name}</span>
                    <button
                      type="button"
                      aria-pressed={locked}
                      onClick={() => toggleProjectLock(project.id)}
                      className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                        locked ? "border-cyan-400/60 bg-cyan-500/15 text-cyan-200" : "border-line text-muted"
                      }`}
                    >
                      {locked ? "Local-Only" : "Allow Cloud"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </article>

        {/* Encrypted Full-Brain Backup */}
        <article className="os-glass-card p-5 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Download size={14} className="text-violet-300" /> AES-GCM-256 Encrypted Backup
          </h3>
          <p className="text-xs text-muted">
            PBKDF2-SHA256 (210,000 iterations) encrypted directly inside your browser. Temporary chats are automatically excluded.
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder="Passphrase (min 8 chars)"
              aria-label="Backup encryption passphrase"
              className="flex-1 min-w-[160px] min-h-9 rounded-xl border border-line bg-bg px-3 text-xs"
            />
            <button
              type="button"
              onClick={() => void runEncryptedBackup()}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-violet-400/50 bg-violet-500/15 px-3 text-xs font-semibold text-violet-100"
            >
              <Download size={13} /> Export
            </button>
          </div>
          {backupStatus && <p className="text-xs text-emerald-300" role="status">{backupStatus}</p>}
        </article>
      </div>
    </section>
  );
}
