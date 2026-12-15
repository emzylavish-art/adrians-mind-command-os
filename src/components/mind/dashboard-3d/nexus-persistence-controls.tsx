import { useEffect, useState } from "react";
import { Clock3, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { getBearerToken } from "@/lib/auth/client";
import { FinancialControls } from "@/components/mind/financial-controls";
import { DEFAULT_NEXUS_PERSISTENCE_PREFERENCES, normalizeNexusPersistencePreferences, type NexusPersistencePreferences } from "@/lib/mind/dashboard/nexus-persistence-preferences";

type Preferences = NexusPersistencePreferences;
type DispatchPolicy = { paused: boolean; dailyLimit: number; revision: number; usedToday: number };
const defaults: Preferences = DEFAULT_NEXUS_PERSISTENCE_PREFERENCES;
const keyFor = (ownerId: string) => "adrian:nexus:persistence-preferences:v1:" + ownerId;
function readPreferences(ownerId: string): Preferences {
  try {
    const raw = localStorage.getItem(keyFor(ownerId));
    if (!raw) return defaults;
    return normalizeNexusPersistencePreferences(JSON.parse(raw));
  } catch { return defaults; }
}
async function requestDispatchPolicy(method: "GET" | "POST", body?: { paused: boolean; dailyLimit: number; expectedRevision: number }) {
  const token = getBearerToken();
  const response = await fetch("/api/mind/dispatch-policy", {
    credentials: "same-origin",
    method,
    headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error || "Account dispatch policy is unavailable.");
  return result.policy as DispatchPolicy | undefined;
}

/** Owner-scoped preferences plus the existing durable provider-dispatch pause control. */
export function NexusPersistenceControls({ ownerId, onOpenSafety, compact = false, includeFinancialControls = true }: { ownerId: string; onOpenSafety: () => void; compact?: boolean; includeFinancialControls?: boolean }) {
  const [preferences, setPreferences] = useState<Preferences>(defaults);
  const [loadedOwner, setLoadedOwner] = useState<string | null>(null);
  const [policy, setPolicy] = useState<DispatchPolicy | null>(null);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyNotice, setPolicyNotice] = useState("");
  const [preferencesNotice, setPreferencesNotice] = useState("");
  useEffect(() => {
    setLoadedOwner(null);
    setPreferences(readPreferences(ownerId));
    setLoadedOwner(ownerId);
  }, [ownerId]);
  useEffect(() => {
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<{ ownerId: string; preferences: Preferences }>).detail;
      if (detail?.ownerId === ownerId) setPreferences(normalizeNexusPersistencePreferences(detail.preferences));
    };
    window.addEventListener("adrian:persistence-preferences-updated", handle);
    return () => window.removeEventListener("adrian:persistence-preferences-updated", handle);
  }, [ownerId]);
  useEffect(() => {
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<{ ownerId: string; policy: DispatchPolicy; notice: string }>).detail;
      if (detail?.ownerId === ownerId && detail.policy) { setPolicy(detail.policy); setPolicyNotice(detail.notice || ""); }
    };
    window.addEventListener("adrian:dispatch-policy-updated", handle);
    return () => window.removeEventListener("adrian:dispatch-policy-updated", handle);
  }, [ownerId]);
  useEffect(() => {
    if (loadedOwner !== ownerId) return;
    try {
      localStorage.setItem(keyFor(ownerId), JSON.stringify(preferences));
      setPreferencesNotice("");
    } catch {
      setPreferencesNotice("Browser storage is unavailable; cadence and duration changes will not survive a reload.");
    }
  }, [ownerId, preferences, loadedOwner]);
  useEffect(() => {
    let alive = true;
    setPolicy(null);
    setPolicyNotice("");
    void requestDispatchPolicy("GET").then(value => { if (alive && value) setPolicy(value); }).catch(error => { if (alive) setPolicyNotice(error instanceof Error ? error.message : "Account dispatch policy is unavailable."); });
    return () => { alive = false; };
  }, [ownerId]);
  // Never render a previous account's local preferences while the new owner is loading.
  const visiblePreferences = loadedOwner === ownerId ? preferences : defaults;
  const update = (patch: Partial<Preferences>) => {
    const next = { ...preferences, ...patch };
    setPreferences(next);
    window.dispatchEvent(new CustomEvent("adrian:persistence-preferences-updated", { detail: { ownerId, preferences: next } }));
  };
  const updateDispatchPolicy = async () => {
    if (!policy || policyBusy) return;
    setPolicyBusy(true);
    setPolicyNotice("");
    try {
      await requestDispatchPolicy("POST", { paused: !policy.paused, dailyLimit: policy.dailyLimit, expectedRevision: policy.revision });
      // The POST endpoint returns an acknowledgement, not a policy snapshot.
      // Its successful revision-checked update increments revision exactly once.
      const saved: DispatchPolicy = { ...policy, paused: !policy.paused, revision: policy.revision + 1 };
      setPolicy(saved);
      let refreshed: DispatchPolicy | undefined;
      try {
        refreshed = await requestDispatchPolicy("GET");
        if (!refreshed) throw new Error("The saved policy could not be re-read.");
      } catch (refreshError) {
        if (!saved) throw refreshError;
        const notice = "The policy change was accepted by the server, but its confirmation refresh failed. The displayed state is the saved response; refresh before changing it again.";
        setPolicy(saved);
        setPolicyNotice(notice);
        window.dispatchEvent(new CustomEvent("adrian:dispatch-policy-updated", { detail: { ownerId, policy: saved, notice } }));
        return;
      }
      const notice = refreshed.paused ? "New provider requests are paused for this account." : "Provider request dispatch is resumed for this account.";
      setPolicy(refreshed);
      setPolicyNotice(notice);
      window.dispatchEvent(new CustomEvent("adrian:dispatch-policy-updated", { detail: { ownerId, policy: refreshed, notice } }));
    } catch (error) {
      setPolicyNotice(error instanceof Error ? error.message : "The account dispatch policy could not be changed.");
    } finally { setPolicyBusy(false); }
  };
  const fullPanel = <section className="nexus-panel nexus-persistence" aria-label="Persistence mode preferences" data-testid="nexus-persistence-controls">
    <div className="nexus-panel-head"><h2><ShieldCheck size={17}/> Persistence Mode</h2><span className="nexus-tag" data-state={policy?.paused ? "attention" : policy ? "observed" : "unknown"}>{policy ? policy.paused ? "REQUESTS PAUSED" : "REQUESTS ENABLED" : "POLICY UNAVAILABLE"}</span></div>
    <p className="nexus-muted">Cadence and duration are saved dashboard preferences, not a scheduler. Pause/resume uses the durable account-wide provider-dispatch policy. Daily request limits count dispatch attempts; monetary limits below use the separate owner-approved USD reservation policy.</p>
    <div className="nexus-persistence-options">
      <label><span><Clock3 size={13}/> Check-in cadence</span><select aria-label="Persistence check-in cadence" value={visiblePreferences.cadence} onChange={event => update({ cadence: event.target.value as Preferences["cadence"] })}><option value="15m">Every 15m</option><option value="30m">Every 30m</option><option value="1h">Hourly</option><option value="milestone">On milestone</option></select></label>
      <label><span><SlidersHorizontal size={13}/> Duration limit</span><select aria-label="Persistence duration limit" value={String(visiblePreferences.durationHours)} onChange={event => update({ durationHours: Number(event.target.value) as Preferences["durationHours"] })}><option value="1">1 hour</option><option value="2">2 hours</option><option value="4">4 hours</option><option value="8">8 hours</option></select></label>
    </div>
    <div className="nexus-persistence-actions"><button type="button" disabled={!policy || policyBusy} onClick={() => void updateDispatchPolicy()}>{policyBusy ? "Updating…" : policy?.paused ? "Resume provider requests" : "Pause provider requests"}</button><button type="button" className="nexus-stop" title="Opens the server emergency-stop confirmation; no stop occurs until confirmed." aria-label="Open Emergency Stop confirmation" onClick={onOpenSafety}>Emergency Stop…</button></div>
    <p className="nexus-micro" role="status">{policy ? policy.usedToday + " / " + policy.dailyLimit + " provider requests reserved today · durable account policy" : "Account dispatch policy has not been verified."} {policyNotice} {preferencesNotice}</p>
  </section>;
  const compactPanel = <section className="nexus-panel nexus-persistence nexus-persistence--compact" aria-label="Persistence mode preferences" data-testid="nexus-persistence-controls">
    <div className="nexus-panel-head"><h2><ShieldCheck size={15}/> Persistence Mode</h2><span className="nexus-tag" data-state={policy?.paused ? "attention" : policy ? "observed" : "unknown"}>{policy ? policy.paused ? "PAUSED" : "ENABLED" : "UNVERIFIED"}</span></div>
    <div className="nexus-persistence-options">
      <label><span><Clock3 size={12}/> Check-in cadence</span><select aria-label="Persistence check-in cadence" value={visiblePreferences.cadence} onChange={event => update({ cadence: event.target.value as Preferences["cadence"] })}><option value="15m">Every 15m</option><option value="30m">Every 30m</option><option value="1h">Hourly</option><option value="milestone">On milestone</option></select></label>
      <label><span><SlidersHorizontal size={12}/> Duration limit</span><select aria-label="Persistence duration limit" value={String(visiblePreferences.durationHours)} onChange={event => update({ durationHours: Number(event.target.value) as Preferences["durationHours"] })}><option value="1">1 hour</option><option value="2">2 hours</option><option value="4">4 hours</option><option value="8">8 hours</option></select></label>
    </div>
    <div className="nexus-persistence-actions"><button type="button" disabled={!policy || policyBusy} onClick={() => void updateDispatchPolicy()}>{policyBusy ? "Updating…" : policy?.paused ? "Resume" : "Pause"}</button><button type="button" className="nexus-stop" title="Opens the server emergency-stop confirmation; no stop occurs until confirmed." aria-label="Open Emergency Stop confirmation" onClick={onOpenSafety}>Emergency Stop…</button></div>
    <p className="nexus-micro" role="status">{policy ? policy.usedToday + " / " + policy.dailyLimit + " requests reserved today" : "Account dispatch policy unverified."} {policyNotice ? (policy?.paused ? "Dispatch paused." : "Dispatch resumed.") : ""} {preferencesNotice}</p>
    <p className="nexus-micro nexus-persistence-disclaimer">Cadence and duration are local preferences, not scheduler enforcement.</p>
  </section>;
  const controls = <>{compact ? compactPanel : fullPanel}{includeFinancialControls ? <FinancialControls compact={compact} ownerId={ownerId} /> : null}</>;
  return compact ? <div className="nexus-root nexus-persistence-compact">{controls}</div> : controls;
}
