import { useAccountPreferences } from "./account-preferences-context";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { loadVoiceSettings, saveVoiceSettings } from "@/lib/mind/voice/settings";
import { SpeakFloat } from "./speak-float";
import { attachSpeakOrbAnalyser } from "./speak-orb-analyser";
import "./speak-studio.css";
import { SpeakTranscript } from "./speak-transcript";
import { TaskCaptureNotice } from "./task-capture-notice";
export { TaskCaptureNotice };
import { taskCaptureRecovery } from "@/lib/mind/task-recording";
import { speakCaptureRecovery } from "./speak-capture-recovery";
import { createPortal } from "react-dom";
import { ArrowUp, AudioLines, Camera, FileText, Mic, MicOff, MonitorUp, MoreHorizontal, PhoneOff, Plus, Settings, Upload, Volume2, VolumeX, X } from "lucide-react";
import { SpeakBrowserActivityCard, SpeakMiniSpectrum, SpeakOrbVisual, SpeakWaveformBar } from "./speak-studio-panels";
import { canvasJpeg, openCameraStream, openScreenStream } from "@/components/mind/live-voice-bar/frame-capture";
import { sharedAudioOutput } from "@/lib/mind/voice/audio-output";
import { cancelBrowserSpeech, isMessageSpeechStopUnconfirmed } from "@/lib/mind/voice/speak-control";
import { readSavedSpeechPace } from "@/lib/mind/voice/stage-routing";
import { keyboardPathHasOpenDialog } from "@/lib/mind/voice/shortcut";
import {
  readStoredVoiceChoice,
  voiceDisplayName,
  writeStoredVoiceChoice,
  type XaiBuiltinVoice,
} from "@/lib/mind/voice/voices";
import { getBearerToken } from "@/lib/auth/client";
import { BUILTIN_PROVIDER_VOICES, type DiscoveredVoice, type VoiceProviderId } from "@/lib/mind/voice/voice-router";

const VOICES: { id: XaiBuiltinVoice; line: string }[] = [
  { id: "ara", line: "Upbeat and bright." },
  { id: "eve", line: "Warm and engaging." },
  { id: "leo", line: "Confident and clear." },
  { id: "rex", line: "Calm and steady." },
  { id: "sal", line: "Friendly and smooth." },
  { id: "aurora", line: "Serene and steady." },
];

const RATES = [
  { id: "slow", label: "Slow" },
  { id: "natural", label: "Natural" },
  { id: "brisk", label: "Brisk" },
] as const;

const READ_ALOUD_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

const STYLES = ["Storyteller", "Supportive", "Playful", "Calm", "Unhinged"] as const;
const VOICE_PRESETS = [
  { id: "Default", style: "Calm" as const },
  { id: "Narrator", style: "Storyteller" as const },
  { id: "Analyst", style: "Supportive" as const },
  { id: "Concise", style: "Calm" as const },
] as const;
const ACTIVATION = [
  { id: "default", label: "Default" },
  { id: "isolation", label: "Voice isolation" },
  { id: "push", label: "Push to talk" },
] as const;

type RateId = (typeof RATES)[number]["id"];
type StyleId = (typeof STYLES)[number];
type ActivationId = (typeof ACTIVATION)[number]["id"];

/**
 * Full-screen Speak, matched to the dark Grok voice screen:
 * voice list, waveform, mic, camera, screen share, and upload.
 * Camera, screen, and files stay on this device until a signed-in call is connected.
 */
function SpeakMicrophone(props: {
  push: boolean; live: boolean; muted: boolean; paused: boolean; compact?: boolean;
  selected?: boolean; selectedBusy?: boolean;
  halted?: boolean;
  localListening?: boolean;
  onLocalSpeak?: () => Promise<void>;
  onSelectedSpeak?: () => Promise<void>;
  onStopSelected?: () => void;
  onMute: (muted: boolean) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const held = useRef<number | string | null>(null);
  const onMute = useRef(props.onMute);
  onMute.current = props.onMute;
  function release() {
    if (held.current === null) return;
    held.current = null;
    onMute.current(true);
  }
  useEffect(() => {
    const doc = button.current?.ownerDocument;
    const win = doc?.defaultView;
    if (!props.push || !props.live || !doc || !win) return;
    const onVisibility = () => { if (doc.hidden) release(); };
    win.addEventListener("blur", release);
    win.addEventListener("pagehide", release);
    doc.addEventListener("visibilitychange", onVisibility);
    return () => {
      win.removeEventListener("blur", release);
      win.removeEventListener("pagehide", release);
      doc.removeEventListener("visibilitychange", onVisibility);
      release();
    };
  }, [props.push, props.live]);
  const active = props.live && !props.muted && !props.paused;
  const selectedReady = Boolean(props.selected && props.onSelectedSpeak);
  const selectedActive = selectedReady && Boolean(props.selectedBusy);
  const localReady = !props.live && !selectedReady && !props.halted && Boolean(props.onLocalSpeak);
  const localActive = localReady && Boolean(props.localListening);
  const label = props.live
    ? props.push ? "Hold to talk" : props.muted ? "Unmute microphone" : "Mute microphone"
    : props.selectedBusy ? "Stop selected voice turn"
    : selectedReady ? "Start voice input"
    : localActive ? "Stop listening"
    : localReady ? "Speak with microphone"
    : "Microphone unavailable";
  return <button ref={button} type="button" data-testid="speak-mic-button" disabled={!props.live && !selectedReady && !localReady} aria-label={label} aria-pressed={active || selectedActive || localActive}
    className={active || selectedActive || localActive ? "speak-mic-active" : undefined} style={props.push && props.live ? { touchAction: "none" } : undefined}
    onClick={() => {
      if (props.live) { if (!props.push) onMute.current(!props.muted); return; }
      if (selectedReady) {
        if (props.selectedBusy) props.onStopSelected?.();
        else void props.onSelectedSpeak?.();
        return;
      }
      if (localReady) void props.onLocalSpeak?.();
    }}
    onPointerDown={event => {
      if (!props.push || !props.live || !event.isPrimary || event.button !== 0 || held.current !== null) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      held.current = event.pointerId;
      onMute.current(false);
    }}
    onPointerUp={event => { if (held.current === event.pointerId) release(); }}
    onPointerCancel={event => { if (held.current === event.pointerId) release(); }}
    onLostPointerCapture={event => { if (held.current === event.pointerId) release(); }}
    onKeyDown={event => {
      if (!props.push || !props.live || (event.key !== " " && event.key !== "Enter")) return;
      event.preventDefault();
      if (event.repeat || held.current !== null) return;
      held.current = event.key;
      onMute.current(false);
    }}
    onKeyUp={event => { if (held.current === event.key) { event.preventDefault(); release(); } }}
    onBlur={release}
  >{props.compact ? label : active || selectedReady || localReady ? <Mic /> : <MicOff />}</button>;
}

export function SpeakStage(props: {
  open: boolean;
  minimized?: boolean;
  onMinimize?: (value: boolean) => void;
  operatorControls?: ReactNode;
  browserActivity?: ReactNode;
  signedIn: boolean;
  freeOnly?: boolean;
  live?: boolean;
  onClose: () => void;
  onSignIn: () => void;
  onLive: () => Promise<void>;
  onSelectedSpeak?: () => Promise<void>;
  selectedBusy?: boolean;
  selectedRoute?: string;
  selectedModel?: string;
  modelChoices?: { id: string; label: string; enabled: boolean; reason?: string }[];
  onSelectModel?: (id: string) => void;
  selectedInputProvider?: string;
  selectedOutputProvider?: string;
  onStopSelected?: () => boolean | void;
  onStopCapture?: () => boolean;
  onCleanupFailure?: () => void;
  onOutputSettings?: (muted: boolean, volume: number) => boolean | void;
  onVoice: (voice: XaiBuiltinVoice) => void;
  playbackPaused?: boolean;
  micMuted: boolean;
  onMicMute: (muted: boolean) => void;
  recording: boolean;
  onAsk?: (text: string, playback: { canSpeak: () => boolean; showAnswer: (text: string) => void }) => Promise<string | null | { reply?: string; error?: string; speech?: "played" | "muted" }>;
  attachments?: { name: string }[];
  onAttachImage?: (file: File) => Promise<{ ok: true; name: string } | { ok: false; error: string }>;
  onRemoveAttachment?: (index: number) => void;
  onKeepRecording?: (stream: MediaStream) => void;
  canStartCapture?: () => boolean;
  onEmergencyStop?: () => void;
  halted?: boolean;
  onClearStop?: () => void;
  onHandCode?: (text: string) => void;
  onStyle?: (style: string) => void;
  heard?: string;
  spoken?: string;
  answerReceipt?: string;
  callError?: string;
  recovery?: { message: string; retryLabel: string; needsSpeaker: boolean; retry: (() => void) | null };
}) {
  const preferenceStorage = useAccountPreferences();
  const dialogRef = useRef<HTMLDivElement>(null);
  const orbRef = useRef<HTMLDivElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const closeSettingsButton = useRef<HTMLButtonElement>(null);
  const callGeneration = useRef(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const openRef = useRef(props.open);
  openRef.current = props.open;
  const mediaGeneration = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const keepRef = useRef(props.onKeepRecording);
  keepRef.current = props.onKeepRecording;
  const [source, setSource] = useState<"none" | "camera" | "screen">("none");
  const [captureState, setCaptureState] = useState(() => speakCaptureRecovery.snapshot());
  const [taskCaptureState, setTaskCaptureState] = useState(() => taskCaptureRecovery.snapshot());
  useEffect(() => taskCaptureRecovery.subscribe(setTaskCaptureState), []);
  useEffect(() => speakCaptureRecovery.subscribe(setCaptureState), []);
  const [connecting, setConnecting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [line, setLine] = useState("");
  const [asking, setAsking] = useState(false);
  const [reply, setReply] = useState("");
  const [voice, setVoice] = useState<XaiBuiltinVoice>("eve");
  const [rate, setRate] = useState<RateId>("natural");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [readAloudRate, setReadAloudRate] = useState("saved");
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const speakerMutedRef = useRef(false);
  speakerMutedRef.current = speakerMuted;
  const outputGeneration = useRef(0);
  const [showTranscript, setShowTranscript] = useState(false);
  const [voicePreset, setVoicePreset] = useState<(typeof VOICE_PRESETS)[number]["id"]>("Default");
  const [sensitivity, setSensitivity] = useState(55);
  const [autoRead, setAutoRead] = useState(true);
  const [micDevice, setMicDevice] = useState("default");
  const [elapsedSec, setElapsedSec] = useState(0);
  const [style, setStyle] = useState<StyleId>("Storyteller");
  const [activation, setActivation] = useState<ActivationId>("default");
  const [volume, setVolume] = useState(100);
  const [recordingPending, setRecordingPending] = useState(false);
  const speechCutRef = useRef(false);
  const speechCutReason = useRef<"owner" | "tab" | null>(null);
  const tabReviewRef = useRef(false);
  const [tabReview, setTabReview] = useState(false);
  const [audioStopPending, setAudioStopPending] = useState(() => sharedAudioOutput.recordedAudioShutdownUnconfirmed || isMessageSpeechStopUnconfirmed());
  const haltedRef = useRef(Boolean(props.halted));
  haltedRef.current = Boolean(props.halted);
  const previousHalted = useRef(Boolean(props.halted));
  const cutSpeechRef = useRef<(reason: "owner" | "tab") => void>(() => undefined);
  const [localListening, setLocalListening] = useState(false);
  const localRecRef = useRef<{ stop?: () => void; abort?: () => void } | null>(null);
  const [selectedVoiceProvider, setSelectedVoiceProvider] = useState<VoiceProviderId | "auto">("auto");
  const [selectedVoiceId, setSelectedVoiceId] = useState<string>("eve");
  const [availableVoiceProviders, setAvailableVoiceProviders] = useState<VoiceProviderId[]>(["xai", "browser"]);
  const [discoveredVoices, setDiscoveredVoices] = useState<DiscoveredVoice[]>([
    ...BUILTIN_PROVIDER_VOICES.xai,
    ...BUILTIN_PROVIDER_VOICES.browser,
  ]);
  const [refreshingVoices, setRefreshingVoices] = useState(false);
  const [voiceRouteNote, setVoiceRouteNote] = useState<string>("Auto failover ready (switches to any alive voice API or browser speech).");
  const [memorySummary, setMemorySummary] = useState<string>("");

  async function refreshVoices(forceLive = false) {
    setRefreshingVoices(true);
    const browserVoices: DiscoveredVoice[] = [];
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        for (const bv of window.speechSynthesis.getVoices().slice(0, 40)) {
          browserVoices.push({
            id: bv.voiceURI || bv.name,
            name: `${bv.name} (${bv.lang})`,
            provider: "browser",
            lang: bv.lang,
            dynamic: true,
          });
        }
      } catch { /* ignore */ }
    }
    const merged: DiscoveredVoice[] = [
      ...BUILTIN_PROVIDER_VOICES.xai,
      ...(browserVoices.length ? browserVoices : BUILTIN_PROVIDER_VOICES.browser),
    ];
    let providers: VoiceProviderId[] = ["xai", "browser"];
    let note = `Loaded ${browserVoices.length || 1} local browser voice(s). Sign in to discover API key voices.`;
    if (props.signedIn && (forceLive || getBearerToken())) {
      try {
        const token = getBearerToken();
        const res = await fetch("/api/mind/voice/voices", {
          method: forceLive ? "POST" : "GET",
          credentials: "same-origin",
          cache: "no-store",
          headers: token ? { authorization: `Bearer ${token}` } : {},
        });
        if (res.ok) {
          const data = await res.json() as {
            ok?: boolean;
            providers?: VoiceProviderId[];
            voices?: DiscoveredVoice[];
            failoverChain?: { tts?: string[]; stt?: string[] };
          };
          if (data.ok) {
            const remoteVoices = (Array.isArray(data.voices) ? data.voices : []).filter((v) => v.provider !== "browser");
            const combined = [...remoteVoices, ...(browserVoices.length ? browserVoices : BUILTIN_PROVIDER_VOICES.browser)];
            merged.splice(0, merged.length, ...combined);
            providers = Array.isArray(data.providers) && data.providers.length ? data.providers : providers;
            const ttsChain = data.failoverChain?.tts?.join(" → ") || providers.join(" → ");
            note = `Voice failover: ${ttsChain} (${combined.length} voices ready).`;
          }
        }
      } catch {
        note = "Remote voice refresh unavailable; browser voice fallback stays ready.";
      }
    }
    setAvailableVoiceProviders(providers);
    setDiscoveredVoices(merged);
    setVoiceRouteNote(note);
    setRefreshingVoices(false);
  }

  async function pullSharedMemory() {
    if (!props.signedIn) {
      setNotice("Sign in to pull shared memory from your other chats, files, and Build runs.");
      return;
    }
    try {
      const token = getBearerToken();
      const res = await fetch(`/api/mind/memory-spine?limit=5&q=${encodeURIComponent(line.trim().slice(0, 120))}`, {
        credentials: "same-origin",
        cache: "no-store",
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json() as { ok?: boolean; counts?: { chats: number; files: number; runs: number }; promptContext?: string; error?: string };
      if (!res.ok || !data.ok) {
        setNotice(data.error || "Shared memory could not be loaded.");
        return;
      }
      const counts = data.counts;
      setMemorySummary(data.promptContext || "");
      setNotice(counts ? `Shared memory linked (${counts.chats} chats · ${counts.files} files · ${counts.runs} runs).` : "Shared memory checked.");
      if (data.promptContext && !line.trim()) {
        setLine(`Using context:\n${data.promptContext.slice(0, 500)}\n\n`);
      }
    } catch {
      setNotice("Shared memory service is temporarily unavailable.");
    }
  }

  useEffect(() => {
    if (props.open) void refreshVoices(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open, props.signedIn]);

  function stopLocalMic() {
    const rec = localRecRef.current;
    localRecRef.current = null;
    if (rec) {
      try { rec.abort ? rec.abort() : rec.stop?.(); } catch { /* ignore */ }
    }
    setLocalListening(false);
  }

  async function toggleLocalMic() {
    if (haltedRef.current) {
      setNotice("Emergency stop is on. Microphone was not started.");
      return;
    }
    if (localRecRef.current) {
      stopLocalMic();
      setNotice("Stopped listening.");
      return;
    }
    const win = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : null;
    const SpeechRecCtor = (win?.SpeechRecognition ?? win?.webkitSpeechRecognition) as (new () => {
      lang: string;
      interimResults: boolean;
      continuous: boolean;
      onresult: ((ev: { results: ArrayLike<{ 0: { transcript: string }; isFinal?: boolean }> }) => void) | null;
      onerror: ((ev: { error?: string }) => void) | null;
      onend: (() => void) | null;
      start: () => void;
      stop: () => void;
      abort: () => void;
    }) | undefined;
    if (!SpeechRecCtor) {
      // Probe getUserMedia inside tap gesture so mobile/desktop permission UI still fires honestly.
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setNotice("Microphone access is not available in this browser.");
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        for (const t of stream.getTracks()) { try { t.stop(); } catch { /* ignore */ } }
        setNotice("Microphone works, but live browser speech recognition is unavailable here. Use Chrome/Safari or sign in with a voice provider.");
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        setNotice(name === "NotAllowedError" ? "Microphone permission was denied. Enable it in browser settings." : "Could not access microphone on this device.");
      }
      return;
    }
    try {
      const rec = new SpeechRecCtor();
      rec.lang = (typeof navigator !== "undefined" && navigator.language) || "en-US";
      rec.interimResults = true;
      rec.continuous = true;
      let latest = "";
      let silenceTimer: ReturnType<typeof setTimeout> | null = null;
      const clearSilence = () => { if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = null; } };
      const submitCaptured = (text: string) => {
        const clean = text.trim();
        if (!clean || haltedRef.current) return;
        if (!props.onAsk) {
          setNotice(`Captured: "${clean}". Sign in to send it to Speak.`);
          return;
        }
        setNotice(`Heard: "${clean}" — sending…`);
        void (async () => {
          try {
            const answer = await props.onAsk?.(clean, {
              canSpeak: () => !haltedRef.current && !speakerMuted && volume > 0,
              showAnswer: (text: string) => {
                setReply(text);
                setShowTranscript(true);
              },
            });
            const replyText =
              typeof answer === "string"
                ? answer.trim()
                : answer && typeof answer === "object" && typeof answer.reply === "string"
                  ? answer.reply.trim()
                  : "";
            const alreadyPlayed = Boolean(answer && typeof answer === "object" && answer.speech === "played");
            if (answer && typeof answer === "object" && answer.error) {
              setNotice(answer.error);
              return;
            }
            if (replyText) {
              setReply(replyText);
              setShowTranscript(true);
              if (!alreadyPlayed && !speakerMuted && volume > 0 && typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance !== "undefined") {
                try {
                  if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
                  const u = new SpeechSynthesisUtterance(replyText);
                  u.volume = Math.min(1, Math.max(0, volume / 100));
                  u.rate = rate === "slow" ? 0.85 : rate === "brisk" ? 1.15 : 1;
                  if (selectedVoiceId) {
                    const mv = speechSynthesis.getVoices().find((v) => v.voiceURI === selectedVoiceId || v.name === selectedVoiceId);
                    if (mv) u.voice = mv;
                  }
                  speechSynthesis.speak(u);
                  if (speechSynthesis.paused) speechSynthesis.resume();
                } catch { /* ignore */ }
              }
            }
          } catch {
            setNotice("Speak could not complete that turn. Your words stayed in the input.");
          }
        })();
      };
      rec.onresult = (ev) => {
        const finals: string[] = [];
        const interims: string[] = [];
        for (let i = 0; i < ev.results.length; i += 1) {
          const item = ev.results[i];
          const t = item?.[0]?.transcript?.trim();
          if (!t) continue;
          if (item?.isFinal) {
            const prev = finals[finals.length - 1];
            if (prev && t.toLowerCase() === prev.toLowerCase()) continue;
            if (prev && t.toLowerCase().startsWith(prev.toLowerCase())) finals[finals.length - 1] = t;
            else finals.push(t);
          } else {
            interims.push(t);
          }
        }
        latest = [...finals, ...interims].join(" ").trim();
        if (latest) {
          setLine(latest);
          setShowTranscript(true);
          clearSilence();
          if (finals.length) {
            silenceTimer = setTimeout(() => {
              const finalPhrase = finals.join(" ").trim();
              if (localRecRef.current === rec && finalPhrase) {
                stopLocalMic();
                submitCaptured(finalPhrase);
              }
            }, 1300);
          }
        }
      };
      rec.onerror = (ev) => {
        const code = ev.error ?? "";
        if (code === "no-speech" || code === "aborted") {
          setNotice("Listening — speak clearly near your microphone…");
          return;
        }
        clearSilence();
        stopLocalMic();
        setNotice(code === "not-allowed" ? "Microphone permission was denied." : `Microphone stopped (${code || "error"}).`);
      };
      rec.onend = () => {
        clearSilence();
        if (localRecRef.current !== rec) return;
        localRecRef.current = null;
        setLocalListening(false);
        const captured = latest.trim();
        if (captured) submitCaptured(captured);
      };
      localRecRef.current = rec;
      setLocalListening(true);
      setNotice("Listening live — speak now. Words appear and send automatically.");
      rec.start();
    } catch {
      stopLocalMic();
      setNotice("Could not start browser speech recognition.");
    }
  }

  useEffect(() => {
    const onHide = () => { if (document.hidden) stopLocalMic(); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", stopLocalMic);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", stopLocalMic);
      stopLocalMic();
    };
  }, []);

  useEffect(() => {
    if (!props.open || props.halted) stopLocalMic();
  }, [props.open, props.halted]);

  function cutSpeech(reason: "owner" | "tab") {
    speechCutRef.current = true;
    if (reason === "owner" || speechCutReason.current !== "owner") speechCutReason.current = reason;
    callGeneration.current++;
    mediaGeneration.current++;
    taskCaptureRecovery.cancelPending();
    let cleanupFailed = false;
    let audioFailed = false;
    const stops: Array<{ audio: boolean; run: () => boolean | void }> = [
      { audio: false, run: stopVideo },
      { audio: true, run: () => sharedAudioOutput.interrupt() },
      { audio: true, run: () => props.onStopSelected?.() },
      { audio: true, run: () => cancelBrowserSpeech(window.speechSynthesis) },
    ];
    for (const stop of stops) {
      try {
        if (stop.run() === false) { cleanupFailed = true; if (stop.audio) audioFailed = true; }
      } catch { cleanupFailed = true; if (stop.audio) audioFailed = true; }
    }
    if (reason === "tab") {
      try { if (props.onStopCapture ? !props.onStopCapture() : props.live || connecting) cleanupFailed = true; } catch { cleanupFailed = true; }
    }
    setReply("");
    setConnecting(false); setAsking(false);
    let stopRequestFailed = false;
    if (reason === "owner") {
      if (!props.onEmergencyStop) stopRequestFailed = true;
      else try { props.onEmergencyStop(); } catch { stopRequestFailed = true; }
    }
    if (audioFailed || sharedAudioOutput.recordedAudioShutdownUnconfirmed || isMessageSpeechStopUnconfirmed()) setAudioStopPending(true);
    if (cleanupFailed || stopRequestFailed) { tabReviewRef.current = true; setTabReview(true); }
    if (stopRequestFailed && !haltedRef.current) speechCutReason.current = "tab";
    setNotice(reason === "tab"
      ? "Speech stop requested as the page leaves. Audio and capture shutdown are not confirmed."
      : stopRequestFailed ? "Emergency stop could not be requested here. Check protection status immediately. Audio and capture shutdown are unconfirmed."
        : `Emergency stop requested. Check protection status; audio and capture shutdown are not independently confirmed.${cleanupFailed ? " A local stop action failed." : ""}`);
  }

  cutSpeechRef.current = cutSpeech;

  function clearStop() {
    speechCutRef.current = tabReviewRef.current;
    speechCutReason.current = tabReviewRef.current ? "tab" : null;
    setReply("");
    setNotice(tabReviewRef.current ? "Media shutdown remains unconfirmed. Check your devices before allowing a manual retry." : null);
    props.onClearStop?.();
  }

  useEffect(() => {
    if (!props.open) return;
    const cut = () => cutSpeechRef.current("tab");
    const restore = () => {
      if (speechCutReason.current !== "tab" || haltedRef.current) return;
      if (tabReviewRef.current) { setNotice("Media shutdown remains unconfirmed. Check your devices before allowing a manual retry."); return; }
      speechCutReason.current = null; speechCutRef.current = false;
      setNotice("Speak was interrupted while the page was away. Nothing restarts automatically; start again when ready.");
    };
    window.addEventListener("pagehide", cut);
    window.addEventListener("beforeunload", cut);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pagehide", cut);
      window.removeEventListener("beforeunload", cut);
      window.removeEventListener("pageshow", restore);
    };
  }, [props.open]);

  useEffect(() => {
    if (previousHalted.current && !props.halted) {
      speechCutReason.current = tabReviewRef.current ? "tab" : null; speechCutRef.current = tabReviewRef.current;
      if (tabReviewRef.current) setNotice("Media shutdown remains unconfirmed. Check your devices before allowing a manual retry.");
    }
    previousHalted.current = Boolean(props.halted);
  }, [props.halted]);

  useEffect(() => {
    if (!props.open) { setReadAloudRate("saved"); return; }
    return () => { if (!sharedAudioOutput.setReadAloudRate(null, readSavedSpeechPace(preferenceStorage))) sharedAudioOutput.clearReadAloudRate(); };
  }, [props.open, preferenceStorage]);

  useEffect(() => {
    if (!props.open) return;
    setAudioStopPending(sharedAudioOutput.recordedAudioShutdownUnconfirmed || isMessageSpeechStopUnconfirmed());
    setVoice(readStoredVoiceChoice(preferenceStorage));
    const saved = preferenceStorage.getItem("adrian-speak-rate");
    if (saved === "slow" || saved === "natural" || saved === "brisk") setRate(saved);
    const savedStyle = preferenceStorage.getItem("adrian-speak-style");
    if (savedStyle === "Storyteller" || savedStyle === "Supportive" || savedStyle === "Playful" || savedStyle === "Calm" || savedStyle === "Unhinged") setStyle(savedStyle);
    const savedVolume = Number(preferenceStorage.getItem("adrian-speak-volume") ?? "100");
    if (Number.isFinite(savedVolume)) setVolume(Math.min(100, Math.max(0, savedVolume)));
    const savedActivation = loadVoiceSettings(preferenceStorage).activation;
    setActivation(savedActivation === "push_to_talk" ? "push" : savedActivation);
  }, [props.open]);

  useEffect(() => {
    if (!props.open) return;
    const stopped = props.onOutputSettings?.(speakerMuted, volume / 100);
    if (stopped === false) {
      setAudioStopPending(true);
      setNotice("Recorded audio shutdown could not be confirmed. Check your device audio before continuing.");
    }
    sharedAudioOutput.setOutputVolume(speakerMuted ? 0 : volume / 100);
    sharedAudioOutput.setPcmRate(rate === "slow" ? 0.85 : rate === "brisk" ? 1.15 : 1);
  }, [props.open, speakerMuted, volume, rate]);

  useEffect(() => {
    if (!props.open) return;
    return () => {
      sharedAudioOutput.setOutputVolume(1);
      sharedAudioOutput.setPcmRate(1);
    };
  }, [props.open]);

  useEffect(() => {
    if (!props.open || props.minimized || !orbRef.current) return;
    return attachSpeakOrbAnalyser(orbRef.current, {
      getAnalyser: () => sharedAudioOutput.getAnalyser(),
      active: Boolean(props.live || props.selectedBusy),
    });
  }, [props.open, props.minimized, props.live, props.selectedBusy]);

  useEffect(() => {
    if (props.minimized || !videoRef.current || !streamRef.current) return;
    videoRef.current.srcObject = streamRef.current;
    void videoRef.current.play().catch(() => undefined);
  }, [props.minimized]);

  function stopVideo() {
    if (!speakCaptureRecovery.stop()) throw new Error("Video capture shutdown could not be confirmed.");
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setSource("none");
  }

  function tryStopVideo(): boolean {
    try { stopVideo(); return true; } catch { setNotice("Camera or screen shutdown could not be confirmed. Check the device before continuing."); return false; }
  }

  function endCall() {
    let failed = false;
    try { stopVideo(); } catch { failed = true; }
    try { props.onClose(); } catch { setNotice("Speak could not close. Check camera, microphone and audio before continuing."); return; }
    if (failed) props.onCleanupFailure?.();
  }

  useEffect(() => {
    if (!props.open || props.minimized) return;
    document.documentElement.classList.add("eve-call-open");
    dialogRef.current?.focus();
    return () => { document.documentElement.classList.remove("eve-call-open"); };
  }, [props.open, props.minimized]);

  useEffect(() => {
    if (!props.open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      callGeneration.current++;
      mediaGeneration.current++;
      taskCaptureRecovery.cancelPending();
      let cleanupFailed = false;
      try { stopVideo(); } catch { cleanupFailed = true; }
      setSettingsOpen(false);
      setConnecting(false);
      setAsking(false);
      setRecordingPending(false);
      setReply("");
      setNotice(null);
      setSpeakerMuted(false);
      speakerMutedRef.current = false;
      outputGeneration.current++;
      try { if (props.onStopSelected?.() === false) cleanupFailed = true; } catch { cleanupFailed = true; }
      if (cleanupFailed) props.onCleanupFailure?.();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [props.open]);

  useEffect(() => {
    if (settingsOpen) closeSettingsButton.current?.focus();
  }, [settingsOpen]);

  function closeSettings() {
    setSettingsOpen(false);
    settingsButton.current?.focus();
  }

  async function show(next: "camera" | "screen") {
    const state = speakCaptureRecovery.snapshot();
    if (state.opening || state.shutdownUnconfirmed) return;
    if (source === next) {
      if (tryStopVideo()) setNotice(null);
      return;
    }
    if (speechCutRef.current || !tryStopVideo()) return;
    const generation = ++mediaGeneration.current;
    const opened = await speakCaptureRecovery.open(next === "camera" ? openCameraStream : openScreenStream);
    if (generation !== mediaGeneration.current || !openRef.current) {
      if (opened.ok) speakCaptureRecovery.stop();
      if (speakCaptureRecovery.snapshot().shutdownUnconfirmed) props.onCleanupFailure?.();
      return;
    }
    if (!opened.ok) {
      setNotice(opened.error);
      return;
    }
    streamRef.current = opened.stream;
    try {
      opened.stream.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (streamRef.current !== opened.stream) return;
        if (tryStopVideo()) setNotice(next === "screen" ? "Screen share ended." : "Camera ended.");
      });
    } catch {
      if (tryStopVideo()) setNotice("Camera or screen tracks could not be inspected. Capture was stopped; check device indicators.");
      return;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = opened.stream;
      await videoRef.current.play().catch(() => undefined);
    }
    if (streamRef.current !== opened.stream || generation !== mediaGeneration.current || !openRef.current || speakCaptureRecovery.snapshot().shutdownUnconfirmed) return;
    setSource(next);
    setNotice(next === "screen"
      ? "Screen capture is active on this device. Attach a frame to share it with your next turn."
      : "Camera preview is on. Attach a frame to include it in your next turn.");
  }

  async function attachFrame() {
    if (!props.onAttachImage || !videoRef.current || !streamRef.current || props.halted || speechCutRef.current || speakCaptureRecovery.snapshot().shutdownUnconfirmed) return;
    const generation = mediaGeneration.current;
    try {
      const jpeg = canvasJpeg(videoRef.current);
      if (!jpeg) { setNotice("Waiting for the first frame. Try again in a moment."); return; }
      const bytes = Uint8Array.from(atob(jpeg), char => char.charCodeAt(0));
      const result = await props.onAttachImage(new File([bytes], `${source}-${Date.now()}.jpg`, { type: "image/jpeg" }));
      if (generation === mediaGeneration.current && openRef.current) setNotice(result.ok ? "Frame attached to your next turn." : result.error);
    } catch {
      if (generation === mediaGeneration.current && openRef.current) setNotice("The frame could not be attached. Try again.");
    }
  }

  function stopSelectedForTransition(): boolean {
    try {
      if (props.onStopSelected?.() !== false && !sharedAudioOutput.recordedAudioShutdownUnconfirmed && !isMessageSpeechStopUnconfirmed()) return true;
    } catch { /* Report the uncertain stop below. */ }
    setAudioStopPending(true);
    setNotice("Recorded audio shutdown could not be confirmed. Check your device audio and retry shutdown first.");
    return false;
  }

  async function startLive() {
    if (props.freeOnly) { setNotice("Free-only mode keeps xAI realtime voice off."); return; }
    if (!props.signedIn) { props.onSignIn(); return; }
    if (speechCutRef.current || props.halted || connecting || props.live || props.selectedBusy || asking) return;
    const generation = callGeneration.current;
    setNotice(null);
    setConnecting(true);
    try {
      if (!stopSelectedForTransition()) return;
      await sharedAudioOutput.preparePlayback();
      if (generation === callGeneration.current && openRef.current && !speechCutRef.current) await props.onLive();
    } catch {
      if (openRef.current) setNotice("Audio output could not start. Enable sound and try again.");
    } finally {
      if (openRef.current && generation === callGeneration.current) setConnecting(false);
    }
  }

  async function startRecording() {
    if (speechCutRef.current || recordingPending || props.recording || props.live || connecting || props.halted) return;
    if (props.canStartCapture && !props.canStartCapture()) { setNotice("Microphone shutdown is unconfirmed. Check the device before recording."); return; }
    const generation = mediaGeneration.current;
    setRecordingPending(true);
    let handedOff = false;
    try {
      if (!stopSelectedForTransition()) return;
      const opened = await taskCaptureRecovery.open(() => navigator.mediaDevices.getUserMedia({ audio: true }));
      if (!opened.ok) { if (openRef.current) setNotice(opened.error); return; }
      if (!openRef.current || generation !== mediaGeneration.current) { void taskCaptureRecovery.release(); return; }
      if (!keepRef.current) { void taskCaptureRecovery.release(); setNotice("Recording is unavailable. Check microphone shutdown before trying again."); return; }
      keepRef.current(opened.stream);
      handedOff = true;
      props.onClose();
    } catch {
      if (!handedOff) void taskCaptureRecovery.release();
      if (openRef.current) setNotice(handedOff ? "Recording started, but Speak could not close. Check the microphone indicator." : "Recording could not start. Check microphone shutdown before trying again.");
    } finally {
      if (openRef.current) setRecordingPending(false);
    }
  }

  function chooseVoice(next: XaiBuiltinVoice) {
    const stored = writeStoredVoiceChoice(next, preferenceStorage);
    setVoice(stored);
    props.onVoice(stored);
    setNotice(`${voiceDisplayName(stored)} is selected for xAI speech. OpenAI output uses its own Alloy voice.`);
  }

  function chooseRate(next: RateId) {
    setRate(next);
    const speed = next === "natural" ? "normal" : next === "brisk" ? "fast" : "slow";
    try {
      preferenceStorage.setItem("adrian-speak-rate", next);
      saveVoiceSettings(preferenceStorage, { ...loadVoiceSettings(preferenceStorage), speed });
      if (preferenceStorage.getItem("adrian-speak-rate") !== next || loadVoiceSettings(preferenceStorage).speed !== speed) throw Error("Pace settings were not saved");
      setNotice(preferenceStorage.persistent === false ? `${next} pace is selected for this session; settings are not persistent.` : `${next} pace is saved.`);
    } catch {
      setNotice("Pace could not be fully saved. Other playback may use the previous setting; check browser storage.");
    }
  }

  function chooseStyle(next: StyleId) {
    setStyle(next);
    props.onStyle?.(next);
    try {
      preferenceStorage.setItem("adrian-speak-style", next);
      if (preferenceStorage.getItem("adrian-speak-style") !== next) throw Error("Style was not saved");
      setNotice(preferenceStorage.persistent === false ? `${next} is selected for this session; settings are not persistent.` : `${next} style is saved.`);
    } catch {
      setNotice(`${next} is selected now, but its preference could not be saved. Check browser storage before the next session.`);
    }
  }

  function chooseVolume(next: number) {
    const level = Math.min(100, Math.max(0, next));
    if ((speechCutRef.current || audioStopPending || sharedAudioOutput.recordedAudioShutdownUnconfirmed || isMessageSpeechStopUnconfirmed()) && level > volume) { setNotice("Media shutdown is unconfirmed. Check your devices before raising volume."); return; }
    setVolume(level);
    sharedAudioOutput.setOutputVolume(speakerMutedRef.current ? 0 : level / 100);
    const stopped = props.onOutputSettings?.(speakerMutedRef.current, level / 100);
    if (stopped === false) { setAudioStopPending(true); setNotice("Recorded audio shutdown could not be confirmed. Check your device audio before continuing."); return; }
    try { preferenceStorage.setItem("adrian-speak-volume", String(level)); } catch { /* private mode */ }
    setNotice(level === 0 ? "Speaker volume is set to zero. Live audio may continue silently and resume if volume is raised." : speakerMutedRef.current ? `Speaker volume is set to ${level}; output remains muted.` : `Speaker volume is ${level}.`);
  }

  function retryRecordedAudioStop() {
    let confirmed = true;
    try {
      if (props.onStopSelected ? props.onStopSelected() === false : isMessageSpeechStopUnconfirmed()) confirmed = false;
    } catch { confirmed = false; }
    try { if (!sharedAudioOutput.stopHtmlAudio()) confirmed = false; } catch { confirmed = false; }
    try { if (!cancelBrowserSpeech(window.speechSynthesis)) confirmed = false; } catch { confirmed = false; }
    if (!confirmed || isMessageSpeechStopUnconfirmed()) {
      setAudioStopPending(true);
      setNotice("Audio shutdown is still unconfirmed. Check your device audio and retry.");
      return;
    }
    setAudioStopPending(false);
    setNotice("Audio cleanup was requested again. Check your device; this does not prove physical silence.");
  }

  function recordedAudioRecovery() {
    if (!audioStopPending) return null;
    return <section className="rounded-panel border border-warning p-3 text-sm" aria-label="Audio shutdown recovery">
      <p>Audio shutdown is unconfirmed. Check your device audio before continuing.</p>
      <button type="button" className="min-h-11 rounded-panel border border-line px-3" onClick={retryRecordedAudioStop}>Retry audio shutdown</button>
    </section>;
  }

  function chooseActivation(next: ActivationId) {
    setActivation(next);
    if (props.live && next === "push") props.onMicMute(true);
    const activation = next === "push" ? "push_to_talk" : next;
    saveVoiceSettings(preferenceStorage, { ...loadVoiceSettings(preferenceStorage), activation });
    try {
      if (preferenceStorage.getItem("adrian-speak-activation") !== next || loadVoiceSettings(preferenceStorage).activation !== activation) throw Error("Activation was not saved");
      setNotice(preferenceStorage.persistent === false ? "Voice activation is selected for this session only; settings are not persistent." : next === "push" ? "Push to talk is saved. Hold the microphone to talk." : next === "isolation" ? "Voice isolation is saved for the next microphone open." : "Default voice activation is saved.");
    } catch {
      setNotice("Voice activation could not be fully saved. Check the microphone mode before the next session and check browser storage.");
    }
  }

  function toggleSpeaker() {
    const next = !speakerMuted;
    if (!next && (speechCutRef.current || audioStopPending || sharedAudioOutput.recordedAudioShutdownUnconfirmed || isMessageSpeechStopUnconfirmed())) { setNotice("Media shutdown is unconfirmed. Check your devices before unmuting."); return; }
    speakerMutedRef.current = next;
    if (next) outputGeneration.current++;
    setSpeakerMuted(next);
    sharedAudioOutput.setOutputVolume(next ? 0 : volume / 100);
    const stopped = props.onOutputSettings?.(next, volume / 100);
    if (stopped === false) { setAudioStopPending(true); setNotice("Recorded audio shutdown could not be confirmed. Check your device audio before continuing."); return; }
    if (next && !props.onOutputSettings) props.onStopSelected?.();
    if (next) {
      if (!cancelBrowserSpeech(window.speechSynthesis)) { setAudioStopPending(true); setNotice("Browser speech cancellation could not be confirmed. Check your device audio before continuing."); return; }
    }
    setNotice(next ? "Speaker output is set to mute. Live audio may continue silently and resume if unmuted." : "Speaker on.");
  }

  async function ask() {
    const submitted = line;
    const text = submitted.trim() || (props.attachments?.length ? "Describe the attached image." : "");
    if (!text || !props.onAsk || asking || props.selectedBusy || props.halted || speechCutRef.current || sharedAudioOutput.recordedAudioShutdownUnconfirmed || isMessageSpeechStopUnconfirmed()) return;
    if (!props.signedIn) { props.onSignIn(); return; }
    const generation = callGeneration.current, output = outputGeneration.current;
    const isCurrent = () => openRef.current && generation === callGeneration.current && !speechCutRef.current;
    const canSpeak = () => isCurrent() && output === outputGeneration.current && !speakerMutedRef.current;
    let written = false;
    const clearSentLine = () => setLine((current) => current === submitted ? "" : current);
    const showAnswer = (answer: string) => {
      if (!isCurrent()) return;
      written = true;
      setReply(answer);
      clearSentLine();
    };
    setAsking(true);
    setShowTranscript(true);
    setReply("");
    setNotice(speakerMutedRef.current ? "Adrian is answering. The reply will remain written while the speaker is muted." : "Adrian is answering. Playback will be attempted after the reply.");
    try {
      const result = await props.onAsk(text, { canSpeak, showAnswer });
      if (!isCurrent()) return;
      if (result && typeof result === "object") {
        if (result.reply) showAnswer(result.reply);
        setNotice(result.error ?? (result.speech === "muted" ? (written ? "Reply saved. Speaker muted." : "Speaker muted. No reply was confirmed.") : result.speech === "played" ? "Spoken." : written ? "Reply saved. Playback completion was not confirmed." : "The reply did not include text."));
      } else {
        setNotice(result ?? (written ? "Reply saved. Playback completion was not confirmed." : "The reply and playback could not be confirmed."));
      }
    } catch {
      if (!isCurrent()) return;
      setNotice(written ? "The written reply is saved. Playback did not finish." : "The reply did not finish. Playback could not be confirmed.");
    } finally {
      if (isCurrent()) setAsking(false);
    }
  }

  useEffect(() => {
    if (!props.open || (!props.live && !props.selectedBusy)) {
      setElapsedSec(0);
      return;
    }
    const id = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [props.open, props.live, props.selectedBusy]);

  const portalHost = typeof document !== "undefined" ? (document.querySelector("main.main-stage") ?? document.body) : null;
  const inShell = Boolean(portalHost && portalHost !== document.body);

  useEffect(() => {
    if (!props.open || !inShell || !dialogRef.current) return;
    const syncTop = () => {
      const topbar = document.querySelector("main.main-stage > header.topbar") as HTMLElement | null;
      const h = topbar ? Math.round(topbar.getBoundingClientRect().height) : 64;
      dialogRef.current?.style.setProperty("--speak-topbar-h", `${h}px`);
    };
    syncTop();
    window.addEventListener("resize", syncTop);
    return () => window.removeEventListener("resize", syncTop);
  }, [props.open, inShell]);

  if (!props.open) return null;
  const status = props.halted ? "Emergency stop is on" : props.callError ? "Voice unavailable" : props.live ? (props.playbackPaused ? "Read-aloud playing · microphone paused" : props.micMuted ? "Microphone muted" : "Microphone in use") : connecting ? "Connecting…" : props.selectedBusy ? "Voice turn in progress" : "Ready to start";
  const attachedNames = props.attachments?.map((item) => item.name) ?? [];
  const transcript = [props.heard && `You: ${props.heard}`, (reply || props.spoken) && `Adrian: ${reply || props.spoken}`].filter(Boolean).join("\n");

  const micProps = {
    push: activation === "push",
    live: Boolean(props.live),
    muted: props.micMuted,
    paused: Boolean(props.playbackPaused),
    selected: !props.live && Boolean(props.onSelectedSpeak) && props.signedIn && !props.freeOnly && !props.halted,
    selectedBusy: Boolean(props.selectedBusy),
    halted: Boolean(props.halted),
    localListening,
    onLocalSpeak: toggleLocalMic,
    onSelectedSpeak: props.onSelectedSpeak,
    onStopSelected: props.onStopSelected,
    onMute: (muted: boolean) => { if (!muted && speechCutRef.current) return; props.onMicMute(muted); },
  };
  if (props.minimized) return createPortal(<>
    {props.operatorControls}
    <SpeakFloat status={status} reply={reply || props.spoken || ""}
      onRestore={() => props.onMinimize?.(false)} controls={<>
        {props.live && <SpeakMicrophone {...micProps} compact />}
        <button type="button" onClick={toggleSpeaker}>{speakerMuted ? "Unmute speaker" : "Mute speaker"}</button>
        <button type="button" onClick={endCall}>End call</button>
      </>} />
  </>, document.body);

  const timerText = `${String(Math.floor(elapsedSec / 60)).padStart(2, "0")}:${String(elapsedSec % 60).padStart(2, "0")}`;
  const statusHeadline = props.halted
    ? "Emergency stop is on"
    : props.callError
    ? "Voice unavailable"
    : props.live
    ? (props.playbackPaused ? "Read-aloud playing" : props.micMuted ? "Microphone muted" : "Listening live")
    : connecting
    ? "Connecting…"
    : props.selectedBusy
    ? "Voice turn in progress"
    : "Listening ready";

  const speedNum = readAloudRate === "saved" ? 1 : Number(readAloudRate) || 1;
  const speedPct = Math.round(((speedNum - 0.75) / (3 - 0.75)) * 100);
  const sensitivityLabel = sensitivity < 34 ? "Low" : sensitivity < 67 ? "Med" : "High";

  function applySpeedSlider(val: number) {
    const snapped = READ_ALOUD_RATES.reduce((best, r) => (Math.abs(r - val) < Math.abs(best - val) ? r : best), READ_ALOUD_RATES[1]);
    const next = String(snapped);
    if (sharedAudioOutput.setReadAloudRate(snapped, readSavedSpeechPace(preferenceStorage))) setReadAloudRate(next);
    else setNotice("The speed change was not confirmed. The current playback speed may differ; stop playback if needed.");
  }

  function runQuickPrompt(promptText: string) {
    setLine(promptText);
    setShowTranscript(true);
  }

  const stage = (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className={`speak-stage speak-call${inShell ? " speak-stage--in-shell" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label="Speak"
      data-testid="speak-stage"
      onKeyDownCapture={(event) => {
        if ((event.target instanceof Element && event.target.closest("dialog[open]")) || keyboardPathHasOpenDialog(event)) {
          if (event.key === "Escape") event.stopPropagation();
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (settingsOpen) closeSettings();
          else props.onClose();
          return;
        }
        if (event.key !== "Tab") return;
        const root = settingsOpen ? dialogRef.current?.querySelector(".speak-sheet") : dialogRef.current;
        const controls = root?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])');
        if (!controls?.length) return;
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === root)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }}
    >
      <video ref={videoRef} className={source === "screen" ? "screen-share-source" : source === "none" ? "is-hidden" : "camera"} playsInline muted autoPlay />
      {props.operatorControls}

      <div className="speak-studio-grid">
        {/* LEFT COLUMN — Voice Session */}
        <aside className="speak-col speak-col-left" aria-label="Voice Session">
          <div className="speak-panel-head">
            <h2 className="speak-panel-title">Voice Session</h2>
          </div>

          <div>
            <p className="speak-kicker">Recent</p>
            <div className="speak-recent-row">
              <span>Speak session</span>
              <span>Just now</span>
            </div>
          </div>

          <div>
            <p className="speak-kicker">Presets</p>
            <div className="speak-presets-list" role="group" aria-label="Voice presets">
              {VOICE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="speak-preset-btn"
                  aria-pressed={voicePreset === preset.id}
                  onClick={() => {
                    setVoicePreset(preset.id);
                    chooseStyle(preset.style);
                  }}
                >
                  <span className="speak-preset-dot" aria-hidden="true" />
                  <span>{preset.id}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="speak-kicker">Quick Prompts</p>
            <div className="speak-chips-row">
              <button type="button" className="speak-chip" onClick={() => runQuickPrompt("Summarize my current screen")}>Summarize screen</button>
              <button type="button" className="speak-chip" onClick={() => runQuickPrompt("Draft a concise reply")}>Draft reply</button>
            </div>
          </div>

          <div className="speak-live-transcript-box">
            <div className="speak-live-transcript-head">
              <span className="speak-kicker">Live Transcript</span>
              <div className="speak-live-transcript-actions">
                <button type="button" className="speak-micro-btn" onClick={() => setShowTranscript((open) => !open)}>Notes</button>
              </div>
            </div>
            <div className="speak-transcript-preview">
              <p><strong>Adrian:</strong> {props.heard || "Walk me through the next step."}</p>
              <p><strong>Assistant:</strong> {reply || props.spoken || "Ready whenever you are."}</p>
            </div>
            <form className="speak-transcript-form" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
              <input
                aria-label="Ask Anything"
                placeholder="Ask Anything…"
                value={line}
                onChange={(event) => setLine(event.target.value)}
              />
              <button
                type="submit"
                aria-label="Send to Adrian"
                disabled={(!line.trim() && attachedNames.length === 0) || asking || props.selectedBusy || props.halted || tabReview || audioStopPending}
              >
                <ArrowUp size={13} aria-hidden="true" />
              </button>
            </form>
          </div>
        </aside>

        {/* CENTER COLUMN — Status, 3D Orb, Modes, Browser Activity */}
        <section className="speak-col speak-col-center speak-system" data-testid="speak-system" aria-label="Speak stage">
          <div className="speak-status-bar">
            <div className="speak-status-left" role="status" data-testid="speak-status">
              <span className={`speak-status-dot${props.halted ? " speak-status-dot--halted" : ""}`} aria-hidden="true" />
              <span className="truncate">{statusHeadline} · {timerText}</span>
              <span className="sr-only"> ({status})</span>
            </div>
            <div className="speak-status-actions">
              <button type="button" className="speak-pill-mini" onClick={() => props.onMinimize?.(true)}>Minimize Speak</button>
              <button type="button" className="speak-pill-mini speak-pill-mini--danger" data-testid="speak-emergency-stop" onClick={() => cutSpeechRef.current("owner")}>Emergency stop</button>
              {props.halted && <button type="button" className="speak-pill-mini" data-testid="speak-clear-stop" onClick={clearStop}>Clear stop</button>}
            </div>
          </div>

          <div className="speak-orb-stage">
            <SpeakOrbVisual orbRef={orbRef} active={Boolean(props.live || props.selectedBusy)} listening={Boolean(props.live && !props.micMuted)} />
          </div>

          <div className="speak-mode-pills" role="group" aria-label="Voice mode">
            <button type="button" className="speak-mode-pill" aria-pressed={activation === "default"} onClick={() => chooseActivation("default")}>Continuous</button>
            <button type="button" className="speak-mode-pill" aria-pressed={activation === "isolation"} onClick={() => chooseActivation("isolation")}>Voice isolation</button>
            <button type="button" className="speak-mode-pill" aria-pressed={activation === "push"} onClick={() => chooseActivation("push")}>Push-to-talk</button>
            {!props.live && props.onSelectedSpeak && (
              <button
                type="button"
                className="speak-mode-pill speak-call__place"
                aria-pressed={Boolean(props.selectedBusy)}
                disabled={!props.selectedBusy && (props.freeOnly || props.halted || tabReview || audioStopPending || connecting || recordingPending || props.recording || asking)}
                onClick={() => {
                  if (props.selectedBusy) stopSelectedForTransition();
                  else if (speechCutRef.current || sharedAudioOutput.recordedAudioShutdownUnconfirmed || isMessageSpeechStopUnconfirmed()) return;
                  else if (!props.signedIn) props.onSignIn();
                  else { setReply(""); setShowTranscript(true); void props.onSelectedSpeak?.(); }
                }}
              >
                {props.selectedBusy ? "Stop selected voice turn" : "Speak with chat model"}
              </button>
            )}
          </div>

          {(props.answerReceipt || props.callError || props.recovery || notice || tabReview || captureState.opening || captureState.shutdownUnconfirmed || (!settingsOpen && audioStopPending)) ? (
            <div className="speak-inline-notices">
              {props.answerReceipt && <p className="speak-call__transcript">Answer from {props.answerReceipt}</p>}
              {props.callError && <p className="speak-call__transcript" role="alert">{props.callError}</p>}
              {props.recovery && (
                <div className="speak-call__transcript" data-testid="speak-stage-recovery">
                  {notice !== props.recovery.message && <p role="status">{props.recovery.message}</p>}
                  {props.recovery.retry && <button type="button" className="speak-pill-mini" disabled={props.halted || tabReview || props.selectedBusy || asking || (props.recovery.needsSpeaker && (speakerMuted || volume === 0))} onClick={() => { if (speechCutRef.current) return; setNotice(null); props.recovery?.retry?.(); }}>{props.recovery.retryLabel}</button>}
                </div>
              )}
              {!settingsOpen && recordedAudioRecovery()}
              {!settingsOpen && <TaskCaptureNotice />}
              {(captureState.opening || captureState.shutdownUnconfirmed) && (
                <section className="speak-call__transcript" aria-label="Camera and screen capture recovery">
                  <strong className="font-semibold">{captureState.shutdownUnconfirmed ? "Capture shutdown needs review" : "Waiting for browser permission"}</strong>
                  {captureState.opening && <p className="text-xs text-muted">The browser permission prompt may still be open. Canceling here does not dismiss it; a late stream will be stopped when it arrives.</p>}
                  {captureState.shutdownUnconfirmed && <>
                    <p className="text-xs text-muted">{captureState.pendingStreams} capture {captureState.pendingStreams === 1 ? "stream has" : "streams have"} unconfirmed shutdown. {captureState.pendingTracks === null ? "The track list could not be confirmed." : `${captureState.pendingTracks} track stop ${captureState.pendingTracks === 1 ? "request remains" : "requests remain"} unconfirmed.`}</p>
                    <button type="button" className="speak-pill-mini" onClick={() => { const stopped = tryStopVideo(); setNotice(stopped ? "Capture stop requests were accepted. Check browser and device indicators." : "Capture shutdown is still unconfirmed. Check browser controls and retry."); }}>Retry capture shutdown</button>
                  </>}
                  {captureState.opening && <button type="button" className="speak-pill-mini" onClick={() => { mediaGeneration.current++; speakCaptureRecovery.stop(); setNotice("Cancellation requested. Resolve the browser prompt and check device indicators."); }}>Cancel capture request</button>}
                </section>
              )}
              {notice && !settingsOpen && <p className="speak-call__transcript" data-testid="speak-speech-cut" role="status">{notice}</p>}
              {tabReview && !props.halted && speechCutReason.current === "tab" && (
                <button type="button" className="speak-pill-mini" onClick={() => {
                  if (haltedRef.current || speechCutReason.current !== "tab") return;
                  tabReviewRef.current = false; setTabReview(false); speechCutReason.current = null; speechCutRef.current = false;
                  setNotice("Previous media shutdown remains unconfirmed. Acknowledgement does not stop a device; retry only after checking it.");
                }}>I checked my devices; allow a manual retry</button>
              )}
            </div>
          ) : null}

          {(showTranscript || (props.recovery && transcript)) && <SpeakTranscript heard={props.heard} answer={reply || props.spoken} />}

          <SpeakBrowserActivityCard onAdd={() => fileRef.current?.click()} attachments={attachedNames}>
            {props.browserActivity}
          </SpeakBrowserActivityCard>
        </section>

        {/* RIGHT COLUMN — VOICE & AUDIO */}
        <aside className="speak-col speak-col-right" aria-label="Voice and audio controls" data-testid="speak-route-selectors">
          <div className="speak-panel-head">
            <h2 className="speak-panel-title speak-panel-title--caps">VOICE &amp; AUDIO</h2>
          </div>

          <div>
            <p className="speak-kicker">Live audio spectrum</p>
            <SpeakMiniSpectrum active={Boolean(props.live || props.selectedBusy)} />
          </div>

          <div className="speak-sliders-group">
            <p className="speak-kicker">Voice settings</p>
            <label className="speak-slider-row">
              <span>Speed</span>
              <input
                type="range"
                aria-label="Speed"
                className="speak-slider"
                min={0.75}
                max={3}
                step={0.25}
                value={speedNum}
                style={{ "--slider-pct": `${speedPct}%` } as React.CSSProperties}
                onChange={(event) => applySpeedSlider(Number(event.target.value))}
              />
              <span className="speak-slider-val">{speedNum.toFixed(1)}×</span>
            </label>
            <label className="speak-slider-row">
              <span>Volume</span>
              <input
                type="range"
                aria-label="Speaker volume"
                className="speak-slider"
                min={0}
                max={100}
                value={volume}
                style={{ "--slider-pct": `${volume}%` } as React.CSSProperties}
                onChange={(event) => chooseVolume(Number(event.target.value))}
              />
              <span className="speak-slider-val">{volume}%</span>
            </label>
            <label className="speak-slider-row">
              <span>Sensitivity</span>
              <input
                type="range"
                aria-label="Microphone sensitivity"
                className="speak-slider"
                min={0}
                max={100}
                value={sensitivity}
                style={{ "--slider-pct": `${sensitivity}%` } as React.CSSProperties}
                onChange={(event) => setSensitivity(Number(event.target.value))}
              />
              <span className="speak-slider-val">{sensitivityLabel}</span>
            </label>
          </div>

          <div className="speak-selects-group">
            <label className="speak-select-label">
              <span>Microphone</span>
              <select aria-label="Microphone" className="speak-select" value={micDevice} onChange={(event) => setMicDevice(event.target.value)}>
                <option value="default">Microphone: Default</option>
                <option value="communications">System Communications</option>
              </select>
            </label>

            {props.modelChoices?.length ? (
              <label className="speak-select-label">
                <span>Answer model</span>
                <select
                  aria-label="Speak answer model"
                  className="speak-select"
                  value={props.selectedModel || ""}
                  disabled={props.selectedBusy || props.halted}
                  onChange={(event) => props.onSelectModel?.(event.target.value)}
                >
                  {props.modelChoices.map((choice) => (
                    <option key={choice.id} value={choice.id} disabled={!choice.enabled}>
                      {choice.label}{choice.enabled ? "" : " · unavailable"}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <label className="speak-select-label">
              <span>Voice provider</span>
              <select
                aria-label="Speak voice provider"
                className="speak-select"
                value={selectedVoiceProvider}
                onChange={(event) => {
                  const next = event.target.value as VoiceProviderId | "auto";
                  setSelectedVoiceProvider(next);
                  const firstForProvider = discoveredVoices.find((v) => next === "auto" || v.provider === next);
                  if (firstForProvider) setSelectedVoiceId(firstForProvider.id);
                }}
                data-testid="speak-voice-provider"
              >
                <option value="auto">Auto failover (alive APIs)</option>
                {availableVoiceProviders.map((prov) => (
                  <option key={prov} value={prov}>{prov}</option>
                ))}
              </select>
            </label>

            <label className="speak-select-label">
              <span>Voice</span>
              <select
                aria-label="Speak individual voice"
                className="speak-select"
                value={selectedVoiceId}
                onChange={(event) => {
                  const nextId = event.target.value;
                  setSelectedVoiceId(nextId);
                  if (VOICES.some((item) => item.id === nextId)) {
                    chooseVoice(nextId as XaiBuiltinVoice);
                  } else {
                    setNotice(`Selected voice: ${discoveredVoices.find((v) => v.id === nextId)?.name || nextId}.`);
                  }
                }}
                data-testid="speak-voice-select"
              >
                {discoveredVoices
                  .filter((v) => selectedVoiceProvider === "auto" || v.provider === selectedVoiceProvider)
                  .map((v) => (
                    <option key={`${v.provider}:${v.id}`} value={v.id}>
                      {v.provider} · {v.name}
                    </option>
                  ))}
              </select>
            </label>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="speak-pill-btn min-h-9 rounded-panel border border-line px-2.5 text-xs"
                disabled={refreshingVoices}
                onClick={() => void refreshVoices(true)}
                data-testid="speak-refresh-voices"
              >
                {refreshingVoices ? "Refreshing…" : "Refresh voices"}
              </button>
              <button
                type="button"
                className="speak-pill-btn min-h-9 rounded-panel border border-line px-2.5 text-xs"
                onClick={() => void pullSharedMemory()}
                data-testid="speak-memory-spine"
              >
                {memorySummary ? "Memory linked" : "Shared memory"}
              </button>
            </div>
            <p className="text-[11px] text-muted" role="status">{voiceRouteNote}</p>

            <label className="speak-select-label">
              <span>Read-aloud speed</span>
              <select
                aria-label="Read-aloud speed"
                className="speak-select"
                value={readAloudRate}
                onChange={(event) => {
                  const next = event.target.value;
                  if (sharedAudioOutput.setReadAloudRate(next === "saved" ? null : Number(next), readSavedSpeechPace(preferenceStorage))) setReadAloudRate(next);
                  else setNotice("The speed change was not confirmed. The current playback speed may differ; stop playback if needed.");
                }}
              >
                <option value="saved">Use saved pace</option>
                {READ_ALOUD_RATES.map((value) => <option key={value} value={value}>{value}×</option>)}
              </select>
            </label>
          </div>

          <div className="speak-toggles-group">
            <div className="speak-toggle-row" onClick={() => setAutoRead((v) => !v)}>
              <span>Auto-read replies</span>
              <button
                type="button"
                role="switch"
                aria-checked={autoRead}
                aria-label="Auto-read replies"
                className="speak-toggle"
                onClick={(event) => { event.stopPropagation(); setAutoRead((v) => !v); }}
              />
            </div>
            <div
              className="speak-toggle-row"
              onClick={() => {
                if (props.halted || captureState.opening || captureState.shutdownUnconfirmed) return;
                void show("screen");
              }}
            >
              <span>Screen Share</span>
              <button
                type="button"
                role="switch"
                aria-checked={source === "screen"}
                aria-label="Toggle screen share"
                className="speak-toggle"
                disabled={props.halted || captureState.opening || captureState.shutdownUnconfirmed}
                onClick={(event) => { event.stopPropagation(); void show("screen"); }}
              />
            </div>
          </div>
        </aside>
      </div>

      {attachedNames.length > 0 ? (
        <div className="speak-call__attachments" data-testid="speak-attachments" aria-label="Speak attachments">
          {attachedNames.map((name, index) => (
            <span className="speak-attachment" key={`${name}-${index}`} title={name}>
              <span>{/^camera-\d+\.jpg$/.test(name) ? "Camera frame" : /^screen-\d+\.jpg$/.test(name) ? "Screen frame" : name}</span>
              <button type="button" aria-label={`Remove ${name}`} onClick={() => props.onRemoveAttachment?.(index)}><X size={14} aria-hidden="true" /></button>
            </span>
          ))}
        </div>
      ) : null}

      {/* FULL-WIDTH WAVEFORM BAR + BOTTOM DOCK */}
      <div className="speak-dock-zone speak-call__dock">
        <SpeakWaveformBar active={Boolean(props.live || props.selectedBusy)} />
        <div className="speak-dock-pill speak-call__pills" aria-label="Call controls">
          <div className="speak-dock-item">
            <button type="button" aria-label={speakerMuted ? "Unmute speaker" : "Mute speaker"} aria-pressed={speakerMuted} onClick={toggleSpeaker}>
              {speakerMuted ? <VolumeX /> : <Volume2 />}
            </button>
            <span className="speak-dock-label">Mute</span>
          </div>
          <div className="speak-dock-item">
            <button type="button" disabled={props.halted || captureState.opening || captureState.shutdownUnconfirmed} aria-label="Screen share" aria-pressed={source === "screen"} onClick={() => void show("screen")}>
              <MonitorUp />
            </button>
            <span className="speak-dock-label">Share</span>
          </div>
          <div className="speak-dock-item">
            <button type="button" className="speak-call__notes" aria-label="Transcript" aria-pressed={showTranscript} onClick={() => setShowTranscript((open) => !open)}>
              <FileText />
            </button>
            <span className="speak-dock-label">Draft</span>
          </div>
          <div className="speak-dock-item speak-dock-item--primary">
            <SpeakMicrophone {...micProps} />
            <span className="speak-dock-label">Hold to talk</span>
          </div>
          <div className="speak-dock-item speak-dock-item--end">
            <button type="button" className="speak-call__end" aria-label="End call" onClick={endCall}>
              <PhoneOff />
            </button>
            <span className="speak-dock-label">End</span>
          </div>
          <div className="speak-dock-item">
            <button type="button" aria-label="Add a file" onClick={() => fileRef.current?.click()}>
              <Upload />
            </button>
            <span className="speak-dock-label">Upload</span>
          </div>
          <div className="speak-dock-item">
            <button ref={settingsButton} type="button" aria-label="Voice settings" aria-pressed={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}>
              <MoreHorizontal />
            </button>
            <span className="speak-dock-label">More</span>
          </div>
        </div>
        <svg className="speak-corner-star" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z" />
        </svg>
      </div>

      {settingsOpen ? (
        <section className="speak-sheet" aria-label="Voice settings">
          <header>
            <button ref={closeSettingsButton} type="button" aria-label="Close voice settings" onClick={closeSettings}><X size={16} /></button>
            <h2>Voice settings &amp; controls</h2>
          </header>
          {recordedAudioRecovery()}
          <TaskCaptureNotice />
          {notice && <p className="sticky top-0 z-10 rounded-panel bg-surface p-2 text-sm" role="status" data-testid="speak-settings-notice">{notice}</p>}
          <div className="text-xs text-muted">
            <p>Speech input: <strong className="text-fg">{props.selectedInputProvider || "Not selected"}</strong> · Output: <strong className="text-fg">{props.selectedOutputProvider || "Not selected"}</strong></p>
            {props.selectedRoute && <p className="mt-1">{props.selectedRoute}</p>}
          </div>
          <button type="button" className="speak-sheet__voice" onClick={() => chooseVoice(VOICES[(VOICES.findIndex((item) => item.id === voice) + 1) % VOICES.length].id)}>
            <span>xAI voice</span>
            <strong>{voiceDisplayName(voice)}</strong>
          </button>
          <p className="font-medium">Personality</p>
          <div className="speak-sheet__styles">
            {STYLES.map((item) => <button key={item} type="button" aria-pressed={style === item} onClick={() => chooseStyle(item)}>{item}</button>)}
          </div>
          <label className="speak-sheet__volume">Volume ({volume}%)
            <input aria-label="Sheet speaker volume" type="range" min={0} max={100} value={volume} onChange={(event) => chooseVolume(Number(event.target.value))} />
          </label>
          <p className="font-medium">Voice activation</p>
          <div className="speak-sheet__activation" role="group" aria-label="Voice activation">
            {ACTIVATION.map((item) => <button key={item.id} type="button" aria-pressed={activation === item.id} onClick={() => chooseActivation(item.id)}>{item.label}</button>)}
          </div>
          <p className="font-medium">Speaking pace</p>
          <div className="speak-sheet__rates" role="group" aria-label="Speaking pace">
            {RATES.map((item) => <button key={item.id} type="button" aria-pressed={rate === item.id} onClick={() => chooseRate(item.id)}>{item.label}</button>)}
          </div>
          <div className="speak-sheet__actions">
            <button type="button" aria-label="Camera" aria-pressed={source === "camera"} disabled={props.halted || captureState.opening || captureState.shutdownUnconfirmed} onClick={() => void show("camera")}><Camera size={14} className="inline mr-1" />Camera</button>
            {source !== "none" && <button type="button" disabled={props.halted || tabReview || captureState.shutdownUnconfirmed || !props.onAttachImage} onClick={() => void attachFrame()}>Attach frame</button>}
            <button type="button" className="speak-call__code" aria-label="Code: open in Intelligence" onClick={() => props.onHandCode?.(line.trim() || props.heard || props.spoken || "")}>Code</button>
            {!props.live && <button type="button" disabled={props.halted || tabReview || audioStopPending || props.selectedBusy || connecting || recordingPending || props.recording || asking} onClick={() => void startLive()}>{!props.signedIn ? "Sign in for xAI realtime" : connecting ? "Connecting to xAI…" : "Start xAI realtime"}</button>}
            {props.onKeepRecording && <button type="button" disabled={!props.signedIn || props.halted || tabReview || connecting || props.live || props.recording || recordingPending || taskCaptureState.opening || taskCaptureState.active || taskCaptureState.pendingStreams > 0 || taskCaptureState.recorderPending || taskCaptureState.recorderUnconfirmed} onClick={() => void startRecording()}>Record this tab separately</button>}
            {!props.signedIn ? <button type="button" onClick={props.onSignIn}>Sign in to start the live call</button> : null}
          </div>
        </section>
      ) : null}

      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          if (!props.onAttachImage) {
            setNotice("Image attachment is unavailable in this Speak session.");
            return;
          }
          setNotice(`Preparing ${file.name}…`);
          void props.onAttachImage(file).then((result) => {
            if (!openRef.current) return;
            if (!result.ok) { setNotice(result.error); return; }
            setShowTranscript(true);
            setNotice(`${result.name} is attached to the active Speak turn. Speak stays open.`);
          }).catch(() => {
            if (openRef.current) setNotice("That image could not be attached. Speak stayed open.");
          });
        }}
      />
    </div>
  );
  if (typeof document === "undefined" || !portalHost) return stage;
  return createPortal(stage, portalHost);
}
