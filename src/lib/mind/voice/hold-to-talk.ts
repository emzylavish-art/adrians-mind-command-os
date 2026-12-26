import { isEditableKeyboardTarget, matchesVoiceToggleShortcut } from "./shortcut.ts";

/** Hold Space to talk. Taps shorter than this threshold are ignored (ms). */
export const HOLD_TO_TALK_TAP_THRESHOLD_MS = 180;

export const HOLD_TO_TALK_KEY = " ";

/**
 * ARIA roles that use Space as the native activation / control key.
 * Holding Space on these must never open the mic (H14).
 */
export const HOLD_TO_TALK_BLOCKED_ROLES = Object.freeze([
  "tab",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "listbox",
  "combobox",
  "treeitem",
  "gridcell",
  "button",
  "link",
  "summary",
  "searchbox",
  "textbox",
] as const);

const BLOCKED_ROLE_SET = new Set<string>(HOLD_TO_TALK_BLOCKED_ROLES);

/** Selector for closest() — interactive hosts + open modal ancestors. */
export const HOLD_TO_TALK_BLOCKED_CLOSEST =
  "button, a, summary, input, textarea, select, [contenteditable='true'], [contenteditable=''], [contenteditable='plaintext-only'], [role='button'], [role='link'], [role='tab'], [role='option'], [role='menuitem'], [role='menuitemcheckbox'], [role='menuitemradio'], [role='checkbox'], [role='radio'], [role='switch'], [role='slider'], [role='spinbutton'], [role='listbox'], [role='combobox'], [role='treeitem'], [role='gridcell'], [role='summary'], [role='searchbox'], [role='textbox'], [aria-modal='true'], [role='dialog'], [role='alertdialog']";

const MAX_DOM_TAG_CHARS = 64;
const MAX_DOM_ROLE_CHARS = 256;
const MODAL_ROLE_SET = new Set<string>(["dialog", "alertdialog"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safeGlobalDocument(): { querySelector?: (selectors: string) => unknown } | null {
  try {
    const doc = (globalThis as Record<string, unknown>).document;
    return isPlainObject(doc) ? (doc as { querySelector?: (selectors: string) => unknown }) : null;
  } catch {
    return null;
  }
}

function tagNameOf(target: EventTarget | null): string {
  if (!target || typeof target !== "object") return "";
  const el = target as { tagName?: unknown; nodeName?: unknown };
  try {
    const rawTag = el.tagName;
    if (typeof rawTag === "string" && rawTag.length > 0) {
      return (rawTag.length > MAX_DOM_TAG_CHARS ? rawTag.slice(0, MAX_DOM_TAG_CHARS) : rawTag).trim().toUpperCase();
    }
  } catch {
    /* ignore hostile tagName getter */
  }
  try {
    const rawNode = el.nodeName;
    if (typeof rawNode === "string" && rawNode.length > 0) {
      return (rawNode.length > MAX_DOM_TAG_CHARS ? rawNode.slice(0, MAX_DOM_TAG_CHARS) : rawNode).trim().toUpperCase();
    }
  } catch {
    /* ignore hostile nodeName getter */
  }
  return "";
}

function rolesOf(el: { getAttribute?: (name: string) => string | null }): string[] {
  try {
    const getAttr = el.getAttribute;
    if (typeof getAttr !== "function") return [];
    const raw = getAttr.call(el, "role");
    if (typeof raw !== "string" || raw.length === 0) return [];
    const bounded = raw.length > MAX_DOM_ROLE_CHARS ? raw.slice(0, MAX_DOM_ROLE_CHARS) : raw;
    const trimmed = bounded.trim().toLowerCase();
    if (!trimmed) return [];
    return trimmed.split(/\s+/);
  } catch {
    return [];
  }
}

/**
 * True when the document has an open modal dialog (Cmd-K palette, confirms, sheets).
 * Safe for jsdom/node stubs when document/querySelector is missing.
 */
export function isVoiceModalOpen(
  doc?: { querySelector?: (selectors: string) => unknown } | null,
): boolean {
  const targetDoc = doc === undefined ? safeGlobalDocument() : doc;
  if (!isPlainObject(targetDoc)) return false;
  try {
    const querySelector = targetDoc.querySelector;
    if (typeof querySelector !== "function") return false;
    return Boolean(
      querySelector.call(targetDoc, "[aria-modal='true'], [role='dialog'], [role='alertdialog']"),
    );
  } catch {
    return false;
  }
}

/** Space must not fire hold-to-talk on editables, buttons/links, ARIA widgets, or inside modals. */
function safeIsEditableTarget(target: EventTarget | null): boolean {
  try {
    return isEditableKeyboardTarget(target);
  } catch {
    return false;
  }
}

export function isHoldToTalkBlockedTarget(target: EventTarget | null): boolean {
  if (safeIsEditableTarget(target)) return true;
  const tag = tagNameOf(target);
  if (tag === "BUTTON" || tag === "A" || tag === "SUMMARY") return true;
  if (!target || typeof target !== "object") return false;
  const el = target as {
    isContentEditable?: unknown;
    closest?: (selector: string) => unknown;
    getAttribute?: (name: string) => string | null;
  };
  try {
    if (el.isContentEditable === true) return true;
  } catch {
    /* ignore hostile getter */
  }
  const ownRoles = rolesOf(el);
  for (const role of ownRoles) {
    if (BLOCKED_ROLE_SET.has(role) || MODAL_ROLE_SET.has(role)) return true;
  }
  try {
    const closest = el.closest;
    if (typeof closest === "function" && closest.call(el, HOLD_TO_TALK_BLOCKED_CLOSEST)) {
      return true;
    }
  } catch {
    /* ignore hostile getter or invalid selector */
  }
  return false;
}

export function isHoldToTalkSpaceKey(event: { key?: string; code?: string }): boolean {
  if (!isPlainObject(event)) return false;
  try {
    const key = typeof event.key === "string" ? event.key : "";
    const code = typeof event.code === "string" ? event.code : "";
    return key === " " || key === "Spacebar" || code === "Space";
  } catch {
    return false;
  }
}

/**
 * Returns whether a keydown should begin hold-to-talk.
 * Ignores auto-repeat, IME composition, ARIA/editable targets, open modals, and Ctrl+Shift+V.
 */
export function shouldBeginHoldToTalk(
  event: {
    key: string;
    code?: string;
    repeat?: boolean;
    isComposing?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    target?: EventTarget | null;
  },
  doc?: { querySelector?: (selectors: string) => unknown } | null,
): boolean {
  if (!isPlainObject(event)) return false;
  let isComposing = false;
  let repeat = false;
  let ctrlKey = false;
  let metaKey = false;
  let altKey = false;
  let shiftKey = false;
  let key = "";
  let code = "";
  let target: EventTarget | null = null;
  try {
    isComposing = Boolean(event.isComposing);
    repeat = Boolean(event.repeat);
    ctrlKey = Boolean(event.ctrlKey);
    metaKey = Boolean(event.metaKey);
    altKey = Boolean(event.altKey);
    shiftKey = Boolean(event.shiftKey);
    const rawKey = event.key;
    key = typeof rawKey === "string" ? rawKey : "";
    const rawCode = event.code;
    code = typeof rawCode === "string" ? rawCode : "";
    target = event.target ?? null;
  } catch {
    return false;
  }
  if (isComposing) return false;
  if (matchesVoiceToggleShortcut({
    key,
    shiftKey,
    ctrlKey,
    metaKey,
    altKey,
  })) {
    return false;
  }
  if (!isHoldToTalkSpaceKey({ key, code })) return false;
  if (repeat) return false;
  if (ctrlKey || metaKey || altKey) return false;
  if (isVoiceModalOpen(doc)) return false;
  if (isHoldToTalkBlockedTarget(target)) return false;
  return true;
}

export function shouldEndHoldToTalk(event: {
  key: string;
  code?: string;
}): boolean {
  return isHoldToTalkSpaceKey(event);
}

/** After keyup, only treat as a real hold if pressed long enough. */
export function heldLongEnough(downAtMs: number, upAtMs: number, thresholdMs = HOLD_TO_TALK_TAP_THRESHOLD_MS): boolean {
  if (!Number.isFinite(downAtMs) || !Number.isFinite(upAtMs) || !Number.isFinite(thresholdMs)) {
    return false;
  }
  return upAtMs - downAtMs >= Math.max(0, thresholdMs);
}

/**
 * Ctrl/Cmd+Shift+V must not toggle voice while a modal dialog is open (H14).
 * Still matches the key chord; callers gate with this helper.
 */
export function shouldToggleVoiceShortcut(
  event: {
    key: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey?: boolean;
    repeat?: boolean;
    isComposing?: boolean;
    target?: EventTarget | null;
  },
  doc?: { querySelector?: (selectors: string) => unknown } | null,
): boolean {
  if (!isPlainObject(event)) return false;
  let repeat = false;
  let isComposing = false;
  let target: EventTarget | null = null;
  let normalized: {
    key: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
  };
  try {
    repeat = Boolean(event.repeat);
    isComposing = Boolean(event.isComposing);
    target = event.target ?? null;
    normalized = {
      key: typeof event.key === "string" ? event.key : "",
      shiftKey: Boolean(event.shiftKey),
      ctrlKey: Boolean(event.ctrlKey),
      metaKey: Boolean(event.metaKey),
      altKey: Boolean(event.altKey),
    };
  } catch {
    return false;
  }
  if (repeat || isComposing) return false;
  if (!matchesVoiceToggleShortcut(normalized)) return false;
  if (safeIsEditableTarget(target)) return false;
  if (isVoiceModalOpen(doc)) return false;
  return true;
}

export type HoldToTalkController = {
  onKeyDown: (event: KeyboardEvent) => void;
  onKeyUp: (event: KeyboardEvent) => void;
  onBlurOrHide: () => void;
  dispose: () => void;
  isHolding: () => boolean;
};

/**
 * Wire Space hold-to-talk. start() / stop() are invoked only for holds past the tap threshold.
 * stop() always runs on release after a real hold (cancels in-flight mint too).
 * Ctrl+Shift+V is left to the separate toggle path (also modal-gated).
 */
export function createHoldToTalkController(input: {
  start: () => void;
  stop: () => void;
  /** True when a session is up OR a start/mint is in flight (so release can cancel). */
  isListening: () => boolean;
  now?: () => number;
  thresholdMs?: number;
  getDocument?: () => { querySelector?: (selectors: string) => unknown } | null;
}): HoldToTalkController {
  const safeInput = isPlainObject(input) ? input : null;
  const readOpt = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch {
      return fallback;
    }
  };
  const startFn = readOpt(() => (typeof safeInput?.start === "function" ? safeInput.start : null), null);
  const stopFn = readOpt(() => (typeof safeInput?.stop === "function" ? safeInput.stop : null), null);
  const isListeningFn = readOpt(() => (typeof safeInput?.isListening === "function" ? safeInput.isListening : null), null);
  const now = readOpt(
    () => (typeof safeInput?.now === "function" ? safeInput.now : () => Date.now()),
    () => Date.now(),
  );
  const rawThreshold = readOpt(() => safeInput?.thresholdMs, undefined);
  const threshold =
    typeof rawThreshold === "number" && Number.isFinite(rawThreshold)
      ? Math.min(60_000, Math.max(0, rawThreshold))
      : HOLD_TO_TALK_TAP_THRESHOLD_MS;
  const getDocument = readOpt(
    () =>
      typeof safeInput?.getDocument === "function"
        ? (safeInput.getDocument as () => { querySelector?: (selectors: string) => unknown } | null)
        : safeGlobalDocument,
    safeGlobalDocument,
  );
  let downAt: number | null = null;
  let armed = false;
  let holdStarted = false;
  let disposed = false;
  let thresholdTimer: ReturnType<typeof setTimeout> | null = null;

  const safeNow = (): number => {
    try {
      return now();
    } catch {
      return Number.NaN;
    }
  };

  const safeGetDocument = (): { querySelector?: (selectors: string) => unknown } | null => {
    try {
      return getDocument();
    } catch {
      return null;
    }
  };

  const safeStop = () => {
    if (!stopFn) return;
    try {
      stopFn();
    } catch {
      /* ignore teardown throw */
    }
  };

  const safePreventDefault = (event: KeyboardEvent) => {
    try {
      if (!event || typeof event !== "object") return;
      const preventDefault = event.preventDefault;
      if (typeof preventDefault === "function") {
        preventDefault.call(event);
      }
    } catch {
      /* ignore synthetic event throw */
    }
  };

  const clearTimer = () => {
    if (thresholdTimer != null) {
      clearTimeout(thresholdTimer);
      thresholdTimer = null;
    }
  };

  const cancelPending = () => {
    clearTimer();
    downAt = null;
    armed = false;
  };

  const forceStopIfHolding = () => {
    clearTimer();
    const wasHolding = holdStarted;
    downAt = null;
    armed = false;
    holdStarted = false;
    if (wasHolding) safeStop();
  };

  const scheduleCheck = (delayMs: number, retriesLeft: number) => {
    clearTimer();
    thresholdTimer = setTimeout(() => {
      thresholdTimer = null;
      if (disposed || !armed || downAt == null) return;
      const current = safeNow();
      if (!Number.isFinite(current)) {
        cancelPending();
        holdStarted = false;
        return;
      }
      const elapsed = current - downAt;
      if (!heldLongEnough(downAt, current, threshold)) {
        const remaining = threshold - elapsed;
        if (retriesLeft > 0 && Number.isFinite(remaining) && remaining > 0) {
          const maxRetryDelay = Math.max(1, Math.ceil(threshold));
          const nextDelay = Math.min(maxRetryDelay, Math.max(1, Math.ceil(remaining)));
          scheduleCheck(nextDelay, retriesLeft - 1);
          return;
        }
        cancelPending();
        holdStarted = false;
        return;
      }
      // Modal may have opened after keydown (e.g. palette); re-check.
      if (isVoiceModalOpen(safeGetDocument())) {
        cancelPending();
        holdStarted = false;
        return;
      }
      try {
        if (isListeningFn && isListeningFn()) {
          cancelPending();
          holdStarted = false;
          return;
        }
        // Re-check in case isListening() re-entrantly triggered release/blur/dispose.
        if (disposed || !armed) {
          cancelPending();
          holdStarted = false;
          return;
        }
        if (!startFn) {
          cancelPending();
          holdStarted = false;
          return;
        }
        holdStarted = true;
        startFn();
      } catch {
        cancelPending();
        holdStarted = false;
      }
    }, delayMs);
    (thresholdTimer as { unref?: () => void }).unref?.();
  };

  return Object.freeze({
    onKeyDown(event) {
      if (disposed || downAt != null) return;
      if (!shouldBeginHoldToTalk(event, safeGetDocument())) return;
      if (disposed || downAt != null) return;
      const startedAt = safeNow();
      if (disposed || downAt != null || !Number.isFinite(startedAt)) return;
      safePreventDefault(event);
      if (disposed || downAt != null) return;
      downAt = startedAt;
      armed = true;
      holdStarted = false;
      scheduleCheck(threshold, 3);
    },
    onKeyUp(event) {
      if (disposed) return;
      if (!shouldEndHoldToTalk(event)) return;
      if (!armed) return;
      safePreventDefault(event);
      const started = holdStarted;
      cancelPending();
      holdStarted = false;
      if (started) {
        // Always stop/cancel on release after a real hold (including in-flight mint).
        safeStop();
      }
    },
    onBlurOrHide() {
      forceStopIfHolding();
    },
    dispose() {
      disposed = true;
      forceStopIfHolding();
    },
    isHolding() {
      return holdStarted;
    },
  });
}
