import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMovableFloating } from "./use-movable-floating";

type PictureWindow = Window & { documentPictureInPicture?: { requestWindow(options: { width: number; height: number }): Promise<Window> } };

export function SpeakFloat(props: { status: string; reply: string; onRestore: () => void; controls: ReactNode }) {
  const [popout, setPopout] = useState<Window | null>(null);
  const [error, setError] = useState("");
  const popoutRef = useRef<Window | null>(null);
  const mounted = useRef(true);
  const root = useRef<HTMLElement>(null);
  const host = window as PictureWindow;
  const movable = useMovableFloating(root, {
    id: "speak-float",
    disabled: Boolean(popout),
    allowInteractiveOrigin: true,
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      popoutRef.current?.close();
      delete document.documentElement.dataset.speakPopout;
    };
  }, []);

  async function openPopout() {
    try {
      const panel = await host.documentPictureInPicture?.requestWindow({ width: 340, height: 235 });
      if (!panel) return;
      if (!mounted.current) { panel.close(); return; }
      popoutRef.current = panel;
      document.documentElement.dataset.speakPopout = "true";
      panel.document.title = "Adrian Mind OS · Speak";
      const style = panel.document.createElement("style");
      style.textContent = "body{margin:0;background:#11131c;color:#f6f6fa;font:15px system-ui}section{padding:12px}header{font-weight:650}p{overflow-wrap:anywhere}button{min-height:38px;margin:2px;border:1px solid #62667c;border-radius:8px;background:#212537;color:inherit;padding:5px 10px}";
      panel.document.head.append(style);
      panel.addEventListener("pagehide", () => {
        popoutRef.current = null;
        delete document.documentElement.dataset.speakPopout;
        if (mounted.current) setPopout(null);
        document.dispatchEvent(new Event("visibilitychange"));
      }, { once: true });
      setPopout(panel);
      setError("");
    } catch {
      setError("The browser could not open a separate Speak window.");
    }
  }

  const body = <>
    <div role="status">{props.status}</div>
    {props.reply && <p className="speak-float__reply">{props.reply}</p>}
    <div className="speak-float__buttons">{props.controls}<button type="button" onClick={props.onRestore}>Expand Speak</button></div>
  </>;
  if (popout) return createPortal(<section aria-label="Floating Speak"><header>Adrian Mind OS</header>{body}</section>, popout.document.body);
  return <section
    ref={root}
    className={`speak-float mind-movable-widget${movable.dragging ? " is-dragging" : ""}`}
    data-moved={movable.moved ? "true" : "false"}
    aria-label="Floating Speak"
    style={movable.moved ? movable.positionStyle : undefined}
  >
    <button
      type="button"
      data-drag-handle
      className="speak-float__handle"
      aria-label="Move Speak (drag, arrows, or double-click to reset)"
      title="Drag to move · Double-click to reset"
      {...movable.dragHandlers}
    >Speak <span aria-hidden="true">⠿</span></button>
    <span className="speak-float__status" role="status" title={props.status}>{props.status}</span>
    {props.reply && <span className="sr-only">{props.reply}</span>}
    <button type="button" className="speak-float__expand" onClick={props.onRestore}>Expand</button>
    <details className="speak-float__more">
      <summary aria-label="Speak controls" title="Speak controls">•••</summary>
      <div className="speak-float__menu">{props.controls}
        {movable.moved && <button type="button" onClick={movable.resetPosition}>Reset position</button>}
        {host.documentPictureInPicture && <button type="button" onClick={() => void openPopout()}>Pop out</button>}
      </div>
    </details>
    {error && <p role="alert">{error}</p>}
  </section>;
}
