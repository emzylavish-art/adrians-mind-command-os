import { type DictationMachineState } from "@/lib/mind/voice/dictation-machine";
import { DictationPill } from "@/components/mind/dictation-pill";
import { Mic } from "lucide-react";
import { COMPOSER_MODES, resolveSendPath, type ComposerModeId } from "@/lib/mind/composer-modes";
import { type ConsultModule } from "@/lib/mind/model-consult";
import { MODEL_TIERS, type ModelTier, type ModelTierCatalogRow } from "@/lib/mind/model-tiers";
import { type LogicRouteId, type LogicRoutePublic } from "@/lib/mind/logic-routes";
import { useState } from "react";

import { PRODUCT_LOGO } from "./chat-presentation";

/** Shared conversation controls. State and side effects remain with the session owner. */

export function BrowserDictationControl(props: {
  state: DictationMachineState["phase"];
  level: number;
  elapsedSec: number;
  disabled?: boolean;
  compact?: boolean;
  onMicClick: () => void;
  onStop: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="inline-flex flex-wrap items-center gap-2" data-testid="browser-dictation" title="Browser speech, not a realtime voice session">
      <DictationPill
        state={props.state}
        level={props.level}
        elapsedSec={props.elapsedSec}
        disabled={props.disabled}
        onMicClick={props.onMicClick}
        onStop={props.onStop}
        onCancel={props.onCancel}
      />
      {props.compact ? (
        <span className="sr-only">Browser speech, not a realtime voice session.</span>
      ) : (
        <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">Browser speech</span>
      )}
    </div>
  );
}

export function VoiceModeButton(props: { onClick: () => void; pressed?: boolean; compact?: boolean }) {
  return (
    <button
      type="button"
      className={
        props.compact
          ? `focus-ring grid size-9 place-items-center rounded-full ${props.pressed ? "bg-accent text-accent-ink" : "text-muted"}`
          : `inline-flex min-h-11 items-center gap-2 rounded-panel border border-line px-3 text-sm ${props.pressed ? "bg-accent text-accent-ink" : "text-muted"}`
      }
      onClick={props.onClick}
      aria-label="Open voice mode"
      aria-pressed={props.pressed ?? false}
      data-testid="open-voice-mode"
      title="Realtime voice session. Not browser dictation."
    >
      <Mic className="size-4" />
      {props.compact ? <span className="sr-only">Voice mode</span> : "Voice mode"}
    </button>
  );
}

export function ComposerEffortControl({
  mode,
  onChoose,
  consultModules = [],
  consultModel = "",
  onConsultModel,
  consultHelpers = [],
  onConsultHelper,
}: {
  mode: ComposerModeId;
  onChoose: (mode: ComposerModeId) => void;
  consultModules?: ConsultModule[];
  consultModel?: string;
  onConsultModel?: (id: string) => void;
  consultHelpers?: string[];
  onConsultHelper?: (id: string) => void;
}) {
  const resolved = resolveSendPath(mode);
  const current = COMPOSER_MODES.find((item) => item.id === mode) ?? COMPOSER_MODES[0];
  const connected = consultModules.filter((item) => item.connected);
  const selectedOrchestrator = connected.find((item) => item.id === consultModel);
  const helperGroups = new Map<string, ConsultModule[]>();
  for (const item of connected.filter((module) => module.id !== consultModel)) {
    const category = item.id.startsWith("custom:") ? "Saved provider models" : item.id === "ollama" ? "Local models" : "AI model providers";
    const group = helperGroups.get(category) ?? [];
    group.push(item);
    helperGroups.set(category, group);
  }
  return (
    <div className="composer-effort" data-testid="composer-effort">
      <label className="composer-effort-field">
        <span>Effort</span>
        <select value={mode} onChange={(event) => onChoose(event.target.value as ComposerModeId)}>
          {COMPOSER_MODES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <p className="composer-effort-description">
        {current?.detail}
        {resolved.notice ? ` ${resolved.notice}` : ""}
      </p>
      {mode === "orchestrator" ? (
        <div className="mt-3 grid min-w-0 gap-3" data-testid="orchestrator-models">
          <section className="min-w-0 rounded-xl border border-line p-3" aria-label="Choose orchestrator model">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold">Orchestrator model</p>
                <p className="text-xs text-muted">Choose the model that coordinates this message.</p>
              </div>
              <span className={`rounded-full px-2 py-1 text-xs font-semibold ${selectedOrchestrator ? "bg-accent/15 text-accent" : "bg-surface-2 text-muted"}`}>
                {selectedOrchestrator ? selectedOrchestrator.label : "Not selected"}
              </span>
            </div>
            <ProviderPicker
              name="orchestrator-model"
              choices={connected.map((item) => ({
                id: item.id,
                label: item.label,
                enabled: true,
                reason: item.cost === "free"
                  ? "Free model route · exact model selection is preserved."
                  : item.cost === "local"
                    ? "Local model route · runs on the configured local runner."
                    : "Connected provider · usage may incur provider charges.",
              }))}
              choice={consultModel}
              onChoose={(id) => onConsultModel?.(id)}
            />
            {connected.length === 0 ? <p className="mt-2 text-xs text-muted">No model is connected right now. Connect a provider and refresh its catalogue before selecting it.</p> : null}
          </section>
          <fieldset className="min-w-0 rounded-xl border border-line p-3">
            <legend className="px-1 text-xs font-semibold">Helper modules · optional</legend>
            <p className="mb-2 text-xs text-muted">Helpers receive the question independently. Paid or unknown-priced helpers require separate approval before this message is sent.</p>
            {Array.from(helperGroups, ([category, modules]) => (
              <div key={category} className="mb-3 last:mb-0">
                <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">{category}</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {modules.map((item) => (
                    <label key={item.id} className="inline-flex min-h-11 max-w-full items-center gap-2 text-sm">
                      <input type="checkbox" checked={consultHelpers.includes(item.id)} onChange={() => onConsultHelper?.(item.id)} />
                      <span className="break-all">{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
            {!consultHelpers.length && <p className="text-xs text-muted">No helpers selected. Only the orchestrator will be called.</p>}
          </fieldset>
        </div>
      ) : null}
    </div>
  );
}

export function ModelTierPicker({
  name,
  tier,
  onChoose,
  logicRoute = null,
  logicRoutes = [],
  onChooseLogic,
  tierCatalog = [],
}: {
  name: string;
  tier: ModelTier;
  onChoose: (tier: ModelTier) => void;
  logicRoute?: LogicRouteId | null;
  logicRoutes?: LogicRoutePublic[];
  onChooseLogic?: (route: LogicRouteId) => void;
  tierCatalog?: readonly ModelTierCatalogRow[];
}) {
  return (
    <fieldset className="space-y-2">
     <legend className="text-sm font-semibold">Mode</legend>
      <p className="text-xs text-muted">These modes use the configured server Grok key. Nothing is sent until you submit.</p>
      {MODEL_TIERS.map((item) => {
        const readiness = tierCatalog.find(row => row.id === item);
        const blocked = readiness && !["unverified", "catalogued"].includes(readiness.availability);
        return <label key={item} className="flex items-start gap-2 text-sm" title={readiness?.note || "Model availability and inference are unverified."}>
          <input type="radio" name={name} checked={logicRoute == null && tier === item} disabled={Boolean(blocked)} onChange={() => { if (!blocked) onChoose(item); }} className="mt-1" />
          <span className="font-medium">{item}{readiness?.model ? ` · ${readiness.model}` : ""}<span className="block text-xs font-normal text-muted">{blocked ? readiness.note : readiness?.availability === "catalogued" ? "Listed in current catalogue; inference unverified" : "Availability checked before sending; inference unverified"}</span></span>
        </label>;
      })}
    </fieldset>
  );
}

type ProviderChoice = { id: string; label: string; enabled: boolean; reason: string };
type ProviderChoiceGroup = { id: string; title: string; items: ProviderChoice[] };
type ProviderChoiceCategory = { id: string; title: string; groups: ProviderChoiceGroup[] };

function groupProviderChoices(items: ProviderChoice[]): ProviderChoiceCategory[] {
  const categories = new Map<string, { title: string; groups: Map<string, ProviderChoiceGroup> }>();
  for (const item of items) {
    const [kind, source] = item.id.split(":");
    let category = "AI model providers", groupId = item.id, title = item.label;
    if (kind === "custom") {
      category = "Saved provider models"; groupId = `custom:${source}`; title = item.label.split(": ")[0];
    } else if (kind === "mcp") {
      category = "MCP tools"; groupId = `mcp:${source}`; title = item.label.split(": ")[0];
    } else if (kind === "service") {
      category = "Connected services"; groupId = "services"; title = "Connected services";
    } else if (item.id === "ollama") category = "Local models";
    else if (item.id === "nemotron") category = "Free model routes";
    else if (["astra", "sol", "luna"].includes(item.id)) category = "Adrian logic routes";
    const section = categories.get(category) ?? { title: category, groups: new Map<string, ProviderChoiceGroup>() };
    const group = section.groups.get(groupId) ?? { id: groupId, title, items: [] };
    group.items.push(item); section.groups.set(groupId, group); categories.set(category, section);
  }
  return [...categories].map(([id, value]) => ({ id, title: value.title, groups: [...value.groups.values()] }));
}

export function ProviderPicker({
  name, choices, choice, onChoose, logicRoutes = [], grokVerified = false,
}: {
  name: string;
  choices: ProviderChoice[];
  choice: string;
  onChoose: (id: string) => void;
  logicRoutes?: LogicRoutePublic[];
  grokVerified?: boolean;
}) {
  const [query, setQuery] = useState("");
  const visible: ProviderChoice[] = [
    ...choices,
    ...logicRoutes.filter((route) => route.ready).map((route) => ({ id: route.id, label: route.label, enabled: true, reason: route.reason })),
  ];
  const needle = query.trim().toLowerCase();
  const matches = visible.filter((item) => item.enabled && (!needle || `${item.label} ${item.reason}`.toLowerCase().includes(needle)));
  const categories = groupProviderChoices(matches);
  const selected = visible.find((item) => item.id === choice);
  const orchestratorPicker = name === "orchestrator-model";
  return (
    <div className="provider-pack min-w-0" data-testid={orchestratorPicker ? "orchestrator-module-picker" : "provider-module-picker"}>
      <p className="text-sm font-semibold">{orchestratorPicker ? "Choose the model that coordinates this message" : "Choose a provider or module"}</p>
      <p className="mt-1 text-xs text-muted">{selected ? `Selected: ${selected.label}` : "Choose a connected module"}</p>
      {(orchestratorPicker || visible.length > 6) && <input aria-label={orchestratorPicker ? "Search orchestrator models" : "Search providers or modules"} placeholder="Search providers or models" value={query} onChange={(event) => setQuery(event.target.value)} className="mt-2 min-h-11 w-full min-w-0 rounded-xl border border-line bg-transparent px-3 text-sm" />}
      {categories.length === 0 ? <p className="px-2 py-3 text-xs text-muted">{visible.some((item) => item.enabled) ? "No matching modules." : "No connected module is currently available."}</p> : null}
      {categories.map((category) => (
        <section key={category.id} className="mt-3 min-w-0" aria-label={category.title} data-testid={`module-category-${category.id.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}>
          <p className="mb-1 px-1 text-[11px] font-semibold uppercase tracking-wider text-muted">{category.title}</p>
          <div className="grid min-w-0 gap-2">
            {category.groups.map((group) => (
              <details key={group.id} className="provider-group min-w-0" data-testid={`provider-group-${group.id}`} open={group.items.some((item) => item.id === choice) || undefined}>
                <summary className="flex min-h-11 items-center gap-2">
                  {PRODUCT_LOGO[group.title.toLowerCase()] ? <img src={PRODUCT_LOGO[group.title.toLowerCase()]} alt="" width={18} height={18} className="size-4 shrink-0 rounded object-contain" /> : null}
                  <span className="min-w-0 break-words">{group.title}</span>
                  {group.id.startsWith("custom:") || group.id.startsWith("mcp:") ? <span className="ml-auto text-xs text-muted">{group.items.length} {group.id.startsWith("mcp:") ? "tools" : "models"}</span> : null}
                </summary>
                <div className="max-h-64 min-w-0 overflow-y-auto overflow-x-hidden">
                  {group.items.map((item) => (
                    <label key={item.id} className={`flex min-h-11 min-w-0 items-start gap-2 rounded-xl px-2 py-2 text-sm ${choice === item.id ? "model-option-active" : ""}`}>
                      <input type="radio" name={name} className="mt-1 shrink-0" data-testid={`control-module-${item.id}`} checked={choice === item.id} onChange={() => onChoose(item.id)} />
                      <span className="min-w-0 flex-1 break-words">
                        {item.label}
                        {item.id === "grok" && item.enabled ? <span className="text-muted"> · {grokVerified ? "A reply in this chat came from Grok" : "Configured"}</span> : null}
                        <span className="block break-words text-xs text-muted">{item.reason}</span>
                      </span>
                      {choice === item.id ? <span className="shrink-0 text-xs text-accent">Selected</span> : null}
                    </label>
                  ))}
                </div>
              </details>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
