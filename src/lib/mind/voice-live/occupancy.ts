/**
 * Cross-control mic occupancy so live voice and overlay/PTT never open two mics.
 */

type OccupancyEntry = { listener: () => void };

const MAX_EMIT_DEPTH = 16;
export const MAX_OCCUPANCY_LISTENERS = 1024;
export const MAX_OCCUPANCY_OWNER_CHARS = 256;

let liveActive = false;
let activeOwner: string | null = null;
let emitDepth = 0;
const listeners = new Set<OccupancyEntry>();

function emit(): void {
  if (emitDepth >= MAX_EMIT_DEPTH) return;
  emitDepth += 1;
  try {
    for (const entry of Array.from(listeners)) {
      try {
        entry.listener();
      } catch {
        /* isolate subscriber errors so teardown and sibling listeners still run */
      }
    }
  } finally {
    emitDepth -= 1;
  }
}

export function isLiveVoiceOccupied(): boolean {
  return liveActive;
}

export function getLiveVoiceOccupancyOwner(): string | null {
  return liveActive ? activeOwner : null;
}

export function setLiveVoiceOccupied(next: boolean): void {
  const occupied = next === true;
  if (!occupied) {
    activeOwner = null;
  }
  if (liveActive === occupied) return;
  liveActive = occupied;
  emit();
}

export function acquireLiveVoiceOccupancy(owner: string): boolean {
  if (typeof owner !== "string" || owner.length > MAX_OCCUPANCY_OWNER_CHARS) return false;
  const normalized = owner.trim();
  if (!normalized) return false;
  if (liveActive && activeOwner !== normalized) {
    return false;
  }
  activeOwner = normalized;
  if (!liveActive) {
    liveActive = true;
    emit();
  }
  return true;
}

export function releaseLiveVoiceOccupancy(owner: string): boolean {
  if (typeof owner !== "string" || owner.length > MAX_OCCUPANCY_OWNER_CHARS) return false;
  const normalized = owner.trim();
  if (!normalized || !liveActive || activeOwner !== normalized) {
    return false;
  }
  activeOwner = null;
  liveActive = false;
  emit();
  return true;
}

export function subscribeLiveVoiceOccupied(listener: () => void): () => void {
  if (typeof listener !== "function") {
    return () => {};
  }
  if (listeners.size >= MAX_OCCUPANCY_LISTENERS) {
    return () => {};
  }
  const entry: OccupancyEntry = { listener };
  listeners.add(entry);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    listeners.delete(entry);
  };
}

/** Overlay/PTT should call this before opening a mic. */
export const LIVE_VOICE_BUSY_MESSAGE =
  "Live voice is already on. End live voice first, or press Esc.";

export const OVERLAY_MIC_BUSY_MESSAGE =
  "The overlay mic is open. Stop it before starting live voice.";
