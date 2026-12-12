import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { getBearerToken } from "@/lib/auth/client";
import { previewPathPrefix } from "@/lib/preview-path-prefix";
import { useAccountPreferences } from "@/components/mind/account-preferences-context";

const STORAGE_KEY = "amcos.skill-upstream-watches.v1";
type Watch = { repository: string; path: string; importedCommit: string };
type Result = {
  ok: true; unchanged: boolean; repository: string; path: string; commitSha: string;
  license: string; sourceUrl: string; title?: string; summary?: string; markdown?: string; contentHash?: string;
};
type Props = { ownerKey: string | null; onImport: (source: GitHubSkillImport) => string | null; savedDraftIds: string[] };
export type GitHubSkillImport = {
  repository: string; path: string; commitSha: string; license: string; sourceUrl: string;
  contentHash: string; title: string; summary: string; markdown: string;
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

function validWatch(value: unknown): value is Watch {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  const parts = typeof item.repository === "string" ? item.repository.split("/") : [];
  return parts.length === 2 && parts.every(part => /^[A-Za-z0-9-]+$/.test(part)) &&
    typeof item.path === "string" && item.path.length <= 180 &&
    item.path.split("/").every(part => part && part !== "." && part !== "..") &&
    item.path.split("/").at(-1)?.toLowerCase() === "skill.md" &&
    typeof item.importedCommit === "string" &&
    (!item.importedCommit || /^[a-f0-9]{40}$/i.test(item.importedCommit));
}

export function GitHubSkillSourceWatch({ ownerKey, onImport, savedDraftIds }: Props) {
  const storage = useAccountPreferences();
  const [watches, setWatches] = useState<Watch[]>([]);
  const [repository, setRepository] = useState("");
  const [path, setPath] = useState("skills/SKILL.md");
  const [results, setResults] = useState<Record<string, Result | { error: string }>>({});
  const [checking, setChecking] = useState<string[]>([]);
  const [pending, setPending] = useState<Record<string, { commitSha: string; draftId: string }>>({});
  const [notice, setNotice] = useState("");
  const running = useRef(new Set<string>());

  function key(watch: Pick<Watch, "repository" | "path">) {
    return watch.repository + ":" + watch.path;
  }

  function persist(next: Watch[]) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(next));
      setWatches(next);
      return true;
    } catch {
      setNotice("The upstream watch list could not be saved. Existing skill drafts are unchanged.");
      return false;
    }
  }

  const check = useCallback(async (watch: Watch) => {
    const id = key(watch);
    if (running.current.has(id)) return;
    running.current.add(id);
    setChecking(current => current.includes(id) ? current : [...current, id]);
    try {
      const result = await inspect(watch, new AbortController().signal);
      setResults(current => ({ ...current, [id]: result }));
      setNotice(result.unchanged
        ? watch.repository + " is up to date."
        : "A new reviewed commit is available from " + watch.repository + ".");
    } catch (error) {
      setResults(current => ({ ...current, [id]: { error: error instanceof Error ? error.message : "Source check failed." } }));
      setNotice("An upstream check failed. The last imported version remains unchanged.");
    } finally {
      running.current.delete(id);
      setChecking(current => current.filter(item => item !== id));
    }
  }, []);

  useEffect(() => {
    setWatches([]);
    setResults({});
    setChecking([]);
    setPending({});
    setNotice("");
    if (!ownerKey) return;
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (raw && raw.length <= 32_000) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) setWatches(parsed.filter(validWatch).slice(0, 12));
      }
    } catch {
      setNotice("The upstream watch list could not be read. Existing skill drafts were left untouched.");
    }
  }, [storage, ownerKey]);

  useEffect(() => {
    if (!savedDraftIds.length) return;
    const confirmed = watches
      .map(watch => ({ id: key(watch), saved: pending[key(watch)] }))
      .filter(item => item.saved && savedDraftIds.includes(item.saved.draftId));
    if (!confirmed.length) return;
    const byKey = new Map(confirmed.map(item => [item.id, item.saved!.commitSha]));
    const next = watches.map(watch => {
      const commitSha = byKey.get(key(watch));
      return commitSha ? { ...watch, importedCommit: commitSha } : watch;
    });
    if (persist(next)) {
      setPending(current => {
        const copy = { ...current };
        for (const item of confirmed) delete copy[item.id];
        return copy;
      });
      setNotice("Saved drafts confirmed. Their exact upstream commits are now recorded as imported.");
    }
  }, [savedDraftIds.join("|"), watches, pending]);

  const fingerprint = JSON.stringify(watches);
  useEffect(() => {
    if (!ownerKey || !watches.length) return;
    let disposed = false;
    const refresh = () => {
      if (!disposed) for (const watch of watches) void check(watch);
    };
    refresh();
    const interval = window.setInterval(refresh, 6 * 60 * 60 * 1000);
    return () => { disposed = true; window.clearInterval(interval); };
  }, [ownerKey, fingerprint, check]);

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const repo = repository.trim();
    const file = path.trim();
    const parts = repo.split("/");
    if (parts.length !== 2 || !parts.every(part => /^[A-Za-z0-9-]+$/.test(part)) ||
      file.split("/").at(-1)?.toLowerCase() !== "skill.md" || file.length > 180 ||
      file.split("/").some(part => !part || part === "." || part === "..")) {
      setNotice("Enter a public GitHub owner/repository and an exact repository-relative SKILL.md path.");
      return;
    }
    if (watches.some(item => item.repository === repo && item.path === file)) {
      setNotice("That exact source is already being watched.");
      return;
    }
    if (watches.length >= 12) {
      setNotice("You can watch up to 12 upstream sources in this account.");
      return;
    }
    const next = [...watches, { repository: repo, path: file, importedCommit: "" }];
    if (persist(next)) {
      setRepository("");
      setPath("skills/SKILL.md");
      setNotice("Source saved. Verifying its public license and latest commit.");
    }
  }

  function importDraft(watch: Watch, result: Result) {
    if (!result.markdown || !result.title || !result.summary || result.unchanged) return;
    const id = key(watch);
    const source: GitHubSkillImport = {
      repository: result.repository, path: result.path, commitSha: result.commitSha,
      license: result.license, sourceUrl: result.sourceUrl, contentHash: result.contentHash || "",
      title: result.title, summary: result.summary, markdown: result.markdown,
    };
    const draftId = onImport(source);
    if (!draftId) {
      setNotice("The upstream skill could not be added to the draft library.");
      return;
    }
    setPending(current => ({ ...current, [id]: { commitSha: result.commitSha, draftId } }));
    setNotice("Imported into the inactive draft editor. Save locally to persist this exact draft; the source commit will then be acknowledged automatically.");
  }


  return <section className="space-y-3 rounded-panel border border-line p-3" aria-label="GitHub skill sources">
    <div>
      <h3 className="font-semibold">GitHub skill sources</h3>
      <p className="text-sm text-muted">Track public SKILL.md files for upstream changes. Checks run when this panel opens and every six hours while it stays open. Updates are license-checked, pinned to an exact commit, and imported as inactive drafts only. No downloaded code is executed.</p>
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
      const id = key(watch);
      const result = results[id];
      const available = result && "ok" in result && result.ok && !result.unchanged;
      return <article key={id} className="space-y-2 rounded-panel border border-line p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>{watch.repository}</strong>
          <span className="text-xs text-muted">{watch.path}</span>
        </div>
        <p className="text-xs text-muted">{watch.importedCommit ? "Imported commit " + watch.importedCommit.slice(0, 12) : "No commit imported yet"}</p>
        {result && "error" in result && <p role="alert" className="text-sm">{result.error}</p>}
        {result && "ok" in result && result.ok && <p className="text-sm">{result.unchanged ? "Up to date" : "Update available"} · {result.license} · {result.commitSha.slice(0, 12)}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={checking.includes(id)} onClick={() => void check(watch)}>{checking.includes(id) ? "Checking…" : "Check now"}</button>
          {available && result && "ok" in result && <button type="button" className={button} onClick={() => importDraft(watch, result)}>Import as draft</button>}
          {pending[id] && <span className="text-xs text-muted">Waiting for this exact draft to be saved locally…</span>}
          <button type="button" className={button} onClick={() => persist(watches.filter(item => key(item) !== id))}>Stop watching</button>
        </div>
        {result && "ok" in result && result.ok && <a className="text-xs underline" href={result.sourceUrl} target="_blank" rel="noopener noreferrer">Review exact source commit and license</a>}
      </article>;
    })}
  </section>;
}
