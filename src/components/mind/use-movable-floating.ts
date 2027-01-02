import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  clampFloatingPosition,
  floatingStorageKey,
  isDragExceeded,
  nudgeFloatingPosition,
  parseStoredFloatingPosition,
  type FloatingPosition,
} from "@/lib/mind/movable-floating";

type DragState = {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  originLeft: number;
  originTop: number;
  moved: boolean;
  captureEl: HTMLElement | null;
};

export type UseMovableFloatingOptions = {
  /** Stable localStorage key suffix so position persists across reloads. */
  id: string;
  /** Disable dragging temporarily (for example, while maximized/popped out). */
  disabled?: boolean;
  /** Edge margin in pixels when clamping inside the viewport. */
  margin?: number;
  /** Allow dragging from interactive elements themselves (e.g. a pill button or pet button). */
  allowInteractiveOrigin?: boolean;
};

export type MovableFloatingResult = {
  position: FloatingPosition | null;
  dragging: boolean;
  moved: boolean;
  /** Inline style override once the user moves the widget; empty object at default anchor. */
  positionStyle: CSSProperties;
  /** Spread onto the dedicated drag handle (or the whole button/pet). */
  dragHandlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
    onLostPointerCapture: () => void;
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
    onDoubleClick: () => void;
  };
  /** Call inside click handler: returns true when click should be ignored because a drag just finished. */
  consumeDraggedClick: () => boolean;
  /** Reset back to the component's default anchored CSS position. */
  resetPosition: () => void;
  /** Clamp the widget inside the viewport right now (e.g. after expanding/collapsing). */
  reclamp: () => void;
};

export function useMovableFloating(
  targetRef: RefObject<HTMLElement | null>,
  options: UseMovableFloatingOptions,
): MovableFloatingResult {
  const { id, disabled = false, margin = 6, allowInteractiveOrigin = false } = options;
  const storageKey = floatingStorageKey(id);
  const [position, setPosition] = useState<FloatingPosition | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickUntilRef = useRef(0);
  const posRef = useRef<FloatingPosition | null>(null);
  posRef.current = position;

  const persist = useCallback(
    (next: FloatingPosition | null) => {
      try {
        if (next) window.localStorage.setItem(storageKey, JSON.stringify(next));
        else window.localStorage.removeItem(storageKey);
      } catch {
        /* storage unavailable */
      }
    },
    [storageKey],
  );

  const applyClamped = useCallback(
    (raw: FloatingPosition, save = false) => {
      if (typeof window === "undefined") return raw;
      const el = targetRef.current;
      const rect = el?.getBoundingClientRect();
      const clamped = clampFloatingPosition(
        raw,
        rect?.width ?? 0,
        rect?.height ?? 0,
        window.innerWidth,
        window.innerHeight,
        margin,
      );
      setPosition(clamped);
      posRef.current = clamped;
      if (save) persist(clamped);
      return clamped;
    },
    [margin, persist, targetRef],
  );

  // Restore saved coordinate on mount and keep it inside viewport on resize.
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const saved = parseStoredFloatingPosition(window.localStorage.getItem(storageKey));
      if (saved) {
        requestAnimationFrame(() => applyClamped(saved, false));
      }
    } catch {
      /* ignore */
    }
    const onResize = () => {
      const current = posRef.current;
      if (current && !dragRef.current) {
        applyClamped(current, true);
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, [applyClamped, storageKey]);

  const resetPosition = useCallback(() => {
    setPosition(null);
    posRef.current = null;
    persist(null);
  }, [persist]);

  const reclamp = useCallback(() => {
    const current = posRef.current;
    if (current) applyClamped(current, false);
  }, [applyClamped]);

  const consumeDraggedClick = useCallback(() => {
    if (performance.now() < suppressClickUntilRef.current) {
      suppressClickUntilRef.current = 0;
      return true;
    }
    return false;
  }, []);

  const finishDrag = useCallback(() => {
    const active = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!active) return;
    if (active.moved) {
      suppressClickUntilRef.current = performance.now() + 220;
      if (posRef.current) persist(posRef.current);
    }
  }, [persist]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (disabled) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const el = targetRef.current;
      if (!el) return;
      if (!allowInteractiveOrigin && event.target instanceof Element) {
        const interactive = event.target.closest("button, a, input, select, textarea, summary");
        if (interactive && interactive !== event.currentTarget && !interactive.hasAttribute("data-drag-handle")) {
          return;
        }
      }
      const rect = el.getBoundingClientRect();
      const captureEl = event.currentTarget;
      dragRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        originLeft: rect.left,
        originTop: rect.top,
        moved: false,
        captureEl,
      };
      // Capture immediately only on non-interactive handles or when dragging whole pills.
      if (allowInteractiveOrigin || captureEl.hasAttribute("data-drag-handle")) {
        try {
          captureEl.setPointerCapture?.(event.pointerId);
        } catch {
          /* ignore */
        }
      }
    },
    [allowInteractiveOrigin, disabled, targetRef],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const active = dragRef.current;
      if (!active || active.pointerId !== event.pointerId) return;
      if (!active.moved) {
        if (!isDragExceeded(active.startClientX, active.startClientY, event.clientX, event.clientY)) {
          return;
        }
        active.moved = true;
        setDragging(true);
        try {
          active.captureEl?.setPointerCapture?.(event.pointerId);
        } catch {
          /* ignore */
        }
      }
      event.preventDefault();
      applyClamped(
        {
          left: active.originLeft + (event.clientX - active.startClientX),
          top: active.originTop + (event.clientY - active.startClientY),
        },
        false,
      );
    },
    [applyClamped],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (dragRef.current?.pointerId === event.pointerId) {
        finishDrag();
      }
    },
    [finishDrag],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (disabled) return;
      if (event.key === "Home") {
        event.preventDefault();
        resetPosition();
        return;
      }
      const el = targetRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const base = posRef.current ?? { left: rect.left, top: rect.top };
      const nudged = nudgeFloatingPosition(base, event.key, event.shiftKey);
      if (!nudged) return;
      event.preventDefault();
      applyClamped(nudged, true);
    },
    [applyClamped, disabled, resetPosition, targetRef],
  );

  const positionStyle: CSSProperties = position
    ? {
        position: "fixed",
        left: `${position.left}px`,
        top: `${position.top}px`,
        right: "auto",
        bottom: "auto",
        transform: "none",
      }
    : {};

  return {
    position,
    dragging,
    moved: Boolean(position),
    positionStyle,
    dragHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onLostPointerCapture: finishDrag,
      onKeyDown,
      onDoubleClick: resetPosition,
    },
    consumeDraggedClick,
    resetPosition,
    reclamp,
  };
}
