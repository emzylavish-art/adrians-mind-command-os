import { Link } from "@tanstack/react-router";
import { Compass, Cpu, LayoutDashboard, MessageSquare, Palette, Search, Users, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { applyOsTheme, openOsCommandPalette, OS_THEME_EVENT, OS_THEME_KEY, readOsTheme, type OsThemeMode } from "./os-shell-events";
import "./os-shell-rail.css";

const THEME_ORDER: OsThemeMode[] = ["obsidian", "graphite", "daylight"];
const THEME_LABELS: Record<OsThemeMode, string> = {
  obsidian: "Obsidian Deep",
  graphite: "Graphite Studio",
  daylight: "Titanium Daylight",
};

export type OsRouteKey = "chat" | "dashboard" | "frontier" | "memory" | "research" | "personas" | "explore";

const ITEMS: Array<{
  key: OsRouteKey;
  to: "/" | "/dashboard" | "/frontier" | "/memory" | "/research" | "/personas" | "/explore";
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
  { key: "explore", to: "/explore", label: "Explore", shortcut: "G E", Icon: Compass },
];

function formatUtcClock(date: Date = new Date()): string {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }) + " UTC";
}

export function OsShellRail({ active }: { active: OsRouteKey }) {
  const [clock, setClock] = useState("");
  const [theme, setTheme] = useState<OsThemeMode>("obsidian");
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
    const format = () => setClock(formatUtcClock());
    format();
    const id = window.setInterval(format, 30_000);
    window.addEventListener(OS_THEME_EVENT, onTheme);
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearInterval(id);
      window.removeEventListener(OS_THEME_EVENT, onTheme);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const cycleTheme = () => {
    const next = THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length];
    setTheme(next);
    applyOsTheme(next);
  };

  return (
    <nav className="os-shell-rail" aria-label="Adrian's Mind OS navigation" data-testid="os-shell-rail">
      <div className="os-shell-brand">
        <span className="os-shell-orb" aria-hidden="true" />
        <span className="os-shell-name">Adrian&apos;s Mind</span>
        <span className="os-shell-ver">OS</span>
      </div>
      <div className="os-shell-links" role="list">
        {ITEMS.map(({ key, to, label, shortcut, Icon }) => {
          const isCurrent = key === active;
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
          onClick={openOsCommandPalette}
          aria-label="Open command palette"
          data-testid="os-rail-cmdk"
        >
          <Search size={11} aria-hidden="true" />
          <span>Jump</span>
          <kbd>⌘K</kbd>
        </button>
        {clock && <span className="os-shell-clock">{clock}</span>}
      </div>
    </nav>
  );
}
