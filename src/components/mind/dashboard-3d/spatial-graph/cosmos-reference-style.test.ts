// Quiet-root-cosmos parity: behaviour is scoped to the initial Graph formation.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cosmosNearPointRadius, edgeIsEmphasized, QUIET_COSMOS_STYLE, quietCosmosActive } from "./cosmos-reference-style.ts";

describe("root cosmos reference styling", () => {
  it("activates only for the root world with Graph on and Cosmos selected", () => {
    assert.equal(quietCosmosActive("nexus", true, "cosmos"), true);
    assert.equal(quietCosmosActive("nexus", false, "cosmos"), false);
    assert.equal(quietCosmosActive("agents", true, "cosmos"), false);
    assert.equal(quietCosmosActive("nexus", true, "tree"), false);
    assert.equal(quietCosmosActive("nexus", true, "city"), false);
  });

  it("gently concentrates quiet stars toward the core but preserves other views' radii", () => {
    assert.equal(cosmosNearPointRadius(0, true), 24);
    assert.ok(cosmosNearPointRadius(0.5, true) > 100 && cosmosNearPointRadius(0.5, true) < 134, "quiet midpoint is inward of the original linear curve");
    assert.ok(cosmosNearPointRadius(0.999, true) > 243 && cosmosNearPointRadius(0.999, true) < 244);
    assert.equal(cosmosNearPointRadius(1, true), 244);
    assert.equal(cosmosNearPointRadius(-1, true), 24);
    assert.equal(cosmosNearPointRadius(1.1, true), 244);
    assert.equal(cosmosNearPointRadius(0, false), 95);
    assert.equal(cosmosNearPointRadius(0.5, false), 182.5);
    assert.equal(cosmosNearPointRadius(1, false), 270);
  });

  it("keeps the core and graph accents bounded and subdued", () => {
    assert.ok(QUIET_COSMOS_STYLE.backgroundIntensity > 0 && QUIET_COSMOS_STYLE.backgroundIntensity <= 0.15);
    assert.ok(QUIET_COSMOS_STYLE.orbitOpacityScale <= 0.12, "orbit rings should remain faint");
    assert.ok(QUIET_COSMOS_STYLE.backgroundRingOpacityScale <= 0.12, "background rims should remain faint");
    assert.ok(QUIET_COSMOS_STYLE.coreRadius > 0 && QUIET_COSMOS_STYLE.coreRadius < 10);
    assert.ok(QUIET_COSMOS_STYLE.nodeRadius > 0 && QUIET_COSMOS_STYLE.nodeRadius < QUIET_COSMOS_STYLE.coreRadius);
    assert.ok(QUIET_COSMOS_STYLE.nodeHaloOpacity > 0.15 && QUIET_COSMOS_STYLE.nodeHaloOpacity < 0.3, "named nodes need soft glows on the dark field");
    assert.ok(QUIET_COSMOS_STYLE.nodeHaloScale > 1 && QUIET_COSMOS_STYLE.nodeHaloScale < 2);
    assert.ok(QUIET_COSMOS_STYLE.centerGlowScale > 200 && QUIET_COSMOS_STYLE.centerGlowScale < 400);
    assert.ok(QUIET_COSMOS_STYLE.centerGlowAspect > 0.5 && QUIET_COSMOS_STYLE.centerGlowAspect < 1);
    assert.ok(QUIET_COSMOS_STYLE.centerGlowDepth < -100 && QUIET_COSMOS_STYLE.centerGlowDepth > -300);
    assert.ok(QUIET_COSMOS_STYLE.centerGlowOpacity > 0 && QUIET_COSMOS_STYLE.centerGlowOpacity < 0.15);
    assert.equal(QUIET_COSMOS_STYLE.centerGlowColor, 0x4d9b76);
    assert.ok(QUIET_COSMOS_STYLE.nearPointRadiusExponent > 1 && QUIET_COSMOS_STYLE.nearPointRadiusExponent <= 1.5, "quiet point bias stays gentle");
    for (const key of ["orbitOpacityScale", "calibrationOpacityScale", "backgroundRingOpacityScale", "pointOpacityScale", "edgeOpacity", "edgeGlowOpacity"] as const) {
      assert.ok(QUIET_COSMOS_STYLE[key] >= 0 && QUIET_COSMOS_STYLE[key] < 0.5, `${key} should remain subtle`);
    }
  });

  it("uses quiet hairlines at rest and restores matching focus or hover links", () => {
    assert.equal(edgeIsEmphasized(true, false, true, true), false, "unfiltered quiet edges rest faint");
    assert.equal(edgeIsEmphasized(true, true, true, true), true, "matching focused/hovered edges re-emphasize");
    assert.equal(edgeIsEmphasized(true, true, false, true), false, "non-matching edges stay subdued");
  });

  it("preserves the existing emphasis rules outside the quiet cosmos", () => {
    assert.equal(edgeIsEmphasized(false, false, true, true), true, "Graph-off and other formations keep default links");
    assert.equal(edgeIsEmphasized(false, true, true, false), false, "active filters still exclude non-matching links");
  });
});
