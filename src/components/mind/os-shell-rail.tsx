import { Link } from "@tanstack/react-router";
import { Cpu, Keyboard, LayoutDashboard, MessageSquare, Palette, Search, Users, X, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { applyOsTheme, openOsCommandPalette, OS_THEME_EVENT, OS_THEME_KEY, readOsTheme, type OsThemeMode } from "./os-shell-events";
import "./os-shell-rail.css";

const THEME_ORDER: OsThemeMode[] = ["obsidian", "graphite", "daylight"];
const THEME_LABELS: Record<OsThemeMode, string> = {
  obsidian: "Obsidian Deep",
  graphite: "Graphite Studio",
  daylight: "Titanium Daylight",
};

const SHORTCUT_GROUPS: Array<{ title: string; rows: Array<{ keys: string; desc: string }> }> = [
  {
    title: "Global OS Navigation",
    rows: [
      { keys: "⌘K / Ctrl+K", desc: "Open Omnibar command palette" },
      { keys: "G C", desc: "Command Chat (/)" },
      { keys: "G N", desc: "Command Nexus (/dashboard)" },
      { keys: "G F", desc: "Frontier Observatory (/frontier)" },
      { keys: "G M", desc: "Memory Manager (/memory)" },
      { keys: "G R", desc: "Research Desk (/research)" },
      { keys: "G P", desc: "Personas & Explore (/personas → /explore)" },
      { keys: "G E", desc: "Explore Personas (/explore)" },
      { keys: "?", desc: "Toggle this keyboard shortcuts sheet" },
    ],
  },
  {
    title: "Surface & Lab Controls",
    rows: [
      { keys: "/", desc: "Focus search on Research, Memory & Explore" },
      { keys: "← → Home End", desc: "Switch Frontier tabs or scrub Nexus replay" },
      { keys: "Space", desc: "Play/pause Nexus timeline scrubber" },
      { keys: "Esc", desc: "Close open drawer/dialog or clear search" },
    ],
  },
];

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export type OsRouteKey = "chat" | "dashboard" | "frontier" | "memory" | "research" | "personas" | "explore";

const ITEMS: Array<{
  key: OsRouteKey;
  to: "/" | "/dashboard" | "/frontier" | "/memory" | "/research" | "/personas";
  label: string;
  shortcut: string;
  Icon: typeof LayoutDashboard;
}> = [
  { key: "chat", to: "/", label: "Command", shortcut: "G C", Icon: MessageSquare },
  { key: "dashboard", to: "/dashboard", label: "Nexus", shortcut: "G N", Icon: LayoutDashboard },
  { key: "frontier", to: "/frontier", label: "Frontier", shortcut: "G F", Icon: Zap },
  { key: "memory", to: "/memory", label: "Memory", shortcut: "G M", Icon: Cpu },
  { key: "research", to: "/research", label: "Research", shortcut: "G R", Icon: Search },
  { key: "personas", to: "/personas", label: "Personas", shortcut: "G P", Icon: Users },
];

function formatUtcClock(date: Date = new Date()): string {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }) + " UTC";
}

export function OsShellRail({ active }: { active: OsRouteKey }) {
  const [clock, setClock] = useState("");
  const [theme, setTheme] = useState<OsThemeMode>("obsidian");
  const [showShortcuts, setShowShortcuts] = useState(false);
  const closeShortcutsRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!showShortcuts) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeShortcutsRef.current?.focus();
    return () => {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) prev.focus();
    };
  }, [showShortcuts]);

  useEffect(() => {
    const saved = readOsTheme();
    setTheme(saved);
    applyOsTheme(saved);
    const onTheme = (e: Event) => {
      const next = (e as CustomEvent<{ theme?: OsThemeMode }>).detail?.theme;
      if (next === "obsidian" || next === "graphite" || next === "daylight") setTheme(next);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === OS_THEME_KEY) setTheme(readOsTheme());
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowShortcuts(false);
        return;
      }
      if (e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey && !isTypingTarget(e.target)) {
        e.preventDefault();
        setShowShortcuts((prev) => !prev);
      }
    };
    const format = () => setClock(formatUtcClock());
    format();
    const id = window.setInterval(format, 30_000);
    window.addEventListener(OS_THEME_EVENT, onTheme);
    window.addEventListener("storage", onStorage);
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearInterval(id);
      window.removeEventListener(OS_THEME_EVENT, onTheme);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const cycleTheme = () => {
    const next = THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length];
    setTheme(next);
    applyOsTheme(next);
  };

  return (
    <>
      <nav className="os-shell-rail" aria-label="Adrian's Mind OS navigation" data-testid="os-shell-rail">
        <div className="os-shell-brand">
          <img
            src="/assets/adrian-sparkle.webp"
            alt=""
            width={20}
            height={20}
            loading="eager"
            decoding="sync"
            className="os-shell-sparkle"
            onError={(event) => {
              event.currentTarget.style.display = "none";
            }}
          />
          <span className="os-shell-name">Adrian</span>
          <span className="os-shell-ver">OS</span>
        </div>
        <div className="os-shell-links" role="list">
          {ITEMS.map(({ key, to, label, shortcut, Icon }) => {
            const isCurrent = key === active || (active === "explore" && key === "personas");
            return (
              <Link
                key={key}
                to={to}
                role="listitem"
                aria-current={isCurrent ? "page" : undefined}
                title={`${label} (${shortcut})`}
                className="os-shell-link"
                data-active={isCurrent ? "true" : "false"}
                data-testid={`os-rail-${key}`}
              >
                <Icon size={13} strokeWidth={2} aria-hidden="true" />
                <span>{label}</span>
              </Link>
            );
          })}
        </div>
        <div className="os-shell-meta">
          <button
            type="button"
            className="os-shell-cmdk"
            onClick={cycleTheme}
            title={`Theme: ${THEME_LABELS[theme]} (click to cycle)`}
            aria-label={`Switch theme, current ${THEME_LABELS[theme]}`}
            data-testid="os-rail-theme"
          >
            <Palette size={11} aria-hidden="true" />
            <span className="os-shell-theme-label">{theme}</span>
          </button>
          <button
            type="button"
            className="os-shell-cmdk"
            onClick={() => setShowShortcuts(true)}
            title="Keyboard shortcuts (?)"
            aria-label="Open keyboard shortcuts (?)"
            data-testid="os-rail-shortcuts"
          >
            <Keyboard size={11} aria-hidden="true" />
            <kbd>?</kbd>
          </button>
          <button
            type="button"
            className="os-shell-cmdk"
            onClick={openOsCommandPalette}
            aria-label="Jump ⌘K — open command palette"
            data-testid="os-rail-cmdk"
          >
            <Search size={11} aria-hidden="true" />
            <span>Jump</span>
            <kbd>{typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl+K"}</kbd>
          </button>
          {clock && <span className="os-shell-clock">{clock}</span>}
        </div>
      </nav>

      {showShortcuts && (
        <div
          className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowShortcuts(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Keyboard shortcuts"
            data-testid="os-shortcuts-modal"
            className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-white/15 bg-slate-950/95 p-5 text-xs text-slate-100 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
              <h2 className="text-sm font-semibold tracking-tight">Adrian&apos;s Mind OS · Keyboard Shortcuts</h2>
              <button
                ref={closeShortcutsRef}
                type="button"
                onClick={() => setShowShortcuts(false)}
                aria-label="Close keyboard shortcuts"
                className="inline-flex size-11 items-center justify-center rounded-lg border border-white/15 text-slate-300 hover:bg-white/10"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
            <div className="mt-4 space-y-4">
              {SHORTCUT_GROUPS.map((group) => (
                <div key={group.title}>
                  <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-sky-300">{group.title}</p>
                  <ul className="space-y-1.5">
                    {group.rows.map((row) => (
                      <li key={row.keys} className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5">
                        <span className="text-slate-300">{row.desc}</span>
                        <kbd className="shrink-0 rounded border border-white/20 bg-white/10 px-2 py-0.5 font-mono text-[10px] text-slate-100">{row.keys}</kbd>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
