import { useEffect, useMemo, useRef, useState } from "react";
import type { Workspace } from "@/lib/mind/types";
import type { AppUser } from "@/lib/auth/use-current-user";
import { getBearerToken } from "@/lib/auth/client";
import { previewPathPrefix } from "@/lib/preview-path-prefix";
import { profileActivity, profileInsights, type ChartInterval } from "@/lib/mind/profile-activity";
import { defaultWorkspaceProfile, formatProfileDate, formatProfileTime, readWorkspaceProfile, validateWorkspaceProfile } from "@/lib/mind/workspace-profile-data";
import { CONVERSATIONAL_PERSONALITIES, type PersonalityId } from "@/lib/mind/personalities";
import { useAccountPreferences } from "./account-preferences-context";
import { AccountPhotoSettings, type useAccountPhoto } from "./account-photo-settings";
import { UsageHistory } from "./usage-history";

export { useAccountPhoto } from "./account-photo-settings";

export type Profile = import("@/lib/mind/workspace-profile-data").WorkspaceProfile;
export function WorkspaceProfile({ account, workspace, onBuild, accountPhoto, defaultPersonalityId, onDefaultPersonalityChange, onOpenGeneralSettings }: { account: AppUser; workspace: Workspace; onBuild: () => void; accountPhoto: ReturnType<typeof useAccountPhoto>; defaultPersonalityId: PersonalityId; onDefaultPersonalityChange: (id: PersonalityId) => void; onOpenGeneralSettings: () => void }) {
  const storage = useAccountPreferences();
  const [profile, setProfile] = useState<Profile>(() => {
    const fallback = defaultWorkspaceProfile(account.isDevFallback ? "Local workspace" : account.displayName || "My workspace");
    try { return readWorkspaceProfile(storage.getItem("workspace-profile"), fallback); }
    catch { return fallback; }
  });
  const [draft, setDraft] = useState<Profile | null>(null);
  const [profileRevision, setProfileRevision] = useState<string | null>(null);
  const [profileLoading, setProfileLoading] = useState(!account.isDevFallback);
  const [profileLoadError, setProfileLoadError] = useState("");
  const [profileRetry, setProfileRetry] = useState(0);
  const [savingProfile, setSavingProfile] = useState(false);
  const photoRequest = useRef(0);
  const [readingPhoto, setReadingPhoto] = useState(false);
  async function selectPhoto(file?: File) {
    if (!file) return;
    const request = ++photoRequest.current;
    setReadingPhoto(true);
    try {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) throw new Error("Choose a JPEG, PNG or WebP up to 10 MB.");
      const { fileToDownscaledDataUrl } = await import("./media/downscale");
      const image = await fileToDownscaledDataUrl(file, 160);
      if (photoRequest.current === request) {
        setDraft(current => current && { ...current, avatar: image.dataUrl });
        setStatus("Photo ready to save.");
      }
    } catch (error) {
      if (photoRequest.current === request) setStatus(error instanceof Error ? error.message : "The photo could not be read.");
    } finally {
      if (photoRequest.current === request) setReadingPhoto(false);
    }
  }
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (account.isDevFallback) { setProfileLoading(false); return; }
    const controller = new AbortController();
    setProfileLoading(true);
    setProfileLoadError("");
    const prefix = previewPathPrefix(location.hostname, location.pathname) ?? "";
    const headers = new Headers();
    const token = getBearerToken();
    if (token) headers.set("authorization", "Bearer " + token);
    void fetch(prefix + "/api/mind/account-profile?" + new URLSearchParams({ owner: account.id }), {
      headers, credentials: "same-origin", cache: "no-store", signal: controller.signal,
    }).then(async response => {
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) throw Error(data?.error || "The account profile could not be loaded.");
      if (data.profile && typeof data.profile === "object" && !Array.isArray(data.profile)) {
        const remote = readWorkspaceProfile(JSON.stringify(data.profile), defaultWorkspaceProfile(account.displayName || "My workspace"));
        setProfile(current => ({ ...remote, avatar: current.avatar }));
      }
      setProfileRevision(typeof data.revision === "string" ? data.revision : null);
    }).catch(error => {
      if (!controller.signal.aborted) setProfileLoadError(error instanceof Error ? error.message : "The account profile could not be loaded.");
    }).finally(() => {
      if (!controller.signal.aborted) setProfileLoading(false);
    });
    return () => controller.abort();
  }, [account.id, account.isDevFallback, account.displayName, profileRetry]);
  const [preview, setPreview] = useState(false);
  const [interval, setInterval] = useState<ChartInterval>("Daily");
  const stats = useMemo(() => profileActivity(workspace, interval, Date.now(), profile.timeZone), [workspace.usage, workspace.runs, interval, profile.timeZone]);
  const insights = useMemo(() => profileInsights(workspace), [workspace.chats, workspace.runs]);
  const max = Math.max(...stats.buckets.map(bucket => bucket.known), 1);
  const projects = workspace.projects.filter(project => !project.archived && project.lifecycle !== "archived");
  const featured = projects.filter(project => profile.projects.includes(project.id));
  const shareText = [profile.name, profile.shareHandle && profile.handle && "@" + profile.handle, profile.shareBio && profile.bio, profile.shareLocation && profile.location, ...featured.map(project => project.name)].filter(Boolean).join("\n");
  const avatar = accountPhoto.photo?.dataUrl || profile.avatar || account.profileImageUrl;
  const control = "min-h-11 rounded-panel border border-line px-3 text-sm";
  const summary = [
    ["Known tokens", stats.knownTokens.toLocaleString()], ["Peak daily tokens", stats.peak.toLocaleString()],
    ["Longest completed task", stats.longestRunMs === null ? "No completed runs" : Math.ceil(stats.longestRunMs / 60000) + " min"],
    ["Longest streak", stats.longestStreak + " days"], ["Current streak", stats.currentStreak + " days"],
  ];
  return <section className="space-y-4">
    <header className="flex flex-wrap items-center gap-3">
      {avatar ? <img className="size-12 rounded-full object-cover" src={avatar} alt="" /> : <span className="grid size-12 place-items-center rounded-full bg-surface-2 text-xl">{profile.name.slice(0, 1)}</span>}
      <div className="mr-auto"><h2 className="text-xl font-semibold">{profile.name}</h2><p className="text-sm text-muted">{profile.handle && `@${profile.handle} · `}Private workspace profile</p>{profile.bio && <p className="mt-1 max-w-2xl text-sm">{profile.bio}</p>}{profile.location && <p className="text-xs text-muted">{profile.location}</p>}</div>
      <button className={control} type="button" disabled={profileLoading || savingProfile || !!profileLoadError} onClick={() => { setDraft({ ...profile }); setStatus(""); }}>Edit profile</button>
      <button className={control} type="button" aria-expanded={preview} onClick={() => setPreview(!preview)}>Preview sharing</button>
    </header>
    {draft && <form className="grid gap-3 rounded-panel border border-line p-4" onSubmit={async event => {
      event.preventDefault(); const saved = { ...draft, name: draft.name.trim(), handle: draft.handle.trim(), bio: draft.bio.trim(), location: draft.location.trim(), language: draft.language.trim(), timeZone: draft.timeZone.trim() };
      const validation = validateWorkspaceProfile(saved);
      if (validation) { setStatus(validation); return; }
      setSavingProfile(true);
      try {
        if (account.isDevFallback) {
          storage.setItem("workspace-profile", JSON.stringify(saved));
          setStatus("Profile saved locally for this workspace.");
        } else {
          const prefix = previewPathPrefix(location.hostname, location.pathname) ?? "";
          const headers = new Headers({ "content-type": "application/json" });
          const token = getBearerToken();
          if (token) headers.set("authorization", "Bearer " + token);
          const serverProfile = { ...saved };
          delete serverProfile.avatar;
          const response = await fetch(prefix + "/api/mind/account-profile", {
            method: "POST", headers, credentials: "same-origin", cache: "no-store",
            body: JSON.stringify({ owner: account.id, revision: profileRevision, profile: serverProfile }),
          });
          const data = await response.json().catch(() => null);
          if (!response.ok || !data?.profile || typeof data.revision !== "string") throw Error(data?.error || "The account profile could not be confirmed.");
          setProfileRevision(data.revision);
          let cacheWarning = "";
          try { storage.setItem("workspace-profile", JSON.stringify(saved)); }
          catch { if (saved.avatar) cacheWarning = " The on-device profile photo could not be cached."; }
          setStatus("Account profile saved and synced." + cacheWarning);
        }
        setProfile(saved);
        setDraft(null);
        setProfileLoadError("");
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Your profile could not be saved. Your edits are still here.");
      } finally { setSavingProfile(false); }
    }}>
      <label className="grid gap-1">Profile photo on this device
        <input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => { void selectPhoto(event.target.files?.[0]); event.target.value = ""; }} />
      </label>
      {draft.avatar && <div className="flex items-center gap-2">
        <img className="size-12 rounded-full object-cover" src={draft.avatar} alt="Selected profile photo" />
        <button type="button" className={control} onClick={() => { photoRequest.current++; setReadingPhoto(false); setDraft({ ...draft, avatar: undefined }); }}>Use account photo or initials</button>
      </div>}
      <label>Display name <input className={control} required maxLength={70} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>Handle <input className={control} maxLength={40} pattern="[A-Za-z0-9_]+" value={draft.handle} onChange={event => setDraft({ ...draft, handle: event.target.value })} /></label>
      <label className="grid gap-1">Bio <textarea className={control + " min-h-20 py-2"} maxLength={280} value={draft.bio} onChange={event => setDraft({ ...draft, bio: event.target.value })} placeholder="A short introduction (280 characters maximum)." /></label>
      <label>Region <input className={control} maxLength={100} value={draft.location} onChange={event => setDraft({ ...draft, location: event.target.value })} placeholder="City, region or country" /></label>
      <label>Preferred language <input className={control} maxLength={35} value={draft.language} onChange={event => setDraft({ ...draft, language: event.target.value })} placeholder="en-US" /></label>
      <label>Time zone <input className={control} maxLength={80} value={draft.timeZone} onChange={event => setDraft({ ...draft, timeZone: event.target.value })} placeholder="America/New_York" /></label>
      <label>Date format <select className={control} value={draft.dateFormat} onChange={event => setDraft({ ...draft, dateFormat: event.target.value as Profile["dateFormat"] })}><option value="MM/DD/YYYY">MM/DD/YYYY</option><option value="DD/MM/YYYY">DD/MM/YYYY</option><option value="YYYY-MM-DD">YYYY-MM-DD</option></select></label>
      <label>Time format <select className={control} value={draft.timeFormat} onChange={event => setDraft({ ...draft, timeFormat: event.target.value as Profile["timeFormat"] })}><option value="12h">12-hour (1:45 PM)</option><option value="24h">24-hour (13:45)</option></select></label>
      <fieldset className="grid gap-2"><legend className="font-medium">Sharing privacy</legend><label className="flex items-center gap-2"><input type="checkbox" checked={draft.shareHandle} onChange={event => setDraft({ ...draft, shareHandle: event.target.checked })} />Include handle in share preview</label><label className="flex items-center gap-2"><input type="checkbox" checked={draft.shareBio} onChange={event => setDraft({ ...draft, shareBio: event.target.checked })} />Include bio in share preview</label><label className="flex items-center gap-2"><input type="checkbox" checked={draft.shareLocation} onChange={event => setDraft({ ...draft, shareLocation: event.target.checked })} />Include region in share preview</label></fieldset>
      <p className="text-xs text-muted">Language, region, time zone and formats stay private. Handle, bio and region are excluded from the share preview unless you opt in.</p>
      <fieldset><legend>Projects to showcase</legend>{projects.map(project => <label key={project.id} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={draft.projects.includes(project.id)} onChange={event => setDraft({ ...draft, projects: event.target.checked ? [...draft.projects, project.id] : draft.projects.filter(id => id !== project.id) })} />{project.name}</label>)}</fieldset>
      <label>Preferred communication style <select className={control} value={defaultPersonalityId} onChange={event => onDefaultPersonalityChange(event.target.value as PersonalityId)}>{CONVERSATIONAL_PERSONALITIES.map(style => <option key={style.id} value={style.id}>{style.label}</option>)}</select><span className="text-xs text-muted">Saved immediately using the existing default style setting for new conversations; no duplicate preference is created.</span></label>
      <div className="flex gap-2"><button className={control} type="submit" disabled={readingPhoto || savingProfile || profileLoading || !!profileLoadError}>{savingProfile ? "Saving…" : "Save profile"}</button><button className={control} type="button" onClick={() => { photoRequest.current++; setReadingPhoto(false); setDraft(null); }}>Cancel</button></div>
    </form>}
    {preview && <section className="rounded-panel border border-line p-4"><h3 className="font-semibold">Share preview</h3><pre className="my-2 whitespace-pre-wrap">{shareText}</pre><button className={control} type="button" onClick={async () => {
      try { await navigator.clipboard.writeText(shareText); setStatus("Profile summary copied."); }
      catch { setStatus("Select and copy the text in the preview."); }
    }}>Copy profile summary</button></section>}
    {(profileLoading || profileLoadError) && <p role="status" className="text-sm">{profileLoading ? "Loading your account profile…" : profileLoadError + " "}<button className="underline" type="button" disabled={profileLoading} onClick={() => setProfileRetry(value => value + 1)}>Retry</button></p>}
    <p role="status" className="text-sm">{status}</p>
    {!account.isDevFallback && <AccountPhotoSettings state={accountPhoto} />}
    <h3 className="font-semibold">Workspace activity</h3>
    <dl className="grid grid-cols-2 gap-2 md:grid-cols-5">{summary.map(([label, value]) => <div className="rounded-panel border border-line p-3" key={label}><dt className="text-xs text-muted">{label}</dt><dd className="font-semibold">{value}</dd></div>)}</dl>
    <section className="rounded-panel border border-line p-4"><h3 className="font-semibold">Token activity</h3><p className="mb-2 text-xs text-muted">Last 84 days in {profile.timeZone} from retained workspace receipts. {stats.missing} receipts have incomplete token counts.</p><p className="text-xs text-muted">Display preview: {formatProfileDate(new Date().toISOString().slice(0, 10), profile)} · {formatProfileTime(new Date(), profile)} ({profile.timeZone})</p>
      <div role="group" aria-label="Chart interval" className="flex flex-wrap gap-1">{(["Daily", "Weekly", "Cumulative"] as const).map(value => <button className={control + " aria-pressed:bg-fg aria-pressed:text-bg"} type="button" key={value} aria-pressed={interval === value} onClick={() => setInterval(value)}>{value}</button>)}</div>
      <div className="mt-3 flex h-20 items-end gap-px" aria-hidden="true">{stats.buckets.map(bucket => <span key={bucket.date} className="min-w-0 flex-1 rounded-t-sm" style={{ height: Math.max(2, 100 * bucket.known / max) + "%", backgroundColor: bucket.known ? "var(--accent, currentColor)" : "currentColor", opacity: bucket.known ? 1 : .16 }} />)}</div>
      <details className="mt-2 text-xs"><summary className="cursor-pointer py-2">Read chart values</summary><div className="max-h-52 overflow-auto"><table><thead><tr><th>Period ({profile.timeZone})</th><th>Known tokens</th><th>Receipts</th><th>Incomplete receipts</th></tr></thead><tbody>{stats.buckets.map(bucket => <tr key={bucket.date}><td>{formatProfileDate(bucket.date, profile)}{interval === "Weekly" && " – " + formatProfileDate(bucket.end, profile)}</td><td>{bucket.known}</td><td>{bucket.receipts}</td><td>{bucket.partial}</td></tr>)}</tbody></table></div></details>
    </section>
    <section className="rounded-panel border border-line p-4">
      <h3 className="font-semibold">Top plugins</h3>
      <p className="text-xs text-muted">Successful Gmail, browser and web search operations in retained agent runs.</p>
      {insights.plugins.length ? <ol className="list-inside list-decimal">{insights.plugins.map(plugin =>
        <li key={plugin.name}>{plugin.name} · {plugin.count} {plugin.count === 1 ? "operation" : "operations"}</li>
      )}</ol> : <p>No matching operation receipts.</p>}
    </section>
    <section className="rounded-panel border border-line p-4">
      <h3 className="font-semibold">Insights</h3>
      <p className="text-xs text-muted">All retained non-temporary Chat replies in this workspace, excluding inherited copies.</p>
      <dl>
        <dt>Fast mode</dt><dd>{insights.tierReceipts ? Math.round(100 * insights.fast / insights.tierReceipts) + "% · " + insights.fast + " of " + insights.tierReceipts + " replies with a recorded tier" : "No resolved tiers recorded."}</dd>
        <dt>Most requested reasoning effort</dt><dd>{insights.effortReports ? insights.topEfforts.join(" / ") + " · " + Math.round(100 * insights.peakEffort / insights.effortReports) + "% per level among " + insights.effortReports + " completed replies with an explicit request setting" : "No completed replies with a recorded reasoning effort."}</dd>
        <dt>Skills applied</dt><dd>{insights.skillReports ? insights.distinctSkills + " distinct skills · " + insights.appliedSkills + " instruction applications across " + insights.skillReports + " replies with skill reports" : "No skill reports recorded."}</dd>
      </dl>
    </section>
    <section className="rounded-panel border border-line p-4"><h3 className="font-semibold">Default interface preferences</h3><p className="text-sm text-muted">Appearance, accessibility, keyboard and interface controls already have dedicated account settings. Manage the existing settings there to avoid conflicting duplicate controls.</p><button className={control + " mt-2"} type="button" onClick={onOpenGeneralSettings}>Open interface settings</button></section>
    <section className="rounded-panel border border-line p-4"><h3 className="font-semibold">Showcase</h3>{featured.length ? <ul>{featured.map(project => <li key={project.id}>{project.name}</li>)}</ul> : <p className="text-sm text-muted">Choose a project in Edit profile to feature it here.</p>}<button className={control + " mt-2"} type="button" onClick={onBuild}>Create a site in Build</button></section>
    {!account.isDevFallback && <UsageHistory ownerId={account.id} />}
  </section>;
}
