import { useEffect, useRef, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { Compass, GripVertical, X } from "lucide-react";
import { useMovableFloating } from "@/components/mind/use-movable-floating";
import {
  dismissGuidedTour,
  GUIDED_NEON_UPDATE_EVENT,
  GUIDED_ONBOARDING_KEY,
  nextGuidedStep,
  prevGuidedStep,
  readGuidedState,
  resolveGuidedManifest,
  startGuidedTour,
  type GuidedOnboardingManifest,
  type GuidedOnboardingState,
} from "@/lib/mind/guided-onboarding";
import { shouldRenderSilentRouter, SILENT_ROUTER_EVENTS } from "@/lib/mind/silent-edge-router";

declare global {
  interface Window {
    __AMCOS_NEON_GUIDE__?: unknown;
  }
}

/**
 * Non-developer Guided Onboarding host.
 * - First run on `/` shows a single auto-dismissing tip pill (12s or on typing/Escape).
 * - "Show me" / "How does this part work?" opens a compact non-blocking cue card.
 * - Neon can update steps dynamically via `window.__AMCOS_NEON_GUIDE__` or custom event.
 */
export function GuidedOnboardingHost() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [hydrated, setHydrated] = useState(false);
  const [state, setState] = useState<GuidedOnboardingState>({ step: 0, dismissed: true, tourOpen: false });
  const [tipVisible, setTipVisible] = useState(false);
  const [manifest, setManifest] = useState<GuidedOnboardingManifest>(() => resolveGuidedManifest());
  const visible = shouldRenderSilentRouter(pathname);
  const cardRef = useRef<HTMLElement>(null);
  const tipRef = useRef<HTMLElement>(null);
  const cardMovable = useMovableFloating(cardRef, { id: "guided-card" });
  const tipMovable = useMovableFloating(tipRef, { id: "guided-tip" });

  const persist = (next: GuidedOnboardingState) => {
    setState(next);
    try {
      window.localStorage.setItem(GUIDED_ONBOARDING_KEY, JSON.stringify({ step: next.step, dismissed: next.dismissed }));
    } catch {
      /* storage unavailable */
    }
  };

  useEffect(() => {
    setHydrated(true);
    setManifest(resolveGuidedManifest(window.__AMCOS_NEON_GUIDE__));
    try {
      const loaded = readGuidedState(window.localStorage.getItem(GUIDED_ONBOARDING_KEY));
      setState(loaded);
      if (!loaded.dismissed && (pathname === "/" || pathname === "")) {
        setTipVisible(true);
      }
    } catch {
      setState({ step: 0, dismissed: false, tourOpen: false });
    }
  }, [pathname]);

  useEffect(() => {
    const onOpenGuide = () => {
      setTipVisible(false);
      setState((prev) => startGuidedTour(prev));
    };
    const onNeonUpdate = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      setManifest(resolveGuidedManifest(detail ?? window.__AMCOS_NEON_GUIDE__));
    };
    window.addEventListener(SILENT_ROUTER_EVENTS.OPEN_GUIDE, onOpenGuide);
    window.addEventListener(GUIDED_NEON_UPDATE_EVENT, onNeonUpdate);
    return () => {
      window.removeEventListener(SILENT_ROUTER_EVENTS.OPEN_GUIDE, onOpenGuide);
      window.removeEventListener(GUIDED_NEON_UPDATE_EVENT, onNeonUpdate);
    };
  }, []);

  // Auto-dismiss first-run tip after 12s or when the user starts typing.
  useEffect(() => {
    if (!tipVisible || state.tourOpen) return;
    const timer = window.setTimeout(() => setTipVisible(false), 12000);
    const onTyping = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT") && event.key.length === 1) {
        setTipVisible(false);
      }
    };
    window.addEventListener("keydown", onTyping);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onTyping);
    };
  }, [tipVisible, state.tourOpen]);

  // Escape cleanly dismisses either the tip or the active walkthrough card.
  useEffect(() => {
    if (!tipVisible && !state.tourOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (state.tourOpen) {
        setState((prev) => ({ ...prev, tourOpen: false }));
      } else {
        setTipVisible(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [tipVisible, state.tourOpen]);

  if (!hydrated || !visible) return null;

  const safeIndex = Math.min(state.step, Math.max(0, manifest.steps.length - 1));
  const currentStep = manifest.steps[safeIndex] ?? manifest.steps[0]!;
  const isLast = safeIndex >= manifest.steps.length - 1;

  if (state.tourOpen) {
    return (
      <section
        ref={cardRef}
        role="region"
        aria-live="polite"
        aria-label="Guided tour"
        data-testid="guided-onboarding-card"
        data-source={manifest.source}
        data-moved={cardMovable.moved ? "true" : "false"}
        className={`mind-guided-card mind-movable-widget${cardMovable.dragging ? " is-dragging" : ""}`}
        style={cardMovable.moved ? cardMovable.positionStyle : undefined}
      >
        <div
          className="mind-guided-card__top mind-drag-bar"
          data-drag-handle
          title="Drag to move · Double-click to reset"
          {...cardMovable.dragHandlers}
        >
          <span className="mind-guided-card__meta">
            <GripVertical size={13} aria-hidden="true" className="mind-drag-grip" />
            <Compass size={13} aria-hidden="true" />
            <span>{currentStep.area} · {safeIndex + 1} of {manifest.steps.length}</span>
          </span>
          <button
            type="button"
            className="mind-guided-card__close"
            aria-label="Dismiss guide"
            onClick={() => persist(dismissGuidedTour(state))}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
        <h3 className="mind-guided-card__title">{currentStep.title}</h3>
        <p className="mind-guided-card__body">{currentStep.body}</p>
        <div className="mind-guided-card__actions">
          <button
            type="button"
            className="mind-guided-btn"
            disabled={safeIndex === 0}
            onClick={() => persist(prevGuidedStep({ ...state, step: safeIndex }))}
          >
            Back
          </button>
          <button
            type="button"
            className="mind-guided-btn mind-guided-btn--primary"
            onClick={() => persist(nextGuidedStep({ ...state, step: safeIndex }, manifest.steps.length))}
          >
            {isLast ? "Done" : "Next"}
          </button>
          <button
            type="button"
            className="mind-guided-btn"
            onClick={() => persist(dismissGuidedTour(state))}
          >
            Dismiss
          </button>
        </div>
      </section>
    );
  }

  if (!tipVisible || state.dismissed) return null;

  return (
    <aside
      ref={tipRef}
      role="status"
      aria-live="polite"
      data-testid="guided-onboarding-tip"
      data-moved={tipMovable.moved ? "true" : "false"}
      className={`mind-guided-tip mind-movable-widget${tipMovable.dragging ? " is-dragging" : ""}`}
      style={tipMovable.moved ? tipMovable.positionStyle : undefined}
    >
      <span
        className="mind-drag-handle-btn"
        data-drag-handle
        role="button"
        tabIndex={0}
        aria-label="Move tip (drag, arrows, or double-click to reset)"
        title="Drag to move · Double-click to reset"
        {...tipMovable.dragHandlers}
      >
        <GripVertical size={13} aria-hidden="true" />
      </span>
      <span className="mind-guided-tip__text">
        Tip: Hold Send (or press Alt+Enter) to queue your next message.
      </span>
      <div className="mind-guided-tip__actions">
        <button
          type="button"
          className="mind-guided-btn mind-guided-btn--primary"
          onClick={() => {
            setTipVisible(false);
            setState((prev) => startGuidedTour(prev));
          }}
        >
          Show me
        </button>
        <button
          type="button"
          className="mind-guided-btn"
          onClick={() => {
            setTipVisible(false);
            persist(dismissGuidedTour(state));
          }}
        >
          Dismiss
        </button>
      </div>
    </aside>
  );
}
