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
import { NEXUS_JUMP_EVENT, OPEN_COMMAND_PALETTE_EVENT } from "./os-shell-events";
import "./os-command-palette.css";

type PaletteItem = {
  id: string;
  group: "Navigate" | "Command Nexus Worlds" | "System Controls";
  label: string;
  subtitle: string;
  keywords: string;
  shortcut?: string;
  Icon: LucideIcon;
  run: () => void;
};

export function OsCommandPalette() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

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

  const items = useMemo<PaletteItem[]>(
    () => [
      { id: "nav-chat", group: "Navigate", label: "Command Chat", subtitle: "Primary dual-mode EVE workbench", keywords: "home chat command eve", shortcut: "G C", Icon: MessageSquare, run: () => void navigate({ to: "/" }) },
      { id: "nav-dash", group: "Navigate", label: "Command Nexus", subtitle: "3D spatial topology, analytics & telemetry", keywords: "dashboard nexus 3d topology", shortcut: "G N", Icon: LayoutDashboard, run: () => void navigate({ to: "/dashboard" }) },
      { id: "nav-frontier", group: "Navigate", label: "Frontier Observatory", subtitle: "8-tab intelligence lab & Scientific Spine", keywords: "frontier lab scientific spine ltl3 conformal dca", shortcut: "G F", Icon: Zap, run: () => void navigate({ to: "/frontier" }) },
      { id: "nav-memory", group: "Navigate", label: "Memory Manager", subtitle: "Curated durable notes & policies", keywords: "memory notes knowledge", shortcut: "G M", Icon: Cpu, run: () => void navigate({ to: "/memory" }) },
      { id: "nav-research", group: "Navigate", label: "Research Hub", subtitle: "Free-first social research references", keywords: "research tools mcp", Icon: Search, run: () => void navigate({ to: "/research" }) },
      { id: "nav-explore", group: "Navigate", label: "Explore Personas", subtitle: "Browse & customize local persona templates", keywords: "explore personas templates", Icon: Users, run: () => void navigate({ to: "/explore" }) },
      { id: "nav-gpt", group: "Navigate", label: "GPT Wrapper", subtitle: "Embedded workspace backup surface", keywords: "gpt wrapper", Icon: Compass, run: () => void navigate({ to: "/gpt-wrapper", search: { workspace: undefined } }) },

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

      {
        id: "sys-contrast",
        group: "System Controls",
        label: "Toggle High-Contrast HUD",
        subtitle: "Switch between obsidian glass & crisp daylight contrast",
        keywords: "contrast theme high daylight accessibility",
        Icon: Contrast,
        run: () => {
          const root = document.documentElement;
          root.dataset.adrianContrast = root.dataset.adrianContrast === "high" ? "normal" : "high";
        },
      },
      {
        id: "sys-motion",
        group: "System Controls",
        label: "Toggle Reduced Motion",
        subtitle: "Pause decorative orbits, pulses & smooth transitions",
        keywords: "motion reduce calm accessibility",
        Icon: Sparkles,
        run: () => {
          const root = document.documentElement;
          root.dataset.adrianMotion = root.dataset.adrianMotion === "reduce" ? "auto" : "reduce";
        },
      },
    ],
    [navigate, jumpToWorld],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.keywords.includes(q) ||
        item.group.toLowerCase().includes(q),
    );
  }, [items, query]);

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
      if (!open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        setSelected((idx) => (filtered.length ? (idx + 1) % filtered.length : 0));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setSelected((idx) => (filtered.length ? (idx - 1 + filtered.length) % filtered.length : 0));
      } else if (event.key === "Enter" && filtered[selected]) {
        event.preventDefault();
        const item = filtered[selected];
        setOpen(false);
        setQuery("");
        item.run();
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpen);
    };
  }, [open, filtered, selected]);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  if (!open) return null;

  const groups: PaletteItem["group"][] = ["Navigate", "Command Nexus Worlds", "System Controls"];

  return (
    <div
      className="os-cmd-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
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
            placeholder="Jump to a route, Nexus world, or system control…"
            aria-label="Search commands"
            maxLength={100}
          />
          <kbd>ESC</kbd>
        </div>
        <div className="os-cmd-list" role="listbox" aria-label="Matching commands">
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
                        type="button"
                        role="option"
                        aria-selected={active}
                        className="os-cmd-item"
                        data-active={active ? "true" : "false"}
                        onMouseEnter={() => setSelected(globalIdx)}
                        onClick={() => {
                          setOpen(false);
                          setQuery("");
                          item.run();
                        }}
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
