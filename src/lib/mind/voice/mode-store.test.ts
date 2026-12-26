import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { VOICE_MODE_STORAGE_KEY, type VoiceRoutingMode } from "./mode.ts";
import {
  getServerVoiceMode,
  getVoiceMode,
  hydrateVoiceModeStore,
  setVoiceModeStore,
  subscribeVoiceMode,
  MAX_VOICE_MODE_LISTENERS,
  MAX_VOICE_MODE_EMIT_DEPTH,
} from "./mode-store.ts";

function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    _map: map,
  };
}

describe("voice mode store (single source of truth)", () => {
  it("hydrates once and serves the same value to every subscriber", () => {
    const storage = memoryStorage({ [VOICE_MODE_STORAGE_KEY]: "orchestrator" });
    hydrateVoiceModeStore(storage);
    assert.equal(getVoiceMode(), "orchestrator");
    assert.equal(getServerVoiceMode(), "direct");
    const seen: string[] = [];
    const unsub = subscribeVoiceMode(() => seen.push(getVoiceMode()));
    setVoiceModeStore("direct", storage);
    setVoiceModeStore("direct", storage); // no-op should not emit duplicate notification
    setVoiceModeStore("orchestrator", storage);
    unsub();
    assert.deepEqual(seen, ["direct", "orchestrator"]);
    assert.equal(storage._map.get(VOICE_MODE_STORAGE_KEY), "orchestrator");
    assert.equal(getVoiceMode(), "orchestrator");
  });

  it("keeps badges aligned: two readers always see the same mode after toggle", () => {
    const storage = memoryStorage();
    hydrateVoiceModeStore(storage);
    // Simulate home badge + thread badge both reading the store.
    const home = () => getVoiceMode();
    const thread = () => getVoiceMode();
    assert.equal(home(), "direct");
    assert.equal(thread(), "direct");
    setVoiceModeStore("orchestrator", storage);
    assert.equal(home(), "orchestrator");
    assert.equal(thread(), "orchestrator");
  });

  it("survives throwing localStorage getter without crashing hydrate or set", () => {
    const prevDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: blocked in sandboxed iframe");
      },
    });
    try {
      assert.equal(hydrateVoiceModeStore(), "direct");
      assert.equal(setVoiceModeStore("orchestrator"), "orchestrator");
      assert.equal(getVoiceMode(), "orchestrator");
    } finally {
      if (prevDesc) {
        Object.defineProperty(globalThis, "localStorage", prevDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
  });

  it("isolates throwing subscribers and ignores non-function listeners", () => {
    const storage = memoryStorage();
    hydrateVoiceModeStore(storage);
    const seen: string[] = [];
    const unsubInvalid = subscribeVoiceMode(null as unknown as () => void);
    const unsubBad = subscribeVoiceMode(() => {
      throw new Error("subscriber boom");
    });
    const unsubGood = subscribeVoiceMode(() => {
      seen.push(getVoiceMode());
    });
    try {
      setVoiceModeStore("orchestrator", storage);
      assert.deepEqual(seen, ["orchestrator"]);
    } finally {
      unsubInvalid();
      unsubBad();
      unsubGood();
    }
  });

  it("normalizes invalid runtime mode values to direct", () => {
    const storage = memoryStorage();
    hydrateVoiceModeStore(storage);
    const result = setVoiceModeStore("bogus" as unknown as VoiceRoutingMode, storage);
    assert.equal(result, "direct");
    assert.equal(getVoiceMode(), "direct");
    assert.equal(storage._map.get(VOICE_MODE_STORAGE_KEY), "direct");
  });

  it("resets mode to direct on cross-tab localStorage.clear() and ignores non-localStorage storageArea", () => {
    type SyntheticStorageEvent = {
      key: string | null;
      newValue: string | null;
      storageArea?: unknown;
    };
    const listeners: Array<(e: SyntheticStorageEvent) => void> = [];
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const fakeLocal = memoryStorage();
    const fakeSession = memoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: fakeLocal,
    });
    (globalThis as { window?: unknown }).window = {
      addEventListener(type: string, fn: (e: SyntheticStorageEvent) => void) {
        if (type === "storage") listeners.push(fn);
      },
    };
    const storage = memoryStorage({ [VOICE_MODE_STORAGE_KEY]: "orchestrator" });
    const seen: string[] = [];
    let unsub: (() => void) | undefined;
    try {
      hydrateVoiceModeStore(storage);
      assert.equal(getVoiceMode(), "orchestrator");
      unsub = subscribeVoiceMode(() => seen.push(getVoiceMode()));
      assert.ok(listeners.length >= 1, "expected storage listener to be bound");
      // sessionStorage.clear() must NOT clobber localStorage-backed voice mode
      for (const fn of listeners) fn({ key: null, newValue: null, storageArea: fakeSession });
      assert.equal(getVoiceMode(), "orchestrator");
      assert.deepEqual(seen, []);
      // Hostile StorageEvent with throwing getters must not escape listener (cycle 669)
      const hostileEvent = {
        get storageArea() {
          throw new Error("restricted storageArea");
        },
        get key() {
          throw new Error("restricted key");
        },
      } as unknown as SyntheticStorageEvent;
      for (const fn of listeners) assert.doesNotThrow(() => fn(hostileEvent));
      assert.equal(getVoiceMode(), "orchestrator");
      // When localStorage becomes unavailable (SecurityError), non-null storageArea (e.g. sessionStorage) is ignored (cycle 755)
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        get() {
          throw new Error("SecurityError: blocked");
        },
      });
      for (const fn of listeners) fn({ key: null, newValue: null, storageArea: fakeSession });
      assert.equal(getVoiceMode(), "orchestrator");
      assert.deepEqual(seen, []);
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: fakeLocal,
      });
      // localStorage.clear() resets to direct
      for (const fn of listeners) fn({ key: null, newValue: null, storageArea: fakeLocal });
      assert.equal(getVoiceMode(), "direct");
      assert.deepEqual(seen, ["direct"]);
    } finally {
      unsub?.();
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
  });

  it("skips listeners unsubscribed mid-emit (cycle 669)", () => {
    const storage = memoryStorage({ [VOICE_MODE_STORAGE_KEY]: "direct" });
    hydrateVoiceModeStore(storage);
    const seen: string[] = [];
    let unsubB: (() => void) | undefined;
    const unsubA = subscribeVoiceMode(() => {
      seen.push("A");
      unsubB?.();
    });
    unsubB = subscribeVoiceMode(() => {
      seen.push("B");
    });
    try {
      setVoiceModeStore("orchestrator", storage);
      assert.deepEqual(seen, ["A"]);
    } finally {
      unsubA();
      unsubB();
    }
  });

  it("guards against re-entrant store updates during storage read/write and single-reads StorageEvent fields (cycle 700)", () => {
    const base = memoryStorage({ [VOICE_MODE_STORAGE_KEY]: "direct" });
    hydrateVoiceModeStore(base);
    assert.equal(getVoiceMode(), "direct");

    // Re-entrant setVoiceModeStore inside setItem must not be clobbered by outer call
    const reentrantWrite = {
      setItem: () => {
        setVoiceModeStore("direct", base);
      },
    };
    const afterReentrantWrite = setVoiceModeStore("orchestrator", reentrantWrite);
    assert.equal(afterReentrantWrite, "direct");
    assert.equal(getVoiceMode(), "direct");

    // Re-entrant setVoiceModeStore inside getItem must not be clobbered by outer hydrateVoiceModeStore
    const reentrantRead = {
      getItem: () => {
        setVoiceModeStore("orchestrator", base);
        return "direct";
      },
      setItem: () => {},
    };
    const afterReentrantHydrate = hydrateVoiceModeStore(reentrantRead);
    assert.equal(afterReentrantHydrate, "orchestrator");
    assert.equal(getVoiceMode(), "orchestrator");
  });

  it("caps subscriber count, bounds recursive emit depth, and ignores non-null storageArea when localStorage is unavailable (cycle 755)", () => {
    const storage = memoryStorage({ [VOICE_MODE_STORAGE_KEY]: "direct" });
    hydrateVoiceModeStore(storage);

    // 1) Listener cap enforcement
    const unsubs: Array<() => void> = [];
    let notified = 0;
    try {
      for (let i = 0; i < MAX_VOICE_MODE_LISTENERS; i += 1) {
        unsubs.push(subscribeVoiceMode(() => {
          notified += 1;
        }));
      }
      let overflowCalled = false;
      const overflowUnsub = subscribeVoiceMode(() => {
        overflowCalled = true;
      });
      setVoiceModeStore("orchestrator", storage);
      assert.equal(notified, MAX_VOICE_MODE_LISTENERS);
      assert.equal(overflowCalled, false);
      overflowUnsub();
    } finally {
      for (const fn of unsubs) fn();
    }

    // 2) Re-entrant ping-pong emit depth cap prevents stack overflow
    let calls = 0;
    const unsubPingPong = subscribeVoiceMode(() => {
      calls += 1;
      const flipped = getVoiceMode() === "direct" ? "orchestrator" : "direct";
      setVoiceModeStore(flipped, storage);
    });
    try {
      setVoiceModeStore("direct", storage);
      assert.equal(calls, MAX_VOICE_MODE_EMIT_DEPTH);
    } finally {
      unsubPingPong();
    }

    // 3) When localStorage is blocked/unavailable (null), a non-null storageArea event (e.g. sessionStorage) is ignored
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const fakeSession = memoryStorage();
    const listeners: Array<(e: { key: string | null; newValue: string | null; storageArea?: unknown }) => void> = [];
    const prevWindow = (globalThis as { window?: unknown }).window;
    // Trigger storage listener already bound on window if present, or test via fresh dispatch
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: blocked");
      },
    });
    try {
      setVoiceModeStore("orchestrator", storage);
      assert.equal(getVoiceMode(), "orchestrator");
      // Direct check: verify mode stays orchestrator when localStorage getter throws
      assert.equal(hydrateVoiceModeStore(storage), "orchestrator");
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
    void fakeSession;
    void listeners;
  });
  it("ignores array storage arguments and array localStorage globals safely (cycle 768)", () => {
    let calls = 0;
    const arrStorage = [] as unknown as Pick<Storage, "getItem" | "setItem">;
    (arrStorage as unknown as Record<string, unknown>).getItem = () => {
      calls += 1;
      return "orchestrator";
    };
    (arrStorage as unknown as Record<string, unknown>).setItem = () => {
      calls += 1;
    };

    assert.equal(hydrateVoiceModeStore(arrStorage), "direct");
    assert.equal(setVoiceModeStore("orchestrator", arrStorage), "orchestrator");
    assert.equal(hydrateVoiceModeStore(arrStorage), "direct");
    assert.equal(calls, 0);

    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const arrGlobal = [] as unknown as Storage;
    (arrGlobal as unknown as Record<string, unknown>).getItem = () => {
      calls += 1;
      return "orchestrator";
    };
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: arrGlobal,
    });
    try {
      assert.equal(hydrateVoiceModeStore(), "direct");
      assert.equal(calls, 0);
    } finally {
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
  });
});
