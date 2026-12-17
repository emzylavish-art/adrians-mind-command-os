import { useCallback, useEffect, useRef, useState } from "react";
import { ActionOverlay, rememberMenuAnchor } from "@/components/mind/conversation-menu";
import { knownBrandLogo, NEMOTRON_TEST_MODEL } from "@/lib/mind/connector-directory";
import { customProviderBlockReason, modelPurpose, modelSupportsTask, textModelBlockReason } from "@/lib/mind/provider-catalog";
import { GROK_IMAGINE_MODEL, GROK_IMAGINE_MODELS, type GrokImagineModel } from "@/lib/mind/media/imagine-shared";
import { getBearerToken, signOut } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { OwnerRequestGate } from "@/lib/mind/owner-request-gate";
import type { PublicAiProvider } from "@/lib/mind/ai-provider-config.server";
import { normalizeEnvironmentCatalog, type EnvironmentModelCatalog } from "@/lib/mind/environment-model-catalog";
import { EnvironmentModelCatalogPanel } from "./environment-model-catalog";

type PublicRow = PublicAiProvider;
type ProviderKind = "openai" | "xai" | "openrouter" | "anthropic" | "gemini" | "groq" | "compatible";

const PRESETS: Record<ProviderKind, string> = {
  openai: "https://api.openai.com/v1",
  xai: "https://api.x.ai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  groq: "https://api.groq.com/openai/v1",
  compatible: "",
};

const PROVIDER_LOGOS: Partial<Record<ProviderKind, string>> = {
  openai: "/brand/logos/openai.svg",
  xai: "/brand/logos/grok.svg",
  groq: "/brand/logos/groq.svg",
  openrouter: "/brand/logos/openrouter.svg",
  anthropic: "/brand/logos/claude.svg",
  gemini: "/brand/logos/gemini.svg",
};

function providerLogo(host: string) {
  return knownBrandLogo(host) || null;
}

async function api(action: Record<string, unknown> | null, ownerId: string): Promise<Record<string, unknown>> {
  const token = getBearerToken();
  const response = await fetch("/api/mind/providers", {
    method: action ? "POST" : "GET",
    credentials: "same-origin",
    headers: { ...(action ? { "content-type": "application/json" } : {}), ...(token ? { authorization: "Bearer " + token } : {}) },
    ...(action ? { body: JSON.stringify({ ...action, expectedOwnerId: ownerId }) } : {}),
  });
  const result = await response.json() as Record<string, unknown>;
  if (!response.ok || result.ok !== true) throw new Error(typeof result.error === "string" ? result.error : "Provider request failed.");
  if (!action && result.ownerId !== ownerId) throw new Error("The signed-in account changed. Reload provider settings.");
  return result;
}

/** Account-owned, server-encrypted API configurations. Never echoes or stores secret input. */
type ProviderConnectionsProps = { onChange?: (rows: PublicRow[]) => void; onUseModel?: (choice: string) => void; onUseImageModel?: (model: GrokImagineModel) => void; selectedImageModel?: GrokImagineModel };

export function AiProviderConnections(props: ProviderConnectionsProps) {
  const { user, isPending, error } = useCurrentUserState();
  const [signOutError, setSignOutError] = useState("");
  if (isPending || !user) return <div role="status"><p>{isPending ? "Verifying your account…" : error || "Sign in to manage API connections."}</p>{error && <button type="button" className="min-h-11 underline" onClick={() => void signOut("/login").catch(() => setSignOutError("Sign out was not confirmed. Please retry."))}>Sign out and resolve account</button>}{signOutError && <p>{signOutError}</p>}</div>;
  return <OwnedAiProviderConnections key={user.id} ownerId={user.id} {...props} />;
}

function OwnedAiProviderConnections({ ownerId, onChange, onUseModel, onUseImageModel, selectedImageModel = GROK_IMAGINE_MODEL }: ProviderConnectionsProps & { ownerId: string }) {
  const [rows, setRows] = useState<PublicRow[]>([]);
  const [environmentCatalogs, setEnvironmentCatalogs] = useState<EnvironmentModelCatalog[]>([]);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [kind, setKind] = useState<ProviderKind>("openai");
  const [label, setLabel] = useState("OpenAI");
  const [baseUrl, setBaseUrl] = useState(PRESETS.openai);
  const [apiKey, setApiKey] = useState("");
  const [initialModel, setInitialModel] = useState("");
  const [manual, setManual] = useState<Record<string, string>>({});
  const [modelQuery, setModelQuery] = useState<Record<string, string>>({});
  const [replacementKeys, setReplacementKeys] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  const [providerFilter, setProviderFilter] = useState<"all" | "chat" | "coding" | "image" | "free" | "attention">("chat");
  const rowTrigger = useRef<HTMLButtonElement | null>(null);
  function openRowMenu(id: string, button: HTMLButtonElement) {
    rowTrigger.current = button;
    rememberMenuAnchor(button);
    setRowMenu(id);
  }
  function closeRowMenu() {
    setRowMenu(null);
    requestAnimationFrame(() => rowTrigger.current?.focus({ preventScroll: true }));
  }
  const [notice, setNotice] = useState("API keys are encrypted on the server. Adding a provider never makes a paid inference request.");
  const requests = useRef(new OwnerRequestGate(ownerId));
  const busy = useRef(false);
  const load = useCallback(async () => {
    const gate = requests.current;
    const ticket = gate.begin(ownerId);
    const data = await api(null, ownerId);
    if (!gate.accept(ticket, ownerId)) return false;
    const next = Array.isArray(data.providers) ? data.providers as PublicRow[] : [];
    setRows(next);
    const catalogs = Array.isArray(data.environmentCatalogs) ? data.environmentCatalogs.flatMap(value => { const catalog = normalizeEnvironmentCatalog(value); return catalog ? [catalog] : []; }) : [];
    setEnvironmentCatalogs(catalogs);
    setLoadedOnce(true);
    onChange?.(next);
    return true;
  }, [ownerId, onChange]);
  useEffect(() => {
    requests.current = new OwnerRequestGate(ownerId);
    const gate = requests.current;
    void load().catch((error) => {
      if (gate.active) setNotice(error instanceof Error ? error.message : "Saved AI providers could not be loaded.");
    });
    return () => { gate.close(); };
  }, [ownerId, load]);
  useEffect(() => {
    const open = (event: Event) => {
      const name = (event as CustomEvent<{ name?: string }>).detail?.name;
      const kindByName: Record<string, ProviderKind> = { OpenAI: "openai", Claude: "anthropic", Gemini: "gemini", OpenRouter: "openrouter", Nemotron: "openrouter", Grok: "xai", Groq: "groq" };
      const next = name ? kindByName[name] : undefined;
      if (!next) return;
      setKind(next);
      setApiKey("");
      setInitialModel(name === "Nemotron" ? NEMOTRON_TEST_MODEL : "");
      setBaseUrl(PRESETS[next]);
      setLabel(name === "Nemotron" ? "OpenRouter · Nemotron" : next === "openrouter" ? "OpenRouter" : next === "openai" ? "OpenAI" : next === "anthropic" ? "Anthropic" : next === "xai" ? "xAI" : next === "groq" ? "Groq" : "Gemini");
      window.setTimeout(() => document.getElementById("owner-api-key")?.focus(), 50);
    };
    window.addEventListener("adrian-open-connect", open);
    return () => window.removeEventListener("adrian-open-connect", open);
  }, []);
  async function run(action: Record<string, unknown>, success: string) {
    if (busy.current || !requests.current.active) return;
    busy.current = true;
    // Invalidate an initial GET before the mutation. It cannot roll back the
    // newly saved catalog or notify the parent after this owner unmounts.
    const gate = requests.current;
    const ticket = gate.begin(ownerId);
    setLoading(true);
    setNotice("Saving or checking provider…");
    try {
      const data = await api(action, ownerId);
      if (!gate.accept(ticket, ownerId)) return;
      if (action.action === "save") setApiKey("");
      if (action.action === "rotate-key" && typeof action.id === "string") setReplacementKeys(old => ({ ...old, [String(action.id)]: "" }));
      try {
        if (!await load()) return;
      } catch {
        if (!gate.active) return;
        setLoadedOnce(false);
        setNotice(`${success} Couldn’t refresh your connections.`);
        return;
      }
      const provider = data.provider as PublicRow | undefined;
      const discovery = data.discovery as { ok?: boolean; error?: string } | undefined;
      setNotice(discovery?.ok === false ? `Credential saved. Model discovery failed: ${discovery.error || "readiness unavailable"}. Inference was not verified.` : provider?.lastError ? success + " " + provider.lastError : success);
    } catch (error) {
      if (!gate.active) return;
      setNotice(error instanceof Error ? error.message : "The provider operation did not complete.");
      await load().catch(() => setLoadedOnce(false));
    } finally { busy.current = false; if (gate.active) setLoading(false); if (gate.active && action.action === "discover-environment") window.dispatchEvent(new Event("adrian-model-catalog-changed")); }
  }
  async function removeConnection(id: string) {
    const gate = requests.current;
    if (busy.current || !gate.active) return;
    busy.current = true;
    const ticket = gate.begin(ownerId);
    setLoading(true);
    try {
      const data = await api({ action: "dependencies", id }, ownerId);
      if (!gate.accept(ticket, ownerId)) return;
      const dependencies = Array.isArray(data.dependencies) ? data.dependencies as { kind: string; label: string }[] : [];
      const impact = dependencies.length ? dependencies.map(item => `${item.kind}: ${item.label}`).join("\n") : "No references were found in the saved workspace.";
      if (!confirm(`Remove this AI API connection?\n\n${impact}\n\nBrowser selections may also reference this connection. Dependent choices remain unavailable until you explicitly replace them; no provider or paid fallback is selected automatically.`)) return;
      if (!gate.accept(ticket, ownerId)) return;
      await api({ action: "delete", id }, ownerId);
      if (!gate.accept(ticket, ownerId) || !await load()) return;
      setNotice("Connection removed. Dependent selections were preserved as unavailable; choose their replacements explicitly.");
    } catch (error) { if (gate.active) setNotice(error instanceof Error ? error.message : "Removal could not complete."); }
    finally { busy.current = false; if (gate.active) setLoading(false); }
  }
  function modelMatchesFilter(row: PublicRow, id: string) {
    const profile = row.modelProfiles?.find(item => item.id === id);
    if (providerFilter === "chat") return modelSupportsTask(row.host, id, profile, "chat");
    if (providerFilter === "coding") return modelSupportsTask(row.host, id, profile, "coding");
    if (providerFilter === "free") return modelSupportsTask(row.host, id, profile, "chat", true);
    return true;
  }
  return (
    <section id="owner-api-connect" className="settings-card adrian-layer rounded-panel p-4 text-sm" aria-label="Custom AI API providers" data-testid="custom-ai-providers">
      <h3 className="font-semibold">Custom AI APIs and models</h3>
      <p className="mt-1 text-muted">Connect OpenAI-compatible, Anthropic or Gemini APIs, discover supported models, then choose a model from chat. Your key is encrypted on the server. Some providers require a manually entered model ID.</p>
      <EnvironmentModelCatalogPanel catalogs={environmentCatalogs} busy={loading} onRefresh={provider => { void run({ action: "discover-environment", provider }, "Provider model metadata refreshed. No inference was run; your selected model was preserved."); }} />
      {kind === "openrouter" && <p className="mt-3 text-sm text-muted">Use a free model ID ending in :free. <a className="text-accent underline" href="https://openrouter.ai/settings/keys" target="_blank" rel="noreferrer">Manage OpenRouter API keys</a>. Free NVIDIA endpoints can retain data; use non-confidential, non-personal test prompts.</p>}
      <div className="provider-identity mt-4" aria-live="polite">
        {PROVIDER_LOGOS[kind] ? <img src={PROVIDER_LOGOS[kind]} alt="" width={28} height={28} /> : <span className="provider-identity__custom" aria-hidden="true">API</span>}
        <div><p className="font-semibold">{label || "Custom API"}</p><p className="text-xs text-muted">Select a provider, then add only the credentials you intend to use.</p></div>
      </div>
      <form className="mt-4 grid gap-3 md:grid-cols-2" onSubmit={(event) => {
        event.preventDefault();
        void run({ action: "save", label, baseUrl, apiKey, model: initialModel }, "Provider saved. You can refresh its models without using chat credits.");
      }}>
        <label className="grid gap-1">
          <span>Provider type</span>
          <select value={kind} className="min-h-11 rounded-panel border border-line bg-bg px-3" onChange={(event) => {
            const next = event.target.value as ProviderKind;
            setKind(next);
            setApiKey("");
            setInitialModel("");
            setBaseUrl(PRESETS[next]);
            setLabel(next === "xai" ? "xAI" : next === "openrouter" ? "OpenRouter" : next === "openai" ? "OpenAI" : next === "anthropic" ? "Anthropic" : next === "gemini" ? "Gemini" : next === "groq" ? "Groq" : "Custom API");
          }}>
            <option value="openai">OpenAI</option>
            <option value="xai">xAI / Grok</option>
            <option value="openrouter">OpenRouter</option>
            <option value="groq">Groq (OpenAI-compatible)</option>
            <option value="anthropic">Anthropic (native API)</option>
            <option value="gemini">Google Gemini (native API)</option>
            <option value="compatible">Custom OpenAI-compatible API</option>
          </select>
        </label>
        <label className="grid gap-1">
          <span>Connection name</span>
          <input required value={label} onChange={(event) => setLabel(event.target.value)} className="min-h-11 rounded-panel border border-line bg-bg px-3" />
        </label>
        <label className="grid gap-1 md:col-span-2">
          <span>HTTPS API base URL</span>
          <input required type="url" value={baseUrl} onChange={(event) => { setBaseUrl(event.target.value); setApiKey(""); setInitialModel(""); }} placeholder="https://api.example.com/v1" className="min-h-11 rounded-panel border border-line bg-bg px-3" />
        </label>
        <label className="grid gap-1">
          <span>API key</span>
          <input id="owner-api-key" required type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Enter key (never displayed again)" className="min-h-11 rounded-panel border border-line bg-bg px-3" />
        </label>
        <label className="grid gap-1">
          <span>Initial model ID (optional)</span>
          <input value={initialModel} onChange={(event) => setInitialModel(event.target.value)} placeholder="Discovered automatically, or enter ID" className="min-h-11 rounded-panel border border-line bg-bg px-3" />
        </label>
        <button disabled={loading || !apiKey.trim() || !baseUrl.trim()} type="submit" className="min-h-11 rounded-panel bg-accent px-4 font-semibold text-accent-ink md:col-span-2">
          {loading ? "Working…" : "Connect API and discover models"}
        </button>
      </form>
      <p className="mt-3 text-xs text-muted" role="status">{notice}</p>
      {!loadedOnce && <button type="button" disabled={loading} className="mt-2 min-h-11 rounded-panel border border-line px-3" onClick={() => void load().then((accepted) => { if (accepted) setNotice("Connections refreshed."); }).catch((error) => { if (requests.current.active) setNotice(error.message); })}>Retry refresh</button>}
      <nav className="mt-4 grid w-full min-w-0 grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Provider task and connection filters">
        {([
          ["all", "All providers"],
          ["chat", "Chat models"],
          ["coding", "Coding + tools"],
          ["image", "Image generation"],
          ["free", "Verified free text"],
          ["attention", "Needs setup"],
        ] as const).map(([id, text]) => <button key={id} type="button" aria-pressed={providerFilter === id} className={`w-full min-w-0 min-h-11 whitespace-normal rounded-panel border px-2 text-xs ${providerFilter === id ? "border-accent bg-accent text-accent-ink" : "border-line"}`} onClick={() => setProviderFilter(id)}>{text}</button>)}
      </nav>
      {providerFilter === "image" && <section className="mt-4 rounded-panel border border-line p-3" aria-label="Runnable image-generation models">
        <h4 className="font-semibold">Image generation · supported models</h4>
        <p className="mt-1 text-sm text-muted">These are the only image models wired to this app’s image-generation adapter. They are separate from chat/coding models; Nemotron is text-only. Image generation uses xAI API access and is not free.</p>
        <p className="mt-2 text-xs text-muted">No free image-generation adapter is configured, so free-only mode blocks generation instead of substituting a text model.</p>
        <div className="mt-3 grid gap-2">{GROK_IMAGINE_MODELS.map((model, index) => <button key={model} type="button" aria-pressed={selectedImageModel === model} disabled={!onUseImageModel} onClick={() => onUseImageModel?.(model)} className={`min-h-11 rounded-panel border px-3 py-2 text-left ${selectedImageModel === model ? "border-accent bg-accent/10" : "border-line"}`}>
          <span className="block font-medium">{model}</span><span className="block text-xs text-muted">xAI image-generation adapter{index === 1 ? " · Imagine 2.0 low-quality alias" : " · default"} · {selectedImageModel === model ? "Selected for image generation" : "Select for image generation"}</span>
        </button>)}</div>
      </section>}
      <div className="mt-4 space-y-3">
        {rows.filter((row) => {
          if (providerFilter === "all") return true;
          if (providerFilter === "attention") return row.status !== "connected" && row.status !== "catalogued";
          if (providerFilter === "image") return false;
          return row.models.some(id => modelMatchesFilter(row, id));
        }).map((row) => (
          <article
            key={row.id}
            id={`provider-${row.id}`}
            tabIndex={-1}
            className="adrian-layer min-w-0 rounded-panel border border-line p-3"
            onPointerDown={(event) => {
              if ((event.target as HTMLElement).closest("button, select, input")) return;
              const button = event.currentTarget.querySelector<HTMLButtonElement>("[data-provider-actions]");
              if (!button) return;
              const timer = window.setTimeout(() => openRowMenu(row.id, button), 550);
              event.currentTarget.dataset.hold = String(timer);
            }}
            onPointerUp={(event) => window.clearTimeout(Number(event.currentTarget.dataset.hold))}
            onPointerLeave={(event) => window.clearTimeout(Number(event.currentTarget.dataset.hold))}
            onPointerCancel={(event) => window.clearTimeout(Number(event.currentTarget.dataset.hold))}
          >
            <div className="flex min-w-0 flex-wrap items-start gap-3">
              {providerLogo(row.host) ? <img className="size-7 shrink-0 rounded" src={providerLogo(row.host)!} alt="" width={28} height={28} /> : <span className="provider-identity__custom shrink-0" aria-hidden="true">API</span>}
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <p className="font-semibold">{row.label}</p>
                <p className="text-xs text-muted">{row.host} · {row.status.replaceAll("_", " ")} · {row.models.length} model(s)</p>
              </div>
              <button type="button" data-provider-actions aria-label={`Actions for ${row.label}`} aria-haspopup="dialog" aria-expanded={rowMenu === row.id} className="min-h-11 shrink-0 rounded-panel border border-line px-3" onClick={(event) => openRowMenu(row.id, event.currentTarget)}>Actions</button>
            </div>
            <p className="mt-2 text-xs text-muted">Catalogue checked: {row.catalogCheckedAt ? new Date(row.catalogCheckedAt).toLocaleString() : "not checked"}. Last successful answer: {row.inferenceVerifiedAt ? `${row.inferenceModel || "model reported unknown"} · ${new Date(row.inferenceVerifiedAt).toLocaleString()}` : "not verified"}.</p>
            {row.selectedModelAvailable === false && row.defaultModel ? <p className="mt-2 text-xs text-warning">Selected model {row.defaultModel} is no longer listed. Your selection was preserved; choose another model explicitly.</p> : null}
            {row.retryAt ? <p className="mt-2 text-xs text-muted">Rate limit for {row.rateLimitedModel || "this connection"}; explicit retry after {new Date(row.retryAt).toLocaleString()}. No retry or paid fallback is scheduled.</p> : null}
            <details className="mt-2 text-xs text-muted"><summary>Implemented capabilities</summary><p>Text answers: implemented; image adapter: {row.capabilities?.images || "unknown"}; streaming adapter: {row.capabilities?.streaming || "unknown"}. Transcription: {row.capabilities?.transcription || "unknown"}; speech: {row.capabilities?.speech || "unknown"}. A catalogue listing does not prove account access or a successful answer.</p></details>
            {row.lastError && <p role="status" className="mt-2 text-xs text-muted">{row.lastError}</p>}
            {row.models.length > 0 && <label className="mt-3 block text-sm">Default model
              <select disabled={loading} value={row.defaultModel || ""} className="mt-1 block min-h-11 w-full min-w-0 max-w-full rounded-panel border border-line bg-bg px-2" onChange={(event) => void run({ action: "model", id: row.id, model: event.target.value }, "Default model updated.")}>
                <option value="" disabled>Choose a model</option>
                {[...new Set([...(row.defaultModel && (providerFilter === "all" || providerFilter === "attention" || modelMatchesFilter(row, row.defaultModel)) ? [row.defaultModel] : []), ...row.models.filter(id => modelMatchesFilter(row, id))])].map((id) => <option key={id} value={id}>{id.replace(/^models\//, "")} · {modelPurpose(row.host, id, row.modelProfiles?.find(item => item.id === id))}</option>)}
              </select>
            </label>}
            {row.models.length > 0 && (
              <details className="mt-3 min-w-0 rounded-panel border border-line p-2" open={rows.length === 1 ? true : undefined}>
                <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Browse {row.models.length} models</summary>
                <input aria-label={`Search ${row.label} models`} value={modelQuery[row.id] || ""} onChange={event => setModelQuery(old => ({ ...old, [row.id]: event.target.value }))} placeholder="Search models" className="min-h-11 w-full min-w-0 rounded-panel border border-line bg-bg px-3 text-sm" />
                <p className="mt-2 text-xs text-muted">Specialized image, audio, video and embedding models remain listed separately from chat-capable models.</p>
                <ul aria-label={row.label + " models"} className="mt-2 grid max-h-64 gap-2 overflow-y-auto p-1" style={{ overflowX: "hidden" }}>
                  {row.models.filter(id => modelMatchesFilter(row, id) && (id + " " + modelPurpose(row.host, id, row.modelProfiles?.find(item => item.id === id))).toLowerCase().includes((modelQuery[row.id] || "").trim().toLowerCase())).map((id, index) => (
                    <li key={id} className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
                      <button
                        type="button"
                        className="adrian-row flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-2xl border border-line px-3 text-left text-xs"
                        aria-pressed={row.defaultModel === id}
                        onClick={() => void run({ action: "model", id: row.id, model: id }, "Default model updated.")}
                      >
                        <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-surface text-[0.7rem]">{index + 1}</span>
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{id.replace(/^models\//, "")}<span className="block font-semibold text-muted">{modelPurpose(row.host, id, row.modelProfiles?.find(item => item.id === id))}</span><span className="block text-muted">Images: {row.modelCapabilities?.[id]?.imageInput || "unconfirmed"} · {row.modelCapabilities?.[id]?.source?.replaceAll("_", " ") || "capability not discovered"}</span></span>
                        {modelSupportsTask(row.host, id, row.modelProfiles?.find(item => item.id === id), "chat", true) ? <span className="shrink-0 rounded-full border border-line px-2 py-1">verified free</span> : null}
                      </button>
                      {onUseModel && (
                        <button type="button" className="min-h-11 shrink-0 rounded-panel border border-line px-3 text-xs" disabled={Boolean(customProviderBlockReason({ ...row, model: id }) || textModelBlockReason(row.host, id, row.modelProfiles?.find(item => item.id === id)) || (providerFilter === "coding" && !modelSupportsTask(row.host, id, row.modelProfiles?.find(item => item.id === id), "coding")) || (providerFilter === "free" && !modelMatchesFilter(row, id)))} title={customProviderBlockReason({ ...row, model: id }) ?? textModelBlockReason(row.host, id, row.modelProfiles?.find(item => item.id === id)) ?? (providerFilter === "coding" && !modelSupportsTask(row.host, id, row.modelProfiles?.find(item => item.id === id), "coding") ? "Coding recommendations require verified text and tool support." : providerFilter === "free" && !modelMatchesFilter(row, id) ? "Free filter requires verified zero prompt and completion prices." : undefined)} aria-label={`Use ${row.label} ${id} in chat`} onClick={() => onUseModel?.(`custom:${row.id}:${encodeURIComponent(id)}`)}>
                          {providerFilter === "coding" ? "Use for coding" : "Use in chat"}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => {
              event.preventDefault();
              void run({ action: "model", id: row.id, model: manual[row.id] || "" }, "Model added and selected.");
            }}>
              <input aria-label={"Manual model for " + row.label} value={manual[row.id] || ""} onChange={(event) => setManual((old) => ({ ...old, [row.id]: event.target.value }))} placeholder="Additional model ID" className="min-w-0 flex-1 rounded-panel border border-line bg-bg px-3" />
              <button disabled={loading || !(manual[row.id] || "").trim()} type="submit" className="rounded-panel border border-line px-3 py-2">Add model</button>
            </form>
            <details className="mt-3"><summary className="cursor-pointer text-sm">Replace credential</summary><form className="mt-2 flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void run({ action: "rotate-key", id: row.id, apiKey: replacementKeys[row.id] || "" }, "Credential replaced on the same connection. Saved selections were preserved; inference is unverified."); }}><input aria-label={`Replacement key for ${row.label}`} type="password" autoComplete="off" value={replacementKeys[row.id] || ""} onChange={event => setReplacementKeys(old => ({ ...old, [row.id]: event.target.value }))} className="min-h-11 min-w-0 flex-1 rounded-panel border border-line bg-bg px-3" /><button type="submit" disabled={loading || !replacementKeys[row.id]?.trim()} className="min-h-11 rounded-panel border border-line px-3">Replace key</button></form></details>
          </article>
        ))}
        {rowMenu && rows.some((row) => row.id === rowMenu) ? (
          <ActionOverlay label={`Actions for ${rows.find((row) => row.id === rowMenu)?.label || "connection"}`} title={rows.find((row) => row.id === rowMenu)?.label || "Connection"} onClose={closeRowMenu}>
            <button type="button" disabled={loading} className="flex min-h-11 w-full items-center rounded-2xl px-3 text-left text-sm" onClick={() => { const id = rowMenu; closeRowMenu(); void run({ action: "discover", id }, "Model catalogue refreshed."); }}>Refresh models</button>
            <button type="button" disabled={loading} className="flex min-h-11 w-full items-center rounded-2xl px-3 text-left text-sm" style={{ color: "rgb(248 113 113)" }} onClick={() => { const id = rowMenu; closeRowMenu(); void removeConnection(id); }}>Remove</button>
          </ActionOverlay>
        ) : null}
        {loadedOnce && rows.length === 0 && <p className="text-xs text-muted">No custom AI API is saved yet.</p>}
      </div>
    </section>
  );
}
