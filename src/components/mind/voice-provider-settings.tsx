import { useState } from "react";
import { useAccountPreferences } from "./account-preferences-context";
import { DEFAULT_VOICE_STAGES, loadVoiceStages, VOICE_STAGES_KEY, type VoiceStages } from "@/lib/mind/voice/provider-selection";
import type { PublicAiProvider } from "@/lib/mind/ai-provider-config.server";
import { VoiceReceiptHistory } from "./voice-stage-receipt";
import { VOICE_MODEL_CANDIDATES } from "@/lib/mind/voice/model-catalog";

export function VoiceProviderSettings({ providers = [], xaiAvailable, openaiAvailable }: { providers?: PublicAiProvider[]; xaiAvailable?: boolean; openaiAvailable?: boolean }) {
  const storage = useAccountPreferences();
  const [stages, setStages] = useState<VoiceStages>(() => loadVoiceStages(storage));
  const [notice, setNotice] = useState("");
  const choices = [
    { id: "xai", label: "Server xAI", disabled: xaiAvailable === false },
    { id: "openai", label: "Server OpenAI", disabled: openaiAvailable === false },
    ...providers.filter(row => row.hasKey && (row.host === "api.x.ai" || row.host === "api.openai.com")).map(row => ({ id: `custom:${row.id}`, label: `${row.label} · ${row.host}`, disabled: row.status === "credentials_rejected" || row.status === "billing_required" })),
  ];
  function save(next: VoiceStages) {
    const normalized = next.outputProvider === "browser" ? { ...next, outputFallbackProvider: null } : next;
    try { storage.setItem(VOICE_STAGES_KEY, JSON.stringify(normalized)); setStages(normalized); setNotice("Voice stages saved for this account. No provider was called."); window.dispatchEvent(new Event("adrian-voice-stages-change")); }
    catch { setNotice("Voice settings could not be saved. Your previous selections remain in effect."); }
  }
  return <section className="settings-card space-y-3 rounded-panel p-4 text-sm" aria-label="Voice providers">
    <h3 className="font-semibold">Voice providers</h3>
    <label className="grid gap-1">Speech input<select className="min-h-11 rounded-panel border border-line bg-bg px-3" value={stages.inputProvider} onChange={event => save({ ...stages, inputProvider: event.target.value as VoiceStages["inputProvider"] })}>{choices.map(choice => <option key={choice.id} value={choice.id} disabled={choice.disabled}>{choice.label}{choice.disabled ? " · unavailable" : ""}</option>)}<option value="handy">Local Handy · requires configured local service</option>{!choices.some(choice => choice.id === stages.inputProvider) && stages.inputProvider !== "handy" ? <option value={stages.inputProvider} disabled>Saved input connection unavailable</option> : null}</select></label>
    <p><strong>Answer model:</strong> the model selected in chat. A text-only connected model can answer while a separate speech engine speaks.</p>
    <label className="grid gap-1">Speech output<select className="min-h-11 rounded-panel border border-line bg-bg px-3" value={stages.outputProvider} onChange={event => { const outputProvider = event.target.value as VoiceStages["outputProvider"]; save({ ...stages, outputProvider, outputFallbackProvider: outputProvider === "browser" ? null : stages.outputFallbackProvider }); }}><option value="browser">Browser speech</option><option value="local-vps">Local speech service · configured engine</option>{choices.map(choice => <option key={choice.id} value={choice.id} disabled={choice.disabled}>{choice.label}{choice.disabled ? " · unavailable" : ""}</option>)}{stages.outputProvider !== "browser" && !choices.some(choice => choice.id === stages.outputProvider) ? <option value={stages.outputProvider} disabled>Saved output connection unavailable</option> : null}</select></label>
    <label className="grid gap-1">Speech output fallback<select className="min-h-11 rounded-panel border border-line bg-bg px-3" value={stages.outputFallbackProvider ?? "none"} disabled={stages.outputProvider === "browser"} onChange={event => save({ ...stages, outputFallbackProvider: event.target.value === "browser" ? "browser" : null })}><option value="none">No fallback (default)</option><option value="browser">Browser speech · local, no cloud provider switch</option></select></label>
    <p className="text-xs text-muted">When enabled, a failed cloud speech-output request falls back to browser speech for the already-generated reply. It does not resend the chat turn or try another cloud provider. This fallback is opt-in and depends on browser speech support. Cloud speech can incur provider charges. Local speech uses the authenticated server-only VOICE_CLONE_LOCAL_URL and VOICE_CLONE_API_TOKEN; its engine is configured on the voice host (auto: Qwen3-TTS with Kokoro fallback; CosyVoice3 and VoxCPM2 are optional local engines). A saved voice profile never silently changes speaker. Live realtime voice is a separate xAI capability.</p>
    <section className="space-y-3 rounded-panel border border-line p-3" aria-label="Open-source TTS model evaluation" data-testid="voice-model-evaluation">
      <div>
        <h4 className="font-semibold">Open-source TTS research candidates</h4>
        <p className="mt-1 text-xs text-muted">Read-only research catalogue. These models are not selectable here and no weights are downloaded. No default changes until listening tests, target-device resource measurements, adapter verification and license/consent review are complete.</p>
      </div>
      <ul className="grid gap-2 md:grid-cols-2">
        {VOICE_MODEL_CANDIDATES.map(candidate => (
          <li key={candidate.id} className="min-w-0 rounded-panel border border-line p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <strong>{candidate.name}</strong>
              <span className="rounded-full border border-line px-2 py-1 text-[10px] text-muted">{candidate.statusLabel}</span>
            </div>
            <dl className="mt-2 grid gap-2 text-xs">
              <div><dt className="font-semibold">Model size</dt><dd className="text-muted">{candidate.modelSize}</dd></div>
              <div><dt className="font-semibold">Languages</dt><dd className="text-muted">{candidate.languages}</dd></div>
              <div><dt className="font-semibold">Streaming</dt><dd className="text-muted">{candidate.streaming}</dd></div>
              <div><dt className="font-semibold">Runtime</dt><dd className="text-muted">{candidate.runtime}</dd></div>
              <div><dt className="font-semibold">License status</dt><dd className="text-muted">{candidate.license}</dd></div>
            </dl>
            <p className="mt-2 text-xs text-muted">{candidate.integration}</p>
            <a className="mt-2 inline-block text-xs underline underline-offset-2" href={candidate.sourceUrl} target="_blank" rel="noopener noreferrer">Upstream model/repository</a>
          </li>
        ))}
      </ul>
      <p role="note" className="text-xs text-muted">Benchmark state: all six entries are unbenchmarked on Adrian's target hardware. Upstream latency, quality and resource claims are not project results. Kokoro remains an optional fallback candidate, not the primary model.</p>
    </section>
    <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => save(DEFAULT_VOICE_STAGES)}>Use xAI speech with chat model</button>
    {notice ? <p role="status" className="text-xs text-muted">{notice}</p> : null}
    <VoiceReceiptHistory />
  </section>;
}
