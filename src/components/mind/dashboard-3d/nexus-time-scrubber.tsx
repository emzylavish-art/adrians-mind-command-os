import { Clock, Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { NexusRecord } from "@/lib/mind/dashboard/nexus-data";

type Props = {
  records: readonly NexusRecord[];
  onCutoffChange: (isoCutoff: string | null) => void;
};

/**
 * Real timestamped evidence replay scrubber (no invented events).
 * Scrubbing filters displayed replay telemetry up to the chosen timestamp.
 */
export function NexusTimeScrubber({ records, onCutoffChange }: Props) {
  const timeline = useMemo(() => {
    return records
      .filter((r) => r.at && Number.isFinite(Date.parse(r.at)))
      .map((r) => ({ id: r.id, name: r.name, state: r.state, at: r.at!, ts: Date.parse(r.at!) }))
      .sort((a, b) => a.ts - b.ts);
  }, [records]);

  const [cursor, setCursor] = useState<number>(timeline.length);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 4 | 16>(4);

  useEffect(() => {
    if (!playing) setCursor(timeline.length);
  }, [timeline.length, playing]);

  useEffect(() => {
    if (!playing || timeline.length <= 1) return;
    const ms = Math.max(80, Math.round(900 / speed));
    const timer = window.setInterval(() => {
      setCursor((cur) => {
        if (cur >= timeline.length) {
          setPlaying(false);
          onCutoffChange(null);
          return timeline.length;
        }
        const next = cur + 1;
        onCutoffChange(timeline[next - 1]?.at ?? null);
        return next;
      });
    }, ms);
    return () => window.clearInterval(timer);
  }, [playing, speed, timeline, onCutoffChange]);

  if (timeline.length < 2) return null;

  const activeIndex = Math.min(timeline.length, Math.max(1, cursor));
  const activeItem = timeline[activeIndex - 1];
  const isLive = cursor >= timeline.length && !playing;

  return (
    <div
      className="nexus-scrubber"
      role="region"
      tabIndex={0}
      aria-label="Timestamped evidence replay scrubber (Space play/pause, arrows step, Home/End jump)"
      data-testid="nexus-time-scrubber"
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLButtonElement) return;
        if (e.key === " ") {
          e.preventDefault();
          if (playing) setPlaying(false);
          else {
            if (cursor >= timeline.length) setCursor(1);
            setPlaying(true);
          }
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          setPlaying(false);
          const next = Math.max(1, activeIndex - 1);
          setCursor(next);
          onCutoffChange(timeline[next - 1]?.at ?? null);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          setPlaying(false);
          const next = Math.min(timeline.length, activeIndex + 1);
          setCursor(next);
          onCutoffChange(next >= timeline.length ? null : timeline[next - 1]?.at ?? null);
        } else if (e.key === "Home") {
          e.preventDefault();
          setPlaying(false);
          setCursor(1);
          onCutoffChange(timeline[0]?.at ?? null);
        } else if (e.key === "End") {
          e.preventDefault();
          setPlaying(false);
          setCursor(timeline.length);
          onCutoffChange(null);
        }
      }}
    >
      <div className="nexus-scrubber-left">
        <button
          type="button"
          className="nexus-scrubber-btn"
          aria-label={playing ? "Pause replay" : "Play chronological replay"}
          onClick={() => {
            if (playing) {
              setPlaying(false);
            } else {
              if (cursor >= timeline.length) setCursor(1);
              setPlaying(true);
            }
          }}
        >
          {playing ? <Pause size={12} /> : <Play size={12} />}
        </button>
        <button
          type="button"
          className="nexus-scrubber-btn"
          aria-label="Reset replay to live view"
          onClick={() => {
            setPlaying(false);
            setCursor(timeline.length);
            onCutoffChange(null);
          }}
        >
          <RotateCcw size={12} />
        </button>
        <button
          type="button"
          className="nexus-scrubber-speed"
          onClick={() => setSpeed((s) => (s === 1 ? 4 : s === 4 ? 16 : 1))}
          aria-label="Change replay speed"
        >
          {speed}×
        </button>
      </div>

      <div className="nexus-scrubber-track">
        <input
          type="range"
          min={1}
          max={timeline.length}
          value={activeIndex}
          aria-label="Evidence timeline position"
          onChange={(e) => {
            const next = Number(e.target.value);
            setPlaying(false);
            setCursor(next);
            onCutoffChange(next >= timeline.length ? null : timeline[next - 1]?.at ?? null);
          }}
        />
      </div>

      <div
        className="nexus-scrubber-readout"
        title={activeItem ? `${activeItem.name} (${activeItem.state})` : "Live evidence stream"}
      >
        <Clock size={11} aria-hidden="true" />
        <span>
          {isLive ? "LIVE" : `${activeIndex}/${timeline.length}`} ·{" "}
          {activeItem ? new Date(activeItem.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}
          {!isLive && activeItem ? ` · ${activeItem.name.slice(0, 22)}` : ""}
        </span>
      </div>
    </div>
  );
}
