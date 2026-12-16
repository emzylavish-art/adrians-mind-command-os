import { useEffect, useMemo, useRef, useState } from "react";
import {
  STORAGE_KEY, LIMITS, emptyLibrary, loadLibrary, serializeLibrary,
  createDraft, reviseDraft, reviewDraft, restoreDraftVersion, suggestCuration,
} from "@/lib/mind/skill-library";
import type { DraftContent, SkillLibrary } from "@/lib/mind/skill-library";
import { decide, suggestSkills } from "@/lib/mind/decision-router";
import { useAccountPreferences } from "@/components/mind/account-preferences-context";
import { SKILL_ACTIVATIONS_KEY, loadSkillActivations, validateSkillFixture, activateReviewedSkill, activeAccountSkills, type SkillActivation, type SkillValidation, type SkillScope } from "@/lib/mind/skill-activation";
import type { Skill, Decision } from "@/lib/mind/decision-router";

import { LEARN_WORKFLOWS_KEY, learnedWorkflows, learningEnabled, workflowMarkdown, type LearnedWorkflow } from "@/lib/mind/workflow-skills";
import type { Chat, SkillSourceWatch } from "@/lib/mind/types";
import { InstructionLibrary } from "@/components/mind/instruction-library";
import { GitHubSkillSourceWatch, type GitHubSkillImport } from "./github-skill-source-watch";

type Props = {
  chats: readonly Chat[];
  skills: readonly Skill[];
  enabledSkills: Record<string, boolean>;
  ownerKey: string | null;
  accessToken?: string | null;
  agents: { id: string; name: string }[];
  skillSources: SkillSourceWatch[];
  onSkillSourcesChange: (next: SkillSourceWatch[]) => void;
};

const blank: DraftContent = { title: "", summary: "", body: "" };
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Operation failed";

export default function LocalSkillsTools({ skills, enabledSkills, chats, ownerKey, accessToken, agents, skillSources, onSkillSourcesChange }: Props) {
  const storage = useAccountPreferences();
  const updates = useMemo(() => learnedWorkflows(chats), [chats]);
  const [learning, setLearning] = useState(false);
  const libraryPanel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const refresh = () => setLearning(learningEnabled(storage));
    refresh();
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [storage]);
  const [activationBaseline, setActivationBaseline] = useState<string | null>(null);
  const [activations, setActivations] = useState<SkillActivation[]>([]);
  const [validation, setValidation] = useState<SkillValidation | null>(null);
  const [fixtureTask, setFixtureTask] = useState("");
  const [activationScope, setActivationScope] = useState<SkillScope>("chat");
  const [activationApproved, setActivationApproved] = useState(false);
  const [suggestions, setSuggestions] = useState<{ skillId: string; score: number; reason: string }[]>([]);
  const activeSkills = activeAccountSkills(storage, enabledSkills);
  const catalog = [...skills, ...activeSkills.filter(item => !skills.some(skill => skill.id === item.id))];
  const [decision, setDecision] = useState<Decision | null>(null);
  const [decisionKey, setDecisionKey] = useState<string | null>(null);
  const [request, setRequest] = useState("");
  const [library, setLibrary] = useState<SkillLibrary>(emptyLibrary);
  const [loadedRaw, setLoadedRaw] = useState<string | null | undefined>();
  const [savedUpstreamDraftVersions, setSavedUpstreamDraftVersions] = useState<string[]>([]);
  const [locked, setLocked] = useState(true);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState("");
  const [content, setContent] = useState<DraftContent>(blank);
  const [editorBaseline, setEditorBaseline] = useState<DraftContent>(blank);
  const [libraryDirty, setLibraryDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const editorDirty = (Object.keys(blank) as (keyof DraftContent)[])
    .some(field => content[field] !== editorBaseline[field]);
  const routingKey = JSON.stringify([
    catalog.map(({ id, name, kind }) => [id, name, kind]),
    Object.keys(enabledSkills).filter(id => enabledSkills[id] === false).sort(),
  ]);
  useEffect(() => { setDecision(null); setDecisionKey(null); }, [routingKey]);
  const [curation, setCuration] =
    useState<ReturnType<typeof suggestCuration> | null>(null);

  useEffect(() => {
    setLibrary(emptyLibrary);
    setLoadedRaw(undefined);
    setSavedUpstreamDraftVersions([]);
    setLocked(true);
    setConflict(false);
    setLibraryDirty(false);
    setSelected("");
    setContent(blank);
    setEditorBaseline(blank);
    setError("");
    setNotice("");
    setActivations([]);
    setActivationBaseline(null);
    if (!ownerKey) return;
    try {
      const raw = storage.getItem(STORAGE_KEY);
      const activationRaw = storage.getItem(SKILL_ACTIVATIONS_KEY);
      setActivationBaseline(activationRaw);
      setActivations(loadSkillActivations(activationRaw));
      setLoadedRaw(raw);
      const result = loadLibrary(raw);
      if (!result.ok) {
        setError(`Draft storage is invalid: ${result.error}. Raw data preserved.`);
        return;
      }
      setLibrary(result.library);
      setSavedUpstreamDraftVersions(result.library.drafts.flatMap(draft => draft.versions.map(version => draft.id + ":" + version.version)));
      setLocked(false);
    } catch (cause) {
      setError(`Storage unavailable: ${message(cause)}`);
    }
  }, [storage, ownerKey]);

  function change(operation: () => SkillLibrary, successNotice = "Draft library changed in memory; select Save locally to persist it.") {
    if (locked) return;
    setValidation(null); setActivationApproved(false);
    try {
      setLibrary(operation());
      setLibraryDirty(true);
      setCuration(null);
      setNotice(successNotice);
      setError("");
    } catch (cause) {
      setError(message(cause));
    }
  }

  async function save() {
    if (locked || loadedRaw === undefined || savingRef.current) return;
    if (!navigator.locks?.request) {
      setError("This browser cannot safely coordinate draft saves across tabs. Your in-memory changes are preserved; export or keep this tab open.");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      await navigator.locks.request(`zapia:${storage.keyFor?.(STORAGE_KEY) || STORAGE_KEY}`, async () => {
        const current = storage.getItem(STORAGE_KEY);
        if (current !== loadedRaw) {
          setConflict(true);
          setError("Draft storage changed in another tab. Nothing was overwritten; your changes remain here. Download these local changes before reconciling.");
          return;
        }
        const serialized = serializeLibrary(library);
        storage.setItem(STORAGE_KEY, serialized);
        setLoadedRaw(serialized);
        setSavedUpstreamDraftVersions(library.drafts.flatMap(draft => draft.versions.map(version => draft.id + ":" + version.version)));
        setConflict(false);
        setLibraryDirty(false);
        setNotice(editorDirty
          ? "Draft library saved. Editor text is still unappended and was not saved."
          : "Draft library saved locally.");
        setError("");
      });
    } catch (cause) {
      setError(`Not saved: ${message(cause)}. In-memory changes remain in this tab.`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function saveActivation(next: SkillActivation[], success: string) {
    if (locked || savingRef.current || libraryDirty || editorDirty || loadedRaw === undefined) { setError("Save the exact reviewed library before changing activation."); return; }
    if (!navigator.locks?.request) { setError("This browser cannot safely coordinate activation across tabs."); return; }
    savingRef.current = true; setSaving(true);
    try {
      await navigator.locks.request(`zapia:${storage.keyFor?.(STORAGE_KEY) || STORAGE_KEY}`, async () => {
        if (storage.getItem(STORAGE_KEY) !== loadedRaw) throw new Error("Draft versions changed in another tab. Reload and review before activation.");
        if (storage.getItem(SKILL_ACTIVATIONS_KEY) !== activationBaseline) throw new Error("Activation changed in another tab. Reload before changing it.");
        const serialized = JSON.stringify(next);
        storage.setItem(SKILL_ACTIVATIONS_KEY, serialized);
        setActivationBaseline(serialized);
        setActivations(next); setNotice(success); setError(""); setValidation(null); setActivationApproved(false);
        window.dispatchEvent(new Event("adrian-skills-changed"));
      });
    } catch (cause) { setError(message(cause)); }
    finally { savingRef.current = false; setSaving(false); }
  }
  const target = library.drafts.find(draft => draft.id === selected);
  const full = !!target && target.versions.length >= LIMITS.versions;
  const fieldClass = "w-full rounded-panel border border-line bg-bg p-2";

  function importUpstreamSkill(source: GitHubSkillImport): { draftId: string; version: number } | null {
    const summary = (source.summary + " Source: " + source.sourceUrl + " · License " + source.license + " · Commit " + source.commitSha).slice(0, LIMITS.summary);
    const draftContent: DraftContent = {
      title: source.title.slice(0, LIMITS.title),
      summary,
      body: source.markdown,
    };
    const linked = source.draftId ? library.drafts.find(draft => draft.id === source.draftId) : undefined;
    const existing = linked ?? library.drafts.find(draft => draft.versions.some(version =>
      version.content.body === draftContent.body &&
      version.content.summary.includes(source.commitSha) &&
      version.content.summary.includes(source.sourceUrl)));
    if (existing && existing.versions.some(version =>
      version.content.body === draftContent.body &&
      version.content.summary.includes(source.commitSha) &&
      version.content.summary.includes(source.sourceUrl))) {
      setNotice("This exact upstream commit is already present in the linked draft history.");
      setSelected(existing.id);
      const exact = existing.versions.find(version => version.content.body === draftContent.body && version.content.summary.includes(source.commitSha) && version.content.summary.includes(source.sourceUrl));
      return { draftId: existing.id, version: exact?.version ?? existing.versions.at(-1)!.version };
    }
    try {
      const next = existing
        ? reviseDraft(library, existing.id, draftContent)
        : createDraft(library, draftContent);
      const draftId = existing?.id ?? next.drafts[next.drafts.length - 1].id;
      change(() => next, existing
        ? "Upstream update appended as a new inactive version of the existing draft. Save locally, then review and validate it before activation."
        : "Upstream skill imported as an inactive draft. Save locally, then review and validate the exact version before activation.");
      setSelected(draftId);
      setContent(draftContent);
      setEditorBaseline(draftContent);
      if (libraryPanel.current) libraryPanel.current.open = true;
      return { draftId, version: next.drafts.find(draft => draft.id === draftId)!.versions.at(-1)!.version };
    } catch (cause) {
      setError("Upstream skill was not imported: " + message(cause));
      return null;
    }
  }



  function openWorkflow(draft: LearnedWorkflow) {
    if (locked || saving || editorDirty) return;
    const existing = library.drafts.find(item => item.versions.some(version =>
      version.content.title === draft.content.title && version.content.body === draft.content.body));
    try {
      const next = existing ? library : createDraft(library, draft.content);
      const entry = existing ?? next.drafts[next.drafts.length - 1];
      const latest = entry.versions[entry.versions.length - 1].content;
      if (!existing) change(() => next, "Draft ready. Save locally to keep this version for review.");
      setSelected(entry.id);
      setContent(latest);
      setEditorBaseline(latest);
      setValidation(null);
      setActivationApproved(false);
      if (libraryPanel.current) {
        libraryPanel.current.open = true;
        libraryPanel.current.querySelector("summary")?.focus();
      }
    } catch (cause) { setError(message(cause)); }
  }

  function downloadWorkflow(draft: LearnedWorkflow) {
    const url = URL.createObjectURL(new Blob([workflowMarkdown(draft)], { type: "text/markdown" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "SKILL.md";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (<>
    <InstructionLibrary ownerKey={ownerKey} accessToken={accessToken} agents={agents} />
    <section className="dense-card space-y-3" aria-label="Skill updates">
      <h2 className="font-semibold">Skill updates</h2>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={learning} onChange={event => {
          try {
            storage.setItem(LEARN_WORKFLOWS_KEY, event.target.checked ? "on" : "off");
            setLearning(event.target.checked);
          } catch (cause) { setError(message(cause)); }
        }} /> Learn workflows from completed chats
      </label>
      <p className="text-sm text-muted">Eligible chats contribute procedure names when memory and history are enabled. Your prompts and retrieved content stay out of the skill.</p>
      <GitHubSkillSourceWatch ownerKey={ownerKey} onImport={importUpstreamSkill} savedDraftVersions={savedUpstreamDraftVersions} watches={skillSources} onWatchesChange={onSkillSourcesChange} />
      {updates.length === 0 && <p className="text-sm text-muted">Completed workflows appear here as reusable drafts.</p>}
      {updates.map(item => <article key={item.id} className="space-y-2 rounded-panel border border-line p-3">
        <h3 className="font-semibold">{item.content.title}</h3>
        <p className="text-sm">{item.content.summary}</p>
        <p className="text-xs text-muted">{item.count} recorded {item.count === 1 ? "completion" : "completions"} · Updated <time dateTime={item.latest}>{new Date(item.latest).toLocaleDateString()}</time></p>
        <details><summary className="cursor-pointer text-sm">View instructions</summary><p className="mt-2 text-sm">{item.content.body}</p></details>
        <div className="local-skills-actions flex flex-wrap gap-3">
          <button type="button" disabled={locked || saving || editorDirty} onClick={() => openWorkflow(item)}>Open in draft library</button>
          <button type="button" onClick={() => downloadWorkflow(item)}>Download SKILL.md</button>
        </div>
      </article>)}
      {error && <p role="alert">{error}</p>}
    </section>
    <details className="owner-fold" ref={libraryPanel}>
      <summary>Draft library</summary>
    <section className="dense-card space-y-4">
      <header>
        <h2 className="font-semibold">Local skills tools</h2>
        <p className="text-sm text-muted">
          Review, validate and explicitly activate account-owned instructions. Tool permissions and execution approval remain separate.
        </p>
      </header>

      <form
        className="space-y-2 rounded-panel border border-line bg-bg p-3"
        onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const text = new FormData(form).get("request");
          setDecision(decide(typeof text === "string" ? text : "", catalog, enabledSkills));
          setSuggestions(suggestSkills(typeof text === "string" ? text : "", catalog, enabledSkills));
          setDecisionKey(routingKey);
          setRequest("");
        }}
      >
        <label className="block">
          Request (local classification only)
          <textarea name="request" className={fieldClass} rows={3} maxLength={2000} value={request} onChange={(event) => setRequest(event.target.value)} />
        </label>
        <div className="local-skills-actions flex gap-3">
          <button type="submit">Classify locally</button>
          <button type="button" onClick={() => { setRequest(""); setDecision(null); setSuggestions([]); }}>Clear</button>
        </div>
        <p className="text-sm text-muted">
          Request text is not saved and is cleared after classification.
        </p>
        {decision && decisionKey === routingKey && (
          <p role="status">
            {decision.type === "suggestion"
              ? `Suggestion only: ${catalog.find(s => s.id === decision.skillId)?.name ?? decision.skillId}`
              : `No suggestion: ${decision.reason}`}
          </p>
        )}
        {suggestions.length > 0 && <ul className="text-sm text-muted">{suggestions.map(item => <li key={item.skillId}>{catalog.find(skill => skill.id === item.skillId)?.name || item.skillId}: {item.reason}</li>)}</ul>}
      </form>

      <div className="space-y-3 rounded-panel border border-line bg-bg p-3">
        <h3 className="font-semibold">Draft library</h3>
        <p className="text-sm text-muted">
          Edits remain in memory until Save. Reviewed versions remain inactive until exact-version validation and approval. Activating instructions never installs executable code.
        </p>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {locked && <p className="text-muted">Draft editing and saving are locked.</p>}

        <fieldset disabled={locked || saving} className="space-y-3">
          <label className="block">
            Draft
            <select
              className={fieldClass}
              value={selected}
              onChange={event => {
                const id = event.target.value;
                if (editorDirty && !window.confirm("Discard unappended editor text?")) return;
                const draft = library.drafts.find(item => item.id === id);
                const nextContent = draft ? draft.versions[draft.versions.length - 1].content : blank;
                setValidation(null); setActivationApproved(false);
                setSelected(id);
                setContent(nextContent);
                setEditorBaseline(nextContent);
              }}
            >
              <option value="">New draft</option>
              {library.drafts.map(draft => {
                const latest = draft.versions[draft.versions.length - 1];
                return (
                  <option key={draft.id} value={draft.id}>
                    {latest.content.title} · v{latest.version} · {latest.status}
                  </option>
                );
              })}
            </select>
          </label>

          {(["title", "summary", "body"] as const).map(field => (
            <label key={field} className="block">
              {field} ({content[field].length}/{LIMITS[field]})
              <textarea
                className={fieldClass}
                rows={field === "body" ? 5 : 2}
                maxLength={LIMITS[field]}
                value={content[field]}
                onChange={event =>
                  setContent({ ...content, [field]: event.target.value })
                }
              />
            </label>
          ))}

          {target && <details className="rounded-panel border border-line p-3">
            <summary className="cursor-pointer text-sm font-semibold">Version history · {target.versions.length} versions</summary>
            <ol className="mt-3 space-y-3">
              {target.versions.map(version => <li key={version.version} className="flex flex-wrap items-start justify-between gap-2 border-t border-line pt-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">v{version.version} · {version.status}</p>
                  <p className="text-xs text-muted">{version.content.title} — {version.content.summary}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="min-h-9 rounded-panel border border-line px-2 text-xs" onClick={() => {
                    if (editorDirty && !window.confirm("Replace unappended editor text with this historical version?")) return;
                    setContent(version.content); setEditorBaseline(version.content); setValidation(null); setActivationApproved(false);
                    setNotice("Loaded historical v" + version.version + " into the editor. No version was changed yet.");
                  }}>Load into editor</button>
                  <button type="button" disabled={full || version.version === target.versions[target.versions.length - 1]?.version} className="min-h-9 rounded-panel border border-line px-2 text-xs" onClick={() => {
                    try {
                      const next = restoreDraftVersion(library, selected, version.version);
                      change(() => next, "Restored v" + version.version + " as a new inactive draft version. Review and validate it before activation.");
                      setContent(version.content); setEditorBaseline(version.content); setValidation(null); setActivationApproved(false);
                    } catch (cause) { setError(message(cause)); }
                  }}>Restore as new version</button>
                </div>
              </li>)}
            </ol>
          </details>}
          {editorDirty && <p role="status">Editor text has not been appended to the library. Saving now will save only library versions.</p>}
          {libraryDirty && <p role="status">Library changes are in memory and need an explicit save.</p>}
          <div className="local-skills-actions flex flex-wrap gap-3">
            <button
              type="button"
              disabled={!content.title.trim() || (selected ? full : library.drafts.length >= LIMITS.drafts)}
              onClick={() => change(() => {
                const next = selected
                  ? reviseDraft(library, selected, content)
                  : createDraft(library, content);
                if (!selected) {
                  const id = next.drafts[next.drafts.length - 1].id;
                  setSelected(id);
                  setEditorBaseline({ ...content });
                } else setEditorBaseline({ ...content });
                return next;
              })}
            >
              {selected ? "Append revision" : "Create draft"}
            </button>
            <button
              type="button"
              disabled={!target || full}
              onClick={() => {
                const version = target ? target.versions[target.versions.length - 1].version : 0;
                change(() => reviewDraft(library, selected), `Reviewed stored version ${version}; appended a reviewed-inactive version. Editor text was not reviewed.`);
              }}
            >
              Review latest stored version
            </button>
            <button type="button" disabled={saving || (!libraryDirty && loadedRaw !== null)} onClick={() => void save()}>{saving ? "Saving…" : "Save locally"}</button>
            <button
              type="button"
              onClick={() => {
                try {
                  setCuration(suggestCuration(library));
                } catch (cause) {
                  setError(message(cause));
                }
              }}
            >
              Suggest curation
            </button>
          </div>
        </fieldset>

        <p className="text-sm text-muted">
          Review preserves the latest library content, not unappended editor changes.
        </p>
        <fieldset disabled={locked || saving || libraryDirty || editorDirty} className="space-y-3 rounded-panel border border-line p-3">
          <legend className="px-1 font-semibold">Activate a reviewed version</legend>
          <p className="text-sm text-muted">Validation checks local task matching and unchanged reviewed content. It does not prove an AI outcome or perform external work. Scope grants instructions only, with no new tool permissions.</p>
          <label className="grid gap-1 text-sm">Representative task<input className={fieldClass} value={fixtureTask} maxLength={2000} onChange={event => { setFixtureTask(event.target.value); setValidation(null); setActivationApproved(false); }} /></label>
          <button type="button" disabled={!target || !fixtureTask.trim()} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { const result = validateSkillFixture(library, selected, fixtureTask); setValidation(result); setActivationApproved(false); }}>Validate selection fixture</button>
          {validation && <p role="status" className="text-sm">{validation.ok ? `Reviewed version ${validation.version}: local selection fixture passed. No provider or tool was called.` : validation.error}</p>}
          <label className="grid gap-1 text-sm">Application scope<select className={fieldClass} value={activationScope} onChange={event => { setActivationScope(event.target.value as SkillScope); setActivationApproved(false); }}><option value="chat">Chat</option><option value="build">Build</option><option value="both">Chat and Build</option></select></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={activationApproved} onChange={event => setActivationApproved(event.target.checked)} />I reviewed this exact version and authorize its instructions for this scope.</label>
          <button type="button" disabled={!validation?.ok || !activationApproved} className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => { try { void saveActivation(activateReviewedSkill(library, activations, selected, validation, activationScope, activationApproved), "Approved instruction version activated for this account. Future unapproved revisions remain inactive."); } catch (cause) { setError(message(cause)); } }}>Activate reviewed instructions</button>
          {activations.length > 0 && <ul className="space-y-2 text-sm">{activations.map(item => <li key={item.draftId} className="flex flex-wrap items-center gap-2"><span>{item.content.title} · v{item.version} · {item.scope} · {item.enabled ? "active instructions" : "disabled"}</span><button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={() => void saveActivation(activations.map(current => current.draftId === item.draftId ? { ...current, enabled: false } : current), "Instructions disabled for future application. Previous execution receipts remain unchanged.")}>Disable</button></li>)}</ul>}
        </fieldset>
        {conflict && <button type="button" onClick={() => {
          try {
            const recovery = { library: JSON.parse(serializeLibrary(library)), unappendedEditor: editorDirty ? content : null };
            const blob = new Blob([JSON.stringify(recovery, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = "mind-skill-drafts-recovery.json";
            anchor.click();
            URL.revokeObjectURL(url);
          } catch (cause) { setError(`Could not export local recovery: ${message(cause)}`); }
        }}>Download local changes</button>}
        {curation !== null && (
          <div role="status">
            <p>Curation suggestions only; no changes applied.</p>
            {curation.length === 0 ? <p>No suggestions.</p> : (
              <ul>
                {curation.map(item => (
                  <li key={item.draftId}>
                    {item.draftId} · v{item.version}: {item.action}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
    </details>
  </>);
}
