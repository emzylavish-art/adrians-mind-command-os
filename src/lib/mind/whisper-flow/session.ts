/**
 * Whisper Flow session: Handy capture plus the provided transcribe function.
 * Browser speech is not the product path and is not started.
 * Finalized segments go through command parsing, local refine, and caret insert.
 * Optional LLM refine is non-blocking and toggleable.
 */

import { captureInsertTarget, insertTextAtCaret, isEditableTarget, type InsertTarget } from "./insert.ts";
import { parseVoiceCommands, commandToInsert, type VoiceCommand } from "./commands.ts";
import { refineDictationLocal } from "./refine.ts";
import {
  createWhisperFlowState,
  finishWhisperFlow,
  reduceWhisperFlow,
} from "./machine.ts";
import type { WhisperFlowState } from "./types.ts";
import { mapWhisperMicError } from "./errors.ts";
import { createWhisperCapture, type WhisperCapture, type WhisperChunk } from "./capture.ts";
import { transcribeWhisperChunk, type TranscribeFn } from "./client.ts";
import { DICTATE_MIC_TIMEOUT_MS, withDictateTimeout } from "./dictate-timeout.ts";

export type BrowserSpeechRec = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort?: () => void;
  onresult: ((event: BrowserSpeechResultEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

export type BrowserSpeechResultEvent = {
  resultIndex: number;
  results: ArrayLike<{ isFinal?: boolean; 0?: { transcript?: string } } | undefined>;
};

export type BrowserSpeechCtor = new () => BrowserSpeechRec;

export type WhisperSessionHandlers = {
  onState: (state: WhisperFlowState) => void;
  onInterim?: (text: string) => void;
  /** Called after a segment is inserted (refined). */
  onInserted?: (text: string) => void;
  /** Undo last committed segment (scratch/delete). */
  onUndoLastSegment?: () => void;
  onSelectAll?: () => void;
  /** Optional async LLM refine; must not block — fire-and-forget. */
  llmRefine?: (text: string) => Promise<string | null>;
  llmRefineEnabled?: boolean;
  transcribe?: TranscribeFn;
  speechCtor?: () => BrowserSpeechCtor | null;
  requireBrowserSpeech?: () => boolean;
  getTarget?: () => InsertTarget;
  captureFactory?: typeof createWhisperCapture;
  language?: () => string;
  formatTranscript?: (raw: string) => string;
  canInsert?: () => boolean;
  getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>;
};

export type WhisperSession = {
  start: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  stop: () => Promise<void>;
  cancel: () => void;
  getState: () => WhisperFlowState;
  /** Segments committed this session (for undo). */
  segments: string[];
};

function defaultSpeechCtor(): BrowserSpeechCtor | null {
  const w = globalThis as unknown as {
    SpeechRecognition?: BrowserSpeechCtor;
    webkitSpeechRecognition?: BrowserSpeechCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function applyCommandsAndRefine(
  raw: string,
  opts: { addPunctuation?: boolean },
): {
  insertPieces: string[];
  commands: VoiceCommand[];
  discardSegment: boolean;
  undoPrevious: boolean;
  refined: string;
} {
  const parsed = parseVoiceCommands(raw);
  const hasScratchCmd = parsed.commands.some(
    (c) => c.kind === "scratch_that" || c.kind === "delete_that",
  );
  const insertPieces: string[] = [];
  for (const cmd of parsed.commands) {
    // Control commands are not insertable as text.
    if (cmd.kind === "scratch_that" || cmd.kind === "delete_that") continue;
    const piece = commandToInsert(cmd.kind);
    if (piece) insertPieces.push(piece);
  }
  // If the utterance was only a scratch/delete command, discard + undo.
  if (hasScratchCmd && !parsed.text.trim()) {
    return {
      insertPieces: [],
      commands: parsed.commands,
      discardSegment: true,
      undoPrevious: true,
      refined: "",
    };
  }
  const refined = refineDictationLocal(parsed.text, opts);
  if (refined.discardSegment) {
    return {
      insertPieces: [],
      commands: parsed.commands,
      discardSegment: true,
      undoPrevious: true,
      refined: "",
    };
  }
  if (refined.text) insertPieces.push(refined.text);
  return {
    insertPieces,
    commands: parsed.commands,
    discardSegment: false,
    undoPrevious: refined.undoPrevious || hasScratchCmd,
    refined: refined.text,
  };
}

export function createWhisperSession(handlers: WhisperSessionHandlers): WhisperSession {
  let state = createWhisperFlowState();
  const segments: string[] = [];
  let target: InsertTarget = { kind: "none" };
  let rec: BrowserSpeechRec | null = null;
  let capture: WhisperCapture | null = null;
  let mode: "browser" | "stt" | "none" = "none";
  let userStopped = false;
  let paused = false;
  let generation = 0;
  let browserCtor: BrowserSpeechCtor | null = null;
  let queue: Promise<void> = Promise.resolve();
  let finishing: Promise<void> | null = null;
  let levelTimer: ReturnType<typeof setInterval> | null = null;
  let abortTranscribe: AbortController | null = null;

  const setState = (next: WhisperFlowState) => {
    state = next;
    handlers.onState(next);
  };
  const dispatch = (action: Parameters<typeof reduceWhisperFlow>[1]) => {
    setState(reduceWhisperFlow(state, action));
  };

  const clearLevel = () => {
    if (levelTimer) clearInterval(levelTimer);
    levelTimer = null;
  };

  const commitSegment = (raw: string) => {
    if (target.kind === "none" || !target.el.isConnected || !isEditableTarget(target.el) || (handlers.canInsert && !handlers.canInsert())) return;
    const run = generation;
    const result = applyCommandsAndRefine(handlers.formatTranscript?.(raw) ?? raw, { addPunctuation: true });

    for (const cmd of result.commands) {
      if (cmd.kind === "pause") {
        pause();
      } else if (cmd.kind === "resume") {
        resume();
      } else if (cmd.kind === "stop") {
        void stop();
      } else if (cmd.kind === "select_all") {
        handlers.onSelectAll?.();
      } else if (cmd.kind === "delete_that" || cmd.kind === "scratch_that") {
        // handled via undoPrevious below
      }
    }

    if (result.undoPrevious || result.discardSegment) {
      if (segments.length) {
        segments.pop();
        handlers.onUndoLastSegment?.();
      }
      if (result.discardSegment) return;
    }

    if (!result.insertPieces.length) return;

    let combined = "";
    for (const piece of result.insertPieces) {
      const inserted = insertTextAtCaret(target, piece);
      if (inserted.ok) combined += (combined && !/^[\s.,!?;:]/.test(piece) ? " " : "") + inserted.inserted;
    }
    // No insertion receipt (or refine request) for a vanished or read-only target.
    if (!combined) return;

    if (result.refined) {
      segments.push(result.refined);
      dispatch({ type: "chunk_ok", text: result.refined });
      handlers.onInserted?.(result.refined);

      if (handlers.llmRefineEnabled && handlers.llmRefine) {
        const snapshot = result.refined;
        void handlers.llmRefine(snapshot).then((better) => {
          // Do not show a previous session's refinement in a new destination.
          if (run === generation && !abortTranscribe?.signal.aborted && better && better.trim() && better.trim() !== snapshot) {
            handlers.onState({
              ...state,
              status: "Optional LLM refinement available (local text already inserted). Nothing was auto-replaced.",
            });
          }
        }).catch(() => {
          if (run !== generation || abortTranscribe?.signal.aborted) return;
          handlers.onState({
            ...state,
            status: "Optional LLM refinement failed. Local refinement was kept. Nothing was invented.",
          });
        });
      }
    } else if (combined) {
      dispatch({ type: "chunk_ok", text: combined });
      handlers.onInserted?.(combined);
    }
  };

  const stopBrowser = () => {
    const r = rec;
    rec = null;
    if (!r) return;
    try {
      r.onresult = null;
      r.onerror = null;
      r.onend = null;
      r.stop();
    } catch {
      try {
        r.abort?.();
      } catch {
        /* ignore */
      }
    }
  };

  const active = (run: number) => run === generation && !!abortTranscribe && !abortTranscribe.signal.aborted;
  function fail(run: number, message: string) {
    if (!active(run)) return;
    userStopped = true;
    abortTranscribe?.abort();
    stopBrowser();
    clearLevel();
    capture?.cancel();
    capture = null;
    mode = "none";
    dispatch({ type: "error", message, retryable: true });
  }

  function startBrowser(Ctor: BrowserSpeechCtor, run: number) {
    mode = "browser";
    browserCtor = Ctor;
    const recognition = new Ctor();
    recognition.lang = handlers.language?.() || "en-US";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      if (!active(run) || rec !== recognition || paused || userStopped) return;
      let interim = "";
      let finals = "";
      for (let i = event.resultIndex || 0; i < event.results.length; i++) {
        const row = event.results[i];
        const transcript = row?.[0]?.transcript ?? "";
        if (row?.isFinal) finals += transcript;
        else interim += transcript;
      }
      handlers.onInterim?.(interim.trim());
      if (finals.trim()) commitSegment(finals);
    };
    recognition.onerror = (event) => {
      if (!active(run) || rec !== recognition || userStopped) return;
      const code = (event.error || "").toLowerCase();
      if (code === "no-speech") return;
      fail(run, code === "not-allowed" || code === "service-not-allowed"
        ? "Microphone permission was denied for browser speech. Allow the mic, then Retry."
        : "Browser speech stopped (" + (code || "error") + "). No cloud provider was substituted.");
    };
    recognition.onend = () => {
      if (!active(run) || rec !== recognition || paused || userStopped) return;
      try { recognition.start(); }
      catch { fail(run, "Browser speech ended. Start again to continue."); }
    };
    rec = recognition;
    recognition.start();
    // Browser SpeechRecognition does not expose actual amplitude. No fake meter.
  }

  function enqueue(chunk: WhisperChunk, run: number) {
    const signal = abortTranscribe?.signal;
    if (!active(run) || !handlers.transcribe || !signal) return;
    queue = queue.then(async () => {
      if (!active(run)) return;
      if (target.kind === "none" || !target.el.isConnected || !isEditableTarget(target.el) || (handlers.canInsert && !handlers.canInsert())) {
        fail(run, "The dictation destination changed. Remaining audio was not submitted.");
        return;
      }
      dispatch({ type: "chunk_transcribing" });
      try {
        // Serialize in capture order and never retry an ambiguous paid request.
        const result = await withDictateTimeout(transcribeWhisperChunk(chunk, handlers.transcribe!, { signal, maxAttempts: 1 }), 30000, "Transcription timed out; delivery could not be confirmed.");
        if (!active(run)) return;
        if (!result.ok) { fail(run, result.error); return; }
        commitSegment(result.text);
      } catch (error) {
        if (active(run)) fail(run, error instanceof Error ? error.message : "Transcription failed.");
      }
    });
  }

  async function startCapture(run: number, signal: AbortSignal) {
    if (!handlers.transcribe) { fail(run, "No transcription provider is configured."); return; }
    mode = "stt";
    try {
      const candidate = await withDictateTimeout((handlers.captureFactory ?? createWhisperCapture)({
        getUserMedia: handlers.getUserMedia,
        signal,
        onChunk: (chunk) => {
          if (active(run) && !paused && !userStopped) enqueue(chunk, run);
        },
        onTrackEnded: () => fail(run, "The microphone track ended or the device changed. Dictation stopped."),
        onError: (message) => fail(run, message),
      }).then(result => {
        if (!active(run) || userStopped) result.cancel();
        return result;
      }), DICTATE_MIC_TIMEOUT_MS, "Dictation timed out waiting for the microphone.");
      if (!active(run) || userStopped) { candidate.cancel(); return; }
      capture = candidate;
      await withDictateTimeout(candidate.start(), DICTATE_MIC_TIMEOUT_MS, "Dictation timed out starting the microphone.");
      if (!active(run) || userStopped) { candidate.cancel(); return; }
      if (paused) candidate.pause();
      clearLevel();
      levelTimer = setInterval(() => {
        if (active(run) && capture === candidate && !paused && !userStopped) dispatch({ type: "level", level: candidate.getLevel() });
      }, 100);
    } catch (err) {
      if (active(run) && !userStopped) fail(run, mapWhisperMicError(err));
    }
  }

  async function start() {
    if (state.phase !== "idle" && state.phase !== "error") return;
    abortTranscribe?.abort();
    capture?.cancel();
    stopBrowser();
    clearLevel();
    const run = ++generation;
    const controller = new AbortController();
    abortTranscribe = controller;
    queue = Promise.resolve();
    finishing = null;
    segments.length = 0;
    userStopped = false;
    paused = false;
    mode = "none";
    target = (handlers.getTarget ?? captureInsertTarget)();
    dispatch({ type: "start" });
    if (target.kind === "none" || !target.el.isConnected || !isEditableTarget(target.el)) {
      fail(run, "Select an editable text field before starting dictation.");
      return;
    }
    const Ctor = handlers.speechCtor?.() ?? null;
    if (Ctor) {
      try { startBrowser(Ctor, run); }
      catch { fail(run, "Browser speech could not start. No cloud provider was substituted."); }
      return;
    }
    if (handlers.requireBrowserSpeech?.()) {
      fail(run, "Browser speech is unavailable. Choose another transcription provider explicitly.");
      return;
    }
    await startCapture(run, controller.signal);
  }

  function pause() {
    if (userStopped || (state.phase !== "listening" && state.phase !== "transcribing")) return;
    paused = true;
    dispatch({ type: "pause" });
    if (mode === "browser") stopBrowser();
    if (mode === "stt") capture?.pause();
    clearLevel();
  }

  function resume() {
    if (userStopped || state.phase !== "paused") return;
    paused = false;
    dispatch({ type: "resume" });
    const run = generation;
    if (mode === "browser" && browserCtor) {
      try { startBrowser(browserCtor, run); }
      catch { fail(run, "Browser speech could not resume. No cloud provider was substituted."); }
    } else if (mode === "stt" && capture) {
      capture.resume();
      clearLevel();
      levelTimer = setInterval(() => {
        if (active(run) && capture && !paused && !userStopped) dispatch({ type: "level", level: capture.getLevel() });
      }, 100);
    }
  }

  function stop(): Promise<void> {
    if (finishing) return finishing;
    if (state.phase === "idle" || state.phase === "error") return Promise.resolve();
    const run = generation;
    userStopped = true;
    paused = false;
    clearLevel();
    dispatch({ type: "stop_begin" });
    stopBrowser();
    const current = capture;
    capture = null;
    if (!current) {
      abortTranscribe?.abort();
      setState(finishWhisperFlow(state));
      mode = "none";
      return Promise.resolve();
    }
    finishing = (async () => {
      try {
        const last = await current.stop();
        if (!active(run)) return;
        if (last && last.blob.size >= 32) enqueue(last, run);
        await queue;
        if (!active(run)) return;
        setState(finishWhisperFlow(state));
        mode = "none";
        abortTranscribe?.abort();
      } catch (err) {
        if (active(run)) fail(run, err instanceof Error ? err.message : "Dictation could not finish.");
      } finally {
        if (run === generation) finishing = null;
      }
    })();
    return finishing;
  }

  function cancel() {
    ++generation;
    userStopped = true;
    clearLevel();
    stopBrowser();
    abortTranscribe?.abort();
    capture?.cancel();
    capture = null;
    finishing = null;
    mode = "none";
    segments.length = 0;
    target = { kind: "none" };
    dispatch({ type: "reset" });
  }

  return {
    start,
    pause,
    resume,
    stop,
    cancel,
    getState: () => state,
    segments,
  };
}

/** Pure helper exported for unit tests — finalize path without DOM. */
export function processDictationSegment(raw: string): {
  text: string;
  refined: string;
  insertPieces: string[];
  commands: VoiceCommand[];
  discardSegment: boolean;
  undoPrevious: boolean;
} {
  const r = applyCommandsAndRefine(raw, { addPunctuation: true });
  return {
    text: r.refined,
    refined: r.refined,
    insertPieces: r.insertPieces,
    commands: r.commands,
    discardSegment: r.discardSegment,
    undoPrevious: r.undoPrevious,
  };
}
