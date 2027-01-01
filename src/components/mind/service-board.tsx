import { AudioLines, Compass, Cpu, Image, KeyRound, Monitor, Plug, Search, Terminal } from "lucide-react";
import { ConnectorDirectory } from "./connector-directory";
import { CloudBrowserSettings } from "./cloud-browser-settings";
import { knownBrandLogo, officialFaviconUrl } from "@/lib/mind/connector-directory";
import { rememberOAuthReturn } from "@/lib/mind/connectors/oauth-return";
import { useCallback, useEffect, useRef, useState } from "react";
import { getBearerToken } from "@/lib/auth/client";
import { focusConnection } from "./focus-connection";
import { NotionWorkspaces } from "./notion-workspaces";
import { KimiDeviceConnect } from "@/components/mind/kimi-device-connect";
import { checkMcpStorage } from "@/lib/mind/mcp-storage-status";
import { oauthBoardState } from "@/lib/mind/connection-board";
import { modelProviderDirectory } from "@/lib/mind/service-board-provider";
import {
  OAUTH_STATUS_FETCH_TIMEOUT_MS,
  fetchOauthStatusPayload,
  catalogueOauthAction,
  isStatusUnavailable,
  type OauthStatusPayload,
} from "@/lib/mind/service-board-status";
import {
  OauthBoardActionStatusRows,
  onceRetry,
  runOauthBoardAction,
  snapshotOauthBoardActionParams,
  type OauthBoardActionState,
} from "@/lib/mind/oauth-board-action";

function ConnectionMark({ host, label }: { host?: string; label: string }) {
  const [failed, setFailed] = useState(false);
  const image = knownBrandLogo(host) || officialFaviconUrl(host);
  return image && !failed
    ? <img className="service-mark shrink-0 rounded-lg bg-white object-contain p-1" src={image} alt={`${label} logo`} width={36} height={36} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    : <span role="img" className="service-mark connector-brand-mark-missing shrink-0" aria-label={`${label} publisher logo unavailable`} />;
}
type Service = {
  name: string;
  state: string;
  detail: string;
};

function ServiceMark({ name }: { name: string }) {
  const files: Record<string, string> = {
    Grok: "/brand/logos/grok.svg",
    Notion: "/brand/logos/notion.svg",
    GitHub: "/brand/logos/github.svg",
    Vercel: "/brand/logos/vercel.svg",
    Gmail: "/brand/logos/gmail.svg",
    "Google Drive": "/brand/logos/drive.svg",
    "Google Docs": "/brand/logos/docs.svg",
    "Google Calendar": "/brand/logos/calendar.svg",
    YouTube: "/brand/logos/youtube.svg",
    Slack: "/brand/logos/slack.svg",
    OpenAI: "/brand/logos/openai.svg",
    Claude: "/brand/logos/claude.svg",
    Gemini: "/brand/logos/gemini.svg",
    OpenRouter: "/brand/logos/openrouter.svg",
    MCP: "/brand/logos/mcp.svg",
  };
  const file = name === "Nemotron" ? "/brand/logos/nvidia.svg" : files[name];
  const tile = ["OpenAI", "GitHub", "MCP", "Notion", "Grok"].includes(name);
  if (file) return <img className={tile ? "service-mark on-tile" : "service-mark"} src={file} alt="" width={28} height={28} />;
  const symbols = { Voice: AudioLines, "Image and video": Image, "Local computer": Monitor, "Web search": Search, "Local model": Cpu };
  const Symbol = symbols[name as keyof typeof symbols];
  return Symbol ? <Symbol aria-hidden="true" className="size-7 shrink-0 text-muted" /> : null;
}

const SERVICES: Service[] = [
  { name: "Notion", state: "Not connected", detail: "No Notion OAuth. Nothing can be searched or updated." },
  { name: "GitHub", state: "Not connected", detail: "No repository connection. Nothing can be pushed." },
  { name: "Vercel", state: "Not connected", detail: "Connect to review the projects and tools available to your Vercel account." },
  { name: "Hyperbrowser", state: "Not connected", detail: "Connect a Hyperbrowser account to enable hosted web search, page extraction and approved cloud-browser tasks." },
  { name: "Gmail", state: "Not connected", detail: "No mailbox is connected. Nothing is read or sent." },
  { name: "Google Drive", state: "Not connected", detail: "No Drive connection. No files are listed." },
  { name: "Google Docs", state: "Status unavailable", detail: "Google Docs connection status is not checked here." },
  { name: "Google Calendar", state: "Not connected", detail: "No Calendar connection." },
  { name: "YouTube", state: "Not connected", detail: "No YouTube connection." },
  { name: "Slack", state: "Not connected", detail: "Slack is not configured." },
  { name: "OpenAI", state: "Not configured", detail: "No API key. A chat subscription is not used." },
  { name: "Claude", state: "Not configured", detail: "No API key. Nothing is sent to Anthropic." },
  { name: "Gemini", state: "Not configured", detail: "No API key. Nothing is sent to Google." },
  // Model-provider connection state is sourced from the owner-scoped providers prop below.
  // Do not duplicate it as a server-key-backed service row: that produced a stale
  // "Not connected" card beside a valid owner BYOK OpenRouter connection.
  { name: "Local model", state: "Not connected", detail: "No local runner is configured. It is not shown in the model selector." },
  { name: "Web search", state: "Status unavailable", detail: "Search configuration and live availability are not checked here." },
  { name: "Image and video", state: "Ready when the server key is set", detail: "Ask in chat with /imagine. The server uses the Grok image model. Nothing is generated until you ask." },
  { name: "Voice", state: "Status unavailable", detail: "Speech configuration and live availability are not checked here." },
  { name: "MCP", state: "Status unavailable", detail: "Saved MCP server status has not been checked here." },
  { name: "Local computer", state: "Status unavailable", detail: "Computer pairing status is not checked here." },
];

type OauthStatus = OauthStatusPayload;

/** ServiceBoard row name → OAuth API connector id (Notion keeps dedicated routes). */
const OAUTH_BOARD: Record<string, { connector: string; path: string; messageType: string }> = {
  Notion: { connector: "notion", path: "notion", messageType: "notion-oauth" },
  Gmail: { connector: "gmail", path: "gmail", messageType: "gmail-oauth" },
  "Google Calendar": { connector: "google_calendar", path: "google_calendar", messageType: "google_calendar-oauth" },
  "Google Drive": { connector: "google_drive", path: "google_drive", messageType: "google_drive-oauth" },
  YouTube: { connector: "youtube", path: "youtube", messageType: "youtube-oauth" },
  Slack: { connector: "slack", path: "slack", messageType: "slack-oauth" },
  GitHub: { connector: "github", path: "github", messageType: "github-oauth" },
  Vercel: { connector: "vercel", path: "vercel", messageType: "vercel-oauth" },
  Hyperbrowser: { connector: "hyperbrowser", path: "hyperbrowser", messageType: "hyperbrowser-oauth" },
};

function boardForOauth(name: string, oauth: OauthStatus | null | undefined, legacy?: { state: string; detail: string } | null) {
  void name;
  return oauthBoardState(oauth, legacy);
}


export function ServiceBoard({
  grokConfigured,
  providers = [],
  savedMcp = [],
  onSetup,
  mcp,
  localComputer: _localComputer,
  onDisconnect,
  onFailure,
  onOpenConnect,
  onChooseRemote,
  oauthReturnTo,
  temporaryDraft,
  owner,
  halted,
}: {
  grokConfigured: boolean | null;
  owner?: string | null;
  halted?: boolean;
  providers?: { id: string; label: string; defaultModel: string; host: string; hasKey: boolean; status: string }[];
  savedMcp?: { id: string; label: string; host?: string; state: string; tools: { name: string }[] }[];
  onSetup: (message: string) => void;
  notion?: { state: string; detail: string } | null;
  mcp?: { state: string; detail: string } | null;
  localComputer?: { state: string; detail: string } | null;
  onDisconnect?: () => void;
  /** Optional: reportFailure for top View log — mount wiring may live outside this lane. */
  onFailure?: (message: string, retry: () => void) => void;
  /** Opens the paste form for a card. Setup must not only repeat a sentence. */
  onOpenConnect?: (name: string) => void;
  onChooseRemote?: (label: string, url: string) => void;
  oauthReturnTo?: string;
  temporaryDraft?: boolean;
}) {
  const [oauthByName, setOauthByName] = useState<Record<string, OauthStatus | null | undefined>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const [note, setNote] = useState<{ name: string; text: string } | null>(null);
  const [oauthActionState, setOauthActionState] = useState<OauthBoardActionState>({ status: "idle" });
  const [mcpStorage, setMcpStorage] = useState<{ state: "checking" | "ready" | "error"; detail: string } | null>(null);
  const [showWaiting, setShowWaiting] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [browseOpen, setBrowseOpen] = useState(true);
  const inFlight = useRef(new Map<string, AbortController>());
  const mounted = useRef(false);
  const activeAction = useRef<AbortController | null>(null);
  const [pendingReview, setPendingReview] = useState<string | null>(null);

  const refreshOne = useCallback((name: string) => {
    const meta = OAUTH_BOARD[name];
    if (!meta) return;
    inFlight.current.get(name)?.abort();
    const probe = new AbortController();
    inFlight.current.set(name, probe);
    setRefreshing(name);
    // Always resolves: 401/403/5xx, network, non-JSON, and a hung probe become a terminal unavailable status.
    void fetchOauthStatusPayload(`/api/mind/oauth/${meta.path}/status`, {
      timeoutMs: OAUTH_STATUS_FETCH_TIMEOUT_MS,
      signal: probe.signal,
      bearer: getBearerToken(),
    })
      .then((status) => {
        if (inFlight.current.get(name) === probe) setOauthByName((prev) => ({ ...prev, [name]: status }));
      })
      .finally(() => {
        if (inFlight.current.get(name) !== probe) return;
        inFlight.current.delete(name);
        setRefreshing((current) => (current === name ? null : current));
      });
  }, []);

  const refreshAll = useCallback(() => {
    for (const name of Object.keys(OAUTH_BOARD)) refreshOne(name);
  }, [refreshOne]);

  useEffect(() => {
    mounted.current = true;
    refreshAll();
    const onMsg = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!event.data || typeof event.data !== "object") return;
      const type = (event.data as { type?: string }).type;
      if (!type) return;
      for (const [name, meta] of Object.entries(OAUTH_BOARD)) {
        if (type === meta.messageType) refreshOne(name);
      }
    };
    window.addEventListener("message", onMsg);
    const probes = inFlight.current;
    return () => {
      mounted.current = false;
      activeAction.current?.abort();
      activeAction.current = null;
      window.removeEventListener("message", onMsg);
      for (const probe of probes.values()) probe.abort();
      probes.clear();
    };
  }, [refreshAll, refreshOne]);

  const grok: Service = grokConfigured === null
    ? { name: "Grok (xAI)", state: "Status unavailable", detail: "xAI/Grok key status is unverified. This is a separate credential from OpenRouter." }
    : grokConfigured
    ? { name: "Grok (xAI)", state: "Key present", detail: "This status refers only to the xAI/Grok server key. OpenRouter has its own separate provider row and credentials." }
    : { name: "Grok (xAI)", state: "Not configured", detail: "No xAI/Grok server key is visible to this page. OpenRouter credentials are separate." };

  const services = SERVICES.map((service) => {
    if (service.name === "Voice" && grokConfigured) {
      return { name: "Voice", state: "Key present", detail: "Speak uses the Grok model key when no separate speech key is set. A session starts only when you press Speak." };
    }
    if (service.name === "MCP" && mcp) {
      return { name: "MCP", state: mcp.state, detail: mcp.detail };
    }
    const meta = OAUTH_BOARD[service.name];
    if (!meta) return service;
    const legacy = null;
    const board = boardForOauth(service.name, oauthByName[service.name], legacy);
    return { name: service.name, state: board.state, detail: board.detail };
  });

  function runOauthAction(params: ReturnType<typeof snapshotOauthBoardActionParams>, returnTo?: string) {
    if (params.action === "connect" && temporaryDraft) {
      setNote({ name: params.name, text: "Finish your temporary draft before connecting an account. The provider sign-in reloads this tab." });
      return;
    }
    if (!mounted.current || activeAction.current) return;
    const originalBearer = getBearerToken();
    const run = () => {
      if (!mounted.current || activeAction.current || getBearerToken() !== originalBearer) return;
      const controller = new AbortController();
      activeAction.current = controller;
      setNote(null);
      setBusy(params.name);
      setOauthActionState({ status: "running", action: params.action, name: params.name });
      void runOauthBoardAction(params, (url, init) => {
        const headers = new Headers(init.headers);
        if (originalBearer) headers.set("authorization", `Bearer ${originalBearer}`);
        return fetch(url, { ...init, headers, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
      }).then((result) => {
        if (!mounted.current || activeAction.current !== controller || controller.signal.aborted) return;
        activeAction.current = null;
        if (getBearerToken() !== originalBearer) {
          setBusy(null);
          setOauthActionState({ status: "idle" });
          refreshAll();
          return;
        }
        if (result.ok) {
          setOauthActionState({ status: "ok", note: result.note, name: result.name, redirectUrl: result.redirectUrl });
          if (params.action === "connect" && result.redirectUrl) {
            try { rememberOAuthReturn(window.sessionStorage, params.path, result.redirectUrl, returnTo || oauthReturnTo || window.location.pathname + window.location.search); } catch { /* The provider callback can still return home. */ }
            window.location.assign(result.redirectUrl);
            return;
          }
          if (params.action === "disconnect") {
            if (result.oauth) {
              setOauthByName((prev) => ({ ...prev, [params.name]: result.oauth! }));
            }
            setNote({ name: params.name, text: result.note });
            if (params.name === "Notion") onDisconnect?.();
            refreshOne(params.name);
          }
          setBusy(null);
          return;
        }
        setOauthActionState({
          status: "error",
          kind: result.kind,
          message: result.message,
          params: result.params,
        });
        setNote(null);
        setBusy(null);
        const retry = onceRetry(() => run());
        if (retry) onFailure?.(result.message, retry);
        // Keep Setup notice for connect failures (legacy surface) without replacing the red banner.
        if (params.action === "connect") onSetup(result.message);
      });
    };
    run();
  }

  function verifyMcpStorage() {
    setMcpStorage({ state: "checking", detail: "Checking the authenticated MCP database and migrations…" });
    void checkMcpStorage({ bearerToken: getBearerToken() }).then((result) => {
      setMcpStorage({ state: result.state, detail: result.detail });
    });
  }

  function connectOauth(name: string, returnTo?: string) {
    const meta = OAUTH_BOARD[name];
    if (!meta) return;
    runOauthAction(snapshotOauthBoardActionParams({ action: "connect", name, path: meta.path }), returnTo);
  }

  function disconnectOauth(name: string, accountId?: string, expectedConnectedAt?: string) {
    const meta = OAUTH_BOARD[name];
    if (!meta) return;
    runOauthAction(snapshotOauthBoardActionParams({
      action: "disconnect", name, path: meta.path,
      expectedConnectedAt: expectedConnectedAt ?? oauthByName[name]?.connectedAt,
      accountId,
    }));
  }

  function focusSavedRow(id: string) {
    const node = document.getElementById(id);
    if (!node) return false;
    const details = node.closest("details");
    if (details) details.open = true;
    node.scrollIntoView({ block: "center" });
    node.focus({ preventScroll: true });
    return true;
  }
  function openSavedRow(id: string) {
    if (focusSavedRow(id)) return;
    // The selected publisher can match a catalogue alias while its saved row is filtered out.
    setCatalogQuery("");
    setShowWaiting(true);
    setPendingReview(id);
  }
  useEffect(() => {
    if (!pendingReview) return;
    focusSavedRow(pendingReview);
    setPendingReview(null);
  }, [pendingReview]);

  function explainOrOpen(name: string, detail: string) {
    onOpenConnect?.(name);
    onSetup(detail);
  }

  return (
    <div className="intelligence-main" data-testid="plugins-pane">
    {(() => {
      const readyState = (state: string) => state === "Connected";
      const rows = services.filter((service) => catalogBand(service.name) !== "Models");
      const unresolved = (state: string) => state === "Checking" || state === "Status unavailable" || state === "Sign in required" || state === "No ready server reported" || state.includes("review access");
      const connected = rows.filter((service) => (readyState(service.state) || oauthByName[service.name]?.state === "connected") && catalogBand(service.name) !== "Models");
      const configured = rows.filter(service => !connected.includes(service) && ["Key present", "API token present", "Saved ready"].includes(service.state));
      const waiting = rows.filter((service) => !connected.includes(service) && !configured.includes(service) && !unresolved(service.state));
      const needsSetupCount = waiting.filter((service) => !["Off", "Setup unavailable"].includes(service.state)).length;
      const needle = catalogQuery.trim().toLowerCase();
      const matchesSearch = (service: Service) => !needle || `${service.name} ${service.detail}`.toLowerCase().includes(needle);
      const { providers: foundProviders, showOpenRouterCard } = modelProviderDirectory(providers, catalogQuery);
      const foundMcp = savedMcp.filter((row) => [row.label, ...row.tools.map((tool) => tool.name)].join(" ").toLowerCase().includes(needle));
      const checking = rows.filter((service) => !connected.includes(service) && unresolved(service.state) && matchesSearch(service));
      const catalog = waiting.filter((service) => !needle || `${service.name} ${service.detail}`.toLowerCase().includes(needle));
      const bands = ["Communication", "Productivity", "Developer", "Models", "Research and media", "Custom MCP", "Other"]
        .map((label) => ({ label, items: catalog.filter((service) => catalogBand(service.name) === label) }))
        .filter((band) => band.items.length > 0);
      return (
        <>
          <div className="plugins-dashboard-layout">
          <div className="plugins-dashboard-main">
          <header className="plugins-discovery-hero">
            <div><p className="plugins-eyebrow">ADRIAN’S MIND OS · CONNECTION CENTER</p><h2>Discover your next integration</h2><p>Search trusted MCP servers, APIs, model providers and productivity tools. Review each connection before granting access.</p></div>
            <div className="plugins-hero-mark" aria-hidden="true"><Plug size={24} className="plugins-hero-mark__icon" /></div>
          </header>
          <div className="plugin-marketplace-toolbar">
            <button type="button" className="plugin-marketplace-browse min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink" aria-expanded={browseOpen} aria-controls="adrian-connector-browse" onClick={() => setBrowseOpen(value => !value)}>{browseOpen ? "Close browse" : "Browse integrations"}</button>
            <label className="plugin-marketplace-search">
              <Search aria-hidden="true" className="plugin-marketplace-search__icon" size={17} />
              <input aria-label="Search plugins" value={catalogQuery} onChange={(event) => { setCatalogQuery(event.target.value); if (event.target.value.trim()) setBrowseOpen(true); }} placeholder="Search apps, plugins, MCP servers, or APIs..." className="plugin-marketplace-search__input min-h-11 min-w-0 w-full rounded-panel border border-line bg-transparent px-3 text-sm" />
            </label>
            <button type="button" className="plugin-marketplace-add min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => onOpenConnect?.("MCP")}>Add custom MCP</button>
          </div>
          <div className="plugin-marketplace-summary" role="group" aria-label="Integration connection summary">
            <span><strong>{connected.length}</strong><small>Connected</small></span>
            <span><strong>{configured.length}</strong><small>Configured · unverified</small></span>
            <span><strong>{savedMcp.length}</strong><small>MCP servers</small></span>
            <span><strong>{providers.length}</strong><small>Model providers</small></span>
            <span><strong>{needsSetupCount}</strong><small>{needsSetupCount === 1 ? "Needs setup" : "Need setup"}</small></span>
          </div>
          {note && temporaryDraft && <p role="status" className="text-sm text-muted">{note.text}</p>}
          <section className="intelligence-group" aria-label="Connected" data-testid="connected-services">
            <h3>Saved connections</h3>
            <p className="mb-2 text-sm text-muted">{connected.length || savedMcp.length ? "Check each service’s status before using it." : rows.some((r) => unresolved(r.state)) ? "Some connection statuses are pending or unavailable." : "No saved connections yet."}</p>
            <div id="owner-service-board" className="service-board plugin-links plugin-connections-scroll">
              {connected.filter(matchesSearch).map((service) => renderService(service))}
              {foundMcp.map((server) => <article key={server.id} className="plugin-link">
                <div className="plugin-link__main"><ConnectionMark host={server.host} label={server.label} /><div className="min-w-0"><p className="font-semibold break-words">{server.label}</p><span className="plugin-link__state" data-state={/error|failed|unavailable|revoked|expired/i.test(server.state)?"error":"setup"}>{server.state === "connected" ? "Saved ready · reachability unverified" : server.state} · {server.tools.length} saved tool definitions</span></div></div>
                <button className="min-h-11 text-accent" onClick={() => openSavedRow("connection-" + server.id)}>Review tools</button>
              </article>)}
            </div>
          </section>
          <div id="adrian-connector-browse" hidden={!browseOpen && !needle} className="min-w-0">{(browseOpen || needle) && <ConnectorDirectory query={catalogQuery} choose={onChooseRemote} openProvider={(name) => onOpenConnect?.(name)} oauthAction={(name) => {
            const status = oauthByName[name];
            const action = catalogueOauthAction(status);
            if (action === "check") return <button type="button" className="min-h-11 text-accent" disabled={refreshing === name} onClick={() => refreshOne(name)}>Check status</button>;
            if (action === "review") return <button type="button" className="min-h-11 text-accent" onClick={() => openSavedRow(`connection-${OAUTH_BOARD[name].connector}`)}>Review connection</button>;
            if (action === "unavailable") return <span className="text-xs text-muted">{status?.detail || "Setup unavailable"}</span>;
            return <button type="button" className="min-h-11 font-semibold text-accent" disabled={busy !== null} onClick={() => connectOauth(name)}>{action === "reconnect" ? "Reconnect" : "Connect"}</button>;
          }} />}</div>
          {configured.length > 0 && <section className="intelligence-group" aria-label="Configured but not verified"><h3>Configured · awaiting verification</h3><p className="text-sm text-muted">Configuration is saved. This is not proof of a successful live connection.</p><div className="service-board plugin-links">{configured.filter(matchesSearch).map(renderService)}</div></section>}
          {owner && owner !== "dev-user" && <section className="intelligence-group" aria-label="Hyperbrowser cloud browser" data-testid="hyperbrowser-cloud-browser">
            <h3>Hyperbrowser cloud browser</h3>
            <p className="mb-3 text-sm text-muted">Connect your Hyperbrowser API key to use hosted browser sessions without running a browser worker or VPS. Account authorization and live session health are shown separately.</p>
            <CloudBrowserSettings owner={owner} halted={halted} />
          </section>}
          <section className="intelligence-group" aria-label="Model providers">
            <h3>Model providers</h3>
            <div className="service-board plugin-links plugin-models-scroll">
            {matchesSearch(grok) && <p className="text-sm">{grok.name} · {grok.state}</p>}
            {foundProviders.map((provider) => <article key={provider.id} className="plugin-link plugin-provider-row" data-testid="saved-model-provider">
              <div className="plugin-link__main"><ConnectionMark host={provider.host} label={provider.label} /><div className="min-w-0"><p className="font-semibold break-words">{provider.label}</p><p className="text-sm text-muted [overflow-wrap:anywhere]">{provider.hasKey ? "Key saved" : "Key missing"} · {provider.defaultModel || "No model selected"} · {provider.status}</p></div></div>
              <button className="min-h-11 text-accent" onClick={() => openSavedRow("provider-" + provider.id)}>Manage provider</button>
            </article>)}
            {showOpenRouterCard && <article className="plugin-link plugin-provider-row plugin-provider-row--featured" data-testid="openrouter-provider-choice">
              <div className="plugin-link__main"><ConnectionMark host="openrouter.ai" label="OpenRouter" /><div className="min-w-0"><p className="font-semibold">OpenRouter</p><p className="text-sm text-muted">Connect your account to choose from its model catalog, including free models where currently available. No API key is stored yet, and no model is selected for you.</p><span className="plugin-link__state" data-state="setup">Available to connect · inference not verified</span></div></div>
              <button className="min-h-11 font-semibold text-accent" onClick={() => { openSavedRow("owner-api-connect"); window.dispatchEvent(new CustomEvent("adrian-open-connect", { detail: { name: "OpenRouter" } })); }}>Connect OpenRouter</button>
            </article>}
            </div>
            <button className="min-h-11 text-accent" onClick={() => openSavedRow("owner-api-connect")}>Add model provider</button>
          </section>
          {checking.length > 0 && <section className="intelligence-group" aria-label="Connection status"><h3>Connection checks and recovery</h3><div className="service-board plugin-links">{checking.map(renderService)}</div></section>}
          <section className="intelligence-group" aria-label="Build links" data-testid="kimi-connection">
            <h3>Build links</h3>
            <KimiDeviceConnect />
          </section>
          <section className="intelligence-group" aria-label="Not connected">
            <h3>Not connected</h3>
            {connected.length > 0 && !needle && <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" aria-expanded={showWaiting} onClick={() => setShowWaiting((open) => !open)}>
              {showWaiting ? "Hide services that are not connected" : `Show ${waiting.length} services that are not connected`}
            </button>}
            {showWaiting || needle || connected.length === 0 ? (
              <div className="mt-3 space-y-3">

                {bands.length === 0 && !connected.some(matchesSearch) && !checking.length && !foundProviders.length && !foundMcp.length && !matchesSearch(grok) ? <p className="text-sm text-muted">No saved or built-in service matches that search.</p> : bands.map((band) => (
                  <details key={band.label} className="rounded-panel border border-line p-3" open={needle.length > 0}>
                    <summary className="cursor-pointer text-sm font-semibold">{band.label}</summary>
                    <div className="service-board plugin-links mt-3">{band.items.map((service) => renderService(service))}</div>
                  </details>
                ))}
              </div>
            ) : null}
          </section>
          </div>
          <aside className="plugins-dashboard-rail" aria-label="Integration overview">
            <section className="plugins-rail-card" aria-label="Your connections">
              <div className="plugins-rail-heading"><div><h3>Your connections</h3><p>Verified connection snapshot</p></div><span className="plugins-live-dot" aria-hidden="true" /></div>
              <div className="plugins-connection-grid">{connected.length ? connected.slice(0,8).map(service => <div className="plugins-connection-item" key={service.name}><ServiceMark name={service.name}/><span>{service.name}</span><i aria-hidden="true"/></div>) : <p className="col-span-4 text-center text-xs text-muted">No verified connections yet. Configure a service and run its connection check.</p>}</div>
              <p className="plugins-rail-footnote">{connected.length} verified · {configured.length} configured, unverified · {waiting.length} awaiting setup</p>
              <button type="button" className="plugins-rail-link" onClick={() => setShowWaiting(true)}>Manage connection status <span aria-hidden="true">→</span></button>
            </section>
            <section className="plugins-rail-card" aria-label="Quick actions">
              <div className="plugins-rail-heading"><div><h3>Quick actions</h3><p>Configure your workspace</p></div><span aria-hidden="true">⚡</span></div>
              <button type="button" className="plugins-quick-action" onClick={() => onOpenConnect?.("MCP")}><span className="plugins-quick-icon" aria-hidden="true"><Terminal size={16} /></span><span><strong>Add custom MCP</strong><small>Connect a supported MCP server</small></span><b aria-hidden="true">›</b></button>
              <button type="button" className="plugins-quick-action" onClick={() => openSavedRow("owner-api-connect")}><span className="plugins-quick-icon" aria-hidden="true"><KeyRound size={16} /></span><span><strong>Add API key</strong><small>Connect a model provider</small></span><b aria-hidden="true">›</b></button>
              <button type="button" className="plugins-quick-action" onClick={() => { setBrowseOpen(true); document.getElementById("adrian-connector-browse")?.scrollIntoView({behavior:"smooth",block:"start"}); }}><span className="plugins-quick-icon" aria-hidden="true"><Compass size={16} /></span><span><strong>Browse integrations</strong><small>Explore supported tools</small></span><b aria-hidden="true">›</b></button>
            </section>
            <section className="plugins-rail-card" aria-label="Integration status">
              <div className="plugins-rail-heading"><div><h3>Integration status</h3><p>Based on current connection checks</p></div><span className="plugins-status-pulse" aria-hidden="true"/></div>
              <div className="plugins-status-total"><strong>{connected.length}</strong><span>of {rows.length} services connected</span></div>
              <div className="plugins-status-track"><span style={{width:`${rows.length?Math.min(100,connected.length/rows.length*100):0}%`}}/></div>
              <div className="plugins-status-metrics"><span><strong>{savedMcp.length}</strong><small>MCP servers</small></span><span><strong>{providers.length}</strong><small>Model providers</small></span><span><strong>{needsSetupCount}</strong><small>{needsSetupCount === 1 ? "Needs setup" : "Need setup"}</small></span></div>
            </section>
          </aside>
          </div>
        </>
      );
    })()}
    </div>
  );

  function catalogBand(name: string) {
    if (name === "Gmail" || name === "Slack") return "Communication";
    if (name === "Notion" || name === "Google Drive" || name === "Google Docs" || name === "Google Calendar") return "Productivity";
    if (name === "GitHub" || name === "Vercel" || name === "Local computer") return "Developer";
    if (name === "Grok" || name === "OpenAI" || name === "Claude" || name === "Gemini" || name === "OpenRouter" || name === "Nemotron" || name === "Local model") return "Models";
    if (name === "YouTube" || name === "Web search" || name === "Image and video") return "Research and media";
    if (name === "MCP") return "Custom MCP";
    return "Other";
  }

  function renderService(service: Service) {
        const meta = OAUTH_BOARD[service.name];
        const oauth = meta ? oauthByName[service.name] : undefined;
        const unavailable = Boolean(oauth && isStatusUnavailable(oauth));
        const needsSignIn = Boolean(oauth && /sign in required/i.test(oauth.detail));
        const slackOff = service.name === "Slack";
        const oauthConnected = Boolean(meta && oauth?.state === "connected");
        const showOauthConnect = Boolean(meta && oauth?.state === "not_connected" && !unavailable);
        const showNotConfigured = Boolean(meta && oauth?.state === "not_configured");
        const isBusy = busy !== null;
        const stateLabel = slackOff ? "Off" : needsSignIn ? "Sign in required" : service.state;
        const stateTone = slackOff ? "off" : needsSignIn ? "attention" : unavailable || /unavailable|error|expired|revoked/i.test(service.state) ? "error" : oauthConnected || ["Connected", "Key present", "API token present"].includes(service.state) ? "connected" : "setup";
        return (
          <article ref={focusConnection} tabIndex={-1} id={meta ? `connection-${meta.connector}` : undefined} key={service.name} className="plugin-link">
            <div className="plugin-link__main">
              <ServiceMark name={service.name} />
              <div>
                <p className="font-semibold">{service.name}</p>
                <p className="text-sm text-muted">{slackOff ? "Slack stays off. No Slack login is started." : needsSignIn ? "Sign in before this app can check this connection." : service.detail}</p>
              </div>
            </div>
            <span className="plugin-link__state" data-state={stateTone}>{stateLabel}</span>
            <div className="plugin-link__action">
            {service.name === "Google Docs" ? <span className="text-xs text-muted">Setup unavailable</span> : slackOff ? null : needsSignIn ? (
              <button type="button" className="min-h-11 rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink" onClick={() => window.location.assign("/login")}>
                Sign in
              </button>
            ) : unavailable && oauth ? (
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center justify-center rounded-panel border border-danger/40 px-3 text-sm text-danger"
                  data-testid="connector-status-retry"
                  disabled={refreshing === service.name}
                  onClick={() => refreshOne(service.name)}
                >
                  Retry
                </button>
            ) : meta && oauthConnected ? (
              <>
              {(oauth?.authorization === "expired" || oauth?.recovery?.status === "reconnect_required") && <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" disabled={isBusy} onClick={() => void connectOauth(service.name)}>Reconnect</button>}
              {service.name !== "Gmail" && <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" disabled={isBusy} onClick={() => void disconnectOauth(service.name)}>
                Disconnect
              </button>}
              {service.name === "Gmail" && <button type="button" className="min-h-11 rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink" disabled={isBusy} onClick={() => void connectOauth("Gmail")}>
                Connect another account
              </button>}
              </>
            ) : meta && showOauthConnect ? (
              <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" disabled={isBusy} onClick={() => void connectOauth(service.name)}>
                Connect
              </button>
            ) : meta && showNotConfigured ? (
              <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => explainOrOpen(service.name, service.detail)}>
                Setup
              </button>

            ) : (
              <button type="button" className="min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => explainOrOpen(service.name, service.detail)}>
                {service.name === "Grok" && grokConfigured ? "How it works" : "Setup"}
              </button>
            )}
            </div>
            {service.name === "Gmail" && oauth?.accounts?.length ? (
              <div className="plugin-link__extra mt-2 grid min-w-0 gap-2" data-testid="gmail-connected-accounts">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong>{oauth.accounts.length} Google account{oauth.accounts.length === 1 ? "" : "s"} connected</strong>
                  <span className="text-xs text-muted">Each account keeps its own authorization.</span>
                </div>
                {oauth.accounts.map((account) => (
                  <article key={account.accountId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-line p-3" data-testid="gmail-account-row">
                    <div className="min-w-0">
                      <p className="break-all font-semibold">{account.accountLabel || "Google account"}</p>
                      <p className="text-xs text-muted">{account.authorization === "expired" ? "Authorization expired · reconnect this account" : "Authorization saved"} · connected {new Date(account.connectedAt).toLocaleDateString()}</p>
                      {account.recovery && <p className="mt-1 break-words text-xs text-muted">{account.recovery.detail}</p>}
                      <details className="mt-1 text-xs text-muted">
                        <summary className="min-h-9 cursor-pointer py-2">Account permissions</summary>
                        {account.scopes?.length ? <ul className="space-y-1">{account.scopes.map(scope => <li key={scope} className="break-all">{scope}</li>)}</ul> : <p>Provider did not return a scope list. Access is checked again for each operation.</p>}
                        {account.expiresAt && <p className="mt-1">Token expiry: {new Date(account.expiresAt).toLocaleString()}</p>}
                      </details>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      {(account.authorization === "expired" || account.recovery?.status === "reconnect_required") && <button type="button" className="min-h-10 rounded-panel border border-line px-3 text-xs" disabled={isBusy} onClick={() => void connectOauth("Gmail")}>Reconnect account</button>}
                      <button type="button" className="min-h-10 rounded-panel border border-line px-3 text-xs" disabled={isBusy} onClick={() => disconnectOauth("Gmail", account.accountId, account.connectedAt)}>Disconnect this account</button>
                    </div>
                  </article>
                ))}
              </div>
            ) : null}
            {oauthConnected && oauth && !slackOff && <details className="plugin-link__extra text-xs text-muted">
              <summary className="min-h-8 cursor-pointer py-2">Authorization details</summary>
              <p>{oauth.scopeEvidence === "provider" ? "Permissions reported by the provider" : oauth.scopeEvidence === "requested" ? "Permissions requested during connection; the provider did not report the granted list" : "Recorded permissions; grant evidence was not recorded for this older connection"}. Each action still checks resource access and owner approval.</p>
              {oauth.scopes?.length ? <ul className="mt-2 space-y-1">{oauth.scopes.map((scope) => <li key={scope} className="break-all">{scope}</li>)}</ul> : <p className="mt-2">No permission list was supplied. Saved authorization does not prove read or write access.</p>}
              {oauth.workspaceId && <p className="mt-2 break-all">Workspace: {oauth.workspaceName || oauth.workspaceId}</p>}
              {oauth.expiresAt && <p className="mt-2">Access token expiry: {new Date(oauth.expiresAt).toLocaleString()}</p>}
            </details>}
            {service.name === "Notion" && oauth && (oauthConnected || showOauthConnect) &&
              <NotionWorkspaces key={oauth.connectedAt || oauth.state} onAdd={() => connectOauth("Notion")} onRepair={(returnTo) => connectOauth("Notion", returnTo)} onSelect={() => refreshOne("Notion")} />}
            {service.name === "MCP" ? (
              <div className="plugin-link__extra">
                <button
                  type="button"
                  className="min-h-11 rounded-panel border border-line px-3 text-left text-sm disabled:opacity-50"
                  data-testid="mcp-storage-check"
                  disabled={mcpStorage?.state === "checking"}
                  onClick={verifyMcpStorage}
                >
                  Check MCP storage
                </button>
                {mcpStorage ? (
                  <p className="break-words text-xs text-muted" role="status" data-testid="mcp-storage-check-result">
                    {mcpStorage.detail}
                  </p>
                ) : (
                  <p className="break-words text-xs text-muted">This checks your database and migrations, not external MCP tool execution.</p>
                )}
              </div>
            ) : null}
            {oauthActionState.status === "error" && oauthActionState.params.name === service.name ? (
              <OauthBoardActionStatusRows
                state={oauthActionState}
                onRetry={
                  onceRetry(() =>
                    runOauthAction(snapshotOauthBoardActionParams(oauthActionState.params)),
                  ) ?? (() => undefined)
                }
              />
            ) : note && note.name === service.name ? (
              <p className="mt-2 text-xs text-muted">{note.text}</p>
            ) : null}
          </article>
        );
  }
}
