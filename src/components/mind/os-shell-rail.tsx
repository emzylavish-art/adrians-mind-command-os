import { Link } from "@tanstack/react-router";
import { Compass, Cpu, LayoutDashboard, MessageSquare, Palette, Search, Users, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { applyOsTheme, openOsCommandPalette, readOsTheme, type OsThemeMode } from "./os-shell-events";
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
  Icon: typeof LayoutDashboard;
}> = [
  { key: "chat", to: "/", label: "Command", Icon: MessageSquare },
  { key: "dashboard", to: "/dashboard", label: "Nexus", Icon: LayoutDashboard },
  { key: "frontier", to: "/frontier", label: "Frontier", Icon: Zap },
  { key: "memory", to: "/memory", label: "Memory", Icon: Cpu },
  { key: "research", to: "/research", label: "Research", Icon: Search },
  { key: "personas", to: "/personas", label: "Personas", Icon: Users },
  { key: "explore", to: "/explore", label: "Explore", Icon: Compass },
];

export function OsShellRail({ active }: { active: OsRouteKey }) {
  const [clock, setClock] = useState("");
  const [theme, setTheme] = useState<OsThemeMode>("obsidian");
  useEffect(() => {
    const saved = readOsTheme();
    setTheme(saved);
    applyOsTheme(saved);
    const format = () => {
      const now = new Date();
      setClock(now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) + " UTC");
    };
    format();
    const id = window.setInterval(format, 30_000);
    return () => window.clearInterval(id);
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
        {ITEMS.map(({ key, to, label, Icon }) => {
          const isCurrent = key === active;
          return (
            <Link
              key={key}
              to={to}
              role="listitem"
              aria-current={isCurrent ? "page" : undefined}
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
