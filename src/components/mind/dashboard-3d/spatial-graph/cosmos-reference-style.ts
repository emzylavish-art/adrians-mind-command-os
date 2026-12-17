/** Calm default-root styling from the spatial-graph reference frame.
 * Rich station art remains available in the dashboard's base layer and in the
 * other spatial formations; these values only apply to the root cosmos view. */
export const QUIET_COSMOS_STYLE = {
  backgroundIntensity: 0.24,
  coreRadius: 6.4,
  coreOpacity: 0.74,
  coreHaloScale: 26,
  coreHaloOpacity: 0.14,
  nodeRadius: 2.2,
  nodeOpacity: 0.82,
  previewRadius: 1.25,
  nodeHaloScale: 1.15,
  nodeHaloOpacity: 0.12,
  orbitOpacityScale: 0.16,
  orbitTubeRadius: 0.07,
  calibrationOpacityScale: 0.2,
  backgroundRingOpacityScale: 0.16,
  pointOpacityScale: 0.42,
  pointSizeScale: 0.78,
  edgeOpacity: 0.045,
  edgeGlowOpacity: 0.006,
  edgeTubeRadius: 0.32,
  edgeGlowRadius: 0.9,
} as const;

/** Use the quiet treatment only for the root graph's initial cosmos shape. */
export function quietCosmosActive(world: string, spatialLayer: boolean, shape: string): boolean {
  return world === "nexus" && spatialLayer && shape === "cosmos";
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
