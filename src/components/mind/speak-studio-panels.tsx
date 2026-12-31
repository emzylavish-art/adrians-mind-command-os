import React, { useState } from "react";
import { ChevronDown, ChevronUp, Plus } from "lucide-react";

export function SpeakOrbVisual({
  orbRef,
  active,
  listening,
}: {
  orbRef: React.RefObject<HTMLDivElement | null>;
  active: boolean;
  listening: boolean;
}) {
  return (
    <div
      ref={orbRef}
      className="speak-call__symbol speak-orb-wrap"
      data-audio-active="false"
      data-live={active ? "true" : "false"}
      data-listening={listening ? "true" : "false"}
      aria-hidden="true"
    >
      <div className="speak-orb-aura" />
      <div className="speak-orb-rings">
        <div className="speak-orb-ring speak-orb-ring--1" />
        <div className="speak-orb-ring speak-orb-ring--2" />
        <div className="speak-orb-ring speak-orb-ring--3" />
      </div>
      <div className="speak-orb-sphere">
        <div className="speak-orb-plasma" />
        <div className="speak-orb-specular" />
        <div className="speak-orb-bars">
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
      </div>
    </div>
  );
}

const MINI_SPEC_PROFILE = [
  16, 28, 42, 66, 84, 58, 36, 74, 96, 82, 50, 30, 44, 68,
  54, 34, 62, 88, 98, 76, 46, 32, 58, 78, 60, 40, 26, 16,
];

export function SpeakMiniSpectrum({ active }: { active: boolean }) {
  return (
    <div
      className="speak-mini-spectrum"
      data-active={active ? "true" : "false"}
      aria-hidden="true"
    >
      {MINI_SPEC_PROFILE.map((h, i) => {
        const t = i / (MINI_SPEC_PROFILE.length - 1);
        const hue = 194 + t * 68;
        const delay = ((i * 0.07) % 1.4).toFixed(2);
        return (
          <span
            key={i}
            className="speak-mini-spectrum__bar"
            style={
              {
                "--bar-h": `${h}%`,
                "--bar-delay": `-${delay}s`,
                "--bar-color": `hsl(${hue.toFixed(0)}, 88%, 64%)`,
              } as React.CSSProperties
            }
          />
        );
      })}
    </div>
  );
}

export function SpeakWaveformBar({ active }: { active: boolean }) {
  const N = 72;
  const bars = Array.from({ length: N }, (_, i) => {
    const frac = i / (N - 1);
    // Double-peaked envelope matching reference flanking waveforms while spanning full width
    const leftPeak = Math.exp(-Math.pow((frac - 0.16) / 0.085, 2));
    const rightPeak = Math.exp(-Math.pow((frac - 0.84) / 0.085, 2));
    const centerRipple = 0.22 * Math.exp(-Math.pow((frac - 0.5) / 0.22, 2));
    const harmonic = 0.65 + 0.35 * Math.abs(Math.sin(i * 0.92 + 0.4));
    const env = Math.min(1, Math.max(0.1, (leftPeak + rightPeak + centerRipple) * harmonic));
    const height = Math.round(14 + env * 84);
    const hue = 192 + frac * 72;
    const delay = ((i * 0.045) % 1.6).toFixed(2);
    return { i, height, hue: hue.toFixed(0), delay };
  });

  return (
    <div
      className="speak-waveform-strip"
      data-active={active ? "true" : "false"}
      aria-hidden="true"
    >
      {bars.map((b) => (
        <span
          key={b.i}
          className="speak-waveform-strip__bar"
          style={
            {
              "--wf-h": `${b.height}%`,
              "--wf-delay": `-${b.delay}s`,
              "--wf-color": `hsl(${b.hue}, 86%, 62%)`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}

export function SpeakBrowserActivityCard({
  onAdd,
  attachments,
  children,
}: {
  onAdd: () => void;
  attachments: string[];
  children?: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);

  const slots = [
    { key: "slot-0", light: true, label: attachments[0] || "Active tab" },
    { key: "slot-1", light: false, label: attachments[1] || "Workspace" },
    { key: "slot-2", light: false, label: attachments[2] || "Preview" },
  ];

  return (
    <div className="speak-activity-card" data-testid="speak-browser-activity-card">
      <div className="speak-activity-card__head">
        <span className="speak-activity-card__title">Browser activity and screenshots</span>
        <div className="speak-activity-card__actions">
          <button
            type="button"
            className="speak-activity-card__btn"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
          >
            <span>{expanded ? "Hide details" : "Details"}</span>
            {expanded ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
          </button>
        </div>
      </div>

      <div className="speak-activity-thumbs">
        {slots.map((slot) => (
          <button
            key={slot.key}
            type="button"
            className={`speak-activity-thumb${slot.light ? " speak-activity-thumb--light" : ""}`}
            onClick={() => setExpanded((v) => !v)}
            title={slot.label}
          >
            <div className="speak-activity-thumb__chrome">
              <span />
              <span />
              <span />
            </div>
            <div className="speak-activity-thumb__body">
              <div className="speak-activity-thumb__line speak-activity-thumb__line--lg" />
              <div className="speak-activity-thumb__line" />
              <div className="speak-activity-thumb__line speak-activity-thumb__line--sm" />
            </div>
          </button>
        ))}
        <button
          type="button"
          className="speak-activity-thumb speak-activity-thumb--add"
          onClick={onAdd}
          aria-label="Add screenshot or file"
        >
          <Plus size={14} aria-hidden="true" />
          <span>Add</span>
        </button>
      </div>

      {expanded && children ? (
        <div className="speak-activity-card__drawer">{children}</div>
      ) : null}
    </div>
  );
}
