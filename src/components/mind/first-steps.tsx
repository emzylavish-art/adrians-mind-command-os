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
    <section className="settings-card home-guide" data-testid="first-steps" aria-label="Next step">
      <div className="min-w-0">
        {/* Announce the position as well as the updated guidance. */}
        <div aria-live="polite" aria-atomic="true">
          <div className="flex items-center gap-3">
            <p className="text-xs uppercase tracking-wide text-muted">
              Step {state.step + 1} of {FIRST_STEPS.length}
            </p>
            {/* Decorative progress: the step counter above already announces it. */}
            <div className="flex flex-1 gap-1" aria-hidden="true">
              {FIRST_STEPS.map((_, index) => (
                <span
                  key={index}
                  className={`h-1 flex-1 rounded-full ${index <= state.step ? "bg-accent" : "bg-line"}`}
                />
              ))}
            </div>
          </div>
          <h2 className="font-display text-xl font-bold" data-testid="first-steps-title">
            {step.title}
          </h2>
          <p data-testid="first-steps-body">{step.body}</p>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className="min-h-11 rounded-panel bg-accent px-3 text-sm font-semibold text-accent-ink"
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
            className="min-h-11 rounded-panel border border-line px-3 text-sm"
            data-testid="first-steps-back"
            disabled={state.step === 0}
            onClick={() => onChange(previousFirstStep(state))}
          >
            Back
          </button>
          <button
            type="button"
            className="min-h-11 rounded-panel border border-line px-3 text-sm"
            data-testid="first-steps-next"
            onClick={() => onChange(nextFirstStep(state))}
          >
            {isLast ? "Done" : "Next"}
          </button>
          <button
            type="button"
            className="min-h-11 rounded-panel border border-line px-3 text-sm"
            data-testid="first-steps-dismiss"
            onClick={() => onChange(dismissFirstSteps(state))}
          >
            Dismiss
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
