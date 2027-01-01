import { useEffect, useRef, useState } from "react";
import { NUANCE_PERSONAS, type NuancePersonaChoice } from "@/lib/mind/nuance-live";
import { nuanceMicrophonePreflight } from "./nuance-microphone-preflight";

import { getBearerToken } from "@/lib/auth/client";

function callHeaders(): Record<string, string> {
  const token = getBearerToken();
  return { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

type NuanceUser = {
  audioTrack?: unknown;
  isMuted?: boolean;
  isSpeaking?: boolean;
  muteAudio: () => Promise<void>;
  unmuteAudio: () => Promise<void>;
};

type NuanceConversation = {
  readonly id: string | null;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  user: NuanceUser;
  onChange: (callback: (event: { type: string; reason?: string }) => void) => void;
  onInterfaceEvent: (callback: (event: { type: string; delta?: unknown }) => void) => void;
  sendInterfaceEvent: (event: { type: "response.create"; response: { instructions: string } }) => Promise<void>;
  avatar: {
    videoTrack?: { attach: (element: HTMLVideoElement) => void } | null;
    audioTrack?: { attach: (element: HTMLAudioElement) => void } | null;
  };
};

type NuanceSdk = {
  createNuanceConversation: (options: {
    token: () => Promise<string>;
    mediaDevices?: { cameraEnabled?: boolean; microphoneId?: string };
  }) => NuanceConversation;
};

async function loadSdk(): Promise<NuanceSdk> {
  return import("@nuancelabs/js-sdk") as unknown as Promise<NuanceSdk>;
}

function callError(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "MediaAccessError") return "The microphone could not open. The call was not started.";
  if (name === "LegalRequiredError") return "Nuance still needs the developer agreement on their platform. The call was not started.";
  if (name === "WebRTCUnavailableError") return "This browser cannot make the video call.";
  return "The video call could not start. Nothing was started.";
}

function safeStatus(error: unknown, fallback: string): string {
  const named = error instanceof Error && error.message && !error.message.includes("nk_") && !error.message.includes("st_")
    ? error.message
    : "";
  if (
    named.startsWith("The ")
    || named.startsWith("Nuance ")
    || named.startsWith("A ")
    || named.startsWith("Too ")
    || named.startsWith("Emma ")
    || named.startsWith("That ")
  ) return named;
  return fallback;
}


export function NuanceCallCard(props: { halted: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const conversationRef = useRef<NuanceConversation | null>(null);
  const generation = useRef(0);
  const mintOnce = useRef(false);
  const tokenIssued = useRef(false);
  const mintPending = useRef(false);
  const endingRef = useRef(false);
  const micShutdownUnconfirmed = useRef(false);
  const statusRequest = useRef(0);
  const saving = useRef(false);
  const [savingKey, setSavingKey] = useState(false);
  const [providerReady, setProviderReady] = useState(false);
  const [checking, setChecking] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [personas, setPersonas] = useState<readonly NuancePersonaChoice[]>(NUANCE_PERSONAS);
  const [persona, setPersona] = useState("sonia");
  const [keyDraft, setKeyDraft] = useState("");
  const [status, setStatus] = useState("Checking the saved key.");
  const [mic, setMic] = useState("Microphone is off.");
  const [muted, setMuted] = useState(false);
  const [changingMic, setChangingMic] = useState(false);
  const [live, setLive] = useState(false);
  const [openingMic, setOpeningMic] = useState(false);
  const [settlingSession, setSettlingSession] = useState(false);
  const [endingCall, setEndingCall] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [hasTranscript, setHasTranscript] = useState(false);
  const [preflight, setPreflight] = useState(() => nuanceMicrophonePreflight.snapshot());
  useEffect(() => nuanceMicrophonePreflight.subscribe(setPreflight), []);

  async function releaseServerCall(id: string) {
    return fetch("/api/mind/nuance/session", {
      method: "POST",
      credentials: "same-origin",
      headers: callHeaders(),
      body: JSON.stringify({ action: "end", id }),
    }).then((response) => response.ok).catch(() => false);
  }

  async function hangUp() {
    if (endingRef.current && !conversationRef.current) return;
    const closing = ++generation.current;
    const current = conversationRef.current;
    const requestedSession = tokenIssued.current;
    conversationRef.current = null;
    mintOnce.current = false;
    tokenIssued.current = false;
    if (requestedSession) setProviderReady(false);
    setOpeningMic(false);
    setLive(false);
    setMuted(false);
    setChangingMic(false);
    if (current) {
      endingRef.current = true;
      setEndingCall(true);
      setMic("Microphone shutdown is in progress.");
      setStatus("Ending the video call…");
      let ended = true;
      let locallyDisconnected = false;
      try {
        await current.disconnect();
        locallyDisconnected = true;
      } catch {
        ended = !!current.id && await releaseServerCall(current.id);
      } finally {
        endingRef.current = false;
        setEndingCall(false);
      }
      if (!locallyDisconnected) micShutdownUnconfirmed.current = true;
      if (generation.current === closing) {
        setMic(micShutdownUnconfirmed.current ? "Microphone shutdown could not be confirmed. Check browser controls." : "Microphone is off.");
        if (!ended) setProviderReady(false);
        setStatus(!locallyDisconnected ? (ended ? "The server accepted the end request, but local disconnect could not be confirmed. Check browser controls and call status." : "Local disconnect and the provider call ending could not be confirmed. Check browser controls and call status.") : mintPending.current ? "The session request is still pending. Check call status after it finishes." : requestedSession ? "The call disconnected. Check key and call status before starting another." : "The video call ended.");
      }
    } else if (!endingRef.current && !micShutdownUnconfirmed.current) setMic(nuanceMicrophonePreflight.snapshot().opening ? "Microphone permission is still pending; check browser controls." : "Microphone is off.");
  }

  useEffect(() => {
    const cut = () => { void hangUp(); };
    window.addEventListener("pagehide", cut);
    return () => {
      window.removeEventListener("pagehide", cut);
      void hangUp();
    };
  }, []);

  useEffect(() => {
    if (props.halted) void hangUp();
  }, [props.halted]);

  async function checkStatus() {
    if (endingRef.current) { setStatus("The call is still disconnecting. Check status after it finishes."); return; }
    if (mintPending.current) { setStatus("The session request is still pending. Check call status after it finishes."); return; }
    const request = ++statusRequest.current;
    setChecking(true);
    setProviderReady(false);
    try {
      const response = await fetch("/api/mind/nuance/session", { credentials: "same-origin", headers: callHeaders(), cache: "no-store" });
      if (!response.ok) throw Error();
      const data = await response.json();
      if (request !== statusRequest.current) return;
      const saved = data.configured === true;
      setConfigured(saved);
      if (Array.isArray(data.personas) && data.personas.length) setPersonas(data.personas);
      const ready = saved && data.providerState === "verified" && data.active === 0;
      setProviderReady(ready);
      setStatus(!saved ? "Paste a Nuance key to start a video call." : ready
        ? "Key saved for this account. Nuance verified there are no open calls."
        : data.active > 0 ? "A video call is already open. End that call, then check again."
          : data.providerDetail || "The key is saved. Nuance call status is unavailable.");
    } catch {
      if (request === statusRequest.current) setStatus("The key and provider status could not be confirmed. Check again.");
    } finally {
      if (request === statusRequest.current) setChecking(false);
    }
  }

  useEffect(() => {
    void checkStatus();
    return () => { statusRequest.current++; };
  }, []);

  async function saveKey() {
    if (saving.current || live || openingMic || mintPending.current || endingRef.current) return;
    saving.current = true;
    const request = ++statusRequest.current;
    setChecking(false);
    setProviderReady(false);
    setSavingKey(true);
    setStatus("Saving the key.");
    try {
      const response = await fetch("/api/mind/nuance/key", {
        method: "POST", credentials: "same-origin", headers: callHeaders(),
        body: JSON.stringify({ key: keyDraft.trim() }),
      });
      const data = await response.json();
      if (request !== statusRequest.current) return;
      if (!response.ok || data.ok !== true || data.configured !== true) {
        setStatus(data.error || "The key save could not be confirmed. Check status before retrying.");
        return;
      }
      setKeyDraft("");
      await checkStatus();
    } catch {
      if (request === statusRequest.current) setStatus("Save could not be confirmed. Check status before retrying.");
    } finally {
      saving.current = false;
      setSavingKey(false);
    }
  }

  async function toggleMute() {
    const current = conversationRef.current;
    if (!current || changingMic) return;
    setChangingMic(true);
    const desired = !muted;
    try {
      if (desired) await current.user.muteAudio();
      else await current.user.unmuteAudio();
      if (conversationRef.current !== current) return;
      setMuted(desired);
      setMic(desired ? "Microphone is muted." : "Microphone is live.");
    } catch {
      if (conversationRef.current === current) setMic("Microphone change could not be confirmed. Try again or hang up.");
    } finally {
      if (conversationRef.current === current) setChangingMic(false);
    }
  }

  async function start() {
    const preflightState = nuanceMicrophonePreflight.snapshot();
    if (props.halted || !providerReady || saving.current || live || mintOnce.current || endingRef.current || preflightState.opening || preflightState.pendingShutdown) return;
    const choice = personas.find((item) => item.id === persona);
    if (!choice?.available) {
      setStatus(choice?.reason || "That persona is not on the Nuance API. Nothing was started.");
      return;
    }
    const attempt = ++generation.current;
    mintOnce.current = true;
    setOpeningMic(true);
    setStatus("Opening the microphone.");
    const microphone = await nuanceMicrophonePreflight.open(typeof navigator === "undefined" ? undefined : navigator.mediaDevices);
    if (attempt !== generation.current) { if (microphone.ok) nuanceMicrophonePreflight.release(); return; }
    setOpeningMic(false);
    if (!microphone.ok) {
      mintOnce.current = false;
      setMic(microphone.error);
      setStatus(microphone.error);
      return;
    }
    if (!nuanceMicrophonePreflight.release()) {
      mintOnce.current = false;
      setMic("Microphone shutdown could not be confirmed. Check browser controls and retry shutdown.");
      setStatus("The video session was not requested. Retry microphone shutdown before starting a call.");
      return;
    }
    setMic("Microphone permission granted. Connecting audio…");
    tokenIssued.current = false;
    setStatus(`Starting ${choice.name}. One session only.`);
    setLive(true);
    try {
      const sdk = await loadSdk();
      if (attempt !== generation.current) return;
      const conversation = sdk.createNuanceConversation({
        token: async () => {
          if (attempt !== generation.current || tokenIssued.current) throw new Error("A second session was not started.");
          tokenIssued.current = true;
          mintPending.current = true;
          statusRequest.current++;
          setChecking(false);
          setSettlingSession(true);
          try {
            const response = await fetch("/api/mind/nuance/session", {
              method: "POST",
              credentials: "same-origin",
              headers: callHeaders(),
              body: JSON.stringify({ action: "start", persona: choice.id, camera: false }),
            });
            const data = await response.json() as { token?: string; error?: string };
            if (!response.ok || typeof data.token !== "string") {
              throw new Error(data.error || "The session request could not be confirmed. Check call status before retrying.");
            }
            if (attempt !== generation.current) throw new Error("The call was canceled.");
            return data.token;
          } finally {
            mintPending.current = false;
            setSettlingSession(false);
            if (attempt !== generation.current && !endingRef.current) setStatus("The session request finished. Check key and call status before starting another.");
          }
        },
        mediaDevices: {
          cameraEnabled: false,
          ...(microphone.deviceId ? { microphoneId: microphone.deviceId } : {}),
        },
      });
      conversationRef.current = conversation;
      let receivedText = false;
      let greeted = false;
      conversation.onInterfaceEvent((event) => {
        if (attempt !== generation.current) return;
        if (event.type === "session.output_transcript.delta" && typeof event.delta === "string" && event.delta.length > 0) {
          const delta = event.delta;
          const first = !receivedText;
          receivedText = true;
          if (first) setHasTranscript(true);
          setTranscript(current => (first ? delta : current + delta));
        }
      });
      conversation.onChange((event) => {
        if (attempt !== generation.current) return;
        const video = videoRef.current;
        const audio = audioRef.current;
        if (event.type === "tracks-changed" && video && audio) {
          conversation.avatar.videoTrack?.attach(video);
          conversation.avatar.audioTrack?.attach(audio);
          if (conversation.user.audioTrack) {
            setMuted(!!conversation.user.isMuted);
            setMic(conversation.user.isMuted ? "Microphone is muted." : "Microphone is live.");
          }
        }
        if (event.type === "avatar-presented") {
          setStatus(`${choice.name} is on the call. ${choice.name} is an AI.`);
          setMic(conversation.user.audioTrack && !conversation.user.isMuted ? "Microphone is live." : "Waiting for microphone audio.");
          if (greeted) return;
          greeted = true;
          void conversation.sendInterfaceEvent({
            type: "response.create",
            response: { instructions: `Greet the owner in one short sentence and say you are ${choice.name}, an AI.` },
          }).catch(() => {
            if (attempt === generation.current) setStatus("The greeting could not be confirmed. You can still speak or hang up.");
          });
        }
        if (event.type === "session-ended") {
          if (conversationRef.current !== conversation) return;
          generation.current++;
          conversationRef.current = null;
          mintOnce.current = false;
          tokenIssued.current = false;
          setProviderReady(false);
          setLive(false);
          setMic("Microphone is off.");
          setChangingMic(false);
          setMuted(false);
          setStatus("The video call ended. Check key and call status before starting another.");
        }
      });
      await conversation.connect();
    } catch (error) {
      if (attempt !== generation.current) return;
      const requestedSession = tokenIssued.current;
      if (requestedSession) setProviderReady(false);
      const closing = generation.current + 1;
      await hangUp();
      if (generation.current === closing) setStatus(requestedSession ? "The call connection could not be confirmed. Check key and call status before retrying." : safeStatus(error, callError(error)));
    }
  }

  const emma = personas.find((item) => item.id === "emma");

  return (
    <section className="intelligence-group rounded-panel border border-line bg-surface p-4" aria-label="Video call" data-testid="nuance-call">
      <h2 className="mt-4 text-base font-semibold">Video call</h2>
      <p className="text-sm text-muted">Sonia, Sam, and Mira can join a face-to-face call. Each one is an AI. This does not replay an unshared conversation.</p>
      {!live && <p className="mt-3 rounded-panel border border-line bg-surface-2 p-3 text-sm text-muted" data-testid="nuance-video-placeholder">Video appears when the call connects.</p>}
      <video ref={videoRef} data-testid="nuance-video" hidden={!live} autoPlay playsInline style={{ width: "100%", maxHeight: "12rem", marginTop: "0.75rem", background: "#07080c", borderRadius: "0.75rem" }} />
      <audio ref={audioRef} autoPlay />
      <p className="mt-2 text-sm" role="status" data-testid="nuance-status">{preflight.pendingShutdown ? "Microphone preflight shutdown is unconfirmed. Check browser controls and retry shutdown before starting a call." : props.halted ? "Emergency stop is on. The video call stays off." : status}</p>
      <p className="mt-1 text-sm" data-testid="nuance-mic">{preflight.pendingShutdown ? "Microphone stop is unconfirmed on this device." : preflight.opening && !openingMic ? "Microphone permission is still pending. Check browser controls." : mic}</p>
      {preflight.opening && !openingMic && <section className="mt-2 rounded-panel border border-line p-3 text-sm" aria-label="Pending microphone permission">
        <h3 className="font-semibold">Waiting for the browser permission request</h3>
        <p className="mt-1 text-xs text-muted">Canceling here does not dismiss the browser prompt. The video call will not start from that request.</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-muted">
          <li>Find the microphone prompt in your browser and allow or deny it.</li>
          <li>If you allow it, this page will attempt to stop the temporary preflight tracks.</li>
          <li>Check the microphone indicator and follow any shutdown recovery instructions shown here.</li>
        </ol>
        <p className="mt-2 text-xs text-muted">A new video call stays unavailable until this request settles. Browser and device controls remain available if you need to revoke access.</p>
      </section>}
      {preflight.pendingShutdown && <section className="mt-2 rounded-panel border border-warning p-3 text-sm" aria-label="Microphone shutdown recovery">
        <h3 className="font-semibold">Microphone shutdown needs review</h3>
        <p className="mt-1 text-xs text-muted">{preflight.pendingStreams} preflight {preflight.pendingStreams === 1 ? "stream is" : "streams are"} retained. {preflight.pendingTracks === null ? "The track list could not be confirmed." : `${preflight.pendingTracks} track stop ${preflight.pendingTracks === 1 ? "request remains" : "requests remain"} unconfirmed.`}</p>
        <p className="mt-1 text-xs text-muted">Check your browser and device indicators. A successful stop request does not independently prove the device is silent.</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-muted">
          <li>Use your browser or device controls to revoke microphone access if needed.</li>
          <li>Retry the retained stop requests below; tracks already stopped are not retried.</li>
          <li>Confirm the microphone indicator is off before starting another call.</li>
        </ol>
        <button type="button" className="mt-2 min-h-11 rounded-panel border border-line px-3 text-sm" onClick={() => {
          const stopped = nuanceMicrophonePreflight.release();
          setStatus(stopped ? "Microphone stop requests were accepted. Check browser indicators before starting a call." : "Microphone shutdown is still unconfirmed. Check browser controls and retry.");
        }}>Retry microphone shutdown</button>
      </section>}
      {hasTranscript && <label className="mt-2 block text-sm">Editable call transcript
        <textarea className="mt-1 block min-h-24 w-full rounded-panel border border-line bg-transparent p-2" data-testid="nuance-transcript" value={transcript} onChange={event => setTranscript(event.target.value)} />
      </label>}
      <label className="mt-3 block text-sm" htmlFor="nuance-persona">Persona</label>
      <select
        id="nuance-persona"
        data-testid="nuance-persona"
        className="mt-2 min-h-11 w-full rounded-panel border border-line bg-transparent px-3 text-sm"
        value={persona}
        disabled={live || openingMic}
        onChange={(event) => setPersona(event.target.value)}
      >
        {personas.filter((item) => item.available).map((item) => (
          <option key={item.id} value={item.id}>{item.name}</option>
        ))}
      </select>
      {emma && !emma.available ? <p className="mt-2 text-sm text-muted" data-testid="nuance-emma">{emma.reason}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {openingMic ? (
          <button type="button" className="min-h-11 rounded-panel border border-line px-4 text-sm" onClick={() => { void hangUp(); setStatus("Cancellation requested. Microphone permission may still be pending in the browser."); }}>Cancel microphone request</button>
        ) : live ? (
          <>
            <button type="button" className="min-h-11 rounded-panel border border-line px-4 text-sm" data-testid="nuance-mute" disabled={changingMic} aria-pressed={muted} onClick={() => void toggleMute()}>{muted ? "Unmute microphone" : "Mute microphone"}</button>
            <button type="button" className="min-h-11 rounded-panel border border-line px-4 text-sm" data-testid="nuance-hangup" onClick={() => void hangUp()}>Hang up</button>
          </>
        ) : (
          <button type="button" className="min-h-11 rounded-panel bg-accent px-4 text-sm font-semibold text-accent-ink disabled:opacity-50" data-testid="nuance-start" disabled={props.halted || !configured || !providerReady || savingKey || checking || settlingSession || endingCall || preflight.opening || preflight.pendingShutdown} onClick={() => void start()}>Start video call</button>
        )}
      </div>
      {!live && !openingMic && <button type="button" className="min-h-11 px-3 text-sm text-muted disabled:opacity-100" disabled={savingKey || checking || settlingSession || endingCall} onClick={() => void checkStatus()}>{endingCall ? "Disconnecting call…" : settlingSession ? "Waiting for session request…" : checking ? "Checking call status…" : "Check key and call status"}</button>}
      <details className="mt-4 rounded-panel border border-line p-3" open={!configured} data-testid="nuance-key-details">
        <summary className="min-h-11 cursor-pointer text-sm font-medium">
          {configured ? "Nuance AI API key (saved — click to rotate)" : "Set up Nuance AI API key (not saved yet)"}
        </summary>
        <p className="mt-1 text-xs text-muted">
          Paste your Nuance key to enable live face-to-face API calls with Sonia, Sam, or Mira. Keys are encrypted server-side and never shown again.
        </p>
      <form className="mt-2" aria-label="Nuance key" onSubmit={(event) => { event.preventDefault(); void saveKey(); }}>
        <label className="text-sm" htmlFor="nuance-key">Nuance API key</label>
        <input id="nuance-key" disabled={savingKey || live || openingMic || settlingSession || endingCall} type="password" autoComplete="off" aria-label="Nuance API key" value={keyDraft} onChange={(event) => setKeyDraft(event.target.value)} placeholder="Paste nk_… key" className="mt-2 min-h-11 w-full rounded-panel border border-line bg-transparent px-3 text-sm" />
        <button type="submit" className="mt-2 min-h-11 rounded-panel border border-line px-3 text-sm font-medium" data-testid="nuance-save-key" disabled={savingKey || live || openingMic || settlingSession || endingCall || !keyDraft.trim()}>{savingKey ? "Saving…" : "Save key"}</button>
      </form>
      </details>
    </section>
  );
}
