import {
  commitVoiceMode,
  parseVoiceMode,
  readStoredVoiceMode,
  VOICE_MODE_STORAGE_KEY,
  type VoiceRoutingMode,
} from "./mode.ts";

type Listener = () => void;

let current: VoiceRoutingMode = "direct";
const listeners = new Set<Listener>();
let storageBound = false;

function getSafeLocalStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function emit() {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      /* isolate subscriber error so other listeners still sync */
    }
  }
}

function bindStorage() {
  if (storageBound || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  storageBound = true;
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== VOICE_MODE_STORAGE_KEY) return;
    const next = event.key === null ? "direct" : parseVoiceMode(event.newValue);
    if (next === current) return;
    current = next;
    emit();
  });
}

/** Call once on the client before first paint when possible. */
export function hydrateVoiceModeStore(storage?: Pick<Storage, "getItem" | "setItem"> | null): VoiceRoutingMode {
  bindStorage();
  const store = storage !== undefined ? storage : getSafeLocalStorage();
  current = readStoredVoiceMode(store);
  emit();
  return current;
}

export function getVoiceMode(): VoiceRoutingMode {
  return current;
}

export function subscribeVoiceMode(listener: Listener): () => void {
  bindStorage();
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
  current = commitVoiceMode(normalized, store);
  emit();
  return current;
}

/** Server / SSR snapshot — always Direct until client hydrate. */
export function getServerVoiceMode(): VoiceRoutingMode {
  return "direct";
}
