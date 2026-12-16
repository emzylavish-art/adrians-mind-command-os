import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Cpu, LayoutDashboard, Search, Sparkles, Zap } from "lucide-react";
import { openOsCommandPalette } from "./os-shell-events";

/** Flagship aerospace empty chat surface (presentational, backward-compatible). */
export function ChatEmptyHero(props: { title: string; subtitle?: string; children?: ReactNode }) {
  return (
    <div className="os-chat-hero" data-testid="chat-empty">
      <span className="os-chat-hero-orb" aria-hidden="true">
        <Zap className="size-7" />
      </span>
      <p className="os-chat-hero-title">{props.title}</p>
      <p className="text-sm text-muted max-w-md">{props.subtitle ?? "How can I help you today?"}</p>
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
