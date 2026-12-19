import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Folder, FolderOpen, Gauge, Layers, ListTree, Play, Search, Sliders, Sparkles, Square, X } from "lucide-react";
import { SHAPE_LABELS, SHAPES, VIEW_PRESETS, type SpatialParams, type SpatialShape } from "./layouts";
import { spatialTreeModel, type SpatialTreeEntry } from "./spatial-tree";
import "./spatial-graph.css";
import "./spatial-graph-theme.css";

export type TreeEntry = SpatialTreeEntry;

/** Preset thumbnails — deterministic CSS gradients evoking the reference
 * cards (no external images; every preset is visually distinct). */
/** Discrete Colour swatches — the reference drawer names them under a
 * "Colour" heading instead of a hue slider (video frame t011.8). */
const CITY_HUES = [
  { name: "Purple", deg: 270, css: "#8b5cf6" },
  { name: "Blue", deg: 220, css: "#3b82f6" },
  { name: "Cyan", deg: 180, css: "#06b6d4" },
  { name: "Green", deg: 120, css: "#22c55e" },
  { name: "Yellow", deg: 60, css: "#eab308" },
  { name: "Orange", deg: 30, css: "#f97316" },
  { name: "Red", deg: 0, css: "#ef4444" },
] as const;

const THUMBS: Record<string, string> = {
  city: "linear-gradient(160deg,#0b1020 0%,#132038 45%,#22d3ee 100%)",
  tree: "radial-gradient(circle at 50% 100%,#34d399 0%,#0ea5e9 40%,#0b1020 75%)",
  mountains: "linear-gradient(180deg,#0b1020 30%,#8b5cf6 70%,#f472b6 100%)",
  orbits: "radial-gradient(circle at 50% 50%,#fbbf24 0%,#8b5cf6 35%,#0b1020 70%)",
  "meaning-map": "radial-gradient(circle at 30% 30%,#22d3ee 0%,#a78bfa 45%,#0b1020 80%)",
  "network-ring": "conic-gradient(from 0deg,#22d3ee,#a78bfa,#34d399,#fbbf24,#22d3ee)",
  cells: "radial-gradient(circle at 25% 25%,#34d399 0%,transparent 40%),radial-gradient(circle at 75% 60%,#f472b6 0%,transparent 45%),#0b1020",
  "year-rings": "repeating-radial-gradient(circle at 50% 50%,#a78bfa 0 6px,#0b1020 6px 14px)",
  planets: "radial-gradient(circle at 60% 40%,#fbbf24 0%,#22d3ee 30%,#0b1020 65%)",
  "time-spiral": "conic-gradient(from 210deg,#0b1020,#8b5cf6,#22d3ee,#0b1020)",
};

type Props = {
  tree: readonly TreeEntry[];
  shape: SpatialShape;
  params: SpatialParams;
  morphing: boolean;
  recording: boolean;
  clean: boolean;
  drawerOpen: boolean;
  pickerOpen: boolean;
  onPicker: (open: boolean) => void;
  activeWorld: string;
  toggles: Array<{ id: string; label: string; pressed: boolean; onToggle: () => void }>;
  onShape: (shape: SpatialShape) => void;
  onMorph: () => void;
  onRecord: () => void;
  onClean: () => void;
  onDrawer: (open: boolean) => void;
  onEnter: (id: string) => void;
  onParam: (key: keyof SpatialParams, value: number) => void;
  onResetParams: () => void;
};

const isCityShape = (shape: SpatialShape) => shape === "city";

function Slider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="sg-slider">
      <span>{label}<small>{Math.round(value * 100)}%</small></span>
      <input
        type="range"
        min={0}
        max={100}
        value={Math.round(value * 100)}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value) / 100)}
      />
    </label>
  );
}

/** Spatial Graph HUD — left workspace tree, right Customize drawer and the
 * bottom command bar. Pure presentation over real scene data: counts come
 * from the loaded directory, never invented. */
export function SpatialGraphHud({
  tree, shape, params, morphing, recording, clean, drawerOpen, pickerOpen, activeWorld, toggles,
  onShape, onMorph, onRecord, onClean, onDrawer, onPicker, onEnter, onParam, onResetParams,
}: Props) {
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"view" | "notes" | "general">("view");
  const [expandedWorlds, setExpandedWorlds] = useState<Set<string>>(() => new Set(activeWorld === "nexus" ? [] : [activeWorld]));
  const pickerRef = useRef<HTMLDivElement>(null);
  const pickerTriggerRef = useRef<HTMLButtonElement>(null);

  const treeModel = useMemo(() => spatialTreeModel(tree, query, expandedWorlds), [tree, query, expandedWorlds]);
  const notes = treeModel.matchingNotes;
  const noteTotal = tree.filter((e) => e.kind === "record").length;

  useEffect(() => {
    if (activeWorld === "nexus") return;
    setExpandedWorlds((current) => current.has(activeWorld) ? current : new Set([...current, activeWorld]));
  }, [activeWorld]);

  useEffect(() => {
    if (!query.trim() || treeModel.matchingWorlds.length === 0) return;
    setExpandedWorlds((current) => {
      const next = new Set(current);
      for (const world of treeModel.matchingWorlds) next.add(world);
      return next.size === current.size ? current : next;
    });
  }, [query, treeModel.matchingWorlds]);

  useEffect(() => {
    if (!pickerOpen) return;
    // A menu opened by mouse, shortcut, or ArrowDown starts at the active shape.
    const selected = pickerRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitemradio"][aria-checked="true"]',
    );
    (selected ?? pickerRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]'))?.focus();

    // The scene clips overflow. Keep the menu inside both the stage and the
    // visible viewport, choosing the roomier side of the trigger on phones.
    const positionPickerMenu = () => {
      const stage = pickerRef.current?.closest<HTMLElement>(".nexus-stage");
      const trigger = pickerTriggerRef.current;
      const menu = pickerRef.current?.querySelector<HTMLDivElement>("#sg-shape-menu");
      if (!stage || !trigger || !menu) return;
      const stageRect = stage.getBoundingClientRect();
      const triggerRect = trigger.getBoundingClientRect();
      const margin = 8;
      const stageTop = Math.max(0, stageRect.top);
      const stageBottom = Math.min(window.innerHeight, stageRect.bottom);
      const above = Math.max(0, Math.min(triggerRect.top - stageTop, triggerRect.top - margin) - margin);
      const below = Math.max(0, Math.min(stageBottom - triggerRect.bottom, window.innerHeight - triggerRect.bottom - margin) - margin);
      const contentHeight = menu.scrollHeight;
      const placeAbove = above >= contentHeight || above >= below;
      const available = Math.min(contentHeight, placeAbove ? above : below);
      menu.style.top = placeAbove ? "" : "calc(100% + 8px)";
      menu.style.bottom = placeAbove ? "calc(100% + 8px)" : "";
      menu.style.maxHeight = `${Math.max(1, available)}px`;
    };
    positionPickerMenu();
    window.addEventListener("resize", positionPickerMenu);
    window.addEventListener("scroll", positionPickerMenu, true);

    const onPickerPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && pickerRef.current?.contains(target)) return;
      onPicker(false);
    };
    const onPickerKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onPicker(false);
        pickerTriggerRef.current?.focus();
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        onPicker(false);
        const next = pickerRef.current?.nextElementSibling as HTMLButtonElement | null;
        (event.shiftKey ? pickerTriggerRef.current : next)?.focus();
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = Array.from(
        pickerRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [],
      );
      if (!items.length) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      let next = current;
      if (event.key === "ArrowDown") next = (current + 1 + items.length) % items.length;
      else if (event.key === "ArrowUp") next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = items.length - 1;
      event.preventDefault();
      items[next]?.focus();
    };
    document.addEventListener("pointerdown", onPickerPointerDown);
    document.addEventListener("keydown", onPickerKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPickerPointerDown);
      document.removeEventListener("keydown", onPickerKeyDown);
      window.removeEventListener("resize", positionPickerMenu);
      window.removeEventListener("scroll", positionPickerMenu, true);
    };
  }, [pickerOpen, onPicker]);

  if (clean) {
    return (
      <button type="button" className="sg-clean-return" data-testid="sg-clean-return" onClick={onClean}>
        <Layers size={14} aria-hidden="true" /> Show spatial controls (c)
      </button>
    );
  }

  return (
    <>
      {/* Left rail — searchable workspace tree with real counts */}
      <aside className="sg-tree" data-testid="sg-tree" aria-label="Workspace tree">
        <div className="sg-tree-head">
          <strong><ListTree size={14} aria-hidden="true" /> Workspace</strong>
          <small>{treeModel.groups.length} folders · {noteTotal} notes</small>
        </div>
        <label className="sg-search">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder="Search tree…"
            aria-label="Search the workspace tree"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <ul className="sg-tree-list" aria-label="Folders and notes">
          {treeModel.groups.length === 0 && treeModel.orphanNotes.length === 0 && (
            <li className="sg-empty">No folder or note matches “{query}”.</li>
          )}
          {treeModel.groups.map(({ folder, notes: childNotes, expanded, count }) => {
            const groupId = "sg-tree-children-" + folder.world;
            const toggle = () => setExpandedWorlds((current) => {
              const next = new Set(current);
              if (next.has(folder.world)) next.delete(folder.world);
              else next.add(folder.world);
              return next;
            });
            return (
              <li key={folder.id} className="sg-tree-branch">
                <div className="sg-tree-folder-row">
                  <button
                    type="button"
                    className="sg-tree-disclosure"
                    aria-label={(expanded ? "Collapse " : "Expand ") + folder.name}
                    aria-expanded={expanded}
                    aria-controls={groupId}
                    data-testid={"sg-tree-toggle-" + folder.world}
                    onClick={toggle}
                    onKeyDown={(event) => {
                      if ((event.key === "ArrowRight" && !expanded) || (event.key === "ArrowLeft" && expanded)) {
                        event.preventDefault();
                        toggle();
                      }
                    }}
                  >
                    <ChevronRight size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sg-tree-world"
                    aria-current={folder.world === activeWorld ? "true" : undefined}
                    data-testid={"sg-tree-world-" + folder.world}
                    onClick={() => onEnter(folder.id)}
                    title={"Open " + folder.name}
                  >
                    {expanded ? <FolderOpen size={13} aria-hidden="true" /> : <Folder size={13} aria-hidden="true" />}
                    <span>{folder.name}</span>
                    <small>{count}</small>
                  </button>
                </div>
                <ul id={groupId} className="sg-tree-children" aria-label={folder.name + " records"} hidden={!expanded}>
                  {expanded && childNotes.length === 0 && <li className="sg-tree-empty">No record rows loaded.</li>}
                  {expanded && childNotes.map((note) => (
                    <li key={note.id}>
                      <button type="button" className="sg-tree-note" onClick={() => onEnter(note.id)}>
                        <Folder size={12} aria-hidden="true" /><span>{note.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
          {treeModel.orphanNotes.map((note) => (
            <li key={note.id}>
              <button type="button" className="sg-tree-note" onClick={() => onEnter(note.id)}>
                <Folder size={12} aria-hidden="true" /><span>{note.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      {/* Right Customize drawer */}
      <aside className={"sg-drawer" + (drawerOpen ? " sg-open" : "")} data-testid="sg-customize" aria-label="Customize">
        {!drawerOpen ? (
          <button type="button" className="sg-drawer-tab" data-testid="sg-customize-open" onClick={() => onDrawer(true)}>
            <Sliders size={14} aria-hidden="true" /> Customize
          </button>
        ) : (
          <div className="sg-drawer-body">
            <div className="sg-drawer-head">
              <strong>Customize</strong>
              <button type="button" aria-label="Close customize drawer" onClick={() => onDrawer(false)}><X size={15} /></button>
            </div>
            <div className="sg-tabs" role="tablist" aria-label="Customize sections">
              {([["view", "View"], ["notes", "Notes"], ["general", "General"]] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  onClick={() => setTab(id)}
                >{label}</button>
              ))}
            </div>

            {tab === "view" && (
              <div role="tabpanel" className="sg-panel">
                <p className="sg-hint">Every folder a continent — links fly between them.</p>
                <div className="sg-presets" role="group" aria-label="View presets">
                  {VIEW_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={shape === preset}
                      data-testid={"sg-preset-" + preset}
                      onClick={() => onShape(preset)}
                    >
                      <i style={{ background: THUMBS[preset] }} aria-hidden="true" />
                      <span>{SHAPE_LABELS[preset]}</span>
                    </button>
                  ))}
                </div>
                <div className="sg-sliders">
                  {isCityShape(shape) ? (
                    <>
                      <Slider label="Tower height" value={params.towerHeight} onChange={(v) => onParam("towerHeight", v)} />
                      <Slider label="Street width" value={params.streetWidth} onChange={(v) => onParam("streetWidth", v)} />
                      <Slider label="Size" value={params.size} onChange={(v) => onParam("size", v)} />
                      <Slider label="Stardust" value={params.stardust} onChange={(v) => onParam("stardust", v)} />
                      <button type="button" className="sg-reset" onClick={onResetParams}>Reset Writing City</button>
                      <div className="sg-colour" role="radiogroup" aria-label="Colour">
                        <span className="sg-colour-title" aria-hidden="true">Colour</span>
                        {CITY_HUES.map((h) => (
                          <button
                            key={h.name}
                            type="button"
                            role="radio"
                            aria-checked={Math.round(params.hue * 360) === h.deg}
                            aria-label={h.name}
                            title={h.name}
                            data-testid={"sg-hue-" + h.name.toLowerCase()}
                            className="sg-swatch"
                            style={{ background: h.css }}
                            onClick={() => onParam("hue", h.deg / 360)}
                          />
                        ))}
                      </div>
                    </>
                  ) : (
                    <>
                      <Slider label="Route height" value={params.routeHeight} onChange={(v) => onParam("routeHeight", v)} />
                      <Slider label="Atmosphere" value={params.atmosphere} onChange={(v) => onParam("atmosphere", v)} />
                      <Slider label="Size" value={params.size} onChange={(v) => onParam("size", v)} />
                      <Slider label="Stardust" value={params.stardust} onChange={(v) => onParam("stardust", v)} />
                      <button type="button" className="sg-reset" onClick={onResetParams}>Reset Planet</button>
                    </>
                  )}
                </div>
              </div>
            )}

            {tab === "notes" && (
              <div role="tabpanel" className="sg-panel">
                <p className="sg-hint">{noteTotal} notes in the loaded directory — select to open in place.</p>
                <div className="sg-note-list">
                  {notes.length === 0 && <p className="sg-empty">No note matches the tree search.</p>}
                  {notes.map((n) => (
                    <button key={n.id} type="button" onClick={() => onEnter(n.id)}>{n.name}</button>
                  ))}
                </div>
              </div>
            )}

            {tab === "general" && (
              <div role="tabpanel" className="sg-panel">
                <p className="sg-hint">Scene controls — the same switches as the stage footer.</p>
                <div className="sg-toggles">
                  {toggles.map((t) => (
                    <button key={t.id} type="button" aria-pressed={t.pressed} onClick={t.onToggle}>
                      {t.label}{t.pressed ? " · on" : " · off"}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </aside>

      {/* Bottom command bar */}
      <div className="sg-bottombar" data-testid="sg-bottombar" role="toolbar" aria-label="Spatial graph commands">
        <div className="sg-pick" ref={pickerRef}>
          <button
            ref={pickerTriggerRef}
            type="button"
            aria-expanded={pickerOpen}
            aria-haspopup="menu"
            aria-controls="sg-shape-menu"
            data-testid="sg-pick"
            onClick={() => onPicker(!pickerOpen)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                onPicker(true);
              }
            }}
          >
            Pick a shape
          </button>
          {pickerOpen && (
            <div id="sg-shape-menu" className="sg-shape-menu" role="menu" aria-label="Shapes">
              {SHAPES.map((s) => (
                <button
                  key={s}
                  type="button"
                  role="menuitemradio"
                  aria-checked={shape === s}
                  tabIndex={shape === s ? 0 : -1}
                  data-testid={"sg-shape-" + s}
                  onClick={() => { onShape(s); onPicker(false); pickerTriggerRef.current?.focus(); }}
                >{SHAPE_LABELS[s]}</button>
              ))}
            </div>
          )}
        </div>
        <button type="button" data-testid="sg-morph" disabled={morphing} onClick={onMorph}>
          {morphing ? "Morphing…" : "Morph"} <kbd>space</kbd>
        </button>
        <button type="button" data-testid="sg-record" aria-pressed={recording} className={recording ? "sg-rec" : ""} onClick={onRecord}>
          {recording ? <><Square size={11} aria-hidden="true" /> Stop</> : <><span className="sg-dot" aria-hidden="true" /> Record</>} <kbd>⇧R</kbd>
        </button>
        <button type="button" data-testid="sg-clean" aria-pressed={clean} onClick={onClean}>
          Clean view <kbd>c</kbd>
        </button>
        <span className="sg-bar-hint" aria-hidden="true"><Gauge size={12}/> <kbd>[</kbd><kbd>]</kbd> shapes · <kbd>o</kbd> orbit</span>
      </div>

      {recording && (
        <div className="sg-rec-badge" role="status" data-testid="sg-rec-badge">
          <Play size={11} aria-hidden="true" /> Recording camera path — press ⇧R to stop & save
        </div>
      )}
      <span className="sg-brand" aria-hidden="true"><Sparkles size={11}/> SPATIAL GRAPH · {SHAPE_LABELS[shape]}</span>
      <span className="sg-chevron" aria-hidden="true"><ChevronDown size={12}/></span>
    </>
  );
}
