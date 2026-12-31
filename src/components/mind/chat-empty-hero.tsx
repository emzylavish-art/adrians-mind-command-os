import { type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { motion, useReducedMotion, type Variants } from "motion/react";
import { Cpu, LayoutDashboard, Search, Sparkles } from "lucide-react";
import { openOsCommandPalette } from "./os-shell-events";

const LOCKED_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

const actionsContainerVariants: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      delayChildren: 1.75,
      staggerChildren: 0.05,
    },
  },
};

const actionItemVariants: Variants = {
  hidden: { opacity: 0, y: 10, scale: 0.96 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      duration: 0.45,
      ease: LOCKED_EASE,
    },
  },
};

const BRAIN_PARTICLES = (() => {
  let seed = 20261230;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const anchors = [
    { cx: 7, cy: 11 },
    { cx: 92, cy: 13 },
    { cx: 4, cy: 45 },
    { cx: 96, cy: 49 },
    { cx: 9, cy: 86 },
    { cx: 90, cy: 85 },
    { cx: 24, cy: 4 },
    { cx: 77, cy: 95 },
  ];
  return anchors.map((anchor, index) => ({
    key: index,
    cx: Number((anchor.cx + (rand() - 0.5) * 3).toFixed(2)),
    cy: Number((anchor.cy + (rand() - 0.5) * 3).toFixed(2)),
    r: Number((0.14 + rand() * 0.12).toFixed(2)),
    twinkle: index < 4,
    duration: Number((4.6 + rand() * 2.8).toFixed(2)),
    delay: Number((-rand() * 6).toFixed(2)),
  }));
})();

export function ChatEmptyHero(props: { title: string; subtitle?: string; children?: ReactNode }) {
  const prefersReduced = useReducedMotion();
  const reduced = Boolean(prefersReduced);

  return (
    <div className="os-chat-hero chat-locked-hero" data-testid="chat-empty">
      <div className="chat-hero-glow" aria-hidden="true" />

      <div className="chat-locked-hero__brain" aria-hidden="true">
        <div className="chat-hero-brain__enter">
          <div className="chat-hero-brain__float">
            <div className="chat-hero-halo" />
            <img
              src="/assets/brain-side-view.png"
              alt=""
              className="chat-locked-hero__brain-img"
              aria-hidden="true"
            />
            <svg
              className="chat-hero-particles"
              viewBox="0 0 100 100"
              focusable="false"
              aria-hidden="true"
            >
              {BRAIN_PARTICLES.map((particle) => (
                <circle
                  key={particle.key}
                  cx={particle.cx}
                  cy={particle.cy}
                  r={particle.r}
                  className={particle.twinkle ? "chat-hero-particle chat-hero-particle--twinkle" : "chat-hero-particle"}
                  style={
                    particle.twinkle
                      ? {
                          animationDuration: `${particle.duration}s`,
                          animationDelay: `${particle.delay}s`,
                        }
                      : undefined
                  }
                />
              ))}
            </svg>
          </div>
        </div>
      </div>

      <div className="chat-locked-hero__header chat-hero-fade-header">
        <div className="chat-hero-logo">
          <div className="chat-locked-hero__tile" aria-hidden="true">
            <svg className="chat-locked-hero__mark" viewBox="0 0 80 80" focusable="false" aria-hidden="true">
              <defs>
                <linearGradient id="mind-mark-stroke" x1="6%" y1="8%" x2="94%" y2="90%">
                  <stop offset="0%" stopColor="#22d3ee" />
                  <stop offset="48%" stopColor="#60a5fa" />
                  <stop offset="100%" stopColor="#a78bfa" />
                </linearGradient>
              </defs>
              <g fill="none" stroke="url(#mind-mark-stroke)" strokeLinecap="round" strokeLinejoin="round">
                <path d="M 40 9 L 69 64 L 11 64 Z" strokeWidth="6.5" />
                <path d="M 24 49 L 56 49" strokeWidth="5.5" />
              </g>
            </svg>
          </div>
        </div>
      </div>

      <div className="relative z-10 flex w-full min-w-0 flex-col items-center gap-4 chat-hero-greeting">
        <p className="sr-only">{props.title}</p>
        <h2 className="chat-locked-hero__greeting chat-hero-rise">
          {props.subtitle ?? "Good night, Adrian"}
        </h2>
        <p className="chat-locked-hero__subtitle chat-hero-rise chat-hero-rise--sub">Your mind, ready when you are.</p>

        <motion.div
          className="os-hero-links chat-locked-hero__actions"
          role="group"
          aria-label="Quick OS navigation"
          variants={reduced ? undefined : actionsContainerVariants}
          initial={reduced ? false : "hidden"}
          animate="visible"
        >
          <motion.div
            className="min-w-0"
            variants={reduced ? undefined : actionItemVariants}
            whileTap={reduced ? undefined : { scale: 0.97 }}
          >
            <Link to="/dashboard" className="os-hero-pill chat-locked-hero__card w-full">
              <LayoutDashboard size={15} aria-hidden="true" />
              <span>Command Nexus</span>
            </Link>
          </motion.div>
          <motion.div
            className="min-w-0"
            variants={reduced ? undefined : actionItemVariants}
            whileTap={reduced ? undefined : { scale: 0.97 }}
          >
            <Link to="/frontier" className="os-hero-pill chat-locked-hero__card w-full">
              <Sparkles size={15} aria-hidden="true" />
              <span>Frontier Spine</span>
            </Link>
          </motion.div>
          <motion.div
            className="min-w-0"
            variants={reduced ? undefined : actionItemVariants}
            whileTap={reduced ? undefined : { scale: 0.97 }}
          >
            <Link to="/memory" className="os-hero-pill chat-locked-hero__card w-full">
              <Cpu size={15} aria-hidden="true" />
              <span>Memory</span>
            </Link>
          </motion.div>
          <motion.div
            className="min-w-0"
            variants={reduced ? undefined : actionItemVariants}
            whileTap={reduced ? undefined : { scale: 0.97 }}
          >
            <button
              type="button"
              className="os-hero-pill chat-locked-hero__card w-full"
              onClick={openOsCommandPalette}
            >
              <Search size={15} aria-hidden="true" />
              <span>Omnibar ⌘K</span>
            </button>
          </motion.div>
        </motion.div>

        <p className="text-[11px] text-muted opacity-80">Nothing is sent until you press Send.</p>
        {props.children}
      </div>
    </div>
  );
}
