import { useEffect, useRef, useState, type ButtonHTMLAttributes, type MouseEvent, type PointerEvent } from "react";
import { createHoldToQueueController, type HoldToQueueController, type HoldToQueuePhase } from "./composer-hold-to-queue";

export type ComposerHoldToQueueButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  canHoldQueue: boolean;
  onHoldQueue: () => void;
  holdLabel?: string;
};

/**
 * Thin Hold-to-Queue wrapper around primary composer Send buttons.
 * Short press (<380ms) submits normally; holding (>=380ms) queues via onHoldQueue
 * and suppresses the synthesized click so it never double-sends.
 */
export function ComposerHoldToQueueButton({
  canHoldQueue,
  onHoldQueue,
  holdLabel = "Queued",
  className = "",
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onBlur,
  onContextMenu,
  onClickCapture,
  children,
  ...rest
}: ComposerHoldToQueueButtonProps) {
  const [phase, setPhase] = useState<HoldToQueuePhase>("idle");
  const [announcement, setAnnouncement] = useState("");
  const enabledRef = useRef(canHoldQueue);
  const onHoldQueueRef = useRef(onHoldQueue);
  const holdLabelRef = useRef(holdLabel);
  const controllerRef = useRef<HoldToQueueController | null>(null);
  const clearPulseRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  enabledRef.current = canHoldQueue;
  onHoldQueueRef.current = onHoldQueue;
  holdLabelRef.current = holdLabel;

  if (!controllerRef.current) {
    controllerRef.current = createHoldToQueueController({
      isEnabled: () => enabledRef.current,
      onCommit: () => {
        onHoldQueueRef.current();
        setAnnouncement(holdLabelRef.current);
        if (clearPulseRef.current) clearTimeout(clearPulseRef.current);
        clearPulseRef.current = setTimeout(() => {
          setAnnouncement("");
        }, 1200);
      },
      onPhaseChange: setPhase,
      vibrate: () => {
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(12);
        }
      },
    });
  }

  useEffect(() => {
    if (!canHoldQueue) controllerRef.current?.cancelArming();
  }, [canHoldQueue]);

  useEffect(() => {
    const controller = controllerRef.current;
    return () => {
      controller?.dispose();
      if (clearPulseRef.current) clearTimeout(clearPulseRef.current);
    };
  }, []);

  const mergedClassName = [className, "composer-hold-send"].filter(Boolean).join(" ");

  return (
    <>
      <button
        {...rest}
        className={mergedClassName}
        data-hold-state={phase}
        onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
          onPointerDown?.(event);
          controllerRef.current?.pointerDown({
            pointerId: event.pointerId,
            button: event.button,
            clientX: event.clientX,
            clientY: event.clientY,
          });
        }}
        onPointerMove={(event: PointerEvent<HTMLButtonElement>) => {
          onPointerMove?.(event);
          controllerRef.current?.pointerMove({
            pointerId: event.pointerId,
            clientX: event.clientX,
            clientY: event.clientY,
          });
        }}
        onPointerUp={(event: PointerEvent<HTMLButtonElement>) => {
          onPointerUp?.(event);
          controllerRef.current?.pointerUp({ pointerId: event.pointerId });
        }}
        onPointerCancel={(event: PointerEvent<HTMLButtonElement>) => {
          onPointerCancel?.(event);
          controllerRef.current?.pointerCancel({ pointerId: event.pointerId });
        }}
        onBlur={(event) => {
          onBlur?.(event);
          controllerRef.current?.blur();
        }}
        onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
          onContextMenu?.(event);
          if (canHoldQueue && phase === "arming") event.preventDefault();
        }}
        onClickCapture={(event: MouseEvent<HTMLButtonElement>) => {
          if (controllerRef.current?.consumeClickSuppression()) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          onClickCapture?.(event);
        }}
      >
        {children}
      </button>
      {announcement ? (
        <span className="sr-only" role="status" aria-live="polite">
          {announcement}
        </span>
      ) : null}
    </>
  );
}
