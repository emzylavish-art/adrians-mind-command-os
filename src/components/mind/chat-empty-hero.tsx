import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Cpu, LayoutDashboard, Search, Sparkles, Zap } from "lucide-react";
import { openOsCommandPalette } from "./os-shell-events";

/** Flagship aerospace empty chat surface (presentational, backward-compatible). */
export function ChatEmptyHero(props: { title: string; subtitle?: string; children?: ReactNode }) {
  return (
    <div className="os-chat-hero" data-testid="chat-empty">
      <svg className="chat-constellation" viewBox="0 0 600 200" aria-hidden="true" focusable="false">
        <g fill="none" stroke="currentColor" transform="rotate(-11 300 100)">
          <ellipse cx="300" cy="100" rx="246" ry="53" strokeOpacity=".66" />
          <ellipse cx="300" cy="100" rx="175" ry="39" strokeOpacity=".34" />
          <ellipse cx="300" cy="100" rx="217" ry="67" strokeOpacity=".16" />
          {Array.from({ length: 180 }, (_, i) => (
            <circle key={i} cx={44 + (i * 131) % 512} cy={24 + ((i * i * 73 + 7 * i) % 151)}
              r={i % 6 ? 0.65 : 1.15} fill="currentColor" opacity={0.2 + (i % 8) / 12} stroke="none" />
          ))}
        </g>
        <path fill="currentColor" d="M105 141q1 10 10 11-9 1-10 11-1-10-10-11 9-1 10-11M508 31q1 10 10 11-9 1-10 11-1-10-10-11 9-1 10-11" />
      </svg>
      <span className="os-chat-hero-orb" aria-hidden="true">
        <Zap className="size-7" />
      </span>
      <p className={props.subtitle ? "os-chat-hero-title" : "sr-only"}>{props.title}</p>
      <p className={props.subtitle ? "text-sm text-muted max-w-md" : "chat-welcome"}>{props.subtitle ?? "How can I help you today?"}</p>
      <div className="os-hero-links" role="group" aria-label="Quick OS navigation">
        <Link to="/dashboard" className="os-hero-pill">
          <LayoutDashboard size={12} aria-hidden="true" />
          Command Nexus
        </Link>
        <Link to="/frontier" className="os-hero-pill">
          <Sparkles size={12} aria-hidden="true" />
          Frontier Spine
        </Link>
        <Link to="/memory" className="os-hero-pill">
          <Cpu size={12} aria-hidden="true" />
          Memory
        </Link>
        <button type="button" className="os-hero-pill" onClick={openOsCommandPalette}>
          <Search size={12} aria-hidden="true" />
          Omnibar ⌘K
        </button>
      </div>
      <p className="text-[11px] text-muted opacity-80">Nothing is sent until you press Send.</p>
      {props.children}
    </div>
  );
}
