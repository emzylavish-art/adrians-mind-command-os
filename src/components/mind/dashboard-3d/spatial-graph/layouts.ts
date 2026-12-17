/** Spatial Graph layouts — pure, deterministic position engines for the
 * Command Nexus spatial experience. Every function is seeded by node index
 * (never Math.random) so morphs are reproducible and testable.
 *
 * Shapes are additive: when the spatial layer is off, the canvas keeps using
 * nexusPositions() from nexus-visual-model exactly as before.
 */

export type SpatialShape =
  | "cosmos"
  | "city"
  | "constellation"
  | "brain"
  | "galaxy"
  | "radial"
  | "tree"
  | "mountains"
  | "orbits"
  | "meaning-map"
  | "network-ring"
  | "cells"
  | "year-rings"
  | "planets"
  | "time-spiral";

/** The ten presets shown in the Customize drawer (reference frame order). */
export const VIEW_PRESETS: readonly SpatialShape[] = [
  "city",
  "tree",
  "mountains",
  "orbits",
  "meaning-map",
  "network-ring",
  "cells",
  "year-rings",
  "planets",
  "time-spiral",
];

/** Full cycle for "Pick a shape" — base scenes first, then the view presets. */
export const SHAPES: readonly SpatialShape[] = [
  "cosmos",
  "city",
  "constellation",
  "brain",
  "galaxy",
  "radial",
  "tree",
  "mountains",
  "orbits",
  "meaning-map",
  "network-ring",
  "cells",
  "year-rings",
  "planets",
  "time-spiral",
];

export const SHAPE_LABELS: Record<SpatialShape, string> = {
  cosmos: "Neural cosmos",
  city: "Writing City",
  constellation: "Line constellation",
  brain: "Anatomical brain",
  galaxy: "Galaxy clusters",
  radial: "Radial hub",
  tree: "Tree",
  mountains: "Mountains",
  orbits: "Orbits",
  "meaning-map": "Meaning Map",
  "network-ring": "Network Ring",
  cells: "Cells",
  "year-rings": "Year Rings",
  planets: "Planets",
  "time-spiral": "Time Spiral",
};

export type SpatialParams = {
  /** 0..1 — lifts relationship arcs above the plane (cosmos / brain filaments). */
  routeHeight: number;
  /** 0..1 — atmosphere density (drives environment + dust in the canvas). */
  atmosphere: number;
  /** 0..1 — global node scale (0.6×..1.5×). */
  size: number;
  /** 0..1 — stardust: link particle speed/density in the canvas. */
  stardust: number;
  /** 0..1 — Writing City tower height. */
  towerHeight: number;
  /** 0..1 — Writing City street width (block spacing). */
  streetWidth: number;
  /** 0..1 — accent hue rotation (canvas hue-rotate filter). */
  hue: number;
  /** 0..1.6 — galaxy cluster spread; pinch gathers (→0) / explodes (→1.6). */
  spread: number;
};

export const DEFAULT_SPATIAL_PARAMS: SpatialParams = {
  routeHeight: 0.65,
  atmosphere: 0.7,
  size: 0.5,
  stardust: 0.45,
  towerHeight: 0.55,
  streetWidth: 0.5,
  hue: 0,
  spread: 1,
};

export type SpatialVec = { x: number; y: number; z: number };
export type LayoutNode = {
  id: string;
  kind: "core" | "world" | "record";
  world: string;
  preview?: boolean;
  parent?: string;
};

/** Deterministic 0..1 hash — stable across runs for the same (index, salt). */
export function hash01(index: number, salt: number): number {
  const s = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

const TAU = Math.PI * 2;
const sizeScale = (params: SpatialParams) => 0.6 + params.size * 0.9;

function fibonacciSphere(index: number, total: number, radius: number): SpatialVec {
  const t = total <= 1 ? 0 : index / (total - 1);
  const y = 1 - 2 * t;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = index * Math.PI * (3 - Math.sqrt(5));
  return { x: Math.cos(theta) * r * radius, y: y * radius, z: Math.sin(theta) * r * radius };
}

function groups(nodes: readonly LayoutNode[]): { core: LayoutNode[]; worlds: LayoutNode[]; records: LayoutNode[] } {
  return {
    core: nodes.filter((n) => n.kind === "core"),
    worlds: nodes.filter((n) => n.kind === "world"),
    records: nodes.filter((n) => n.kind === "record" && !n.preview),
  };
}

/** Neural cosmos: worlds become colored continents on a fibonaccisphere,
 * records cluster tightly around their continent. */
function layoutCosmos(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const { core, worlds, records } = groups(nodes);
  const s = sizeScale(params);
  const continents = new Map<string, SpatialVec>();
  worlds.forEach((w, i) => {
    const p = fibonacciSphere(i, Math.max(1, worlds.length), 168 * s);
    continents.set(w.world, p);
    out.set(w.id, p);
  });
  core.forEach((c) => out.set(c.id, { x: 0, y: 0, z: 0 }));
  const perWorld = new Map<string, number>();
  records.forEach((r, i) => {
    const base = continents.get(r.world) ?? { x: 0, y: 0, z: 0 };
    const local = perWorld.get(r.world) ?? 0;
    perWorld.set(r.world, local + 1);
    const puff = fibonacciSphere(local + 1, Math.max(6, 34), (26 + hash01(i, 7) * 26) * s);
    out.set(r.id, { x: base.x + puff.x, y: base.y * 0.92 + puff.y * 0.7, z: base.z + puff.z });
  });
  // Previews sit just outside their parent.
  for (const n of nodes) {
    if (!n.preview) continue;
    const p = n.parent ? out.get(n.parent) : undefined;
    if (p) out.set(n.id, { x: p.x + 30 * s, y: p.y + 14 * s, z: p.z + 18 * s });
  }
  return out;
}

/** Writing City: each world is a block; records rise as vertical towers of light. */
function layoutCity(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const { core, worlds, records } = groups(nodes);
  const s = sizeScale(params);
  const street = 120 + params.streetWidth * 150;
  const cols = Math.ceil(Math.sqrt(Math.max(1, worlds.length)));
  const anchors = new Map<string, SpatialVec>();
  worlds.forEach((w, i) => {
    const gx = (i % cols) - (cols - 1) / 2;
    const gz = Math.floor(i / cols) - (Math.ceil(worlds.length / cols) - 1) / 2;
    const p = { x: gx * street * s, y: 8, z: gz * street * s };
    anchors.set(w.world, p);
    out.set(w.id, p);
  });
  core.forEach((c) => out.set(c.id, { x: 0, y: 14, z: 0 }));
  const perWorld = new Map<string, number>();
  records.forEach((r, i) => {
    const base = anchors.get(r.world) ?? { x: 0, y: 0, z: 0 };
    const local = perWorld.get(r.world) ?? 0;
    perWorld.set(r.world, local + 1);
    const colsInBlock = 4;
    const cx = (local % colsInBlock) - (colsInBlock - 1) / 2;
    const cz = Math.floor(local / colsInBlock) % colsInBlock - 1.5;
    const lift = 16 + Math.floor(local / (colsInBlock * colsInBlock)) * (26 + params.towerHeight * 74)
      + hash01(i, 3) * params.towerHeight * 34;
    out.set(r.id, { x: base.x + cx * 15 * s, y: lift * s, z: base.z + cz * 15 * s });
  });
  for (const n of nodes) {
    if (!n.preview) continue;
    const p = n.parent ? out.get(n.parent) : undefined;
    if (p) out.set(n.id, { x: p.x + 16, y: p.y + 12, z: p.z + 10 });
  }
  return out;
}

/** Line constellation: a flat, star-chart lattice with depth shimmer. */
function layoutConstellation(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const s = sizeScale(params);
  const cols = Math.ceil(Math.sqrt(nodes.length * 1.6));
  nodes.forEach((n, i) => {
    if (n.kind === "core") {
      out.set(n.id, { x: 0, y: 0, z: 0 });
      return;
    }
    const col = i % cols;
    const row = Math.floor(i / cols);
    out.set(n.id, {
      x: (col - (cols - 1) / 2) * 44 * s + (hash01(i, 11) - 0.5) * 18,
      y: (hash01(i, 12) - 0.5) * 26 + Math.sin(i * 0.6) * 8,
      z: (row - 0.5) * 40 * s + (hash01(i, 13) - 0.5) * 22,
    });
  });
  return out;
}

/** Anatomical brain: two ellipsoid lobes, temporal sweep, brainstem column. */
function layoutBrain(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const { core, worlds, records } = groups(nodes);
  const s = sizeScale(params);
  core.forEach((c, i) => out.set(c.id, { x: (i - 0.5) * 8, y: -132 * s, z: 0 })); // brainstem base
  const total = worlds.length;
  worlds.forEach((w, i) => {
    const p = fibonacciSphere(i, Math.max(1, total), 1);
    // squash into a brain profile: wide hemispheres, flat-ish bottom
    out.set(w.id, {
      x: p.x * 128 * s,
      y: (p.y * 0.72 + 0.28) * 86 * s + 18 * s,
      z: p.z * 104 * s,
    });
  });
  const perWorld = new Map<string, number>();
  records.forEach((r, i) => {
    const local = perWorld.get(r.world) ?? 0;
    perWorld.set(r.world, local + 1);
    // fiber tracts: swirl from the stem outward into the lobe of their world
    const anchor = out.get(worlds.find((w) => w.world === r.world)?.id ?? "");
    const t = (local + 1) / 40;
    const swirl = local * 0.9;
    const stem = { x: Math.cos(swirl) * 10 * s, y: -118 * s + t * 46 * s, z: Math.sin(swirl) * 10 * s };
    out.set(r.id, {
      x: stem.x + (anchor ? anchor.x - stem.x : 0) * Math.min(1, t * 1.4) + Math.cos(swirl * 1.7) * 14 * s,
      y: stem.y + (anchor ? anchor.y - stem.y : 0) * Math.min(1, t * 1.4) + hash01(i, 5) * 12,
      z: stem.z + (anchor ? anchor.z - stem.z : 0) * Math.min(1, t * 1.4) + Math.sin(swirl * 1.7) * 14 * s,
    });
  });
  for (const n of nodes) {
    if (!n.preview) continue;
    const p = n.parent ? out.get(n.parent) : undefined;
    if (p) out.set(n.id, { x: p.x + 20, y: p.y + 10, z: p.z + 14 });
  }
  return out;
}

/** Galaxy clusters: one spiral arm per world; pinch gathers or explodes them. */
function layoutGalaxy(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const { core, worlds, records } = groups(nodes);
  const s = sizeScale(params);
  const spread = 0.35 + params.spread * 0.9;
  core.forEach((c) => out.set(c.id, { x: 0, y: 0, z: 0 }));
  const anchors = new Map<string, SpatialVec>();
  worlds.forEach((w, i) => {
    const arm = (i / Math.max(1, worlds.length)) * TAU;
    const r = (96 + hash01(i, 21) * 60) * spread * s;
    const p = { x: Math.cos(arm) * r, y: (hash01(i, 22) - 0.5) * 46, z: Math.sin(arm) * r };
    anchors.set(w.world, p);
    out.set(w.id, p);
  });
  const perWorld = new Map<string, number>();
  records.forEach((r, i) => {
    const base = anchors.get(r.world) ?? { x: 0, y: 0, z: 0 };
    const local = perWorld.get(r.world) ?? 0;
    perWorld.set(r.world, local + 1);
    const armAngle = local * 0.42 + hash01(i, 23) * 0.6;
    const pull = (24 + local * 4.5) * spread * s;
    out.set(r.id, {
      x: base.x + Math.cos(armAngle) * pull,
      y: base.y + (hash01(i, 24) - 0.5) * 30,
      z: base.z + Math.sin(armAngle) * pull,
    });
  });
  for (const n of nodes) {
    if (!n.preview) continue;
    const p = n.parent ? out.get(n.parent) : undefined;
    if (p) out.set(n.id, { x: p.x + 24, y: p.y + 8, z: p.z + 16 });
  }
  return out;
}

/** Radial hub-and-spoke: core → world ring → record ring. */
function layoutRadial(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const { core, worlds, records } = groups(nodes);
  const s = sizeScale(params);
  core.forEach((c) => out.set(c.id, { x: 0, y: 0, z: 0 }));
  worlds.forEach((w, i) => {
    const a = (i / Math.max(1, worlds.length)) * TAU - Math.PI / 2;
    out.set(w.id, { x: Math.cos(a) * 140 * s, y: 0, z: Math.sin(a) * 140 * s });
  });
  records.forEach((r, i) => {
    const wIdx = Math.max(0, worlds.findIndex((w) => w.world === r.world));
    const within = records.filter((x) => x.world === r.world);
    const local = within.findIndex((x) => x.id === r.id);
    const base = (wIdx / Math.max(1, worlds.length)) * TAU - Math.PI / 2;
    const a = base + ((local - (within.length - 1) / 2) / Math.max(1, within.length)) * (TAU / Math.max(3, worlds.length)) * 0.9;
    const r2 = (232 + (local % 3) * 16) * s;
    out.set(r.id, { x: Math.cos(a) * r2, y: (hash01(i, 31) - 0.5) * 20, z: Math.sin(a) * r2 });
  });
  return out;
}

/** Tree: hierarchy by parent/world, top-down. */
function layoutTree(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const s = sizeScale(params);
  const { core, worlds, records } = groups(nodes);
  core.forEach((c) => out.set(c.id, { x: 0, y: 176 * s, z: 0 }));
  const cols = Math.ceil(Math.sqrt(Math.max(1, worlds.length)));
  const wIndex = new Map<string, number>();
  worlds.forEach((w, i) => {
    wIndex.set(w.world, i);
    const gx = (i % cols) - (cols - 1) / 2;
    out.set(w.id, { x: gx * 96 * s, y: 64 * s, z: (Math.floor(i / cols) - 0.5) * 70 * s });
  });
  const perWorld = new Map<string, number>();
  records.forEach((r, i) => {
    const local = perWorld.get(r.world) ?? 0;
    perWorld.set(r.world, local + 1);
    const anchor = out.get(worlds.find((w) => w.world === r.world)?.id ?? "") ?? { x: 0, y: 0, z: 0 };
    const row = Math.floor(local / 5);
    const col = (local % 5) - 2;
    out.set(r.id, { x: anchor.x + col * 30 * s, y: anchor.y - 58 * s - row * 40 * s, z: anchor.z + (hash01(i, 41) - 0.5) * 24 });
  });
  return out;
}

/** Mountains: a ridge heightmap — world mass drives peak height. */
function layoutMountains(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const s = sizeScale(params);
  const { core, worlds, records } = groups(nodes);
  core.forEach((c) => out.set(c.id, { x: 0, y: 30, z: 0 }));
  const cols = Math.max(4, Math.ceil(Math.sqrt(worlds.length * 2.4)));
  const peaks = new Map<string, SpatialVec>();
  worlds.forEach((w, i) => {
    const gx = (i % cols) - (cols - 1) / 2;
    const gz = Math.floor(i / cols);
    const peak = { x: gx * 86 * s, y: 40 * s + hash01(i, 51) * 90 * s, z: gz * 74 * s - 70 };
    peaks.set(w.world, peak);
    out.set(w.id, peak);
  });
  const perWorld = new Map<string, number>();
  records.forEach((r, i) => {
    const local = perWorld.get(r.world) ?? 0;
    perWorld.set(r.world, local + 1);
    const peak = peaks.get(r.world) ?? { x: 0, y: 0, z: 0 };
    const fall = 8 + local * 7;
    out.set(r.id, {
      x: peak.x + (hash01(i, 52) - 0.5) * fall * 3,
      y: Math.max(4, peak.y - local * 7 * s) * s,
      z: peak.z + (hash01(i, 53) - 0.5) * fall * 2,
    });
  });
  return out;
}

/** Orbits: concentric tilted rings, one per world, records riding their ring. */
function layoutOrbits(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const s = sizeScale(params);
  const { core, worlds, records } = groups(nodes);
  core.forEach((c) => out.set(c.id, { x: 0, y: 0, z: 0 }));
  const ringOf = new Map<string, { r: number; tilt: number; phase: number }>();
  worlds.forEach((w, i) => {
    const ring = { r: (76 + i * 30) * s, tilt: (hash01(i, 61) - 0.5) * 0.7, phase: hash01(i, 62) * TAU };
    ringOf.set(w.world, ring);
    out.set(w.id, { x: Math.cos(ring.phase) * ring.r, y: Math.sin(ring.phase) * ring.r * Math.sin(ring.tilt), z: Math.sin(ring.phase) * ring.r * Math.cos(ring.tilt) });
  });
  const perWorld = new Map<string, number>();
  records.forEach((r) => {
    const local = perWorld.get(r.world) ?? 0;
    perWorld.set(r.world, local + 1);
    const ring = ringOf.get(r.world) ?? { r: 150 * s, tilt: 0, phase: 0 };
    const a = ring.phase + (local + 1) * (TAU / 14);
    out.set(r.id, { x: Math.cos(a) * ring.r, y: Math.sin(a) * ring.r * Math.sin(ring.tilt), z: Math.sin(a) * ring.r * Math.cos(ring.tilt) });
  });
  return out;
}

/** Meaning Map: semantic continents — tighter, softer clusters than cosmos. */
function layoutMeaningMap(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const s = sizeScale(params);
  const { core, worlds, records } = groups(nodes);
  core.forEach((c) => out.set(c.id, { x: 0, y: 0, z: 0 }));
  const anchors = new Map<string, SpatialVec>();
  worlds.forEach((w, i) => {
    const p = fibonacciSphere(i, Math.max(1, worlds.length), 112 * s);
    anchors.set(w.world, p);
    out.set(w.id, p);
  });
  const perWorld = new Map<string, number>();
  records.forEach((r, i) => {
    const local = perWorld.get(r.world) ?? 0;
    perWorld.set(r.world, local + 1);
    const base = anchors.get(r.world) ?? { x: 0, y: 0, z: 0 };
    const a = hash01(i, 71) * TAU;
    const d = (14 + Math.sqrt(local + 1) * 13) * s;
    out.set(r.id, { x: base.x + Math.cos(a) * d, y: base.y + (hash01(i, 72) - 0.5) * 34, z: base.z + Math.sin(a) * d });
  });
  return out;
}

/** Network Ring: one grand circle — worlds anchor, records flow between them. */
function layoutNetworkRing(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const s = sizeScale(params);
  const { core, worlds, records } = groups(nodes);
  core.forEach((c) => out.set(c.id, { x: 0, y: 0, z: 0 }));
  const order: LayoutNode[] = [];
  const perWorld = new Map<string, LayoutNode[]>();
  for (const r of records) {
    const list = perWorld.get(r.world) ?? [];
    list.push(r);
    perWorld.set(r.world, list);
  }
  worlds.forEach((w) => {
    order.push(w);
    const list = perWorld.get(w.world) ?? [];
    const half = Math.floor(list.length / 2);
    order.push(...list.slice(0, half));
  });
  worlds.forEach((w) => {
    const list = perWorld.get(w.world) ?? [];
    order.push(...list.slice(Math.floor(list.length / 2)));
  });
  order.forEach((n, i) => {
    const a = (i / Math.max(1, order.length)) * TAU - Math.PI / 2;
    const r = (n.kind === "world" ? 210 : 176 + (hash01(i, 81) - 0.5) * 26) * s;
    out.set(n.id, { x: Math.cos(a) * r, y: Math.sin(a) * r * 0.62, z: (hash01(i, 82) - 0.5) * 40 });
  });
  return out;
}

/** Cells: hex-packed blobs, one cell per world. */
function layoutCells(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const s = sizeScale(params);
  const { core, worlds, records } = groups(nodes);
  core.forEach((c) => out.set(c.id, { x: 0, y: 0, z: 0 }));
  const hex = (i: number) => {
    const col = i % 5;
    const row = Math.floor(i / 5);
    return { x: (col + (row % 2) * 0.5 - 2) * 132 * s, z: (row - 1.2) * 114 * s };
  };
  const centers = new Map<string, SpatialVec>();
  worlds.forEach((w, i) => {
    const h = hex(i);
    const p = { x: h.x, y: 0, z: h.z };
    centers.set(w.world, p);
    out.set(w.id, p);
  });
  const perWorld = new Map<string, number>();
  records.forEach((r, i) => {
    const local = perWorld.get(r.world) ?? 0;
    perWorld.set(r.world, local + 1);
    const c = centers.get(r.world) ?? { x: 0, y: 0, z: 0 };
    const a = (local / 8) * TAU + hash01(i, 91);
    const d = (16 + (local % 3) * 16) * s;
    out.set(r.id, { x: c.x + Math.cos(a) * d, y: (hash01(i, 92) - 0.5) * 22, z: c.z + Math.sin(a) * d });
  });
  return out;
}

/** Year Rings: concentric growth rings — inner worlds, outer records. */
function layoutYearRings(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const s = sizeScale(params);
  const { core, worlds, records } = groups(nodes);
  core.forEach((c) => out.set(c.id, { x: 0, y: 0, z: 0 }));
  worlds.forEach((w, i) => {
    const a = (i / Math.max(1, worlds.length)) * TAU;
    const r = (72 + (i % 3) * 14) * s;
    out.set(w.id, { x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r });
  });
  records.forEach((r, i) => {
    const wIdx = Math.max(0, worlds.findIndex((w) => w.world === r.world));
    const within = records.filter((x) => x.world === r.world);
    const local = within.findIndex((x) => x.id === r.id);
    const a = (wIdx / Math.max(1, worlds.length)) * TAU + (local + 1) * 0.2;
    const ring = 128 + Math.floor(local / 6) * 34;
    out.set(r.id, { x: Math.cos(a) * ring * s, y: (hash01(i, 101) - 0.5) * 14, z: Math.sin(a) * ring * s });
  });
  return out;
}

/** Planets: a sun at the core, worlds in orbit, records as moons. */
function layoutPlanets(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const s = sizeScale(params);
  const { core, worlds, records } = groups(nodes);
  core.forEach((c) => out.set(c.id, { x: 0, y: 0, z: 0 }));
  const moons = new Map<string, SpatialVec>();
  worlds.forEach((w, i) => {
    const a = (i / Math.max(1, worlds.length)) * TAU;
    const r = (92 + (i % 4) * 36) * s;
    const p = { x: Math.cos(a) * r, y: Math.sin(a * 2) * 18, z: Math.sin(a) * r };
    moons.set(w.world, p);
    out.set(w.id, p);
  });
  const perWorld = new Map<string, number>();
  records.forEach((r, i) => {
    const local = perWorld.get(r.world) ?? 0;
    perWorld.set(r.world, local + 1);
    const p = moons.get(r.world) ?? { x: 0, y: 0, z: 0 };
    const a = local * 2.4;
    const d = 20 + (local % 4) * 9;
    out.set(r.id, { x: p.x + Math.cos(a) * d, y: p.y + (hash01(i, 111) - 0.5) * 16, z: p.z + Math.sin(a) * d });
  });
  return out;
}

/** Time Spiral: a rising helix along the directory order. */
function layoutTimeSpiral(nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const out = new Map<string, SpatialVec>();
  const s = sizeScale(params);
  const ordered = [...nodes].sort((a, b) => (a.kind === b.kind ? a.id.localeCompare(b.id) : a.kind === "core" ? -1 : b.kind === "core" ? 1 : a.kind === "world" ? -1 : 1));
  ordered.forEach((n, i) => {
    const a = i * 0.58;
    const r = (n.kind === "core" ? 0 : n.kind === "world" ? 96 : 150) * s;
    out.set(n.id, { x: Math.cos(a) * r, y: -150 * s + i * (300 * s / Math.max(1, ordered.length)), z: Math.sin(a) * r });
  });
  return out;
}

const LAYOUTS: Record<SpatialShape, (nodes: readonly LayoutNode[], params: SpatialParams) => Map<string, SpatialVec>> = {
  cosmos: layoutCosmos,
  city: layoutCity,
  constellation: layoutConstellation,
  brain: layoutBrain,
  galaxy: layoutGalaxy,
  radial: layoutRadial,
  tree: layoutTree,
  mountains: layoutMountains,
  orbits: layoutOrbits,
  "meaning-map": layoutMeaningMap,
  "network-ring": layoutNetworkRing,
  cells: layoutCells,
  "year-rings": layoutYearRings,
  planets: layoutPlanets,
  "time-spiral": layoutTimeSpiral,
};

/** Compute positions for a shape. Every node id in the input gets a position. */
export function spatialLayout(shape: SpatialShape, nodes: readonly LayoutNode[], params: SpatialParams): Map<string, SpatialVec> {
  const layout = LAYOUTS[shape] ?? LAYOUTS.cosmos;
  const result = layout(nodes, params);
  // Safety net: never leave a node without a position (and never emit NaN).
  nodes.forEach((n, i) => {
    const p = result.get(n.id);
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
      result.set(n.id, fibonacciSphere(i, Math.max(1, nodes.length), 140));
    }
  });
  // Global gather/explode — pinch, ctrl-scroll and −/= scale the whole scene
  // around its centre. Neutral (factor 1) at the default spread of 1, so the
  // resting layout is byte-identical to the un-scaled one.
  if (params.spread !== 1) {
    const factor = 0.35 + params.spread * 0.65;
    for (const [id, p] of result) {
      result.set(id, { x: p.x * factor, y: p.y * factor, z: p.z * factor });
    }
  }
  return result;
}

export function shapeIndex(shape: SpatialShape): number {
  const i = SHAPES.indexOf(shape);
  return i < 0 ? 0 : i;
}
export function nextShape(shape: SpatialShape): SpatialShape {
  return SHAPES[(shapeIndex(shape) + 1) % SHAPES.length];
}
export function prevShape(shape: SpatialShape): SpatialShape {
  return SHAPES[(shapeIndex(shape) - 1 + SHAPES.length) % SHAPES.length];
}

export const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** Interpolate two position maps at t∈[0,1] (eased by the caller). */
export function interpolatePositions(
  from: ReadonlyMap<string, SpatialVec>,
  to: ReadonlyMap<string, SpatialVec>,
  t: number,
): Map<string, SpatialVec> {
  if (t <= 0) {
    const start = new Map<string, SpatialVec>();
    for (const [id, p] of to) start.set(id, from.get(id) ?? p);
    return start;
  }
  if (t >= 1) return new Map(to);
  const out = new Map<string, SpatialVec>();
  for (const [id, b] of to) {
    const a = from.get(id) ?? b;
    out.set(id, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
  }
  return out;
}

/** Slider value helpers — each slider must visibly change the picture. */
export function nodeScaleFromParams(params: SpatialParams): number {
  return 0.6 + params.size * 0.9;
}
export function routeLiftFromParams(params: SpatialParams): number {
  return 6 + params.routeHeight * 46;
}
export function particleSpeedFromParams(params: SpatialParams): number {
  return 4200 - params.stardust * 3200; // ms per loop — higher stardust = faster flow
}
export function hueRotateDeg(params: SpatialParams): number {
  return Math.round(params.hue * 360);
}
