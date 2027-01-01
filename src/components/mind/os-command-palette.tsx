import { useNavigate } from "@tanstack/react-router";
import {
  Activity,
  Bot,
  BrainCircuit,
  CalendarClock,
  ChartNoAxesCombined,
  Code2,
  Compass,
  Contrast,
  Cpu,
  Database,
  FolderOpen,
  Globe,
  Layers3,
  LayoutDashboard,
  Link2,
  MessageSquare,
  Mic,
  Search,
  Server,
  ShieldAlert,
  Sparkles,
  Users,
  Wallet,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyOsContrast,
  applyOsMotion,
  applyOsTheme,
  FRONTIER_TAB_EVENT,
  hydrateOsAccessibility,
  NEXUS_JUMP_EVENT,
  NEXUS_VIEW_EVENT,
  OPEN_COMMAND_PALETTE_EVENT,
  type NexusViewAction,
  type OsThemeMode,
} from "./os-shell-events";
import "./os-command-palette.css";

const RESEARCH_LABELS: Record<string, string> = {
  site: "Adrian Research Hosted Workbench",
  repo: "emzylavish-art/adrian-research",
  pr4: "Research PR #4 Reference",
  "mcp-port": "Local MCP Port Isolation Rule (8766)",
};

const CHORD_ROUTES: Record<string, "/" | "/dashboard" | "/frontier" | "/memory" | "/research" | "/personas" | "/explore"> = {
  c: "/",
  n: "/dashboard",
  f: "/frontier",
  m: "/memory",
  r: "/research",
  p: "/personas",
  e: "/explore",
};

function scorePaletteMatch(query: string, label: string, subtitle: string, keywords: string, group: string): number {
  const haystack = `${label} ${subtitle} ${keywords} ${group}`.toLowerCase();
  const l = label.toLowerCase();
  if (l === query) return 1000;
  if (l.startsWith(query)) return 750;
  if (l.includes(query)) return 550;
  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((t) => haystack.includes(t))) {
    return 400 + tokens.reduce((sum, t) => sum + (l.includes(t) ? 20 : 5), 0);
  }
  if (haystack.includes(query)) return 300;
  // Ordered subsequence fallback (e.g. "wfdag" -> "Workflows DAG")
  let qi = 0;
  for (let i = 0; i < l.length && qi < query.length; i += 1) {
    if (l[i] === query[qi]) qi += 1;
  }
  return qi === query.length ? 120 : 0;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

type PaletteItem = {
  id: string;
  group: "Recent" | "Pinned Research" | "Navigate" | "Frontier Lab Tabs" | "Command Nexus Worlds" | "Nexus View" | "Themes & System";
  label: string;
  subtitle: string;
  keywords: string;
  shortcut?: string;
  Icon: LucideIcon;
  run: () => void;
};

const RECENT_KEY = "adrian:palette-recent-ids";

export function OsCommandPalette() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const jumpToWorld = useCallback(
    (worldId: string) => {
      try {
        sessionStorage.setItem("adrian:nexus-jump-world", worldId);
      } catch {
        // storage unavailable
      }
      if (window.location.pathname === "/dashboard") {
        window.dispatchEvent(new CustomEvent(NEXUS_JUMP_EVENT, { detail: { worldId } }));
      } else {
        void navigate({ to: "/dashboard" });
      }
    },
    [navigate],
  );

  const runNexusView = useCallback(
    (action: NexusViewAction) => {
      if (window.location.pathname === "/dashboard") {
        window.dispatchEvent(new CustomEvent(NEXUS_VIEW_EVENT, { detail: { action } }));
        return;
      }
      try {
        sessionStorage.setItem("adrian:nexus-view-queued", action);
      } catch {
        // storage unavailable
      }
      void navigate({ to: "/dashboard" });
    },
    [navigate],
  );

  const jumpToFrontierTab = useCallback(
    (tabId: string) => {
      try {
        sessionStorage.setItem("adrian:frontier-jump-tab", tabId);
      } catch {
        // storage unavailable
      }
      if (window.location.pathname === "/frontier") {
        window.dispatchEvent(new CustomEvent(FRONTIER_TAB_EVENT, { detail: { tab: tabId } }));
      } else {
        void navigate({ to: "/frontier" });
      }
    },
    [navigate],
  );

  const setTheme = useCallback((mode: OsThemeMode) => {
    applyOsTheme(mode);
  }, []);

  const items = useMemo<PaletteItem[]>(
    () => [
      { id: "nav-chat", group: "Navigate", label: "Command Chat", subtitle: "Primary dual-mode EVE workbench", keywords: "home chat command eve", shortcut: "G C", Icon: MessageSquare, run: () => void navigate({ to: "/" }) },
      { id: "nav-new-chat", group: "Navigate", label: "New chat", subtitle: "Start a fresh conversation in Adrian's Mind OS", keywords: "new chat conversation fresh", Icon: MessageSquare, run: () => void navigate({ to: "/", search: { section: "command" } }) },
      { id: "nav-temp-chat", group: "Navigate", label: "Temporary chat", subtitle: "Open an ephemeral chat session", keywords: "temporary chat ephemeral incognito", Icon: Sparkles, run: () => void navigate({ to: "/", search: { section: "command" } }) },
      { id: "nav-social", group: "Navigate", label: "Adrian Social", subtitle: "Community feed and local social bridge", keywords: "adrian social community feed", Icon: Users, run: () => void navigate({ to: "/", search: { section: "social" } }) },
      { id: "nav-dash", group: "Navigate", label: "Command Nexus", subtitle: "3D spatial topology, split deck & telemetry", keywords: "dashboard nexus 3d topology split", shortcut: "G N", Icon: LayoutDashboard, run: () => void navigate({ to: "/dashboard" }) },
      { id: "nav-frontier", group: "Navigate", label: "Frontier Observatory", subtitle: "11-tab intelligence lab & Scientific Spine", keywords: "frontier lab scientific spine ltl3 conformal dca", shortcut: "G F", Icon: Zap, run: () => void navigate({ to: "/frontier" }) },
      { id: "nav-memory", group: "Navigate", label: "Memory Manager", subtitle: "Contradiction resolver & RAW-LOCK durability", keywords: "memory notes knowledge contradiction", shortcut: "G M", Icon: Cpu, run: () => void navigate({ to: "/memory" }) },
      { id: "nav-research", group: "Navigate", label: "Research Desk", subtitle: "Filterable references, reading queue & citations", keywords: "research tools mcp citations", shortcut: "G R", Icon: Search, run: () => void navigate({ to: "/research" }) },
      { id: "nav-personas", group: "Navigate", label: "Personas & Router", subtitle: "Opens Explore directory (local persona templates & filters)", keywords: "personas router initiative profiles", shortcut: "G P", Icon: Users, run: () => void navigate({ to: "/personas" }) },
      { id: "nav-explore", group: "Navigate", label: "Explore Personas", subtitle: "Browse, filter & compare local persona templates", keywords: "explore personas templates compare", shortcut: "G E", Icon: Compass, run: () => void navigate({ to: "/explore" }) },
      { id: "nav-gpt", group: "Navigate", label: "GPT Wrapper", subtitle: "Embedded workspace backup surface", keywords: "gpt wrapper", Icon: Compass, run: () => void navigate({ to: "/gpt-wrapper", search: { workspace: undefined } }) },

      { id: "fr-signals", group: "Frontier Lab Tabs", label: "Signals & Goals", subtitle: "Prioritized opportunities, snooze feedback & 14d velocity", keywords: "signals goals anomalies forecast velocity", Icon: Zap, run: () => jumpToFrontierTab("signals") },
      { id: "fr-graph", group: "Frontier Lab Tabs", label: "Knowledge Graph", subtitle: "Interactive workspace topology & shortest path trace", keywords: "knowledge graph svg nodes edges path", Icon: Layers3, run: () => jumpToFrontierTab("graph") },
      { id: "fr-twin", group: "Frontier Lab Tabs", label: "Digital Twin", subtitle: "Counterfactual risk simulation & schedule interventions", keywords: "digital twin counterfactual simulate risk", Icon: BrainCircuit, run: () => jumpToFrontierTab("twin") },
      { id: "fr-blueprint", group: "Frontier Lab Tabs", label: "Blueprints", subtitle: "Reusable workspace blueprints & decision memory drafts", keywords: "blueprints templates architecture drafts", Icon: FolderOpen, run: () => jumpToFrontierTab("blueprint") },
      { id: "fr-workflows", group: "Frontier Lab Tabs", label: "Workflows DAG Builder", subtitle: "Interactive node graph with live LTL₃ dry-run", keywords: "workflow dag pipeline ltl3", Icon: Layers3, run: () => jumpToFrontierTab("workflows") },
      { id: "fr-council", group: "Frontier Lab Tabs", label: "Decision Council", subtitle: "Multi-axis governance scoring before risky changes", keywords: "decision council governance review approve", Icon: Users, run: () => jumpToFrontierTab("council") },
      { id: "fr-arena", group: "Frontier Lab Tabs", label: "Multi-Model Arena", subtitle: "BH-FDR statistical tie-break & eval scoring", keywords: "arena model compare fdr", Icon: ChartNoAxesCombined, run: () => jumpToFrontierTab("arena") },
      { id: "fr-timeline", group: "Frontier Lab Tabs", label: "Activity Timeline", subtitle: "Filterable causal event stream & issue lens", keywords: "timeline activity causal events history", Icon: Activity, run: () => jumpToFrontierTab("timeline") },
      { id: "fr-lab", group: "Frontier Lab Tabs", label: "Intelligence Lab", subtitle: "Hybrid retrieval, contradictions, evals & golden runs", keywords: "intelligence lab hybrid search evals contradictions", Icon: Cpu, run: () => jumpToFrontierTab("lab") },
      { id: "fr-science", group: "Frontier Lab Tabs", label: "Scientific Spine Benchmarks", subtitle: "LTL₃, Causal Replay, Active Inference, ACI, DCA", keywords: "science spine ltl3 conformal aci dca", Icon: Sparkles, run: () => jumpToFrontierTab("science") },
      { id: "fr-sovereignty", group: "Frontier Lab Tabs", label: "Sovereignty, Daily Brief & Backup", subtitle: "Flow map, Local-Only locks, TTS brief & AES-GCM", keywords: "sovereignty privacy brief backup tts encrypt", Icon: ShieldAlert, run: () => jumpToFrontierTab("sovereignty") },

      { id: "w-agents", group: "Command Nexus Worlds", label: "Agents World", subtitle: "Inspect queued, running & Paperclip agents", keywords: "world agents paperclip runs", Icon: Bot, run: () => jumpToWorld("agents") },
      { id: "w-models", group: "Command Nexus Worlds", label: "Models World", subtitle: "Configured providers & tier routing", keywords: "world models providers llm", Icon: BrainCircuit, run: () => jumpToWorld("models") },
      { id: "w-connections", group: "Command Nexus Worlds", label: "Connections World", subtitle: "MCP servers, OAuth & integrations", keywords: "world connections mcp oauth", Icon: Link2, run: () => jumpToWorld("connections") },
      { id: "w-knowledge", group: "Command Nexus Worlds", label: "Knowledge World", subtitle: "Granted Notion pages & library docs", keywords: "world knowledge notion docs", Icon: FolderOpen, run: () => jumpToWorld("knowledge") },
      { id: "w-memory", group: "Command Nexus Worlds", label: "Memory World", subtitle: "Retained memory nodes & compaction safety", keywords: "world memory mdl", Icon: Database, run: () => jumpToWorld("memory") },
      { id: "w-automations", group: "Command Nexus Worlds", label: "Automations World", subtitle: "Schedules, due occurrences & workers", keywords: "world automations schedule cron", Icon: CalendarClock, run: () => jumpToWorld("automations") },
      { id: "w-build", group: "Command Nexus Worlds", label: "Build World", subtitle: "Hosted Build worker & jobs", keywords: "world build pc worker", Icon: Code2, run: () => jumpToWorld("build") },
      { id: "w-voice", group: "Command Nexus Worlds", label: "Voice World", subtitle: "Speech synthesis, dictation & call status", keywords: "world voice audio call", Icon: Mic, run: () => jumpToWorld("voice") },
      { id: "w-browser", group: "Command Nexus Worlds", label: "Browser World", subtitle: "Managed browser session controls", keywords: "world browser worker", Icon: Globe, run: () => jumpToWorld("browser") },
      { id: "w-intelligence", group: "Command Nexus Worlds", label: "Intelligence World", subtitle: "Research & analytical capabilities", keywords: "world intelligence", Icon: Layers3, run: () => jumpToWorld("intelligence") },
      { id: "w-trading", group: "Command Nexus Worlds", label: "Trading World", subtitle: "Market & execution status records", keywords: "world trading", Icon: ChartNoAxesCombined, run: () => jumpToWorld("trading") },
      { id: "w-finance", group: "Command Nexus Worlds", label: "Usage & Spend World", subtitle: "Policy caps & metered ledger", keywords: "world finance spend budget", Icon: Wallet, run: () => jumpToWorld("finance") },
      { id: "w-infra", group: "Command Nexus Worlds", label: "Infrastructure World", subtitle: "Runtime health, lanes & commits", keywords: "world infrastructure health", Icon: Server, run: () => jumpToWorld("infrastructure") },
      { id: "w-activity", group: "Command Nexus Worlds", label: "Activity World", subtitle: "Recent timestamped evidence stream", keywords: "world activity logs", Icon: Activity, run: () => jumpToWorld("activity") },
      { id: "w-controls", group: "Command Nexus Worlds", label: "Controls & Safety World", subtitle: "Emergency halt & guardrails", keywords: "world controls safety halt", Icon: ShieldAlert, run: () => jumpToWorld("controls") },

      { id: "nx-focus-search", group: "Nexus View", label: "Focus Nexus search", subtitle: "Jump straight into the directory search field", keywords: "nexus search find query directory filter", Icon: Search, run: () => runNexusView("focus-search") },
      { id: "nx-filter-attention", group: "Nexus View", label: "Directory: Attention only", subtitle: "Filter the record directory to items that need review", keywords: "nexus filter attention review problems warn", Icon: ShieldAlert, run: () => runNexusView("filter-attention") },
      { id: "nx-mode-spatial", group: "Nexus View", label: "Nexus mode: Spatial", subtitle: "3D topology map of the loaded worlds", keywords: "nexus mode spatial 3d map topology", Icon: Globe, run: () => runNexusView("mode-spatial") },
      { id: "nx-mode-split", group: "Nexus View", label: "Nexus mode: Split deck", subtitle: "Scene beside the analytics deck", keywords: "nexus mode split deck side analytics", Icon: Layers3, run: () => runNexusView("mode-split") },
      { id: "nx-mode-analytics", group: "Nexus View", label: "Nexus mode: Analytics", subtitle: "Full analytics panel with dimension filters", keywords: "nexus mode analytics charts graphs", Icon: ChartNoAxesCombined, run: () => runNexusView("mode-analytics") },
      { id: "nx-refresh", group: "Nexus View", label: "Refresh Nexus data", subtitle: "Revalidate account, connections and telemetry now", keywords: "nexus refresh reload sync revalidate update", Icon: Activity, run: () => runNexusView("refresh") },
      { id: "nx-safety", group: "Nexus View", label: "Safety controls", subtitle: "Open emergency stop & resume — stop keeps its confirm step", keywords: "nexus safety emergency stop halt destructive confirm", Icon: ShieldAlert, run: () => runNexusView("safety") },
      { id: "nx-panels", group: "Nexus View", label: "Toggle Nexus panels", subtitle: "Show or hide the dashboard side panels", keywords: "nexus panels sidebar toggle hide show", Icon: Layers3, run: () => runNexusView("panels") },

      {
        id: "theme-obsidian",
        group: "Themes & System",
        label: "Theme: Obsidian Deep",
        subtitle: "Rich space-black obsidian glass with cyan/violet accents",
        keywords: "theme obsidian dark default",
        Icon: Sparkles,
        run: () => setTheme("obsidian"),
      },
      {
        id: "theme-graphite",
        group: "Themes & System",
        label: "Theme: Graphite Studio",
        subtitle: "Warm slate zinc workspace (Linear / Cursor inspired)",
        keywords: "theme graphite zinc dark slate",
        Icon: Contrast,
        run: () => setTheme("graphite"),
      },
      {
        id: "theme-daylight",
        group: "Themes & System",
        label: "Theme: Titanium Daylight",
        subtitle: "High-legibility crisp light mode across OS shells",
        keywords: "theme daylight light mode crisp",
        Icon: Contrast,
        run: () => setTheme("daylight"),
      },
      {
        id: "sys-contrast",
        group: "Themes & System",
        label: "Toggle High-Contrast HUD",
        subtitle: "Boost borders & typography legibility (saved locally)",
        keywords: "contrast high accessibility",
        Icon: Contrast,
        run: () => {
          const next = document.documentElement.dataset.adrianContrast === "high" ? "normal" : "high";
          applyOsContrast(next);
        },
      },
      {
        id: "sys-motion",
        group: "Themes & System",
        label: "Toggle Reduced Motion",
        subtitle: "Pause decorative orbits, pulses & smooth transitions (saved locally)",
        keywords: "motion reduce calm accessibility",
        Icon: Sparkles,
        run: () => {
          const next = document.documentElement.dataset.adrianMotion === "reduce" ? "auto" : "reduce";
          applyOsMotion(next);
        },
      },
      {
        id: "sys-copy-url",
        group: "Themes & System",
        label: "Copy Current Page URL",
        subtitle: "Copy active route link (including ?tab= state) to clipboard",
        keywords: "copy url link share clipboard",
        Icon: Link2,
        run: () => {
          try {
            void navigator.clipboard?.writeText(window.location.href);
          } catch {
            // clipboard unavailable
          }
        },
      },
      {
        id: "sys-clear-recent",
        group: "Themes & System",
        label: "Clear Recent Palette History",
        subtitle: "Reset recent ⌘K entries stored in this browser session",
        keywords: "clear reset recent history palette",
        Icon: Activity,
        run: () => {
          try {
            sessionStorage.removeItem(RECENT_KEY);
          } catch {
            // storage unavailable
          }
          setRecentIds([]);
        },
      },
    ],
    [navigate, jumpToWorld, runNexusView, jumpToFrontierTab, setTheme],
  );

  const [recentIds, setRecentIds] = useState<string[]>([]);
  const [pinnedResearchIds, setPinnedResearchIds] = useState<string[]>([]);
  const chordRef = useRef<number>(0);

  useEffect(() => {
    hydrateOsAccessibility();
  }, []);

  useEffect(() => {
    if (!open) return;
    try {
      const raw = sessionStorage.getItem(RECENT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setRecentIds(parsed.filter((v): v is string => typeof v === "string").slice(0, 4));
      }
      const qRaw = localStorage.getItem("adrian:research-reading-queue");
      if (qRaw) {
        const parsed = JSON.parse(qRaw);
        if (Array.isArray(parsed)) setPinnedResearchIds(parsed.filter((v): v is string => typeof v === "string" && v in RESEARCH_LABELS));
      } else {
        setPinnedResearchIds([]);
      }
    } catch {
      // storage unavailable
    }
  }, [open]);

  const recordRun = useCallback((item: PaletteItem) => {
    const rawId = item.id.startsWith("recent:") ? item.id.slice(7) : item.id;
    if (rawId !== "sys-clear-recent") {
      try {
        const next = [rawId, ...recentIds.filter((id) => id !== rawId)].slice(0, 4);
        sessionStorage.setItem(RECENT_KEY, JSON.stringify(next));
        setRecentIds(next);
      } catch {
        // storage unavailable
      }
    }
    setOpen(false);
    setQuery("");
    item.run();
  }, [recentIds]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const pinnedItems: PaletteItem[] = pinnedResearchIds.map((id) => ({
      id: `pin-research:${id}`,
      group: "Pinned Research",
      label: RESEARCH_LABELS[id],
      subtitle: "Saved in your local Research Desk reading queue",
      keywords: `pinned research queue ${RESEARCH_LABELS[id].toLowerCase()}`,
      Icon: Search,
      run: () => void navigate({ to: "/research" }),
    }));
    return [...pinnedItems, ...items];
  }, [items, pinnedResearchIds, navigate]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      const recents = recentIds
        .map((id) => allItems.find((i) => i.id === id))
        .filter((i): i is PaletteItem => Boolean(i))
        .map((i) => ({ ...i, id: `recent:${i.id}`, group: "Recent" as const }));
      return [...recents, ...allItems];
    }
    return allItems
      .map((item) => ({
        item,
        score: scorePaletteMatch(q, item.label, item.subtitle, item.keywords, item.group),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);
  }, [allItems, query, recentIds]);

  useEffect(() => {
    setSelected(0);
  }, [query, open]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((prev) => !prev);
        return;
      }
      if (!open) {
        if (event.metaKey || event.ctrlKey || event.altKey || isEditableTarget(event.target)) return;
        const key = event.key.toLowerCase();
        const now = Date.now();
        if (key === "g") {
          chordRef.current = now;
          return;
        }
        if (chordRef.current && now - chordRef.current <= 1000 && key in CHORD_ROUTES) {
          chordRef.current = 0;
          event.preventDefault();
          void navigate({ to: CHORD_ROUTES[key] });
          return;
        }
        chordRef.current = 0;
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        setSelected((idx) => (filtered.length ? (idx + 1) % filtered.length : 0));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setSelected((idx) => (filtered.length ? (idx - 1 + filtered.length) % filtered.length : 0));
      } else if (event.key === "Home" && filtered.length) {
        event.preventDefault();
        setSelected(0);
      } else if (event.key === "End" && filtered.length) {
        event.preventDefault();
        setSelected(filtered.length - 1);
      } else if (event.key === "Enter" && filtered[selected]) {
        event.preventDefault();
        recordRun(filtered[selected]);
      } else if (event.key === "Tab") {
        const focusable = Array.from(
          dialogRef.current?.querySelectorAll<HTMLElement>("input, button:not([disabled])") ?? [],
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !dialogRef.current?.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current?.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpen);
    };
  }, [open, filtered, selected, recordRun, navigate]);

  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (previousFocusRef.current) {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target.isConnected) target.focus();
    }
  }, [open]);

  if (!open) return null;

  const groups: PaletteItem["group"][] = ["Recent", "Pinned Research", "Navigate", "Frontier Lab Tabs", "Command Nexus Worlds", "Nexus View", "Themes & System"];

  return (
    <div
      className="os-cmd-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        ref={dialogRef}
        className="os-cmd-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Adrian's Mind OS command palette"
        data-testid="os-command-palette"
      >
        <div className="os-cmd-search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to any route, Frontier lab tab, Nexus world or view control…"
            aria-label="Search commands"
            aria-controls="os-cmd-listbox"
            aria-activedescendant={filtered[selected] ? `os-cmd-opt-${selected}` : undefined}
            maxLength={100}
          />
          <kbd>ESC</kbd>
        </div>
        <div id="os-cmd-listbox" className="os-cmd-list" role="listbox" aria-label="Matching commands">
          {filtered.length === 0 ? (
            <p className="os-cmd-empty">No matching OS route, world, or control.</p>
          ) : (
            groups.map((group) => {
              const groupItems = filtered.filter((item) => item.group === group);
              if (!groupItems.length) return null;
              return (
                <div key={group} className="os-cmd-group">
                  <div className="os-cmd-group-label">{group}</div>
                  {groupItems.map((item) => {
                    const globalIdx = filtered.indexOf(item);
                    const active = globalIdx === selected;
                    const Icon = item.Icon;
                    return (
                      <button
                        key={item.id}
                        id={`os-cmd-opt-${globalIdx}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className="os-cmd-item"
                        data-active={active ? "true" : "false"}
                        onMouseEnter={() => setSelected(globalIdx)}
                        onClick={() => recordRun(item)}
                      >
                        <span className="os-cmd-icon">
                          <Icon size={15} aria-hidden="true" />
                        </span>
                        <span className="os-cmd-copy">
                          <strong>{item.label}</strong>
                          <small>{item.subtitle}</small>
                        </span>
                        {item.shortcut && <kbd className="os-cmd-kbd">{item.shortcut}</kbd>}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
        <div className="os-cmd-foot">
          <span>↑↓ Navigate</span>
          <span>↵ Execute</span>
          <span>⌘K Toggle</span>
        </div>
      </div>
    </div>
  );
}
