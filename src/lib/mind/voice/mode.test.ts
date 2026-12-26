import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseVoiceMode,
  readStoredVoiceMode,
  toggleVoiceMode,
  voiceModeLabel,
  writeStoredVoiceMode,
  commitVoiceMode,
  simulateVoiceModeReloadCycle,
  VOICE_MODE_STORAGE_KEY,
  type VoiceRoutingMode,
} from "./mode.ts";
import { shouldPersistVoiceMode } from "./errors.ts";

function memoryStorage(seed: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(seed));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    _store: store,
  };
}

describe("voice mode", () => {
  it("parses and toggles modes", () => {
    assert.equal(parseVoiceMode("orchestrator"), "orchestrator");
    assert.equal(parseVoiceMode("direct"), "direct");
    assert.equal(parseVoiceMode("nope"), "direct");
    assert.equal(parseVoiceMode(null), "direct");
    assert.equal(parseVoiceMode(undefined), "direct");
    assert.equal(toggleVoiceMode("direct"), "orchestrator");
    assert.equal(toggleVoiceMode("orchestrator"), "direct");
    assert.equal(voiceModeLabel("direct"), "Direct");
    assert.equal(voiceModeLabel("orchestrator"), "Orchestrator");
  });

  it("persists through a storage stub", () => {
    const storage = memoryStorage();
    writeStoredVoiceMode("orchestrator", storage);
    assert.equal(storage._store.get(VOICE_MODE_STORAGE_KEY), "orchestrator");
    assert.equal(readStoredVoiceMode(storage), "orchestrator");
  });

  it("normalizes invalid runtime modes on writeStoredVoiceMode and commitVoiceMode", () => {
    const storage = memoryStorage();
    writeStoredVoiceMode("bogus" as unknown as VoiceRoutingMode, storage);
    assert.equal(storage._store.get(VOICE_MODE_STORAGE_KEY), "direct");

    const committed = commitVoiceMode("evil" as unknown as VoiceRoutingMode, storage);
    assert.equal(committed, "direct");
    assert.equal(storage._store.get(VOICE_MODE_STORAGE_KEY), "direct");
  });

  it("rewrites corrupted stored values and survives malformed or throwing storage", () => {
    const corrupted = memoryStorage({ [VOICE_MODE_STORAGE_KEY]: "corrupted" });
    assert.equal(readStoredVoiceMode(corrupted), "direct");
    assert.equal(corrupted._store.get(VOICE_MODE_STORAGE_KEY), "direct");

    const malformed = {} as unknown as Pick<Storage, "getItem" | "setItem">;
    assert.equal(readStoredVoiceMode(malformed), "direct");
    assert.doesNotThrow(() => writeStoredVoiceMode("orchestrator", malformed));

    const throwing = {
      getItem: () => {
        throw new Error("storage blocked");
      },
      setItem: () => {
        throw new Error("quota exceeded");
      },
    };
    assert.equal(readStoredVoiceMode(throwing), "direct");
    assert.equal(commitVoiceMode("orchestrator", throwing), "orchestrator");
    const sim = simulateVoiceModeReloadCycle(throwing);
    assert.equal(sim.afterToggle, "orchestrator");
    assert.equal(sim.stored, null);
  });

  it("commitVoiceMode writes before React state would update (toggle-before-hydrate)", () => {
    const storage = memoryStorage();
    let ui: "direct" | "orchestrator" = "direct";
    const hydrated = false;
    // Old buggy path: gate write on hydrated → toggle is lost.
    if (shouldPersistVoiceMode(hydrated)) writeStoredVoiceMode(toggleVoiceMode(ui), storage);
    assert.equal(readStoredVoiceMode(storage), "direct");
    // Fixed path: sync commit on toggle.
    ui = commitVoiceMode(toggleVoiceMode(ui), storage);
    assert.equal(ui, "orchestrator");
    assert.equal(readStoredVoiceMode(storage), "orchestrator");
  });

  it("survives toggle → hydrate → reload without falling back to Direct", () => {
    const storage = memoryStorage();
    const cycle = simulateVoiceModeReloadCycle(storage);
    assert.equal(cycle.afterToggle, "orchestrator");
    assert.equal(cycle.afterHydrate, "orchestrator");
    assert.equal(cycle.afterReload, "orchestrator");
    assert.equal(cycle.stored, "orchestrator");
  });

  it("does not let hydrated+default Direct effect-write wipe a stored Orchestrator choice", () => {
    const storage = memoryStorage({ [VOICE_MODE_STORAGE_KEY]: "orchestrator" });
    // Simulate the race: effect marks hydrated while UI mode still SSR default.
    let ui: "direct" | "orchestrator" = "direct";
    const hydrated = true;
    if (shouldPersistVoiceMode(hydrated)) {
      // This is the dangerous write the old effect did — prove storage would be wiped:
      const wiped = memoryStorage({ [VOICE_MODE_STORAGE_KEY]: "orchestrator" });
      writeStoredVoiceMode(ui, wiped);
      assert.equal(readStoredVoiceMode(wiped), "direct");
    }
    // Fixed controller never effect-writes the default; hydrate only reads.
    ui = readStoredVoiceMode(storage);
    assert.equal(ui, "orchestrator");
    assert.equal(readStoredVoiceMode(storage), "orchestrator");
  });

  it("handles non-string stored tokens, invalid toggleVoiceMode runtime values, and null storage in reload sim (cycle 669)", () => {
    const rawMap = new Map<string, unknown>([[VOICE_MODE_STORAGE_KEY, 42]]);
    const weirdStorage = {
      getItem: (k: string) => (rawMap.has(k) ? (rawMap.get(k) as string) : null),
      setItem: (k: string, v: string) => {
        rawMap.set(k, v);
      },
    };
    assert.equal(readStoredVoiceMode(weirdStorage), "direct");
    assert.equal(rawMap.get(VOICE_MODE_STORAGE_KEY), "direct");

    assert.equal(toggleVoiceMode("unknown" as unknown as VoiceRoutingMode), "direct");

    const simNull = simulateVoiceModeReloadCycle(null);
    assert.equal(simNull.afterToggle, "orchestrator");
    assert.equal(simNull.afterHydrate, "direct");
    assert.equal(simNull.afterReload, "direct");
    assert.equal(simNull.stored, null);
  });

  it("single-reads storage methods, normalizes non-string stored reads, and freezes reload sim result (cycle 700)", () => {
    let getReads = 0;
    let setReads = 0;
    const backing = new Map<string, unknown>([[VOICE_MODE_STORAGE_KEY, "corrupted"]]);
    const hostileStorage = {
      get getItem() {
        getReads += 1;
        if (getReads > 1) return "not-a-function";
        return (k: string) => (backing.has(k) ? (backing.get(k) as string) : null);
      },
      get setItem() {
        setReads += 1;
        if (setReads > 1) return "not-a-function";
        return (k: string, v: string) => {
          backing.set(k, v);
        };
      },
    } as unknown as Pick<Storage, "getItem" | "setItem">;

    assert.equal(readStoredVoiceMode(hostileStorage), "direct");
    assert.equal(getReads, 1);
    assert.equal(setReads, 1);
    assert.equal(backing.get(VOICE_MODE_STORAGE_KEY), "direct");

    let writeSetReads = 0;
    const writeHostile = {
      get setItem() {
        writeSetReads += 1;
        if (writeSetReads > 1) return "not-a-function";
        return (k: string, v: string) => {
          backing.set(k, v);
        };
      },
    } as unknown as Pick<Storage, "setItem">;
    writeStoredVoiceMode("orchestrator", writeHostile);
    assert.equal(writeSetReads, 1);
    assert.equal(backing.get(VOICE_MODE_STORAGE_KEY), "orchestrator");

    const nonStringSim = simulateVoiceModeReloadCycle({
      getItem: () => 123 as unknown as string,
      setItem: () => {},
    });
    assert.equal(nonStringSim.stored, null);
    assert.equal(Object.isFrozen(nonStringSim), true);
  });
  it("rejects array storage objects across read/write/simulate helpers (cycle 768)", () => {
    let calls = 0;
    const arrStorage = [] as unknown as Pick<Storage, "getItem" | "setItem">;
    (arrStorage as unknown as Record<string, unknown>).getItem = () => {
      calls += 1;
      return "orchestrator";
    };
    (arrStorage as unknown as Record<string, unknown>).setItem = () => {
      calls += 1;
    };

    assert.equal(readStoredVoiceMode(arrStorage), "direct");
    writeStoredVoiceMode("orchestrator", arrStorage);
    const sim = simulateVoiceModeReloadCycle(arrStorage);
    assert.equal(sim.afterToggle, "orchestrator");
    assert.equal(sim.afterHydrate, "direct");
    assert.equal(sim.afterReload, "direct");
    assert.equal(sim.stored, null);
    assert.equal(calls, 0);
  });
});
