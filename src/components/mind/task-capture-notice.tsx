import { useEffect, useState } from "react";
import { taskCaptureRecovery } from "@/lib/mind/task-recording";

export function TaskCaptureNotice() {
  const [state, setState] = useState(() => taskCaptureRecovery.snapshot());
  const [notice, setNotice] = useState("");
  useEffect(() => taskCaptureRecovery.subscribe(setState), []);
  if (!state.opening && !state.pendingStreams && !state.recorderPending && !state.recorderUnconfirmed) return null;
  return <section aria-label="Separate recording microphone recovery" className="mx-auto my-2 w-full max-w-3xl rounded-panel border border-warning bg-surface p-3 text-left text-sm">
    <h3 className="font-semibold">Separate recording microphone</h3>
    {state.opening && <><p className="mt-1 text-xs text-muted">A browser permission request is still pending. Closing Speak does not dismiss the browser prompt; a late stream will be stopped.</p><button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3" onClick={() => { taskCaptureRecovery.cancelPending(); setNotice("Cancellation requested. Resolve the browser prompt and check microphone indicators."); }}>Cancel microphone request</button></>}
    {state.pendingStreams > 0 && <p className="mt-1 text-xs text-muted">Shutdown is unconfirmed for {state.pendingStreams} {state.pendingStreams === 1 ? "stream" : "streams"}. {state.pendingTracks === null ? "The track list could not be confirmed." : `${state.pendingTracks} track stop ${state.pendingTracks === 1 ? "request remains" : "requests remain"} unconfirmed.`}</p>}
    {state.recorderPending && <p className="mt-1 text-xs text-muted">The recorder stop request is still pending. A replacement capture stays blocked until it settles.</p>}
    {state.recorderUnconfirmed && <p className="mt-1 text-xs text-muted">The recorder stop request failed or could not be confirmed.</p>}
    {(state.pendingStreams > 0 || state.recorderUnconfirmed) && <button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3" onClick={() => { setNotice("Retry requested. Check browser and device indicators; a successful stop request does not prove physical silence."); void taskCaptureRecovery.retry(); }}>Retry microphone shutdown</button>}
    <p className="mt-2 text-xs text-muted">Check your browser and device microphone indicators. This page-session recovery cannot verify physical silence or survive a reload.</p>
    {notice && <p role="status" className="mt-1 text-xs">{notice}</p>}
  </section>;
}
