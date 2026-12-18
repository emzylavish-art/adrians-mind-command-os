/** Writing City light-trail towers + floor grid (reference frame t019):
 * every real node becomes a fountain of colored points streaming up from the
 * dark grid floor to its live position — trails follow morphs frame-by-frame. */
import * as T from "three";

export const TRAIL_MAX = 4096;

export type CityNodeInput = { id: string; color: string };

export type TrailSeed = {
  nodeId: string;
  ang: number;
  rad: number;
  frac: number;
  speed: number;
  scale: number;
};

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function trailPerNode(nodeCount: number): number {
  if (nodeCount <= 0) return 0;
  return Math.max(16, Math.min(64, Math.floor(900 / nodeCount)));
}

/** Deterministic stream seeds: angle/radius around the node column,
 * frac = height fraction at t=0, speed = upward cycles per second. */
export function cityTrailSeeds(
  nodes: readonly CityNodeInput[],
  perNode: number,
  seed: number,
): TrailSeed[] {
  const rand = mulberry32(seed >>> 0);
  const out: TrailSeed[] = [];
  for (const n of nodes) {
    for (let i = 0; i < perNode; i++) {
      out.push({
        nodeId: n.id,
        ang: rand() * Math.PI * 2,
        rad: 1.5 + rand() * 6.5,
        frac: rand(),
        speed: 0.05 + rand() * 0.12,
        scale: 0.5 + rand() * 0.9,
      });
      if (out.length >= TRAIL_MAX) return out;
    }
  }
  return out;
}

export type SpatialCityHandle = {
  group: T.Group;
  rebuild: (nodes: readonly CityNodeInput[]) => void;
  sync: (
    positions: ReadonlyMap<string, { x: number; y: number; z: number }>,
    tSeconds: number,
    speedScale: number,
    visible: boolean,
  ) => void;
  dispose: () => void;
};

const FLOOR_Y = -2;

export function createSpatialCity(scene: T.Scene, seed = 11): SpatialCityHandle {
  const group = new T.Group();
  group.visible = false;

  const geo = new T.BufferGeometry();
  const posAttr = new T.BufferAttribute(new Float32Array(TRAIL_MAX * 3), 3);
  const colAttr = new T.BufferAttribute(new Float32Array(TRAIL_MAX * 3), 3);
  posAttr.setUsage(T.DynamicDrawUsage);
  geo.setAttribute("position", posAttr);
  geo.setAttribute("color", colAttr);
  const mat = new T.PointsMaterial({
    size: 2.4,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    opacity: 0.92,
    blending: T.AdditiveBlending,
    depthWrite: false,
  });
  const points = new T.Points(geo, mat);
  points.frustumCulled = false;
  group.add(points);

  // Dark grid floor with a faint architectural glow (reference t019).
  const gridMat = new T.LineBasicMaterial({ color: 0x1b3a66, transparent: true, opacity: 0.55 });
  let grid: T.LineSegments | null = null;

  let seeds: TrailSeed[] = [];
  let colorIdx = new Map<string, T.Color>();

  const rebuildGrid = (extent: number) => {
    if (grid) {
      grid.geometry.dispose();
      group.remove(grid);
      grid = null;
    }
    const step = 26;
    const n = Math.max(4, Math.min(24, Math.ceil(extent / step)));
    const half = n * step;
    const verts: number[] = [];
    for (let i = -n; i <= n; i++) {
      verts.push(i * step, FLOOR_Y, -half, i * step, FLOOR_Y, half);
      verts.push(-half, FLOOR_Y, i * step, half, FLOOR_Y, i * step);
    }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(verts, 3));
    grid = new T.LineSegments(g, gridMat);
    grid.frustumCulled = false;
    group.add(grid);
  };

  const rebuild = (nodes: readonly CityNodeInput[]) => {
    seeds = cityTrailSeeds(nodes, trailPerNode(nodes.length), seed + nodes.length * 17);
    colorIdx = new Map(nodes.map((n) => [n.id, new T.Color(n.color)]));
    rebuildGrid(160); // extent refines itself from live positions on sync
    geo.setDrawRange(0, seeds.length);
  };

  let gridExtent = 0;
  const sync: SpatialCityHandle["sync"] = (positions, t, speedScale, visible) => {
    group.visible = visible && seeds.length > 0;
    if (!group.visible) return;
    let maxR = 120;
    const arr = posAttr.array as Float32Array;
    const col = colAttr.array as Float32Array;
    for (let i = 0; i < seeds.length; i++) {
      const s = seeds[i]!;
      const p = positions.get(s.nodeId);
      if (!p) {
        arr[i * 3 + 1] = -9999;
        continue;
      }
      const top = Math.max(p.y, FLOOR_Y + 4);
      const frac = (s.frac + t * s.speed * speedScale) % 1;
      const taper = 1 - frac * 0.35;
      const x = p.x + Math.cos(s.ang) * s.rad * taper;
      const z = p.z + Math.sin(s.ang) * s.rad * taper;
      const y = FLOOR_Y + (top - FLOOR_Y) * frac;
      arr[i * 3] = x;
      arr[i * 3 + 1] = y;
      arr[i * 3 + 2] = z;
      const c = colorIdx.get(s.nodeId);
      if (c) {
        const fade = 0.35 + 0.65 * (1 - frac);
        col[i * 3] = c.r * fade;
        col[i * 3 + 1] = c.g * fade;
        col[i * 3 + 2] = c.b * fade;
      }
      const r2 = x * x + z * z;
      if (r2 > maxR * maxR) maxR = Math.sqrt(r2);
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    const rounded = Math.ceil(maxR / 60) * 60;
    if (rounded !== gridExtent) {
      gridExtent = rounded;
      rebuildGrid(rounded);
    }
  };

  const dispose = () => {
    group.removeFromParent();
    geo.dispose();
    mat.dispose();
    gridMat.dispose();
    if (grid) grid.geometry.dispose();
  };

  scene.add(group);
  return { group, rebuild, sync, dispose };
}
