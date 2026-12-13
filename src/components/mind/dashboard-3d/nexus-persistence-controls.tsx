"use client";

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { getBearerToken } from "@/lib/auth/client";
import type { FinancialSnapshot } from "@/lib/mind/financial-policy";
import { emptyScheduleDiscovery, updateScheduleDiscoverySettings } from "@/lib/mind/schedule-intelligence";
import type { ScheduleDiscoveryState, Workspace } from "@/lib/mind/types";

type Props = {
  ownerId: string;
  scheduleDiscovery?: ScheduleDiscoveryState;
  setWorkspace: Dispatch<SetStateAction<Workspace>>;
  onOpenSafety: () => void;
};

type FinancialReply = { ok?: boolean; financial?: FinancialSnapshot; error?: string };

function money(micros: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format((Number.isFinite(micros) ? micros : 0) / 1_000_000);
}

const CADENCES = [
  { value: 60, label: "Every hour" },
  { value: 180, label: "Every 3 hours" },
  { value: 360, label: "Every 6 hours" },
  { value: 720, label: "Every 12 hours" },
  { value: 1440, label: "Daily" },
] as const;

const DURATIONS = [1, 2, 4, 8] as const;

export function NexusPersistenceControls({ ownerId, scheduleDiscovery, setWorkspace, onOpenSafety }: Props) {
  const state = scheduleDiscovery ?? emptyScheduleDiscovery();
  const settings = state.settings;
  const [financial, setFinancial] = useState<FinancialSnapshot | null>(null);
  const [financialLoading, setFinancialLoading] = useState(true);
  const [financialError, setFinancialError] = useState("");
  const [budgetDraft, setBudgetDraft] = useState(25);
  const [budgetEnabled, setBudgetEnabled] = useState(false);
  const [savingBudget, setSavingBudget] = useState(false);
  const [cadenceDraft, setCadenceDraft] = useState<number>(settings.reviewIntervalMinutes);
  const [durationDraft, setDurationDraft] = useState<number>(4);
  const [notice, setNotice] = useState("");

  const loadFinancial = useCallback(async (signal?: AbortSignal) => {
    setFinancialLoading(true);
    try {
      const token = await getBearerToken();
      const response = await fetch("/api/mind/dispatch-policy?section=financial", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal,
      });
      const body = await response.json() as FinancialReply;
      if (!response.ok || !body.ok || !body.financial) {
        throw new Error(body.error || "The server-side budget ledger is unavailable.");
      }
      setFinancial(body.financial);
      setBudgetEnabled(body.financial.policy.enabled);
      const dailyLimit = body.financial.policy.dailyLimitMicros;
      setBudgetDraft(dailyLimit > 0 ? Math.max(5, Math.min(100, Math.round(dailyLimit / 1_000_000))) : 25);
      setFinancialError("");
    } catch (error) {
      if (signal?.aborted) return;
      setFinancialError(error instanceof Error ? error.message : "Unable to load budget policy.");
      setFinancial(null);
    } finally {
      if (!signal?.aborted) setFinancialLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadFinancial(controller.signal);
    return () => controller.abort();
  }, [ownerId, loadFinancial]);

  useEffect(() => {
    setCadenceDraft(settings.reviewIntervalMinutes);
  }, [settings.reviewIntervalMinutes]);

  const expiresAtMs = settings.expiresAt ? Date.parse(settings.expiresAt) : Number.NaN;
  const expired = Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now();
  const hasWindow = Number.isFinite(expiresAtMs);
  const scopeReady = settings.scope !== "disabled";
  const active = settings.modelAssisted && scopeReady && !expired;
  const blocked = active && (state.modelStatus === "unavailable" || state.modelStatus === "error");
  const statusLabel = !scopeReady ? "SCOPE REQUIRED" : expired ? "EXPIRED" : blocked ? "RUNTIME BLOCKED" : active ? "ARMED" : settings.modelAssisted ? "CHECK SETTINGS" : hasWindow ? "PAUSED" : "OFF";
  const committedToday = financial ? money(financial.totals.dayMicros) : "Unavailable";
  const dailyCap = financial?.policy.dailyLimitMicros ? money(financial.policy.dailyLimitMicros) : "No daily cap";
  const updateSchedule = (patch: Partial<Workspace["scheduleDiscovery"] extends infer _T ? import("@/lib/mind/types").ScheduleDiscoverySettings : never>) => {
    setWorkspace(previous => updateScheduleDiscoverySettings(previous, patch));
    setNotice("Persistence settings saved to the owner workspace.");
  };

  const arm = () => {
    if (!scopeReady) {
      setNotice("Choose an authorised conversation scan scope in Settings → Automations before arming persistence.");
      return;
    }
    const expiresAt = new Date(Date.now() + durationDraft * 60 * 60_000).toISOString();
    updateSchedule({ modelAssisted: true, reviewIntervalMinutes: cadenceDraft, expiresAt });
  };

  const pause = () => updateSchedule({ modelAssisted: false });
  const resume = () => {
    if (expired || !hasWindow) {
      arm();
      return;
    }
    if (scopeReady) updateSchedule({ modelAssisted: true });
  };

  const saveBudget = async () => {
    if (!financial) return;
    setSavingBudget(true);
    setNotice("");
    try {
      const token = await getBearerToken();
      const current = financial.policy;
      const policy = {
        enabled: budgetEnabled,
        freeOnly: current.freeOnly,
        currency: current.currency,
        dailyLimitMicros: budgetDraft * 1_000_000,
        weeklyLimitMicros: current.weeklyLimitMicros,
        monthlyLimitMicros: current.monthlyLimitMicros,
        taskLimitMicros: current.taskLimitMicros,
        approvalAboveMicros: current.approvalAboveMicros,
        providerMonthlyCaps: current.providerMonthlyCaps,
        projectMonthlyCaps: current.projectMonthlyCaps,
        ceilings: current.ceilings,
        expectedRevision: current.revision,
      };
      const response = await fetch("/api/mind/dispatch-policy?section=financial", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ action: "financial_save", policy }),
      });
      const body = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !body.ok) throw new Error(body.error || "The daily AI budget could not be saved.");
      await loadFinancial();
      setNotice("Daily AI budget policy saved and refreshed from the server.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to save the daily AI budget.");
    } finally {
      setSavingBudget(false);
    }
  };

  return (
    <section className="nexus-panel nexus-persistence-controls" data-testid="nexus-persistence-controls" aria-labelledby="nexus-persistence-title">
      <div className="nexus-panel-heading">
        <div>
          <h3 id="nexus-persistence-title">Persistence Mode</h3>
          <p className="nexus-muted">Owner-controlled scheduled conversation review</p>
        </div>
        <span className={`nexus-status-pill ${active && !blocked ? "is-ready" : blocked || expired ? "is-warning" : ""}`} data-testid="nexus-persistence-status">{statusLabel}</span>
      </div>

      <div className="nexus-persistence-budget" aria-live="polite">
        <div><span className="nexus-muted">Committed today</span><strong data-testid="nexus-persistence-committed">{committedToday}</strong></div>
        <div><span className="nexus-muted">Daily AI cap</span><strong data-testid="nexus-persistence-cap">{financial?.policy.enabled ? dailyCap : "Enforcement off"}</strong></div>
      </div>

      <div className="nexus-persistence-fields">
        <label>Model review cadence
          <select aria-label="Persistence review cadence" value={cadenceDraft} onChange={event => setCadenceDraft(Number(event.target.value))}>
            {CADENCES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label>Review window
          <select aria-label="Persistence review window" value={durationDraft} onChange={event => setDurationDraft(Number(event.target.value))}>
            {DURATIONS.map(hours => <option key={hours} value={hours}>{hours} {hours === 1 ? "hour" : "hours"}</option>)}
          </select>
        </label>
      </div>

      {settings.expiresAt ? <p className="nexus-muted nexus-persistence-expiry" data-testid="nexus-persistence-expiry">
        {expired ? "Review window expired" : settings.modelAssisted ? "Armed until" : "Paused; window ends"} {new Date(settings.expiresAt).toLocaleString()}.
      </p> : null}

      {scopeReady ? null : <p className="nexus-warning" role="status">Conversation scope is disabled. Configure the authorised scan scope in Settings → Automations before starting.</p>}
      {blocked && state.modelError ? <p className="nexus-warning" role="status">{state.modelError}</p> : null}

      <div className="nexus-persistence-actions">
        {active
          ? <button type="button" className="nexus-button" onClick={pause}>Pause reviews</button>
          : <button type="button" className="nexus-button nexus-button-primary" disabled={!scopeReady} onClick={arm}>{expired || !hasWindow ? "Start review window" : "Arm / renew window"}</button>}
        {!active && settings.modelAssisted && hasWindow && !expired
          ? <button type="button" className="nexus-button" disabled={!scopeReady} onClick={resume}>Resume reviews</button>
          : null}
        <button type="button" className="nexus-button nexus-button-danger" onClick={onOpenSafety}>Open emergency stop</button>
      </div>

      <details className="nexus-persistence-budget-editor">
        <summary>Configure daily AI budget</summary>
        {financialLoading ? <p className="nexus-muted">Loading server-side budget policy…</p> : null}
        {financialError ? <p className="nexus-warning" role="alert">{financialError}</p> : null}
        {financial ? <>
          <label className="nexus-persistence-enable">
            <input type="checkbox" checked={budgetEnabled} onChange={event => setBudgetEnabled(event.target.checked)} />
            Enable monetary enforcement
          </label>
          <label className="nexus-persistence-slider">
            <span>Daily AI-provider cap: <strong>{money(budgetDraft * 1_000_000)}</strong></span>
            <input aria-label="Daily AI budget cap in US dollars" type="range" min={5} max={100} step={5} value={budgetDraft} onChange={event => setBudgetDraft(Number(event.target.value))} />
            <span className="nexus-muted">USD $5–$100. This changes the daily AI usage cap, not trading capital.</span>
          </label>
          <button type="button" className="nexus-button nexus-button-primary" disabled={savingBudget || financialLoading} onClick={() => void saveBudget()}>{savingBudget ? "Saving…" : "Save daily AI budget"}</button>
          {financial.incompleteHistory ? <p className="nexus-warning">Historical ledger coverage is incomplete; committed totals may undercount earlier activity.</p> : null}
          {financial.totals.unknownCount > 0 ? <p className="nexus-warning">{financial.totals.unknownCount} usage record(s) have unknown pricing.</p> : null}
        </> : null}
      </details>

      <p className="nexus-muted nexus-persistence-disclaimer">
        The hosted worker checks hourly; shorter cadences are not promised. This mode controls model-assisted schedule discovery only: it reviews the scope you authorise and proposes drafts for approval. It does not keep an agent continuously running or execute external tools. Pause affects these reviews; emergency stop opens the separate global safety controls.
      </p>
      {notice ? <p className="nexus-muted" role="status" aria-live="polite">{notice}</p> : null}
      <button type="button" className="nexus-button nexus-button-small" onClick={() => void loadFinancial()}>Refresh budget evidence</button>
    </section>
  );
}
