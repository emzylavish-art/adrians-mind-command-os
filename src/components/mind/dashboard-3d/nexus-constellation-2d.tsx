import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { NEXUS_WORLDS, type NexusNode, type NexusRecord, type NexusScene } from "@/lib/mind/dashboard/nexus-data";
import { NEXUS_STATE_COLORS } from "@/lib/mind/dashboard/nexus-visual-model";
import { Minus, Plus, RotateCcw } from "lucide-react";

type Point = { x: number; y: number; radius: number; node: NexusNode; ring: number };
const ringNames = ["Core", "Cognitive", "Edge"] as const;
const ringColor = ["#8b5cf6", "#22d3ee", "#10b981"];

export function NexusConstellation2D({ scene, records = [], onEnter, onPreview, world = "nexus" }: {
  scene: NexusScene;
  records?: readonly NexusRecord[];
  onEnter: (id: string) => void;
  onPreview?: (id: string | null) => void;
  world?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef(0);
  const pointsRef = useRef<Point[]>([]);
  const viewRef = useRef({ zoom: 1, x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; originX: number; originY: number } | null>(null);
  const [focus, setFocus] = useState<"all" | "1" | "2" | "3">("all");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({x:0,y:0});
  const [hover, setHover] = useState<string | null>(null);
  const worlds = useMemo(() => {
    if (world !== "nexus") return scene.nodes.filter(node => node.kind !== "core");
    const available = new Map(scene.nodes.filter(node => node.kind === "world").map(node => [node.id, node]));
    return NEXUS_WORLDS.map(item => available.get(item.id) ?? ({ id: item.id, world: item.id, name: item.name, state: "unknown" as const, detail: item.description, at: null, kind: "world" as const, color: item.color, count: records.filter(record => record.world === item.id).length }));
  }, [scene.nodes, records, world]);
  const core = scene.nodes.find(node => node.kind === "core");
  const visibleCount = worlds.length;

  useEffect(() => {
    const canvas = canvasRef.current;
    const host = canvas?.parentElement;
    const context = canvas?.getContext("2d");
    if (!canvas || !host || !context) return;
    let width = 1;
    let height = 1;
    let disposed = false;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const resize = () => {
      const rect = host.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, rect.width);
      height = Math.max(280, rect.height);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const draw = (time: number) => {
      if (disposed) return;
      context.clearRect(0, 0, width, height);
      const cx = width / 2 + viewRef.current.x;
      const cy = height / 2 + viewRef.current.y;
      const scale = viewRef.current.zoom;
      const base = Math.max(62, Math.min(width * .38, height * .39)) * scale;
      const radii = [base * .38, base * .69, base];
      context.save();
      context.translate(cx, cy);
      context.scale(1, 1);
      for (let i = 0; i < radii.length; i++) {
        context.beginPath();
        context.arc(0, 0, radii[i], 0, Math.PI * 2);
        context.strokeStyle = ringColor[i] + "55";
        context.lineWidth = 1;
        context.setLineDash([3, 7]);
        context.stroke();
        context.setLineDash([]);
        context.fillStyle = ringColor[i] + "0b";
        context.fill();
      }
      const points: Point[] = [];
      worlds.forEach((node, index) => {
        const ring = Math.min(2, Math.floor(index / 6));
        const indexInRing = index % 6;
        const count = Math.min(6, worlds.length - ring * 6);
        const angle = -Math.PI / 2 + (Math.PI * 2 * indexInRing) / Math.max(1, count) + ring * .12;
        const radius = radii[ring];
        const pulse = reduced.matches ? 0 : Math.sin(time / 650 + index * .7) * 1.8;
        const x = Math.cos(angle) * radius;
        const y = Math.sin(angle) * radius;
        const point = { x, y, radius: 8 + pulse * .2, node, ring: ring + 1 };
        points.push(point);
        const active = focus === "all" || focus === String(ring + 1);
        context.beginPath();
        context.moveTo(0, 0);
        context.lineTo(x, y);
        context.strokeStyle = active ? (node.color || ringColor[ring]) + "55" : "#64748b22";
        context.lineWidth = 1;
        context.stroke();
        if (!reduced.matches) {
          const progress = (time / 2600 + index * .137) % 1;
          const px = x * progress;
          const py = y * progress;
          context.beginPath();
          context.arc(px, py, 2.2, 0, Math.PI * 2);
          context.fillStyle = "#a5f3fc";
          context.shadowColor = "#22d3ee";
          context.shadowBlur = 9;
          context.fill();
          context.shadowBlur = 0;
        }
        context.globalAlpha = active ? 1 : .16;
        context.beginPath();
        context.arc(x, y, point.radius + 5, 0, Math.PI * 2);
        context.fillStyle = (node.color || NEXUS_STATE_COLORS[node.state]) + "20";
        context.fill();
        context.beginPath();
        context.arc(x, y, point.radius, 0, Math.PI * 2);
        context.fillStyle = NEXUS_STATE_COLORS[node.state] || node.color;
        context.fill();
        context.lineWidth = 1.5;
        context.strokeStyle = "#e2e8f0";
        context.stroke();
        context.globalAlpha = 1;
        context.font = "600 11px 'Plus Jakarta Sans', system-ui, sans-serif";
        context.textAlign = "center";
        context.fillStyle = "#e2e8f0";
        context.fillText(node.name, x, y + 22);
      });
      if (core) {
        context.beginPath();
        context.arc(0, 0, 20, 0, Math.PI * 2);
        context.fillStyle = "#8b5cf633";
        context.fill();
        context.beginPath();
        context.arc(0, 0, 12, 0, Math.PI * 2);
        context.fillStyle = "#8b5cf6";
        context.fill();
        context.strokeStyle = "#ddd6fe";
        context.stroke();
        context.font = "600 11px 'Plus Jakarta Sans', system-ui, sans-serif";
        context.fillStyle = "#f8fafc";
        context.textAlign = "center";
        context.fillText("NEXUS", 0, 34);
      }
      context.restore();
      pointsRef.current = points.map(point => ({ ...point, x: point.x + cx, y: point.y + cy }));
      frameRef.current = window.requestAnimationFrame(draw);
    };
    frameRef.current = window.requestAnimationFrame(draw);
    return () => {
      disposed = true;
      observer.disconnect();
      window.cancelAnimationFrame(frameRef.current);
    };
  }, [worlds, core, focus]);

  const updateZoom = (next: number) => {
    const value = Math.max(.65, Math.min(1.8, next));
    viewRef.current.zoom = value;
    setZoom(value);
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    dragRef.current = { x: event.clientX, y: event.clientY, originX: viewRef.current.x, originY: viewRef.current.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag && (event.buttons & 1) === 1) {
      viewRef.current.x = drag.originX + event.clientX - drag.x;
      viewRef.current.y = drag.originY + event.clientY - drag.y;
      setPan({x:viewRef.current.x,y:viewRef.current.y});
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const point = [...pointsRef.current].reverse().find(item => Math.hypot(item.x - x, item.y - y) <= 18);
    const next = point?.node.id ?? null;
    setHover(next);
    onPreview?.(next);
  };
  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 6) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const point = [...pointsRef.current].reverse().find(item => Math.hypot(item.x - x, item.y - y) <= 18);
    if (point) onEnter(point.node.id);
  };
  const focusedWorlds = worlds.filter((_, index) => focus === "all" || String(Math.floor(index / 6) + 1) === focus);
  return <section className="nexus-2d-fallback" aria-label="2D Neural Constellation" data-testid="nexus-2d-map" data-zoom={zoom.toFixed(2)} data-pan-x={pan.x.toFixed(1)} data-pan-y={pan.y.toFixed(1)} data-ring-focus={focus}>
    <div className="nexus-2d-head"><div><strong>Neural Constellation</strong><span>2D map · {visibleCount} worlds · drag to pan, scroll to zoom</span></div><div className="nexus-2d-actions">
      <button type="button" aria-label="Zoom out" onClick={() => updateZoom(zoom - .15)}><Minus size={15}/></button>
      <button type="button" aria-label="Zoom in" onClick={() => updateZoom(zoom + .15)}><Plus size={15}/></button>
      <button type="button" onClick={() => { viewRef.current = { zoom: 1, x: 0, y: 0 }; setZoom(1); setPan({x:0,y:0}); }}><RotateCcw size={14}/> Fit</button>
    </div></div>
    <div className="nexus-2d-stage">
      <canvas ref={canvasRef} aria-label="Interactive 2D map of the 18 operational worlds" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={() => { setHover(null); onPreview?.(null); }} onWheel={event => { event.preventDefault(); updateZoom(zoom + (event.deltaY < 0 ? .08 : -.08)); }} />
      <div className="nexus-2d-ring-focus" role="group" aria-label="Ring focus">{(["all", "1", "2", "3"] as const).map((value, index) => <button key={value} type="button" aria-pressed={focus === value} onClick={() => setFocus(value)}>{index === 0 ? "All" : ringNames[index - 1]}</button>)}</div>
      {hover && <div className="nexus-2d-hover" role="status">{worlds.find(node => node.id === hover)?.name ?? hover}</div>}
    </div>
    <div className="nexus-2d-directory" aria-label="World shortcuts">{focusedWorlds.map(node => <button type="button" key={node.id} data-testid={"nexus-enter-"+node.id} data-state={node.state} onFocus={() => onPreview?.(node.id)} onClick={() => onEnter(node.id)}><i style={{ background: NEXUS_STATE_COLORS[node.state] }}/><span>{node.name}</span><small>{node.count ?? records.filter(record => record.world === node.id).length} records</small></button>)}</div>
  </section>;
}
