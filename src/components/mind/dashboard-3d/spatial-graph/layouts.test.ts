import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SPATIAL_PARAMS,
  SHAPES,
  SHAPE_LABELS,
  VIEW_PRESETS,
  easeInOutCubic,
  hash01,
  interpolatePositions,
  nextShape,
  particleSpeedFromParams,
  prevShape,
  routeLiftFromParams,
  spatialLayout,
  type LayoutNode,
  type SpatialShape,
} from "./layouts.ts";

const nodes: LayoutNode[] = [
  { id: "nexus", kind: "core", world: "nexus" },
  ...["agents", "finance", "build", "knowledge", "trading"].map((w) => ({ id: w, kind: "world" as const, world: w })),
  ...Array.from({ length: 40 }, (_, i) => ({
    id: `rec:${i}`,
    kind: "record" as const,
    world: ["agents", "finance", "build", "knowledge", "trading"][i % 5],
    parent: ["agents", "finance", "build", "knowledge", "trading"][i % 5],
    preview: i % 9 === 0,
  })),
];

describe("spatial graph layouts", () => {
  it("exposes the ten reference presets and a labelled full cycle", () => {
    assert.equal(VIEW_PRESETS.length, 10);
    assert.ok(SHAPES.length >= 15);
    for (const shape of SHAPES) assert.ok(SHAPE_LABELS[shape], `missing label for ${shape}`);
    for (const preset of VIEW_PRESETS) assert.ok(SHAPES.includes(preset));
  });

  it("every shape positions every node with finite coordinates", () => {
    for (const shape of SHAPES) {
      const result = spatialLayout(shape, nodes, DEFAULT_SPATIAL_PARAMS);
      assert.equal(result.size, nodes.length, `${shape} missing positions`);
      for (const n of nodes) {
        const p = result.get(n.id);
        assert.ok(p, `${shape} missing ${n.id}`);
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), `${shape}/${n.id} NaN`);
      }
    }
  });

  it("is deterministic across runs (no Math.random in layouts)", () => {
    for (const shape of SHAPES) {
      const a = spatialLayout(shape, nodes, DEFAULT_SPATIAL_PARAMS);
      const b = spatialLayout(shape, nodes, DEFAULT_SPATIAL_PARAMS);
      for (const n of nodes) assert.deepEqual(a.get(n.id), b.get(n.id), `${shape}/${n.id} drifted`);
    }
  });

  it("keeps the core at the heart of radial and cosmos scenes", () => {
    for (const shape of ["radial", "cosmos", "galaxy"] as SpatialShape[]) {
      const p = spatialLayout(shape, nodes, DEFAULT_SPATIAL_PARAMS).get("nexus");
      assert.ok(p && Math.hypot(p.x, p.y, p.z) < 1, `${shape} core not centered`);
    }
  });

  it("Writing City raises towers with towerHeight and widens with streetWidth", () => {
    const low = spatialLayout("city", nodes, { ...DEFAULT_SPATIAL_PARAMS, towerHeight: 0, streetWidth: 0 });
    const high = spatialLayout("city", nodes, { ...DEFAULT_SPATIAL_PARAMS, towerHeight: 1, streetWidth: 1 });
    const maxY = (m: Map<string, { y: number }>) => Math.max(...[...m.values()].map((p) => p.y));
    assert.ok(maxY(high) > maxY(low) + 30, "towerHeight did not raise towers");
    const spreadX = (m: Map<string, { x: number }>) => Math.max(...[...m.values()].map((p) => Math.abs(p.x)));
    assert.ok(spreadX(high) > spreadX(low), "streetWidth did not widen blocks");
  });

  it("galaxy pinch gathers (spread→0) and explodes (spread→1.6)", () => {
    const gathered = spatialLayout("galaxy", nodes, { ...DEFAULT_SPATIAL_PARAMS, spread: 0 });
    const exploded = spatialLayout("galaxy", nodes, { ...DEFAULT_SPATIAL_PARAMS, spread: 1.6 });
    const radius = (m: Map<string, { x: number; z: number }>) =>
      Math.max(...[...m.entries()].filter(([id]) => id !== "nexus").map(([, p]) => Math.hypot(p.x, p.z)));
    assert.ok(radius(gathered) < radius(exploded), "gather/explode did not change cluster radius");
  });

  it("spread gathers and explodes every shape around its centre (neutral at 1)", () => {
    const base = spatialLayout("radial", nodes, DEFAULT_SPATIAL_PARAMS);
    const gathered = spatialLayout("radial", nodes, { ...DEFAULT_SPATIAL_PARAMS, spread: 0 });
    const exploded = spatialLayout("radial", nodes, { ...DEFAULT_SPATIAL_PARAMS, spread: 1.6 });
    const radiusOf = (m: Map<string, { x: number; y: number; z: number }>) =>
      Math.max(...[...m.entries()].filter(([id]) => id !== "nexus").map(([, p]) => Math.hypot(p.x, p.y, p.z)));
    assert.ok(radiusOf(gathered) < radiusOf(base), "spread=0 must gather");
    assert.ok(radiusOf(base) < radiusOf(exploded), "spread=1.6 must explode");
    const neutral = spatialLayout("radial", nodes, { ...DEFAULT_SPATIAL_PARAMS, spread: 1 });
    for (const id of base.keys()) {
      assert.deepEqual(neutral.get(id), base.get(id), "spread=1 must stay byte-identical");
    }
  });

  it("shape cycling wraps and stays within the catalogue", () => {
    let s: SpatialShape = "cosmos";
    for (let i = 0; i < SHAPES.length; i++) s = nextShape(s);
    assert.equal(s, "cosmos");
    assert.equal(prevShape("cosmos"), SHAPES[SHAPES.length - 1]);
    for (const shape of SHAPES) assert.ok(SHAPES.includes(nextShape(shape)));
  });

  it("morph interpolation hits both endpoints exactly", () => {
    const from = spatialLayout("cosmos", nodes, DEFAULT_SPATIAL_PARAMS);
    const to = spatialLayout("city", nodes, DEFAULT_SPATIAL_PARAMS);
    const start = interpolatePositions(from, to, 0);
    const end = interpolatePositions(from, to, 1);
    for (const n of nodes) {
      assert.deepEqual(start.get(n.id), from.get(n.id));
      assert.deepEqual(end.get(n.id), to.get(n.id));
    }
    assert.equal(easeInOutCubic(0), 0);
    assert.equal(easeInOutCubic(1), 1);
    assert.ok(easeInOutCubic(0.5) > 0.49 && easeInOutCubic(0.5) < 0.51);
  });

  it("sliders produce monotonic visual parameters", () => {
    assert.ok(routeLiftFromParams({ ...DEFAULT_SPATIAL_PARAMS, routeHeight: 1 }) > routeLiftFromParams({ ...DEFAULT_SPATIAL_PARAMS, routeHeight: 0 }));
    assert.ok(particleSpeedFromParams({ ...DEFAULT_SPATIAL_PARAMS, stardust: 1 }) < particleSpeedFromParams({ ...DEFAULT_SPATIAL_PARAMS, stardust: 0 }));
    assert.equal(hash01(3, 7), hash01(3, 7));
    assert.ok(hash01(3, 7) >= 0 && hash01(3, 7) < 1);
  });
});
