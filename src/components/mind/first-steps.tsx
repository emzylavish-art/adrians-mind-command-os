import { useEffect, useRef, useState } from "react";
import {
  dismissFirstSteps,
  FIRST_STEPS,
  nextFirstStep,
  previousFirstStep,
  type FirstStepId,
  type FirstStepsState,
} from "@/lib/mind/first-steps";

export function FirstSteps({
  state,
  onChange,
  onOpen,
}: {
  state: FirstStepsState;
  onChange: (next: FirstStepsState) => void;
  onOpen: (id: FirstStepId) => void;
}) {
  // Hooks must run before the early return: when the guide unmounts after a
  // dismissal, focus would otherwise drop onto <body>. Return it to the
  // composer instead so keyboard users keep a landing point.
  const wasVisible = useRef(!state.dismissed);
  useEffect(() => {
    if (state.dismissed) {
      if (wasVisible.current) {
        wasVisible.current = false;
        document
          .querySelector<HTMLElement>('[data-testid="home-command"]')
          ?.focus();
      }
      return;
    }
    wasVisible.current = true;
  }, [state.dismissed]);

  if (state.dismissed) return null;
  const step = FIRST_STEPS[state.step] ?? FIRST_STEPS[0];
  const isLast = state.step >= FIRST_STEPS.length - 1;
  return (
    <section className="settings-card home-guide home-guide--strip" data-testid="first-steps" aria-label="Next step">
      <div className="home-guide__inner">
        {/* Announce the position as well as the updated guidance. */}
        <div aria-live="polite" aria-atomic="true">
          <div className="home-guide__meter">
            <p className="home-guide__step-label">
              Step {state.step + 1} of {FIRST_STEPS.length}
            </p>
            {/* Decorative progress: the step counter above already announces it. */}
            <div className="home-guide__bars" aria-hidden="true">
              {FIRST_STEPS.map((_, index) => (
                <span
                  key={index}
                  className={`home-guide__bar ${index <= state.step ? "home-guide__bar--active" : ""}`}
                />
              ))}
            </div>
          </div>
          <div className="home-guide__copy">
            <h2 className="home-guide__title" data-testid="first-steps-title">
              {step.title}
            </h2>
            <p className="home-guide__body" data-testid="first-steps-body">{step.body}</p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className="home-guide__action-primary"
            data-testid="first-steps-open"
            onClick={() => {
              // Persist progress before the action moves focus (plan: the
              // action click advances the guide so it feels alive, except on
              // the last step where it would dismiss outright).
              if (!isLast) onChange(nextFirstStep(state));
              onOpen(step.id);
            }}
          >
            {step.action}
          </button>
          <button
            type="button"
            className="home-guide__action-ghost"
            data-testid="first-steps-back"
            disabled={state.step === 0}
            onClick={() => onChange(previousFirstStep(state))}
          >
            Back
          </button>
          <button
            type="button"
            className="home-guide__action-ghost"
            data-testid="first-steps-next"
            onClick={() => onChange(nextFirstStep(state))}
          >
            {isLast ? "Done" : "Next"}
          </button>
          <button
            type="button"
            className="home-guide__action-ghost"
            data-testid="first-steps-dismiss"
            onClick={() => onChange(dismissFirstSteps(state))}
          >
            Dismiss
          </button>
          <button
            type="button"
            className="home-guide__action-ghost"
            data-testid="first-steps-show-me"
            onClick={() => window.dispatchEvent(new CustomEvent("amcos:open-guide", { detail: { mode: "tour" } }))}
          >
            Show me around
          </button>
        </div>
      </div>
    </section>
  );
}

export function SignInGuide() {
  const step = FIRST_STEPS[3];
  // A missing guide screenshot must not leave a broken-image hole in the card.
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <figure className="settings-card login-guide mt-4" data-testid="login-guide">
      {imageFailed ? null : (
        <img
          src={step.image}
          alt=""
          width={640}
          height={360}
          className="login-guide__image"
          onError={() => setImageFailed(true)}
        />
      )}
      <figcaption className="text-sm leading-relaxed">
        <strong className="block">{step.title}</strong>
        <span>
          {step.body} If password recovery is available, use Forgot password on the sign-in form.
        </span>
      </figcaption>
    </figure>
  );
}

export function HeaderContextControls({
  temporary,
  onToggleTemporary,
  projectCount,
  memoryCount,
  activeModelLabel,
  onOpenProjects,
  onOpenMemory,
  onOpenControls,
  spacesActive,
  onToggleSpaces,
  onNewContext,
  onManageContexts,
  includeOpenFiles = false,
  onToggleIncludeOpenFiles,
}: {
  temporary: boolean;
  onToggleTemporary: () => void;
  projectCount: number;
  memoryCount: number;
  activeModelLabel: string;
  onOpenProjects: () => void;
  onOpenMemory: () => void;
  onOpenControls: () => void;
  spacesActive: boolean;
  onToggleSpaces: () => void;
  onNewContext?: () => void;
  onManageContexts?: () => void;
  includeOpenFiles?: boolean;
  onToggleIncludeOpenFiles?: () => void;
}) {
  const close = (target: EventTarget & HTMLButtonElement) => {
    const details = target.closest("details");
    if (details) details.open = false;
  };
  return (
    <>
      <details
        className="os-contexts-menu relative"
        data-testid="header-contexts"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }
        }}
      >
        <summary className="os-contexts-trigger" aria-label="Switch chat context">
          <span>Contexts</span>
          <span aria-hidden="true" className="text-[11px] opacity-80">▾</span>
        </summary>
        <div className="os-contexts-popover" role="group" aria-label="Chat contexts">
          <div className="os-contexts-header">
            <span>Active context · {temporary ? "Temporary" : "Workspace"}</span>
            {onNewContext ? (
              <button type="button" className="os-contexts-new-btn" onClick={(e) => { onNewContext(); close(e.currentTarget); }}>+ New</button>
            ) : null}
          </div>
          <button type="button" className="os-contexts-item" aria-pressed={temporary} onClick={(e) => { onToggleTemporary(); close(e.currentTarget); }}>
            <span>Temporary chat</span>
            <span className="os-contexts-meta">{temporary ? "On" : "Off"}</span>
          </button>
          <button type="button" className="os-contexts-item" onClick={(e) => { onOpenProjects(); close(e.currentTarget); }}>
            <span>Projects</span>
            <span className="os-contexts-meta">{projectCount}</span>
          </button>
          <button type="button" className="os-contexts-item" onClick={(e) => { onOpenMemory(); close(e.currentTarget); }}>
            <span>Memory</span>
            <span className="os-contexts-meta">{memoryCount}</span>
          </button>
          <button type="button" className="os-contexts-item" onClick={(e) => { onOpenControls(); close(e.currentTarget); }}>
            <span>Active model</span>
            <span className="os-contexts-meta truncate">{activeModelLabel}</span>
          </button>
          <label className="os-contexts-toggle-row">
            <span>Include open files in context</span>
            <input
              type="checkbox"
              checked={includeOpenFiles}
              onChange={() => onToggleIncludeOpenFiles?.()}
              aria-label="Include open files in context"
              className="size-4 accent-violet-500"
            />
          </label>
          {onManageContexts ? (
            <button type="button" className="os-contexts-footer-link" onClick={(e) => { onManageContexts(); close(e.currentTarget); }}>
              <span>Manage contexts in Settings →</span>
            </button>
          ) : null}
        </div>
      </details>
      <button
        type="button"
        className="os-spaces-toggle shrink-0 whitespace-nowrap"
        data-testid="header-spaces"
        aria-pressed={spacesActive}
        aria-label={spacesActive ? "Return from Spaces to Chat" : "Open Spaces (Projects)"}
        onClick={onToggleSpaces}
      >
        <span>Spaces</span>
      </button>
    </>
  );
}
