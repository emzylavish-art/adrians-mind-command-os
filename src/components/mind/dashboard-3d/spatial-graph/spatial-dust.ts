/** Spatial dust — bloomed particle continents that hug the real nodes.
 * Seeds are deterministic (no Math.random) so layouts stay reproducible;
 * sync() reads live node positions every frame, so the clouds travel with
 * the morph instead of detach from it. */
import * as T from "three";

export const DUST_INSTANCE_MAX = 4096;

export type DustNodeInput = { id: string; color: string };

export type ContinentSeed = {
  nodeId: string;
  ox: number;
  oy: number;
  oz: number;
  scale: number;
  phase: number;
  speed: number;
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

/** Instances per node, capped so the whole field fits DUST_INSTANCE_MAX. */
export function dustPerNode(nodeCount: number): number {
  if (nodeCount <= 0) return 0;
  return Math.max(60, Math.min(260, Math.floor(3400 / nodeCount)));
}

/** Deterministic cloud offsets around each node (wide in x/z, flatter in y). */
export function continentSeeds(
  nodes: readonly DustNodeInput[],
  perNode: number,
  seed: number,
): ContinentSeed[] {
  const rand = mulberry32(seed >>> 0);
  const out: ContinentSeed[] = [];
  for (const n of nodes) {
    for (let i = 0; i < perNode; i++) {
      const g = () => (rand() + rand() + rand() - 1.5) * 0.8;
      const r = 9 + rand() * 26;
      out.push({
        nodeId: n.id,
        ox: g() * r,
        oy: g() * r * 0.5,
        oz: g() * r,
        scale: 0.36 + rand() * 1.3,
        phase: rand() * Math.PI * 2,
        speed: 0.18 + rand() * 0.5,
      });
      if (out.length >= DUST_INSTANCE_MAX) return out;
    }
  }
  return out;
}

export type SpatialDustHandle = {
  mesh: T.InstancedMesh;
  rebuild: (nodes: readonly DustNodeInput[]) => void;
  sync: (
    positions: ReadonlyMap<string, { x: number; y: number; z: number }>,
    tSeconds: number,
    baseScale: number,
    visible: boolean,
  ) => void;
  dispose: () => void;
};

export function createSpatialDust(scene: T.Scene, seed = 7): SpatialDustHandle {
  const geo = new T.SphereGeometry(1, 5, 4);
  const mat = new T.MeshBasicMaterial({
    transparent: true,
    opacity: 0.9,
    blending: T.AdditiveBlending,
    depthWrite: false,
  });
  // Slight overdrive so additive sparkles read through the bloom pass the
  // way the reference scene's node field does (values >1 are fine pre-tonemap).
  mat.color.setRGB(1.18, 1.18, 1.18);
  const mesh = new T.InstancedMesh(geo, mat, DUST_INSTANCE_MAX);
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.visible = false;
  let seeds: ContinentSeed[] = [];
  const dummy = new T.Object3D();
  const color = new T.Color();
  const white = new T.Color("#ffffff");

  const rebuild = (nodes: readonly DustNodeInput[]) => {
    seeds = continentSeeds(nodes, dustPerNode(nodes.length), seed + nodes.length * 31);
    mesh.count = Math.min(seeds.length, DUST_INSTANCE_MAX);
    const rand = mulberry32(seed ^ 0x9e37);
    for (let i = 0; i < mesh.count; i++) {
      color.set(nodes.find((n) => n.id === seeds[i]!.nodeId)?.color ?? "#7aa2ff");
      // deterministic sparkle variance: some instances lean white
      color.lerp(white, rand() * 0.45);
      mesh.setColorAt(i, color);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  };

  const sync: SpatialDustHandle["sync"] = (positions, t, baseScale, visible) => {
    mesh.visible = visible && mesh.count > 0;
    if (!mesh.visible) return;
    for (let i = 0; i < mesh.count; i++) {
      const s = seeds[i]!;
      const p = positions.get(s.nodeId);
      if (!p) {
        dummy.position.set(0, -9999, 0);
        dummy.scale.setScalar(0.001);
      } else {
        const wob = Math.sin(t * s.speed + s.phase);
        dummy.position.set(p.x + s.ox + wob * 1.4, p.y + s.oy + Math.cos(t * s.speed * 0.8 + s.phase) * 1.1, p.z + s.oz);
        dummy.scale.setScalar(Math.max(0.06, s.scale * baseScale * (0.72 + 0.28 * Math.sin(t * 1.3 + s.phase))));
      }
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };

  const dispose = () => {
    mesh.removeFromParent();
    geo.dispose();
    mat.dispose();
  };

  scene.add(mesh);
  return { mesh, rebuild, sync, dispose };
}
