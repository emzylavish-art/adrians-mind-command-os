import {
  commitVoiceMode,
  parseVoiceMode,
  readStoredVoiceMode,
  VOICE_MODE_STORAGE_KEY,
  type VoiceRoutingMode,
} from "./mode.ts";

type Listener = () => void;

export const MAX_VOICE_MODE_LISTENERS = 256;
export const MAX_VOICE_MODE_EMIT_DEPTH = 8;

let current: VoiceRoutingMode = "direct";
let epoch = 0;
let emitDepth = 0;
const listeners = new Set<Listener>();
let storageBound = false;

function bumpEpoch(): void {
  epoch = epoch >= Number.MAX_SAFE_INTEGER ? 0 : epoch + 1;
}

function getSafeLocalStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    const ls = typeof localStorage === "undefined" ? null : localStorage;
    return ls && typeof ls === "object" && !Array.isArray(ls) ? ls : null;
  } catch {
    return null;
  }
}

function emit() {
  if (emitDepth >= MAX_VOICE_MODE_EMIT_DEPTH) return;
  emitDepth += 1;
  try {
    for (const listener of [...listeners]) {
      if (!listeners.has(listener)) continue;
      try {
        listener();
      } catch {
        /* isolate subscriber error so other listeners still sync */
      }
    }
  } finally {
    emitDepth -= 1;
  }
}

function bindStorage() {
  if (storageBound) return;
  try {
    const win = typeof window === "undefined" ? null : window;
    if (!win || typeof win !== "object" || Array.isArray(win)) return;
    const addEventListener = win.addEventListener;
    if (typeof addEventListener !== "function") return;
    addEventListener.call(win, "storage", (event) => {
      try {
        if (!event || typeof event !== "object" || Array.isArray(event)) return;
        const local = getSafeLocalStorage();
        const area = event.storageArea;
        if (area != null && (!local || area !== local)) return;
        const key = event.key;
        if (key !== null && key !== VOICE_MODE_STORAGE_KEY) return;
        const next = key === null ? "direct" : parseVoiceMode(event.newValue);
        if (next === current) return;
        bumpEpoch();
        current = next;
        emit();
      } catch {
        /* ignore malformed or restricted StorageEvent getters */
      }
    });
    storageBound = true;
  } catch {
    /* ignore restricted window/addEventListener environments */
  }
}

/** Call once on the client before first paint when possible. */
export function hydrateVoiceModeStore(storage?: Pick<Storage, "getItem" | "setItem"> | null): VoiceRoutingMode {
  bindStorage();
  const store = storage !== undefined ? storage : getSafeLocalStorage();
  const beforeEpoch = epoch;
  const next = readStoredVoiceMode(store);
  if (epoch !== beforeEpoch) return current;
  bumpEpoch();
  const changed = next !== current;
  current = next;
  if (changed) emit();
  return current;
}

export function getVoiceMode(): VoiceRoutingMode {
  return current;
}

export function subscribeVoiceMode(listener: Listener): () => void {
  if (typeof listener !== "function") return () => {};
  bindStorage();
  if (!listeners.has(listener) && listeners.size >= MAX_VOICE_MODE_LISTENERS) {
    return () => {};
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setVoiceModeStore(
  next: VoiceRoutingMode,
  storage?: Pick<Storage, "setItem"> | null,
): VoiceRoutingMode {
  const store = storage !== undefined ? storage : getSafeLocalStorage();
  const normalized = parseVoiceMode(next);
  const prev = current;
  const beforeEpoch = epoch;
  const committed = commitVoiceMode(normalized, store);
  if (epoch !== beforeEpoch) return current;
  bumpEpoch();
  current = committed;
  if (current !== prev) emit();
  return current;
}

/** Server / SSR snapshot — always Direct until client hydrate. */
export function getServerVoiceMode(): VoiceRoutingMode {
  return "direct";
}
