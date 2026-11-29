export type PreferenceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem"> & { persistent?: boolean; keyFor?: (key: string) => string };

export function accountPreferenceKey(ownerId: string | null, key: string) {
  return `amcos.account-preferences.v1.${encodeURIComponent(ownerId ?? "guest")}.${encodeURIComponent(key)}`;
}

/** Execution preferences never inherit an unowned legacy key or another account. */
export function accountPreferences(storage: PreferenceStorage | null, ownerId: string | null): PreferenceStorage {
  const transient = new Map<string, string>();
  return {
    persistent: storage !== null,
    keyFor: (key) => accountPreferenceKey(ownerId, key),
    getItem(key) { return storage ? storage.getItem(accountPreferenceKey(ownerId, key)) : transient.get(key) ?? null; },
    setItem(key, value) { if (storage) storage.setItem(accountPreferenceKey(ownerId, key), value); else transient.set(key, value); },
    removeItem(key) { if (storage) storage.removeItem(accountPreferenceKey(ownerId, key)); else transient.delete(key); },
  };
}

/** The signed-in account's consult id. Another account and a raw legacy key are ignored. */
export function scopedConsultIds(storage: PreferenceStorage | null | undefined): string[] {
  const id = storage?.getItem("amcos.consult-model.v1")?.trim() ?? "";
  return id ? [id] : [];
}

/** The signed-in account's local runner. A missing value is not another account's URL. */
export function scopedOllamaConfig(storage: PreferenceStorage | null | undefined): { baseUrl?: string; model?: string } {
  const baseUrl = storage?.getItem("amcos.ollama.base")?.trim() || undefined;
  const model = storage?.getItem("amcos.ollama.model")?.trim() || undefined;
  return { baseUrl, model };
}
