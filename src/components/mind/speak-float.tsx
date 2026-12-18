import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

type PictureWindow = Window & { documentPictureInPicture?: { requestWindow(options: { width: number; height: number }): Promise<Window> } };
type Position = { left: number; top: number };

export function SpeakFloat(props: { status: string; reply: string; onRestore: () => void; controls: ReactNode }) {
  const [position, setPosition] = useState<Position | null>(null);
  const [popout, setPopout] = useState<Window | null>(null);
  const [error, setError] = useState("");
  const popoutRef = useRef<Window | null>(null);
  const mounted = useRef(true);
  const root = useRef<HTMLElement>(null);
  const drag = useRef<{ startX: number; startY: number } | null>(null);
  const host = window as PictureWindow;

  function move(left: number, top: number) {
    const panel = root.current;
    if (!panel) return;
    setPosition({ left: Math.max(0, Math.min(left, window.innerWidth - panel.offsetWidth)), top: Math.max(0, Math.min(top, window.innerHeight - panel.offsetHeight)) });
  }

  useEffect(() => {
    mounted.current = true;
    const clamp = () => {
      const rect = root.current?.getBoundingClientRect();
      if (rect && drag.current === null) move(rect.left, rect.top);
    };
    window.addEventListener("resize", clamp);
    return () => {
      mounted.current = false;
      window.removeEventListener("resize", clamp);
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
  return <section ref={root} className="speak-float" aria-label="Floating Speak" style={position ? { ...position, right: "auto", bottom: "auto", transform: "none" } : undefined}>
    <button type="button" className="speak-float__handle" aria-label="Move Speak" onPointerDown={event => {
      const rect = root.current?.getBoundingClientRect();
      if (!rect) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { startX: event.clientX - rect.left, startY: event.clientY - rect.top };
    }} onPointerMove={event => {
      if (drag.current) move(event.clientX - drag.current.startX, event.clientY - drag.current.startY);
    }} onLostPointerCapture={() => { drag.current = null; }} onKeyDown={event => {
      const rect = root.current?.getBoundingClientRect();
      const step = ({ ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] })[event.key];
      if (!rect || !step) return;
      event.preventDefault();
      move(rect.left + step[0], rect.top + step[1]);
    }}>Speak <span aria-hidden="true">⠿</span></button>
    <span className="speak-float__status" role="status" title={props.status}>{props.status}</span>
    {props.reply && <span className="sr-only">{props.reply}</span>}
    <button type="button" className="speak-float__expand" onClick={props.onRestore}>Expand</button>
    <details className="speak-float__more">
      <summary aria-label="Speak controls" title="Speak controls">•••</summary>
      <div className="speak-float__menu">{props.controls}
        {host.documentPictureInPicture && <button type="button" onClick={() => void openPopout()}>Pop out</button>}
      </div>
    </details>
    {error && <p role="alert">{error}</p>}
  </section>;
}
