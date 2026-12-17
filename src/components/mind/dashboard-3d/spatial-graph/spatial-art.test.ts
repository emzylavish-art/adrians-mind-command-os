// Spatial art seeds — deterministic particle continents and city trails.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { continentSeeds, dustPerNode, DUST_INSTANCE_MAX, type DustNodeInput } from "./spatial-dust.ts";
import { cityTrailSeeds, trailPerNode, TRAIL_MAX, type CityNodeInput } from "./spatial-city.ts";

const dustNodes: DustNodeInput[] = [
  { id: "nexus", color: "#8b5cf6" },
  { id: "agents", color: "#22d3ee" },
  { id: "trading", color: "#34d399" },
];
const cityNodes: CityNodeInput[] = dustNodes;

describe("spatial dust continents", () => {
  it("caps instances per node so the field fits the budget", () => {
    assert.equal(dustPerNode(0), 0);
    assert.ok(dustPerNode(1) <= 260);
    assert.ok(dustPerNode(100) >= 40);
    assert.ok(dustPerNode(13) * 13 <= DUST_INSTANCE_MAX + 140);
  });

  it("seeds are deterministic, finite and bound to real node ids", () => {
    const a = continentSeeds(dustNodes, 64, 7);
    const b = continentSeeds(dustNodes, 64, 7);
    assert.deepEqual(a, b, "same seed must reproduce the field");
    assert.equal(a.length, dustNodes.length * 64);
    const ids = new Set(dustNodes.map((n) => n.id));
    for (const s of a) {
      assert.ok(ids.has(s.nodeId), "seed must reference a real node");
      for (const v of [s.ox, s.oy, s.oz, s.scale, s.phase, s.speed]) assert.ok(Number.isFinite(v));
      assert.ok(s.scale > 0 && s.speed > 0);
    }
    const c = continentSeeds(dustNodes, 64, 8);
    assert.notDeepEqual(a, c, "different seeds must differ");
  });

  it("never exceeds the instance hard cap", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ id: `n${i}`, color: "#fff" }));
    assert.ok(continentSeeds(many, 140, 1).length <= DUST_INSTANCE_MAX);
  });
});

describe("city light trails", () => {
  it("trail budget scales down for large scenes", () => {
    assert.equal(trailPerNode(0), 0);
    assert.ok(trailPerNode(1) <= 64);
    assert.ok(trailPerNode(13) * 13 <= TRAIL_MAX);
  });

  it("trail seeds are deterministic with height fractions in range", () => {
    const a = cityTrailSeeds(cityNodes, 32, 11);
    const b = cityTrailSeeds(cityNodes, 32, 11);
    assert.deepEqual(a, b);
    assert.equal(a.length, cityNodes.length * 32);
    for (const s of a) {
      assert.ok(s.frac >= 0 && s.frac < 1, "frac is a height fraction");
      assert.ok(s.rad > 0 && s.speed > 0 && s.scale > 0);
      assert.ok(Number.isFinite(s.ang));
    }
    assert.ok(cityTrailSeeds(cityNodes, 32, 12).some((s, i) => s.frac !== a[i]!.frac));
  });
});
