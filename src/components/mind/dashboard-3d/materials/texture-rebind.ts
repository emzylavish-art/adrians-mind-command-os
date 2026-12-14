type TextureCarrier = {
  map?: unknown;
  needsUpdate?: boolean;
  uniforms?: Record<string, { value: unknown } | undefined>;
};

/** Replace disposed kit textures still held by tracked materials. Identity only; no new assets. */
export function rebindCapturedTextures(
  kit: { tracked: TextureCarrier[]; trackedSkies: TextureCarrier[] },
  previous: { star: unknown; grain: unknown },
  next: { star: unknown; grain: unknown },
): number {
  const replacement = (value: unknown) => value === previous.star ? next.star : value === previous.grain ? next.grain : undefined;
  let rebound = 0;
  const apply = (holder: TextureCarrier) => {
    const mapped = replacement(holder.map);
    if (mapped !== undefined && mapped !== holder.map) {
      holder.map = mapped;
      holder.needsUpdate = true;
      rebound++;
    }
    for (const uniform of Object.values(holder.uniforms ?? {})) {
      if (!uniform) continue;
      const swapped = replacement(uniform.value);
      if (swapped !== undefined && swapped !== uniform.value) {
        uniform.value = swapped;
        rebound++;
      }
    }
  };
  for (const material of kit.tracked) apply(material);
  for (const sky of kit.trackedSkies) apply(sky);
  return rebound;
}
