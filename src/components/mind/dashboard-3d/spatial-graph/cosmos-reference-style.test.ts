// Quiet-root-cosmos parity: behaviour is scoped to the initial Graph formation.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cosmosNearPointAngle, cosmosNearPointColor, cosmosNearPointRadius, edgeIsEmphasized, QUIET_COSMOS_STYLE, quietCosmosActive } from "./cosmos-reference-style.ts";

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
    assert.ok(cosmosNearPointRadius(0.5, true) > 90 && cosmosNearPointRadius(0.5, true) < 110, "quiet midpoint stays inward-weighted without collapsing to the core");
    assert.ok(cosmosNearPointRadius(0.999, true) > 243 && cosmosNearPointRadius(0.999, true) < 244);
    assert.equal(cosmosNearPointRadius(1, true), 244);
    assert.equal(cosmosNearPointRadius(-1, true), 24);
    assert.equal(cosmosNearPointRadius(1.1, true), 244);
    assert.equal(cosmosNearPointRadius(0, false), 95);
    assert.equal(cosmosNearPointRadius(0.5, false), 182.5);
    assert.equal(cosmosNearPointRadius(1, false), 270);
  });

  it("maps seeded rolls to bounded upper, lower-right, and uniform angular bands", () => {
    const closeTo = (actual: number, expected: number, message = "") => assert.ok(Math.abs(actual - expected) < 1e-12, message || `${actual} should be near ${expected}`);
    closeTo(cosmosNearPointAngle(0, 0, true), Math.PI * 0.25);
    closeTo(cosmosNearPointAngle(0.599, 1, true), Math.PI * 0.75);
    closeTo(cosmosNearPointAngle(0.6, 0, true), Math.PI * QUIET_COSMOS_STYLE.nearPointLowerWarmArcStart);
    closeTo(cosmosNearPointAngle(0.6, 1, true), Math.PI * (QUIET_COSMOS_STYLE.nearPointLowerWarmArcStart + QUIET_COSMOS_STYLE.nearPointLowerWarmArcSpan));
    closeTo(cosmosNearPointAngle(0.701, 0, true), 0);
    closeTo(cosmosNearPointAngle(-1, -1, true), Math.PI * 0.25);
    closeTo(cosmosNearPointAngle(2, 2, true), Math.PI * 2);
    closeTo(cosmosNearPointAngle(0.95, 0.25, false), Math.PI * 0.5, "non-quiet views keep uniform angle sampling");
  });

  it("uses deterministic green-forward color variation only for quiet near stars", () => {
    const palette = QUIET_COSMOS_STYLE.nearStarColors;
    assert.equal(palette.length, 16, "eight angular regions need paired stellar tints");
    assert.ok(new Set(palette).size >= 12, "the palette should provide clearly distinct stellar tints");
    assert.equal(cosmosNearPointColor(0, true), palette[0]);
    assert.equal(cosmosNearPointColor(0.125, true), palette[2], "upper-right sectors stay mint-forward");
    assert.equal(cosmosNearPointColor(0.5, true), palette[8], "left sectors stay cyan/blue");
    assert.equal(cosmosNearPointColor(0.6875, true), palette[11], "lower-left includes a restrained amber transition");
    assert.equal(cosmosNearPointColor(0.75, true), palette[12], "lower sectors include warm amber");
    assert.equal(cosmosNearPointColor(0.999, true), palette[palette.length - 1]);
    assert.equal(cosmosNearPointColor(-1, true), palette[0]);
    assert.equal(cosmosNearPointColor(1.1, true), palette[palette.length - 1]);
    assert.equal(cosmosNearPointColor(0.5, false), 0x93c5fd, "other formations keep their original uniform blue tint");
  });

  it("keeps the core and graph accents bounded and subdued", () => {
    assert.ok(QUIET_COSMOS_STYLE.backgroundIntensity >= 0.1 && QUIET_COSMOS_STYLE.backgroundIntensity <= 0.15);
    assert.ok(QUIET_COSMOS_STYLE.orbitOpacityScale <= 0.12, "orbit rings should remain faint");
    assert.ok(QUIET_COSMOS_STYLE.backgroundRingOpacityScale <= 0.12, "background rims should remain faint");
    assert.ok(QUIET_COSMOS_STYLE.coreRadius > 0 && QUIET_COSMOS_STYLE.coreRadius < 10);
    assert.ok(QUIET_COSMOS_STYLE.nodeRadius > 0 && QUIET_COSMOS_STYLE.nodeRadius < QUIET_COSMOS_STYLE.coreRadius);
    assert.ok(QUIET_COSMOS_STYLE.nodeHaloOpacity > 0.15 && QUIET_COSMOS_STYLE.nodeHaloOpacity < 0.3, "named nodes need soft glows on the dark field");
    assert.ok(QUIET_COSMOS_STYLE.nodeHaloScale > 1 && QUIET_COSMOS_STYLE.nodeHaloScale < 2);
    assert.ok(QUIET_COSMOS_STYLE.centerGlowScale > 540 && QUIET_COSMOS_STYLE.centerGlowScale < 680);
    assert.ok(QUIET_COSMOS_STYLE.centerGlowAspect > 0.5 && QUIET_COSMOS_STYLE.centerGlowAspect < 1);
    assert.ok(QUIET_COSMOS_STYLE.centerGlowOffsetY > 100 && QUIET_COSMOS_STYLE.centerGlowOffsetY < 160);
    assert.ok(QUIET_COSMOS_STYLE.centerGlowDepth < -100 && QUIET_COSMOS_STYLE.centerGlowDepth > -300);
    assert.ok(QUIET_COSMOS_STYLE.centerGlowOpacity > 0.12 && QUIET_COSMOS_STYLE.centerGlowOpacity < 0.22);
    assert.equal(QUIET_COSMOS_STYLE.centerGlowColor, 0x4d9b76);
    assert.ok(QUIET_COSMOS_STYLE.nearPointRadiusExponent > 1 && QUIET_COSMOS_STYLE.nearPointRadiusExponent <= 1.8, "quiet point bias stays gentle");
    assert.ok(QUIET_COSMOS_STYLE.nearPointVerticalBias > 0.1 && QUIET_COSMOS_STYLE.nearPointVerticalBias < 0.2);
    assert.ok(QUIET_COSMOS_STYLE.nearPointUpperArcBias > 0.55 && QUIET_COSMOS_STYLE.nearPointUpperArcBias < 0.75);
    assert.ok(QUIET_COSMOS_STYLE.nearPointLowerWarmBias > 0.05 && QUIET_COSMOS_STYLE.nearPointLowerWarmBias < 0.15);
    assert.ok(QUIET_COSMOS_STYLE.nearPointUpperArcBias + QUIET_COSMOS_STYLE.nearPointLowerWarmBias < 1, "some stars remain uniformly sampled");
    assert.ok(QUIET_COSMOS_STYLE.nearPointLowerWarmArcStart > 1.5 && QUIET_COSMOS_STYLE.nearPointLowerWarmArcStart < 1.65);
    assert.ok(QUIET_COSMOS_STYLE.nearPointLowerWarmArcSpan > 0.15 && QUIET_COSMOS_STYLE.nearPointLowerWarmArcSpan < 0.3);
    assert.ok(QUIET_COSMOS_STYLE.nearPointLowerWarmArcStart + QUIET_COSMOS_STYLE.nearPointLowerWarmArcSpan < 2, "warm accents stay in the lower-right quadrant");
    assert.equal(QUIET_COSMOS_STYLE.nearPointCount, 620);
    assert.equal(QUIET_COSMOS_STYLE.farPointCount, 140);
    assert.ok(QUIET_COSMOS_STYLE.nearHaloSizeScale > 3.3 && QUIET_COSMOS_STYLE.nearHaloSizeScale < 4.3);
    assert.ok(QUIET_COSMOS_STYLE.nearHaloOpacityScale > 0.28 && QUIET_COSMOS_STYLE.nearHaloOpacityScale < 0.42);
    assert.ok(QUIET_COSMOS_STYLE.pointOpacityScale > 0.5 && QUIET_COSMOS_STYLE.pointOpacityScale < 0.7);
    assert.ok(QUIET_COSMOS_STYLE.pointSizeScale > 4.8 && QUIET_COSMOS_STYLE.pointSizeScale < 6.2, "quiet star sizes should render above one pixel at the fitted camera distance");
    assert.ok(QUIET_COSMOS_STYLE.farPointSizeScale > 1.8 && QUIET_COSMOS_STYLE.farPointSizeScale < 2.5, "far stars stay smaller than the clustered near layer");
    for (const key of ["orbitOpacityScale", "calibrationOpacityScale", "backgroundRingOpacityScale", "edgeOpacity", "edgeGlowOpacity"] as const) {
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
