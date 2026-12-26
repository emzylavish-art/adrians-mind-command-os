import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DEFAULT_PIPECAT_SAMPLE_RATE,
  DEFAULT_PIPECAT_WS_URL,
} from "./pipecat-session.ts";
import {
  PIPECAT_WIRE_SAMPLE_RATE_STORAGE_KEY,
  PIPECAT_WS_URL_STORAGE_KEY,
  PIPELINE_MODE_STORAGE_KEY,
  createSafeVoiceSecretMinter,
  readStoredPipecatWireSampleRate,
  readStoredPipecatWsUrl,
  readStoredPipelineMode,
  resolveInitialLiveVoiceConfig,
  sanitizePipecatWsUrl,
  writeStoredPipelineMode,
} from "./transport-selector.ts";
import {
  INACTIVE_IMAGE_CONTEXT_RESULT,
  MAX_HEALTH_URL_LEN,
  MAX_HEALTH_URL_SCAN_LEN,
  MAX_LAST_TRANSCRIPT_CHARS,
  OFF_STATE,
  createCanceledHealthResult,
  getSafeDocument,
  getSafeLocalStorage,
  readSafeOptionBoolean,
  readSafeOptionFn,
  resolveHealthCheckUrl,
  safeAbortController,
  safeInvoke,
  safeInvokeAsync,
  safeReadAbortSignal,
  safeReadLastTranscript,
  safeReadSessionActive,
} from "./use-live-voice-session-guards.ts";

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("useLiveVoiceSession config & secret minter hardening (cycle 658)", () => {
  it("validates pipelineMode on writeStoredPipelineMode and guards invalid runtime fallbacks on storage reads", () => {
    const storage = makeMemoryStorage();
    const written = writeStoredPipelineMode("bogus_mode" as unknown as "pipecat", storage);
    assert.equal(written, "xai_realtime");
    assert.equal(storage.getItem(PIPELINE_MODE_STORAGE_KEY), "xai_realtime");

    assert.equal(
      readStoredPipelineMode(makeMemoryStorage(), "not_a_mode" as unknown as "pipecat"),
      "xai_realtime",
    );
    assert.equal(
      sanitizePipecatWsUrl("http://evil.example/ws", "javascript:alert(1)"),
      DEFAULT_PIPECAT_WS_URL,
    );
    assert.equal(
      readStoredPipecatWsUrl(makeMemoryStorage(), "ws://user:pass@127.0.0.1:8765/ws"),
      DEFAULT_PIPECAT_WS_URL,
    );
    assert.equal(
      readStoredPipecatWireSampleRate(makeMemoryStorage(), 44100 as unknown as 16000),
      DEFAULT_PIPECAT_SAMPLE_RATE,
    );
  });

  it("resolveInitialLiveVoiceConfig sanitizes option overrides and falls back to stored config", () => {
    const storage = makeMemoryStorage({
      [PIPELINE_MODE_STORAGE_KEY]: "whisper_loop",
      [PIPECAT_WS_URL_STORAGE_KEY]: "wss://voice.internal:8765/ws",
      [PIPECAT_WIRE_SAMPLE_RATE_STORAGE_KEY]: "8000",
    });

    // Invalid/malicious overrides fall back cleanly to valid stored values
    const fromBadOverrides = resolveInitialLiveVoiceConfig(
      {
        pipelineMode: "invalid_mode",
        pipecatWsUrl: "javascript:alert(1)",
        wireSampleRate: Number.NaN,
      },
      storage,
    );
    assert.deepEqual(fromBadOverrides, {
      pipelineMode: "whisper_loop",
      pipecatWsUrl: "wss://voice.internal:8765/ws",
      wireSampleRate: 8000,
    });

    // Valid overrides win and trim surrounding whitespace on URL
    const fromGoodOverrides = resolveInitialLiveVoiceConfig(
      {
        pipelineMode: "pipecat",
        pipecatWsUrl: "  ws://127.0.0.1:9001/ws  ",
        wireSampleRate: 16000,
      },
      storage,
    );
    assert.deepEqual(fromGoodOverrides, {
      pipelineMode: "pipecat",
      pipecatWsUrl: "ws://127.0.0.1:9001/ws",
      wireSampleRate: 16000,
    });
  });

  it("createSafeVoiceSecretMinter handles pre-abort, mid-flight abort, rejected abort, malformed tokens, and non-finite expiresAt", async () => {
    let calls = 0;
    const preAborted = new AbortController();
    preAborted.abort();
    const minterPre = createSafeVoiceSecretMinter(async () => {
      calls += 1;
      return { ok: true, value: "tok_abc", expiresAt: 1234 };
    });
    const preRes = await minterPre(preAborted.signal);
    assert.deepEqual(preRes, { ok: false, error: "Voice start canceled." });
    assert.equal(calls, 0);

    // Mid-flight abort on rejection returns canceled message
    const abortCtrl = new AbortController();
    const minterAbortThrow = createSafeVoiceSecretMinter(async () => {
      abortCtrl.abort();
      throw new Error("socket hang up");
    });
    const abortThrowRes = await minterAbortThrow(abortCtrl.signal);
    assert.deepEqual(abortThrowRes, { ok: false, error: "Voice start canceled." });

    // Empty, whitespace-only, or control/comma-containing tokens are rejected
    for (const badVal of ["", "   ", "tok\nnewline", "tok,comma", "tok with space", 42]) {
      const m = createSafeVoiceSecretMinter(async () => ({
        ok: true,
        value: badVal,
        expiresAt: 999,
      }));
      const res = await m();
      assert.equal(res.ok, false);
      if (!res.ok) assert.match(res.error, /no token/i);
    }

    // Non-finite or negative expiresAt normalizes to 0; valid value trims cleanly
    const validMinter = createSafeVoiceSecretMinter(async () => ({
      ok: true,
      value: "  ek_live_token_123  ",
      expiresAt: Number.NaN,
    }));
    const validRes = await validMinter();
    assert.deepEqual(validRes, { ok: true, value: "ek_live_token_123", expiresAt: 0 });

    const positiveExpMinter = createSafeVoiceSecretMinter(async () => ({
      ok: true,
      value: "ek_live_token_456",
      expiresAt: 1_760_000_000,
    }));
    assert.deepEqual(await positiveExpMinter(), {
      ok: true,
      value: "ek_live_token_456",
      expiresAt: 1_760_000_000,
    });

    // Non-object / array payloads fail cleanly without throwing
    const arrayMinter = createSafeVoiceSecretMinter(async () => []);
    const arrayRes = await arrayMinter();
    assert.equal(arrayRes.ok, false);
  });

  it("use-live-voice-session.ts adopts config/minter helpers, post-unmount guards, saved mode propagation, and SSR document guards", () => {
    const src = fs.readFileSync(
      path.join(path.dirname(new URL(import.meta.url).pathname), "use-live-voice-session.ts"),
      "utf8",
    );
    assert.match(src, /resolveInitialLiveVoiceConfig\(options,\s*getSafeLocalStorage\(\)\)/);
    assert.match(src, /createSafeVoiceSecretMinter\(\(\) => createVoiceClientSecret\(\)\)/);
    assert.match(src, /const saved = writeStoredPipelineMode\([\s\S]*?return ensureSession\(\)\.setPipelineMode\(saved\);/);
    assert.match(src, /const doc = getSafeDocument\(\);[\s\S]*?if \(!doc\) return;/);
    const mountedGuards = src.match(/if \(!mountedRef\.current\) return;/g) ?? [];
    assert.ok(
      mountedGuards.length >= 12,
      "expected >= 12 mountedRef.current guards in use-live-voice-session.ts, got " + mountedGuards.length,
    );
  });

  it("use-live-voice-session.ts guards null options, hostile storage, DOM listeners, and abort/dispose teardown (cycle 675)", () => {
    const src = fs.readFileSync(
      path.join(path.dirname(new URL(import.meta.url).pathname), "use-live-voice-session.ts"),
      "utf8",
    );
    assert.match(src, /from "\.\/use-live-voice-session-guards\.ts"/);
    assert.match(src, /const safeOptions: UseLiveVoiceSessionOptions =[\s\S]*?options && typeof options === "object" && !Array\.isArray\(options\) \? options : \{\};/);
    assert.match(src, /readSafeOptionFn<LiveSessionDeps\["mintSecret"\]>\(/);
    assert.match(src, /readSafeOptionFn<\(\) => boolean>\([\s\S]*?"isOverlayMicOpen"/);
    assert.match(src, /safeAbortController\(healthProbeAbortRef\.current\)/);
    assert.match(src, /const addListener = safeReadProp\(doc, "addEventListener"\);/);
    assert.match(src, /const removeListener = safeReadProp\(doc, "removeEventListener"\);/);
  });

  it("use-live-voice-session.ts isolates consumer callbacks, syncs applied URL/rate, and guards DOM/AbortController/end/lastTranscript (cycle 694)", () => {
    const src = fs.readFileSync(
      path.join(path.dirname(new URL(import.meta.url).pathname), "use-live-voice-session.ts"),
      "utf8",
    );
    assert.match(src, /safeInvoke\(/);
    assert.match(src, /readSafeOptionFn<\(resolution: VoiceTransportResolution\) => void>\([\s\S]*?"onTransportChange"/);
    assert.match(src, /readStoredVoiceChoice\(getSafeLocalStorage\(\)\)/);
    assert.match(src, /const applied = await session\.setPipecatWsUrl\(saved\);/);
    assert.match(src, /const applied = await session\.setWireSampleRate\(saved\);/);
    assert.match(src, /safeReadProp\(speaker, "setMuted"\)/);
    assert.match(src, /const AbortCtor = safeReadProp\(globalThis, "AbortController"\);/);
    assert.match(src, /safeReadProp\(doc, "visibilityState"\) === "hidden"/);
    assert.match(src, /lastTranscript: \(\) => safeReadLastTranscript\(sessionRef\.current\)/);
  });

  it("hardens single-read hostile/flipping getters, bounded health URL, async rejection isolation, and frozen snapshots (cycle 709)", async () => {
    // 1. getSafeLocalStorage single-reads localStorage and getItem without throwing on hostile getters
    let storageReads = 0;
    const validStorage = makeMemoryStorage();
    const flippingHost = {
      get localStorage() {
        storageReads += 1;
        return storageReads === 1 ? validStorage : null;
      },
    };
    assert.equal(getSafeLocalStorage(flippingHost), validStorage);
    assert.equal(storageReads, 1);

    const throwingHost = {
      get localStorage() {
        throw new Error("SecurityError: storage blocked");
      },
    };
    assert.equal(getSafeLocalStorage(throwingHost), null);

    // 2. getSafeDocument single-reads document and handles throwing/non-object hosts
    let docReads = 0;
    const fakeDoc = { addEventListener() {} };
    const flippingDocHost = {
      get document() {
        docReads += 1;
        return docReads === 1 ? fakeDoc : null;
      },
    };
    assert.equal(getSafeDocument(flippingDocHost), fakeDoc);
    assert.equal(docReads, 1);
    assert.equal(
      getSafeDocument({
        get document() {
          throw new Error("SSR trap");
        },
      }),
      null,
    );

    // 3. readSafeOptionFn single-reads flipping/throwing option getters
    let mintReads = 0;
    const mintFn = async () => ({ ok: false as const, error: "nope" });
    const flippingOptions = {
      get mintSecret() {
        mintReads += 1;
        return mintReads === 1 ? mintFn : "not-a-fn";
      },
      get onError() {
        throw new Error("hostile getter");
      },
    };
    assert.equal(readSafeOptionFn(flippingOptions, "mintSecret"), mintFn);
    assert.equal(mintReads, 1);
    assert.equal(readSafeOptionFn(flippingOptions, "onError"), undefined);

    // 4. safeAbortController single-reads abort with receiver binding and isolates throws
    let abortCalls = 0;
    let boundThis: unknown = null;
    const fakeController = {
      get abort() {
        abortCalls += 1;
        if (abortCalls > 1) throw new Error("double-read");
        return function (this: unknown) {
          boundThis = this;
        };
      },
    } as unknown as AbortController;
    safeAbortController(fakeController);
    assert.equal(abortCalls, 1);
    assert.equal(boundThis, fakeController);

    // 5. safeReadAbortSignal isolates throwing signal getters
    assert.equal(
      safeReadAbortSignal({
        get signal() {
          throw new Error("signal getter exploded");
        },
      } as unknown as AbortController),
      undefined,
    );

    // 6. safeReadLastTranscript handles non-string and throwing getters
    assert.equal(safeReadLastTranscript(null), "");
    assert.equal(safeReadLastTranscript({ lastTranscript: 12345 }), "");
    assert.equal(
      safeReadLastTranscript({
        get lastTranscript() {
          throw new Error("getter threw");
        },
      }),
      "",
    );
    assert.equal(safeReadLastTranscript({ lastTranscript: "hello world" }), "hello world");

    // 7. safeInvoke & safeInvokeAsync isolate sync throws and async rejections
    safeInvoke(() => {
      throw new Error("consumer boom");
    });
    safeInvokeAsync(() => Promise.reject(new Error("async start failed")));
    await new Promise((r) => setTimeout(r, 10));

    // 8. createCanceledHealthResult bounds huge URLs and returns frozen snapshots
    const hugeUrl = "  ws://127.0.0.1:8765/" + "a".repeat(5000) + "  ";
    const canceled = createCanceledHealthResult(hugeUrl);
    assert.equal(canceled.ok, false);
    assert.equal(canceled.url.length, 2048);
    assert.equal(Object.isFrozen(canceled), true);

    // 9. Static snapshots are frozen
    assert.equal(Object.isFrozen(OFF_STATE), true);
    assert.equal(Object.isFrozen(INACTIVE_IMAGE_CONTEXT_RESULT), true);
  });

  it("bounds canceled health URL pre-trim scan & lastTranscript length, and rejects arrays in guards (cycle 762)", () => {
    // Array objects cannot masquerade as localStorage, document, AbortController, AbortSignal, or options bags
    const arrStorage = Object.assign([], { getItem: () => "x" });
    assert.equal(getSafeLocalStorage({ localStorage: arrStorage }), null);
    assert.equal(getSafeDocument({ document: [] }), null);
    let arrayAbortCalled = false;
    const arrController = Object.assign([], {
      abort: () => {
        arrayAbortCalled = true;
      },
      signal: [],
    }) as unknown as AbortController;
    safeAbortController(arrController);
    assert.equal(arrayAbortCalled, false);
    assert.equal(safeReadAbortSignal(arrController), undefined);
    assert.equal(safeReadAbortSignal({ signal: [] } as unknown as AbortController), undefined);
    assert.equal(readSafeOptionFn(["a"], "map"), undefined);

    // safeInvokeAsync ignores non-function inputs without throwing
    safeInvokeAsync(null as unknown as () => Promise<unknown>);

    // createCanceledHealthResult bounds huge URLs before .trim()
    const giantWhitespace = " ".repeat(MAX_HEALTH_URL_SCAN_LEN + 500) + "ws://127.0.0.1:8765/ws";
    const wsCanceled = createCanceledHealthResult(giantWhitespace);
    assert.equal(wsCanceled.url, "");
    const giantUrl = "  ws://127.0.0.1:8765/" + "x".repeat(MAX_HEALTH_URL_SCAN_LEN + 500);
    const urlCanceled = createCanceledHealthResult(giantUrl);
    assert.equal(urlCanceled.url.length, MAX_HEALTH_URL_LEN);

    // safeReadLastTranscript caps oversized transcript strings
    const hugeTranscript = "a".repeat(MAX_LAST_TRANSCRIPT_CHARS + 250);
    const bounded = safeReadLastTranscript({ lastTranscript: hugeTranscript });
    assert.equal(bounded.length, MAX_LAST_TRANSCRIPT_CHARS);
  });

  it("hardens hook option booleans, session active/transcript array rejection, health URL override, and strict setMuted (cycle 765)", () => {
    // readSafeOptionBoolean rejects arrays, null, non-booleans, and throwing getters
    assert.equal(readSafeOptionBoolean(null, "allowFallback"), false);
    assert.equal(readSafeOptionBoolean(Object.assign([], { allowFallback: true }), "allowFallback"), false);
    assert.equal(readSafeOptionBoolean({ allowFallback: "true" }, "allowFallback"), false);
    assert.equal(readSafeOptionBoolean({ allowFallback: 1 }, "allowFallback"), false);
    assert.equal(readSafeOptionBoolean({ get allowFallback() { throw new Error("boom"); } }, "allowFallback"), false);
    assert.equal(readSafeOptionBoolean({ allowFallback: true }, "allowFallback"), true);

    // safeReadSessionActive rejects arrays, null, non-booleans, and throwing getters
    assert.equal(safeReadSessionActive(null), false);
    assert.equal(safeReadSessionActive(Object.assign([], { isActive: true })), false);
    assert.equal(safeReadSessionActive({ isActive: "yes" }), false);
    assert.equal(safeReadSessionActive({ isActive: 1 }), false);
    assert.equal(safeReadSessionActive({ get isActive() { throw new Error("boom"); } }), false);
    assert.equal(safeReadSessionActive({ isActive: true }), true);

    // safeReadLastTranscript rejects arrays masquerading as sessions
    assert.equal(safeReadLastTranscript(Object.assign([], { lastTranscript: "leaked" })), "");

    // resolveHealthCheckUrl falls back on undefined and rejects non-string overrides
    assert.equal(resolveHealthCheckUrl(undefined, "ws://127.0.0.1:8765/ws"), "ws://127.0.0.1:8765/ws");
    assert.equal(resolveHealthCheckUrl("wss://custom.example/ws", "ws://127.0.0.1:8765/ws"), "wss://custom.example/ws");
    assert.equal(resolveHealthCheckUrl(12345, "ws://127.0.0.1:8765/ws"), "");
    assert.equal(resolveHealthCheckUrl(null, "ws://127.0.0.1:8765/ws"), "");

    // Hook source enforces strict boolean guards and array rejection
    const src = fs.readFileSync(
      path.join(path.dirname(new URL(import.meta.url).pathname), "use-live-voice-session.ts"),
      "utf8",
    );
    assert.match(src, /allowFallback: readSafeOptionBoolean\(optionsRef\.current, "allowFallback"\)/);
    assert.match(src, /return checkOpen\.call\(optionsRef\.current\) === true;/);
    assert.match(src, /if \(!mountedRef\.current \|\| typeof next !== "boolean"\) return;/);
    assert.match(src, /const targetUrl = resolveHealthCheckUrl\(urlOverride, pipecatWsUrlRef\.current\);/);
    assert.match(src, /if \(hidden && safeReadSessionActive\(sessionRef\.current\)\)/);
  });
});
