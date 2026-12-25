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

function tagNameOf(target: EventTarget | null): string {
  if (!target || typeof target !== "object") return "";
  try {
    const el = target as { tagName?: unknown; nodeName?: unknown };
    const raw = typeof el.tagName === "string" ? el.tagName : typeof el.nodeName === "string" ? el.nodeName : "";
    return raw.toUpperCase();
  } catch {
    return "";
  }
}

function roleOf(el: { getAttribute?: (name: string) => string | null }): string {
  if (typeof el.getAttribute !== "function") return "";
  try {
    const raw = el.getAttribute("role");
    return typeof raw === "string" ? raw.trim().toLowerCase() : "";
  } catch {
    return "";
  }
}

/**
 * True when the document has an open modal dialog (Cmd-K palette, confirms, sheets).
 * Safe for jsdom/node stubs when document/querySelector is missing.
 */
export function isVoiceModalOpen(doc: {
  querySelector?: (selectors: string) => unknown;
} | null = typeof document !== "undefined" ? document : null): boolean {
  if (!doc || typeof doc.querySelector !== "function") return false;
  try {
    return Boolean(
      doc.querySelector("[aria-modal='true'], [role='dialog'], [role='alertdialog']"),
    );
  } catch {
    return false;
  }
}

/** Space must not fire hold-to-talk on editables, buttons/links, ARIA widgets, or inside modals. */
export function isHoldToTalkBlockedTarget(target: EventTarget | null): boolean {
  if (isEditableKeyboardTarget(target)) return true;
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
  const ownRole = roleOf(el);
  if (ownRole && BLOCKED_ROLE_SET.has(ownRole)) return true;
  if (typeof el.closest === "function") {
    try {
      if (el.closest(HOLD_TO_TALK_BLOCKED_CLOSEST)) return true;
    } catch {
      /* ignore */
    }
  }
  return false;
}

export function isHoldToTalkSpaceKey(event: { key?: string; code?: string }): boolean {
  if (!event || typeof event !== "object") return false;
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
  if (!event || typeof event !== "object") return false;
  if (event.isComposing) return false;
  if (matchesVoiceToggleShortcut({
    key: event.key,
    shiftKey: !!event.shiftKey,
    ctrlKey: !!event.ctrlKey,
    metaKey: !!event.metaKey,
    altKey: event.altKey,
  })) {
    return false;
  }
  if (!isHoldToTalkSpaceKey(event)) return false;
  if (event.repeat) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (isVoiceModalOpen(doc)) return false;
  if (isHoldToTalkBlockedTarget(event.target ?? null)) return false;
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
  if (!event || typeof event !== "object") return false;
  if (event.repeat || event.isComposing) return false;
  if (!matchesVoiceToggleShortcut(event)) return false;
  if (isEditableKeyboardTarget(event.target ?? null)) return false;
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
  const now = input.now ?? (() => Date.now());
  const threshold =
    typeof input.thresholdMs === "number" && Number.isFinite(input.thresholdMs)
      ? Math.min(60_000, Math.max(0, input.thresholdMs))
      : HOLD_TO_TALK_TAP_THRESHOLD_MS;
  const getDocument =
    input.getDocument ??
    (() => (typeof document !== "undefined" ? document : null));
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
    try {
      input.stop();
    } catch {
      /* ignore teardown throw */
    }
  };

  const safePreventDefault = (event: KeyboardEvent) => {
    if (typeof event.preventDefault === "function") {
      try {
        event.preventDefault();
      } catch {
        /* ignore synthetic event throw */
      }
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
      if (!heldLongEnough(downAt, downAt + elapsed, threshold)) {
        const remaining = threshold - elapsed;
        if (retriesLeft > 0 && Number.isFinite(remaining) && remaining > 0) {
          scheduleCheck(Math.max(1, Math.ceil(remaining)), retriesLeft - 1);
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
        if (input.isListening()) {
          cancelPending();
          holdStarted = false;
          return;
        }
        holdStarted = true;
        input.start();
      } catch {
        cancelPending();
        holdStarted = false;
      }
    }, delayMs);
    (thresholdTimer as { unref?: () => void }).unref?.();
  };

  return {
    onKeyDown(event) {
      if (disposed) return;
      if (!shouldBeginHoldToTalk(event, safeGetDocument())) return;
      if (downAt != null) return;
      const startedAt = safeNow();
      if (!Number.isFinite(startedAt)) return;
      safePreventDefault(event);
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
  };
}
