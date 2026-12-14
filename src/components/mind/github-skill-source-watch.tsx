import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { getBearerToken } from "@/lib/auth/client";
import { previewPathPrefix } from "@/lib/preview-path-prefix";
import { useAccountPreferences } from "@/components/mind/account-preferences-context";
import type { SkillSourceWatch } from "@/lib/mind/types";

const LEGACY_STORAGE_KEY = "amcos.skill-upstream-watches.v1";
type Watch = SkillSourceWatch;
type Result = {
  ok: true; unchanged: boolean; repository: string; path: string; commitSha: string;
  license: string; sourceUrl: string; title?: string; summary?: string; markdown?: string; contentHash?: string;
};
type Props = {
  ownerKey: string | null;
  onImport: (source: GitHubSkillImport) => { draftId: string; version: number } | null;
  savedDraftVersions: string[];
  watches: Watch[];
  onWatchesChange: (next: Watch[]) => void;
};
export type GitHubSkillImport = {
  repository: string; path: string; commitSha: string; license: string; sourceUrl: string;
  contentHash: string; draftId?: string | null; title: string; summary: string; markdown: string;
};

const button = "min-h-10 rounded-panel border border-line bg-surface px-3 text-sm disabled:opacity-50";
const field = "min-h-10 w-full rounded-panel border border-line bg-bg px-3 text-sm";

async function inspect(watch: Watch, signal: AbortSignal): Promise<Result> {
  const prefix = previewPathPrefix(location.hostname, location.pathname) ?? "";
  const bearer = getBearerToken();
  const response = await fetch(prefix + "/api/mind/skills", {
    method: "POST", signal, credentials: "same-origin", cache: "no-store",
    headers: { "content-type": "application/json", ...(bearer && { authorization: "Bearer " + bearer }) },
    body: JSON.stringify({
      action: "check_upstream", repository: watch.repository, path: watch.path,
      knownCommit: watch.importedCommit || null,
    }),
  });
  const payload = await response.json() as Result | { ok: false; error?: string };
  if (!response.ok || !payload.ok) {
    throw new Error("error" in payload ? payload.error || "GitHub skill source check failed." : "GitHub skill source check failed.");
  }
  return payload as Result;
}

function validLegacyWatch(value: unknown): value is { repository: string; path: string; importedCommit: string } {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  const parts = typeof item.repository === "string" ? item.repository.split("/") : [];
  return parts.length === 2 && parts.every(part => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(part)) &&
    typeof item.path === "string" && item.path.length <= 180 &&
    item.path.split("/").every(part => part && part !== "." && part !== "..") &&
    item.path.split("/").at(-1)?.toLowerCase() === "skill.md" &&
    typeof item.importedCommit === "string" &&
    (!item.importedCommit || /^[a-f0-9]{40}$/i.test(item.importedCommit));
}

function sourceKey(watch: Pick<Watch, "repository" | "path">) {
  return watch.repository + ":" + watch.path;
}

function freshWatch(repository: string, path: string): Watch {
  return {
    id: sourceKey({ repository, path }), repository, path, importedCommit: "", autoCheck: true, draftId: null,
    latestCommit: null, latestLicense: null, latestSourceUrl: null, latestContentHash: null, pendingMarkdown: null,
    latestTitle: null, latestSummary: null, lastCheckedAt: null, status: "unchecked", lastError: "",
  };
}

export function GitHubSkillSourceWatch({ ownerKey, onImport, savedDraftVersions, watches, onWatchesChange }: Props) {
  const storage = useAccountPreferences();
  const savedDraftVersionsKey = `|${savedDraftVersions.join("|")}|`;
  const [repository, setRepository] = useState("");
  const [path, setPath] = useState("skills/SKILL.md");
  const [results, setResults] = useState<Record<string, Result | { error: string }>>({});
  const [checking, setChecking] = useState<string[]>([]);
  const [pending, setPending] = useState<Record<string, { commitSha: string; draftId: string; version: number }>>({});
  const [notice, setNotice] = useState("");
  const running = useRef(new Map<string, AbortController>());
  const watchesRef = useRef(watches);
  const changeRef = useRef(onWatchesChange);
  watchesRef.current = watches;
  changeRef.current = onWatchesChange;

  const persist = useCallback((next: Watch[]) => {
    changeRef.current(next);
    return true;
  }, []);

  const check = useCallback(async (watch: Watch) => {
    const id = sourceKey(watch);
    if (running.current.has(id)) return;
    const controller = new AbortController();
    running.current.set(id, controller);
    setChecking(current => current.includes(id) ? current : [...current, id]);
    try {
      const result = await inspect(watch, controller.signal);
      setResults(current => ({ ...current, [id]: result }));
      const checkedAt = new Date().toISOString();
      const next = watchesRef.current.map(item => sourceKey(item) !== id ? item : {
        ...item,
        latestCommit: result.commitSha,
        latestLicense: result.license,
        latestSourceUrl: result.sourceUrl,
        latestContentHash: result.contentHash ?? item.latestContentHash,
        pendingMarkdown: result.unchanged ? null : result.markdown ?? item.pendingMarkdown,
        latestTitle: result.title ?? item.latestTitle,
        latestSummary: result.summary ?? item.latestSummary,
        lastCheckedAt: checkedAt,
        status: result.unchanged ? "up_to_date" as const : "update_available" as const,
        lastError: "",
      });
      persist(next);
      setNotice(result.unchanged
        ? watch.repository + " is up to date."
        : "A new reviewed commit is available from " + watch.repository + ".");
    } catch (error) {
      if (controller.signal.aborted) return;
      setResults(current => ({ ...current, [id]: { error: error instanceof Error ? error.message : "Source check failed." } }));
      const checkedAt = new Date().toISOString();
      persist(watchesRef.current.map(item => sourceKey(item) === id
        ? { ...item, lastCheckedAt: checkedAt, status: "error" as const, lastError: error instanceof Error ? error.message.slice(0, 400) : "Source check failed." }
        : item));
      setNotice("An upstream check failed. The last imported version remains unchanged.");
    } finally {
      if (running.current.get(id) === controller) running.current.delete(id);
      setChecking(current => current.filter(item => item !== id));
    }
  }, [persist]);

  useEffect(() => {
    setResults({});
    setChecking([]);
    setPending({});
    setNotice("");
    for (const controller of running.current.values()) controller.abort();
    running.current.clear();
    if (!ownerKey || watchesRef.current.length) return;
    // One-time migration from the old device-local watch list into the account workspace.
    try {
      const raw = storage.getItem(LEGACY_STORAGE_KEY);
      if (raw && raw.length <= 32_000) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const migrated = parsed.filter(validLegacyWatch).slice(0, 12).map(item => freshWatch(item.repository, item.path));
          const imported = parsed.filter(validLegacyWatch).slice(0, 12);
          persist(migrated.map((watch, index) => ({ ...watch, importedCommit: imported[index]!.importedCommit, latestCommit: imported[index]!.importedCommit || null })));
          try { storage.setItem(LEGACY_STORAGE_KEY, "[]"); } catch { /* account workspace already owns the migrated list */ }
        }
      }
    } catch {
      setNotice("The old device-local source list could not be migrated. Add sources again; existing skill drafts are unchanged.");
    }
  }, [storage, ownerKey, persist]);

  useEffect(() => {
    if (!savedDraftVersions.length) return;
    const confirmed = watches
      .map(watch => ({ id: sourceKey(watch), saved: pending[sourceKey(watch)] }))
      .filter(item => item.saved && savedDraftVersionsKey.includes("|" + item.saved.draftId + ":" + item.saved.version + "|"));
    if (!confirmed.length) return;
    const byKey = new Map(confirmed.map(item => [item.id, item.saved!.commitSha]));
    const next = watches.map(watch => {
      const commitSha = byKey.get(sourceKey(watch));
      return commitSha ? { ...watch, importedCommit: commitSha, latestCommit: commitSha, draftId: pending[sourceKey(watch)]?.draftId ?? watch.draftId, pendingMarkdown: null, status: "up_to_date" as const, lastError: "" } : watch;
    });
    persist(next);
    setPending(current => {
      const copy = { ...current };
      for (const item of confirmed) delete copy[item.id];
      return copy;
    });
    setNotice("Saved drafts confirmed. Their exact upstream commits are now recorded as imported.");
  }, [savedDraftVersionsKey, watches, pending, persist]);

  const fingerprint = JSON.stringify(watches.map(watch => [sourceKey(watch), watch.importedCommit, watch.latestCommit, watch.autoCheck]));
  useEffect(() => {
    if (!ownerKey || fingerprint === "[]") return;
    let disposed = false;
    const activeRuns = running.current;
    const refresh = () => {
      if (disposed) return;
      const now = Date.now();
      for (const watch of watchesRef.current) {
        const last = watch.lastCheckedAt ? Date.parse(watch.lastCheckedAt) : Number.NaN;
        if (watch.autoCheck && (!Number.isFinite(last) || now - last >= 6 * 60 * 60 * 1000)) void check(watch);
      }
    };
    refresh();
    const interval = window.setInterval(refresh, 6 * 60 * 60 * 1000);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      for (const controller of activeRuns.values()) controller.abort();
      activeRuns.clear();
    };
  }, [ownerKey, fingerprint, check]);

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const repo = repository.trim();
    const file = path.trim();
    const parts = repo.split("/");
    if (parts.length !== 2 || !parts.every(part => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(part)) ||
      file.split("/").at(-1)?.toLowerCase() !== "skill.md" || file.length > 180 ||
      file.split("/").some(part => !part || part === "." || part === "..")) {
      setNotice("Enter a public GitHub owner/repository and an exact repository-relative SKILL.md path.");
      return;
    }
    if (watches.some(item => item.repository.toLowerCase() === repo.toLowerCase() && item.path === file)) {
      setNotice("That exact source is already being watched.");
      return;
    }
    if (watches.length >= 12) {
      setNotice("You can watch up to 12 upstream sources in this account.");
      return;
    }
    persist([...watches, freshWatch(repo, file)]);
    setRepository("");
    setPath("skills/SKILL.md");
    setNotice("Source saved to this account. The hosted worker will check it periodically; this panel will fetch exact content when you review it.");
  }

  function importDraft(watch: Watch, result: Result) {
    if (!result.markdown || !result.title || !result.summary || result.unchanged) return;
    const id = sourceKey(watch);
    const source: GitHubSkillImport = {
      repository: result.repository, path: result.path, commitSha: result.commitSha,
      license: result.license, sourceUrl: result.sourceUrl, contentHash: result.contentHash || "", draftId: watch.draftId,
      title: result.title, summary: result.summary, markdown: result.markdown,
    };
    const saved = onImport(source);
    if (!saved) {
      setNotice("The upstream skill could not be added to the draft library.");
      return;
    }
    setPending(current => ({ ...current, [id]: { commitSha: result.commitSha, draftId: saved.draftId, version: saved.version } }));
    setNotice("Imported into the inactive draft editor. Save locally to persist this exact draft; the source commit will then be acknowledged automatically.");
  }

  const statusLabel: Record<Watch["status"], string> = {
    unchecked: "Not checked yet", up_to_date: "Up to date", update_available: "Update available", error: "Check failed",
  };

  return <section className="space-y-3 rounded-panel border border-line p-3" aria-label="GitHub skill sources">
    <div>
      <h3 className="font-semibold">GitHub skill sources</h3>
      <p className="text-sm text-muted">Track public SKILL.md files for upstream changes. The hosted worker checks saved sources periodically when configured; this panel also refreshes every six hours while open. Updates are license-checked, pinned to an exact commit, and imported as inactive drafts only. No downloaded code is executed or automatically activated.</p>
    </div>
    <form className="grid gap-2 sm:grid-cols-2" onSubmit={add}>
      <label className="grid gap-1 text-sm">GitHub repository
        <input className={field} value={repository} onChange={event => setRepository(event.target.value)} placeholder="owner/repository" />
      </label>
      <label className="grid gap-1 text-sm">SKILL.md path
        <input className={field} value={path} onChange={event => setPath(event.target.value)} placeholder="skills/SKILL.md" />
      </label>
      <button type="submit" className={button} disabled={watches.length >= 12}>Watch source</button>
    </form>
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {watches.map(watch => {
      const id = sourceKey(watch);
      const backgroundResult = watch.pendingMarkdown && watch.latestCommit && watch.latestLicense && watch.latestSourceUrl && watch.latestTitle && watch.latestSummary ? {
        ok: true as const, unchanged: false, repository: watch.repository, path: watch.path,
        commitSha: watch.latestCommit, license: watch.latestLicense, sourceUrl: watch.latestSourceUrl,
        title: watch.latestTitle, summary: watch.latestSummary, markdown: watch.pendingMarkdown,
        contentHash: watch.latestContentHash ?? undefined,
      } : undefined;
      const result = backgroundResult ?? results[id];
      const available = result && "ok" in result && result.ok && !result.unchanged;
      return <article key={id} className="space-y-2 rounded-panel border border-line p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>{watch.repository}</strong>
          <span className="text-xs text-muted">{watch.path}</span>
        </div>
        <p className="text-xs text-muted">{watch.importedCommit ? "Imported " + watch.importedCommit.slice(0, 12) : "No commit imported yet"} · {statusLabel[watch.status]}</p>
        <label className="flex min-h-9 items-center gap-2 text-xs text-muted"><input type="checkbox" checked={watch.autoCheck} onChange={event => persist(watches.map(item => sourceKey(item) === id ? { ...item, autoCheck: event.target.checked } : item))} /> Automatic background checks</label>
        {watch.latestCommit && <p className="text-xs text-muted">Latest detected commit {watch.latestCommit.slice(0, 12)}{watch.latestLicense ? " · " + watch.latestLicense : ""}</p>}
        {watch.lastCheckedAt && <p className="text-xs text-muted">Last background check <time dateTime={watch.lastCheckedAt}>{new Date(watch.lastCheckedAt).toLocaleString()}</time></p>}
        {watch.lastError && <p role="alert" className="text-sm">{watch.lastError}</p>}
        {result && "error" in result && <p role="alert" className="text-sm">{result.error}</p>}
        {result && "ok" in result && result.ok && <p className="text-sm">{result.unchanged ? "Up to date" : "Update available"} · {result.license} · {result.commitSha.slice(0, 12)}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={checking.includes(id)} onClick={() => void check(watch)}>{checking.includes(id) ? "Checking…" : "Check now"}</button>
          {available && result && "ok" in result && <button type="button" className={button} onClick={() => importDraft(watch, result)}>Import as draft</button>}
          {pending[id] && <span className="text-xs text-muted">Waiting for this exact draft version to be saved locally…</span>}
          <button type="button" className={button} onClick={() => persist(watches.filter(item => sourceKey(item) !== id))}>Stop watching</button>
        </div>
        {watch.pendingMarkdown && <details className="rounded-panel border border-line p-2"><summary className="cursor-pointer text-xs">Preview pending SKILL.md · exact commit {watch.latestCommit?.slice(0, 12)}</summary><pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words text-xs">{watch.pendingMarkdown}</pre></details>}
        {result && "ok" in result && result.ok && <a className="text-xs underline" href={result.sourceUrl} target="_blank" rel="noopener noreferrer">Review exact source commit and license</a>}
      </article>;
    })}
  </section>;
}
