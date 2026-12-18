/** Calm default-root styling from the spatial-graph reference frame.
 * Rich station art remains available in the dashboard's base layer and in the
 * other spatial formations; these values only apply to the root cosmos view. */
export const QUIET_COSMOS_STYLE = {
  backgroundIntensity: 0.12,
  coreRadius: 6.4,
  coreOpacity: 0.74,
  coreHaloScale: 26,
  coreHaloOpacity: 0.14,
  nodeRadius: 2.2,
  nodeOpacity: 0.82,
  previewRadius: 1.25,
  nodeHaloScale: 1.5,
  nodeHaloOpacity: 0.2,
  orbitOpacityScale: 0.1,
  orbitTubeRadius: 0.07,
  calibrationOpacityScale: 0.1,
  backgroundRingOpacityScale: 0.08,
  nearPointRadiusExponent: 1.65,
  nearPointVerticalBias: 0.14,
  nearPointUpperArcBias: 0.6,
  nearPointLowerWarmBias: 0.1,
  nearPointLowerWarmArcStart: 1.58,
  nearPointLowerWarmArcSpan: 0.22,
  nearPointCount: 620,
  farPointCount: 140,
  nearHaloSizeScale: 3.8,
  nearHaloOpacityScale: 0.35,
  // Ordered by angular direction: mint above, cyan/blue left, warm/violet below/right.
  nearStarColors: [0x9986ff, 0xb5a1ff, 0x6decae, 0x8cf4b2, 0xe5fff2, 0xbaffc8, 0x73e9a6, 0x50dfb5, 0x4bd6d1, 0x72d8ff, 0x77aeff, 0xf2c06d, 0xffd75f, 0xffac45, 0xff92bd, 0xe08bff],
  centerGlowScale: 600,
  centerGlowAspect: 0.78,
  centerGlowOffsetY: 130,
  centerGlowDepth: -210,
  centerGlowOpacity: 0.17,
  centerGlowColor: 0x4d9b76,
  pointOpacityScale: 0.6,
  pointSizeScale: 5.5,
  farPointSizeScale: 2.2,
  edgeOpacity: 0.045,
  edgeGlowOpacity: 0.006,
  edgeTubeRadius: 0.32,
  edgeGlowRadius: 0.9,
} as const;

/** Use the quiet treatment only for the root graph's initial cosmos shape. */
export function quietCosmosActive(world: string, spatialLayer: boolean, shape: string): boolean {
  return world === "nexus" && spatialLayer && shape === "cosmos";
}

/** Let the root-cosmos starfield reach the core without changing other views. */
export function cosmosNearPointRadius(sample: number, quietCosmos: boolean): number {
  const normalized = Math.max(0, Math.min(1, sample));
  return quietCosmos
    ? 24 + Math.pow(normalized, QUIET_COSMOS_STYLE.nearPointRadiusExponent) * 220
    : 95 + normalized * 175;
}

/** Map seeded placement rolls to the quiet arc bands or the existing uniform circle. */
export function cosmosNearPointAngle(regionSample: number, angleSample: number, quietCosmos: boolean): number {
  const region = Math.max(0, Math.min(1, regionSample));
  const angle = Math.max(0, Math.min(1, angleSample));
  if (!quietCosmos) return angle * Math.PI * 2;
  if (region < QUIET_COSMOS_STYLE.nearPointUpperArcBias) return Math.PI * 0.25 + angle * Math.PI * 0.5;
  if (region < QUIET_COSMOS_STYLE.nearPointUpperArcBias + QUIET_COSMOS_STYLE.nearPointLowerWarmBias) {
    return Math.PI * QUIET_COSMOS_STYLE.nearPointLowerWarmArcStart + angle * Math.PI * QUIET_COSMOS_STYLE.nearPointLowerWarmArcSpan;
  }
  return angle * Math.PI * 2;
}

/** Select a deterministic green-forward tint only for the quiet root starfield. */
export function cosmosNearPointColor(sample: number, quietCosmos: boolean): number {
  if (!quietCosmos) return 0x93c5fd;
  const normalized = Math.max(0, Math.min(1, sample));
  const palette = QUIET_COSMOS_STYLE.nearStarColors;
  return palette[Math.min(palette.length - 1, Math.floor(normalized * palette.length))];
}

/**
 * Quiet-cosmos links are hairlines at rest and re-emphasize only when they
 * pass an active focus/hover-neighbour filter. All other views keep their
 * original focus/hover matching behavior unchanged.
 */
export function edgeIsEmphasized(
  quietCosmos: boolean,
  hasFocusOrHover: boolean,
  focusHit: boolean,
  hoverHit: boolean,
): boolean {
  if (!quietCosmos) return focusHit && hoverHit;
  return hasFocusOrHover && focusHit && hoverHit;
}
