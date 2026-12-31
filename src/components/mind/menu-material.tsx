import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

export function MenuMotion() {
  return (
    <style>{`
      @keyframes adrian-menu-in {
        from { transform: translateY(8px) scale(0.96); }
        to { transform: none; }
      }
      @keyframes adrian-menu-out {
        from { opacity: 1; transform: none; }
        to { opacity: 0; transform: translateY(8px); }
      }
      @keyframes adrian-drawer-in {
        from { opacity: 0.72; transform: translateX(-16px); }
        to { opacity: 1; transform: none; }
      }
      .adrian-menu button:hover,
      .adrian-menu [role="menuitem"]:hover,
      .adrian-menu [role="option"]:hover,
      .adrian-menu a:hover {
        background: rgba(255, 255, 255, 0.08);
      }
      html[data-theme="light"] .adrian-menu button:hover,
      html[data-theme="light"] .adrian-menu [role="menuitem"]:hover,
      html[data-theme="light"] .adrian-menu [role="option"]:hover,
      html[data-theme="light"] .adrian-menu a:hover {
        background: rgba(0, 0, 0, 0.06);
      }
    `}</style>
  );
}

export function finishMenu(node: HTMLElement | null, phase: "open" | "close" = "open") {
  if (!node) return;
  const light = document.documentElement.dataset.theme === "light" || document.documentElement.dataset.adrianTheme === "daylight";
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.adrianMotion === "reduce";
  node.classList.add("adrian-menu");
  node.dataset.menuMaterial = "lifted";
  node.dataset.menuPhase = phase;
  if (phase !== "close") node.style.setProperty("opacity", "1", "important");
  node.style.setProperty("background-color", light ? "#f4f4f5" : "#1c1c1e", "important");
  node.style.setProperty("background-image", "none", "important");
  node.style.setProperty("backdrop-filter", "none", "important");
  node.style.setProperty("-webkit-backdrop-filter", "none", "important");
  node.style.setProperty("color", light ? "#18181b" : "#fafafa", "important");
  node.style.setProperty("border", light ? "1px solid rgba(0,0,0,0.08)" : "1px solid rgba(255,255,255,0.12)", "important");
  node.style.setProperty("border-radius", "22px", "important");
  node.style.setProperty("box-shadow", light ? "inset 0 1px 0 #fff, 0 24px 60px rgba(15, 23, 42, 0.18)" : "inset 0 1px 0 rgba(255,255,255,0.14), 0 28px 70px rgba(0,0,0,0.55)", "important");
  node.style.setProperty("overflow", "auto", "important");
  node.style.setProperty("max-height", "min(70dvh, 32rem)", "important");
  node.style.setProperty("padding", "8px", "important");
  if (!reduce && node.dataset.menuAnimated !== "1") {
    node.dataset.menuAnimated = "1";
    node.style.setProperty("animation", "adrian-menu-in 180ms ease-out", "important");
  }
  if (!reduce && phase === "close") {
    node.style.setProperty("animation", "adrian-menu-out 150ms ease-in", "important");
  }
}

export function MenuGroup({ label, first = false, children }: { label: string; first?: boolean; children: ReactNode }) {
  return (
    <div>
      {first ? null : <div className="mx-3 my-1 border-t border-line" data-testid="menu-line" />}
      <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">{label}</p>
      {children}
    </div>
  );
}

export const menuChip: CSSProperties = {
  display: "inline-flex",
  flex: "1 1 7.5rem",
  alignItems: "center",
  gap: "0.4rem",
  width: "auto",
  maxWidth: "100%",
  minWidth: "6.5rem",
  minHeight: "2.75rem",
};

export function pinShelf(node: HTMLElement | null, width = "min(36rem, calc(100vw - 1.25rem))", bound = true) {
  if (!node) return;
  node.dataset.menuShelf = "1";
  node.style.setProperty("display", "flex", "important");
  node.style.setProperty("flex-direction", "row", "important");
  node.style.setProperty("flex-wrap", "wrap", "important");
  node.style.setProperty("align-items", "flex-start", "important");
  node.style.setProperty("align-content", "flex-start", "important");
  node.style.setProperty("gap", "0.65rem", "important");
  node.style.setProperty("width", width, "important");
  node.style.setProperty("max-width", width, "important");
  node.style.setProperty("min-width", "0", "important");
  node.style.setProperty("box-sizing", "border-box", "important");
  if (bound) {
    node.style.setProperty("max-height", "min(70dvh, 32rem)", "important");
    node.style.setProperty("overflow", "auto", "important");
  }
  requestAnimationFrame(() => {
    const box = node.getBoundingClientRect();
    if (box.width < 8) return;
    const margin = 8;
    if (box.right > window.innerWidth - margin) {
      const next = Math.max(180, Math.floor(window.innerWidth - margin - Math.max(box.left, margin)));
      node.style.setProperty("width", `${next}px`, "important");
      node.style.setProperty("max-width", `${next}px`, "important");
    }
  });
}

export function MenuShelf({
  children,
  width = "100%",
  bound = false,
  testId = "menu-shelf",
}: {
  children: ReactNode;
  width?: string;
  bound?: boolean;
  testId?: string;
}) {
  return (
    <div ref={(node) => pinShelf(node, width, bound)} data-testid={testId}>
      {children}
    </div>
  );
}

export function MenuCluster({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <section
      aria-label={label}
      data-menu-cluster={label}
      style={{
        display: "flex",
        flex: wide ? "1 1 100%" : "1 1 auto",
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "0.35rem",
        minWidth: 0,
        maxWidth: "100%",
      }}
    >
      <p style={{ margin: 0, padding: "0.15rem 0.35rem", fontSize: "11px", fontWeight: 650, letterSpacing: "0.12em", textTransform: "uppercase", opacity: 0.62 }}>{label}</p>
      {children}
    </section>
  );
}

/** Keep the menu in the browser's top layer so a scrolling composer cannot clip it. */
export function ComposerMore({ children, testId, onOpen }: { children: ReactNode; testId: string; onOpen?: () => void }) {
  const trigger = useRef<HTMLDetailsElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const details = trigger.current;
    const menu = panel.current;
    if (!details || !menu) return;
    const position = () => {
      if (!menu.matches(":popover-open")) return;
      const summary = details.querySelector("summary")!;
      const anchor = summary.getBoundingClientRect();
      const viewport = window.visualViewport;
      const leftEdge = viewport?.offsetLeft ?? 0;
      const topEdge = viewport?.offsetTop ?? 0;
      const height = viewport?.height ?? innerHeight;
      const width = viewport?.width ?? innerWidth;
      const gap = 8;
      const panelWidth = Math.max(0, Math.min(440, width - gap * 2));
      const above = Math.max(0, anchor.top - topEdge - gap * 2);
      const below = Math.max(0, topEdge + height - anchor.bottom - gap * 2);
      const opensAbove = above >= below;
      const maxH = Math.max(44, opensAbove ? above : below);
      menu.style.setProperty("--menu-width", `${panelWidth}px`);
      menu.style.setProperty("--menu-left", `${Math.max(leftEdge + gap, Math.min(anchor.left, leftEdge + width - panelWidth - gap))}px`);
      menu.style.setProperty("--menu-height", `${maxH}px`);
      const applyTop = () => {
        if (!menu.matches(":popover-open")) return;
        const measured = Math.min(menu.offsetHeight || maxH, maxH);
        const rawTop = opensAbove ? anchor.top - measured - gap : anchor.bottom + gap;
        const clampedTop = Math.max(topEdge + gap, Math.min(rawTop, topEdge + height - measured - gap));
        menu.style.setProperty("--menu-top", `${clampedTop}px`);
      };
      applyTop();
      requestAnimationFrame(applyTop);
    };
    if (open) { if (!menu.matches(":popover-open")) menu.showPopover(); position(); }
    else if (menu.matches(":popover-open")) menu.hidePopover();
    const dismiss = () => { setOpen(false); if (menu.matches(":popover-open")) menu.hidePopover(); };
    const closeOutside = (event: PointerEvent) => { if (open && !details.contains(event.target as Node)) dismiss(); };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !open) return;
      event.preventDefault(); event.stopPropagation(); dismiss(); details.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape, true);
    window.addEventListener("resize", position);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    document.addEventListener("scroll", position, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape, true);
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
      document.removeEventListener("scroll", position, true);
    };
  }, [open]);
  return <details ref={trigger} className="composer-more" open={open} onToggle={(event) => {
    if (event.target === event.currentTarget && event.currentTarget.open !== open) setOpen(event.currentTarget.open);
  }}>
    <summary aria-expanded={open} onClick={(event) => { event.preventDefault(); if (!open) onOpen?.(); setOpen(!open); }}>More</summary>
    <div ref={panel} popover="manual" className="composer-more__menu" data-testid={testId}>{children}</div>
  </details>;
}

/** Keep a fixed card inside the actual visual viewport, including the iOS keyboard. */
export function placeNear(card: HTMLElement, anchor: DOMRect, width = 320, align: "start" | "end" = "end", maxHeight = 512, scrollable = true) {
  const viewport = window.visualViewport;
  const margin = 12;
  const leftEdge = viewport?.offsetLeft ?? 0, topEdge = viewport?.offsetTop ?? 0;
  const vw = viewport?.width ?? window.innerWidth, vh = viewport?.height ?? window.innerHeight;
  const w = Math.max(0, Math.min(width, vw - margin * 2));
  card.style.setProperty("position", "fixed", "important");
  card.style.setProperty("box-sizing", "border-box", "important");
  card.style.setProperty("width", `${w}px`, "important");
  card.style.setProperty("max-width", `${w}px`, "important");
  card.style.setProperty("min-width", "0", "important");
  card.style.setProperty("max-height", `${Math.max(0, Math.min(maxHeight, vh - margin * 2))}px`, "important");
  card.style.setProperty("overflow-y", scrollable || card.scrollHeight > maxHeight ? "auto" : "hidden", "important");
  card.style.setProperty("overflow-x", "hidden", "important");
  card.style.setProperty("z-index", "1201", "important");
  card.style.setProperty("margin", "0", "important");
  const height = card.offsetHeight;
  let top = anchor.bottom + 8;
  let left = align === "start" ? anchor.left : anchor.right - w;
  if (top + height > topEdge + vh - margin) top = anchor.top - height - 8;
  top = Math.max(topEdge + margin, Math.min(top, topEdge + vh - height - margin));
  left = Math.max(leftEdge + margin, Math.min(left, leftEdge + vw - w - margin));
  card.style.setProperty("top", `${top}px`, "important");
  card.style.setProperty("left", `${left}px`, "important");
  card.style.setProperty("right", "auto", "important");
  card.style.setProperty("bottom", "auto", "important");
}

type ModuleChoice = { id: string; label: string; connected: boolean };
const moduleLogos: Record<string, string> = { grok: "grok", openai: "openai", claude: "claude", anthropic: "claude", gemini: "gemini", openrouter: "openrouter", nemotron: "nvidia" };
export function ModulePickerGroups({ items, selected, onChoose, consultation = false }: { items: readonly ModuleChoice[]; selected: string; onChoose: (id: string) => void; consultation?: boolean }) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const ready = items.filter(item => item.connected);
  const needle = query.trim().toLowerCase();
  const matches = ready.filter(item => !needle || item.label.toLowerCase().includes(needle));
  const groups = new Map<string, { label: string; items: ModuleChoice[] }>();
  for (const item of matches) {
    if (!item.id.startsWith("custom:")) continue;
    const key = item.id.split(":").slice(0, 2).join(":");
    const group = groups.get(key) ?? { label: item.label.split(": ")[0], items: [] };
    group.items.push(item); groups.set(key, group);
  }
  const row = (item: ModuleChoice, compact = false) => {
    const mark = moduleLogos[item.id] || moduleLogos[item.label.split(": ")[0].toLowerCase()];
    return <button key={item.id} type="button" role={consultation ? "menuitem" : "menuitemradio"} aria-checked={consultation ? undefined : selected === item.id} aria-pressed={consultation ? selected === item.id : undefined} data-testid={consultation ? "consult-model" : `control-module-${item.id}`} className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl px-2 text-left text-sm" onClick={() => onChoose(item.id)}>
      {!compact && mark ? <img src={`/brand/logos/${mark}.svg`} alt="" className="size-5 shrink-0 object-contain" /> : null}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{compact ? item.label.slice(item.label.indexOf(": ") + 2).replace(/^models\//, "") : item.label}</span>
      {selected === item.id ? <span className="shrink-0 text-xs text-accent">Selected</span> : null}
    </button>;
  };
  return <div className="grid w-full min-w-0 gap-2">
    {ready.length > 6 ? <input aria-label={consultation ? "Search answer models" : "Search model providers"} placeholder="Search providers or models" value={query} onChange={event => setQuery(event.target.value)} className="min-h-11 w-full min-w-0 rounded-xl border border-line bg-transparent px-3 text-sm" /> : null}
    {!matches.length ? <p className="px-2 text-xs text-muted">{ready.length ? "No matching models." : "No model module is configured."}</p> : null}
    {matches.filter(item => !item.id.startsWith("custom:")).map(item => row(item))}
    {Array.from(groups, ([key, group]) => {
      const mark = moduleLogos[group.label.toLowerCase()];
      const open = expanded[key] ?? (Boolean(needle) || group.items.some(item => item.id === selected));
      return <section key={key} className="min-w-0 rounded-xl border border-line">
        <button type="button" aria-expanded={open} className="flex min-h-11 w-full min-w-0 items-center gap-2 px-2 text-left text-sm" onClick={() => setExpanded(previous => ({ ...previous, [key]: !open }))}>
          {mark ? <img src={`/brand/logos/${mark}.svg`} alt="" className="size-5 shrink-0 object-contain" /> : null}
          <span className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">{group.label}</span><span className="shrink-0 text-xs text-muted">{group.items.length} models {open ? "−" : "+"}</span>
        </button>
        {open ? <div className="max-h-48 overflow-y-auto overflow-x-hidden border-t border-line p-1">{group.items.map(item => row(item, true))}</div> : null}
      </section>;
    })}
  </div>;
}

export function AnchoredCard({
  anchor,
  trigger,
  positionAnchor,
  label,
  onClose,
  children,
  testId,
  width = 320,
  align = "end",
  catcher = true,
  phase = "open",
  maxHeight = 512,
  scrollable = true,
}: {
  anchor: DOMRect | null;
  trigger?: RefObject<HTMLButtonElement | null>;
  positionAnchor?: () => DOMRect | null;
  label: string;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
  width?: number;
  align?: "start" | "end";
  catcher?: boolean;
  phase?: "open" | "close";
  maxHeight?: number;
  scrollable?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const node = panel.current;
    if (!node) return;
    finishMenu(node, phase);
    const position = () => {
      const target = positionAnchor?.() ?? trigger?.current?.getBoundingClientRect() ?? anchor;
      const viewport = window.visualViewport;
      const fallback = new DOMRect((viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth) / 2, (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) / 2, 0, 0);
      const allowScroll = scrollable || window.innerWidth < 600 || (window.visualViewport?.height ?? window.innerHeight) < maxHeight + 24;
      placeNear(node, target ?? fallback, width, align, maxHeight, allowScroll);
    };
    position();
    const observer = trigger && typeof ResizeObserver !== "undefined" ? new ResizeObserver(position) : null;
    observer?.observe(node);
    if (trigger?.current) observer?.observe(trigger.current);
    window.addEventListener("resize", position);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
    };
  }, [anchor, align, width, trigger, positionAnchor, phase, maxHeight, scrollable]);

  useEffect(() => {
    const node = panel.current;
    if (!node) return;
    const opener = trigger?.current;
    const focusables = () => Array.from(node.querySelectorAll<HTMLElement>("button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex='0']"))
      .filter((item) => item.getClientRects().length > 0);
    if (opener) node.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (opener) event.preventDefault();
        close.current();
      } else if (event.key === "Tab" && opener && !event.defaultPrevented) {
        const items = focusables();
        const current = document.activeElement;
        const index = items.indexOf(current as HTMLElement);
        if (index === -1 || (!event.shiftKey && index === items.length - 1) || (event.shiftKey && index === 0)) {
          event.preventDefault();
          (event.shiftKey ? items.at(-1) ?? node : items[0] ?? node).focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [trigger]);
  if (typeof document === "undefined") return null;
  const light = document.documentElement.dataset.theme === "light" || document.documentElement.dataset.adrianTheme === "daylight";
  const card = (
    <div
      ref={panel}
      role="dialog"
      aria-modal={trigger ? true : false}
      tabIndex={trigger ? -1 : undefined}
      aria-label={label}
      id={testId}
      data-testid={testId}
      className="adrian-menu"
      data-menu-phase={phase}
      style={{
        position: "fixed",
        zIndex: 1201,
        width: `min(${width}px, calc(100vw - 24px))`,
        maxWidth: "calc(100vw - 24px)",
        backgroundColor: light ? "#f4f4f5" : "#1c1c1e",
        color: light ? "#18181b" : "#fafafa",
        border: light ? "1px solid rgba(0,0,0,0.08)" : "1px solid rgba(255,255,255,0.12)",
        borderRadius: 22,
        boxShadow: light ? "0 24px 60px rgba(15, 23, 42, 0.18)" : "0 28px 70px rgba(0,0,0,0.55)",
        overflow: "auto",
        maxHeight: "min(70dvh, 32rem)",
        padding: 8,
      }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
  return createPortal(
    catcher ? (
      <div className="fixed inset-0" style={{ zIndex: 1200, background: "transparent" }} onMouseDown={onClose}>
        <MenuMotion />
        {card}
      </div>
    ) : (
      <>
        <MenuMotion />
        {card}
      </>
    ),
    document.body,
  );
}
