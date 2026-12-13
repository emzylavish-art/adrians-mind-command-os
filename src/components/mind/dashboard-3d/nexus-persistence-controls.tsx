import { useEffect, useState } from "react";
import { Clock3, Gauge, ShieldCheck, SlidersHorizontal } from "lucide-react";

type Preferences = { budgetCap: number; cadence: "15m" | "30m" | "1h" | "milestone"; durationHours: 1 | 2 | 4 | 8; paused: boolean };
const defaults: Preferences = { budgetCap: 25, cadence: "30m", durationHours: 4, paused: false };
const keyFor = (ownerId: string) => "adrian:nexus:persistence-preferences:v1:" + ownerId;
function readPreferences(ownerId: string): Preferences {
  try {
    const raw = localStorage.getItem(keyFor(ownerId));
    if (!raw) return defaults;
    const value = JSON.parse(raw) as Partial<Preferences>;
    return {
      budgetCap: typeof value.budgetCap === "number" && value.budgetCap >= 5 && value.budgetCap <= 100 ? value.budgetCap : defaults.budgetCap,
      cadence: value.cadence === "15m" || value.cadence === "30m" || value.cadence === "1h" || value.cadence === "milestone" ? value.cadence : defaults.cadence,
      durationHours: value.durationHours === 1 || value.durationHours === 2 || value.durationHours === 4 || value.durationHours === 8 ? value.durationHours : defaults.durationHours,
      paused: value.paused === true,
    };
  } catch { return defaults; }
}

/** Owner-scoped dashboard preferences. They are deliberately not represented as an execution budget or scheduler. */
export function NexusPersistenceControls({ ownerId, onOpenSafety }: { ownerId: string; onOpenSafety: () => void }) {
  const [preferences, setPreferences] = useState<Preferences>(defaults);
  const [loadedOwner, setLoadedOwner] = useState<string | null>(null);
  useEffect(() => { setLoadedOwner(null); setPreferences(readPreferences(ownerId)); setLoadedOwner(ownerId); }, [ownerId]);
  useEffect(() => {
    if (loadedOwner !== ownerId) return;
    try { localStorage.setItem(keyFor(ownerId), JSON.stringify(preferences)); } catch { /* browser storage may be unavailable */ }
  }, [ownerId, preferences, loadedOwner]);
  const update = (patch: Partial<Preferences>) => setPreferences(current => ({ ...current, ...patch }));
  return <section className="nexus-panel nexus-persistence" aria-label="Persistence mode preferences" data-testid="nexus-persistence-controls">
    <div className="nexus-panel-head"><h2><ShieldCheck size={17}/> Persistence Mode</h2><span className="nexus-tag" data-state={preferences.paused ? "attention" : "observed"}>{preferences.paused ? "PREFERENCES PAUSED" : "PREFERENCES ONLY"}</span></div>
    <p className="nexus-muted">Dashboard policy preferences for this account. These values are saved in this browser; they do not enforce billing limits, start jobs, or change scheduler execution.</p>
    <div className="nexus-persistence-budget"><div><span><Gauge size={14}/> Max Budget Cap preference</span><strong>${preferences.budgetCap.toFixed(0)}</strong></div><input aria-label="Max Budget Cap preference" type="range" min="5" max="100" step="5" value={preferences.budgetCap} onChange={event => update({ budgetCap: Number(event.target.value) })}/><div className="nexus-persistence-scale"><span>$5</span><span>$100</span></div></div>
    <div className="nexus-persistence-options">
      <label><span><Clock3 size={13}/> Check-in cadence</span><select aria-label="Persistence check-in cadence" value={preferences.cadence} onChange={event => update({ cadence: event.target.value as Preferences["cadence"] })}><option value="15m">Every 15m</option><option value="30m">Every 30m</option><option value="1h">Hourly</option><option value="milestone">On milestone</option></select></label>
      <label><span><SlidersHorizontal size={13}/> Duration limit</span><select aria-label="Persistence duration limit" value={String(preferences.durationHours)} onChange={event => update({ durationHours: Number(event.target.value) as Preferences["durationHours"] })}><option value="1">1 hour</option><option value="2">2 hours</option><option value="4">4 hours</option><option value="8">8 hours</option></select></label>
    </div>
    <div className="nexus-persistence-actions"><button type="button" onClick={() => update({ paused: !preferences.paused })}>{preferences.paused ? "Resume preferences" : "Pause preferences"}</button><button type="button" className="nexus-stop" onClick={onOpenSafety}>Emergency controls</button></div>
    <p className="nexus-micro" role="status">Saved locally · {preferences.cadence === "milestone" ? "Milestone check-ins" : preferences.cadence + " check-ins"} · {preferences.durationHours}h preference window · not a live execution receipt.</p>
  </section>;
}
