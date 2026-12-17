/** Spatial brain — decorative fiber tracts that give the anatomical shape
 * the reference scene's luminous strand look. Curves are deterministic
 * (seeded mulberry32, no Math.random); sync() anchors the whole tract
 * bundle to the live node cloud so it travels with the morph instead of
 * detach from it. Purely additive art — it carries no data of its own. */
import * as T from "three";

/** Vivid tract palette echoing the reference's blue/green/purple strands. */
export const FIBER_PALETTE = [
  "#22d3ee",
  "#34d399",
  "#60a5fa",
  "#a78bfa",
  "#f472b6",
  "#fbbf24",
] as const;

export type BrainFiber = {
  points: readonly { x: number; y: number; z: number }[];
  color: string;
  radius: number;
  kind: "cortical" | "stem";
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

/** Deterministic tracts in unit space (envelope ≈ ±1, squashed
 * hemisphere + descending brainstem column). */
export function brainFiberCurves(count = 30, seed = 21): BrainFiber[] {
  const rand = mulberry32(seed >>> 0);
  const out: BrainFiber[] = [];
  const cortical = Math.max(0, count - 4);
  const surface = (az: number, el: number, dip: number) => ({
    x: Math.cos(az) * Math.cos(el) * dip,
    y: Math.max(-0.18, Math.sin(el) * 0.74 + 0.26),
    z: Math.sin(az) * Math.cos(el) * 0.86 * dip,
  });
  for (let i = 0; i < cortical; i++) {
    const az1 = rand() * Math.PI * 2;
    const el1 = -0.3 + rand() * 1.75;
    const az2 = az1 + (0.7 + rand() * 1.9) * (rand() < 0.5 ? -1 : 1);
    const el2 = -0.3 + rand() * 1.75;
    const elMid = (el1 + el2) / 2;
    out.push({
      points: [
        surface(az1, el1, 1),
        surface(az1 + (az2 - az1) * 0.33, elMid + 0.18, 0.94),
        surface(az1 + (az2 - az1) * 0.66, elMid + 0.12, 0.9),
        surface(az2, el2, 1),
      ],
      color: FIBER_PALETTE[i % FIBER_PALETTE.length]!,
      radius: 0.006 + rand() * 0.012,
      kind: "cortical",
    });
  }
  for (let i = 0; i < 4; i++) {
    const sway = (rand() - 0.5) * 0.16;
    out.push({
      points: [
        { x: sway * 0.4, y: -0.42, z: 0.24 },
        { x: sway, y: -0.62, z: 0.3 + i * 0.02 },
        { x: sway * 1.6, y: -0.82, z: 0.34 },
        { x: sway * 2.2, y: -1.02, z: 0.38 + i * 0.015 },
      ],
      color: FIBER_PALETTE[(i + 2) % FIBER_PALETTE.length]!,
      radius: 0.014 + i * 0.004,
      kind: "stem",
    });
  }
  return out;
}

export type SpatialBrainHandle = {
  group: T.Group;
  sync: (
    positions: ReadonlyMap<string, { x: number; y: number; z: number }>,
    visible: boolean,
  ) => void;
  dispose: () => void;
};

export function createSpatialBrain(scene: T.Scene, seed = 21): SpatialBrainHandle {
  const group = new T.Group();
  group.visible = false;
  const disposables: Array<{ dispose(): void }> = [];
  for (const fiber of brainFiberCurves(30, seed)) {
    const curve = new T.CatmullRomCurve3(fiber.points.map((p) => new T.Vector3(p.x, p.y, p.z)));
    const geo = new T.TubeGeometry(curve, 24, fiber.radius, 5, false);
    const mat = new T.MeshBasicMaterial({
      color: fiber.color,
      transparent: true,
      opacity: fiber.kind === "stem" ? 0.75 : 0.6,
      blending: T.AdditiveBlending,
      depthWrite: false,
    });
    group.add(new T.Mesh(geo, mat));
    disposables.push(geo, mat);
  }
  const sync: SpatialBrainHandle["sync"] = (positions, visible) => {
    if (!visible || positions.size === 0) {
      group.visible = false;
      return;
    }
    let cx = 0,
      cy = 0,
      cz = 0,
      n = 0;
    for (const p of positions.values()) {
      cx += p.x;
      cy += p.y;
      cz += p.z;
      n++;
    }
    cx /= n;
    cy /= n;
    cz /= n;
    let maxR = 1;
    for (const p of positions.values()) {
      maxR = Math.max(maxR, Math.hypot(p.x - cx, p.y - cy, p.z - cz));
    }
    group.position.set(cx, cy, cz);
    group.scale.setScalar(maxR * 1.12);
    group.visible = true;
  };
  const dispose = () => {
    group.removeFromParent();
    for (const d of disposables) d.dispose();
  };
  scene.add(group);
  return { group, sync, dispose };
}
