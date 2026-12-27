import { useState, type ReactNode } from "react";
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

/**
 * Locked Chat (/) empty-state hero with discrete 00:01 -> 00:02 -> 00:03
 * staged entrance, staggered quick-action cards, tactile scale(0.97) press,
 * and synchronized 6s breathing loop (prefers-reduced-motion safe).
 * Every public/assets/*.webp reference falls back cleanly to pure CSS radial glow.
 */
export function ChatEmptyHero(props: { title: string; subtitle?: string; children?: ReactNode }) {
  const prefersReduced = useReducedMotion();
  const reduced = Boolean(prefersReduced);
  const [backdropFailed, setBackdropFailed] = useState(false);
  const [brainFailed, setBrainFailed] = useState(false);
  const [tileFailed, setTileFailed] = useState(false);
  const [sparkleFailed, setSparkleFailed] = useState(false);

  const stageDelay = (seconds: number) => (reduced ? 0 : seconds);
  const stageDuration = (seconds: number) => (reduced ? 0 : seconds);

  return (
    <div className="os-chat-hero chat-locked-hero" data-testid="chat-empty">
      {/* Backdrop layer (chat-hero-backdrop.webp -> CSS radial glow fallback) */}
      {backdropFailed ? (
        <div className="chat-locked-hero__backdrop-fallback" aria-hidden="true" />
      ) : (
        <img
          src="/assets/chat-hero-backdrop.webp"
          alt=""
          className="chat-locked-hero__backdrop"
          aria-hidden="true"
          onError={() => setBackdropFailed(true)}
        />
      )}

      {/* 00:01 Void + faint centered neural brain -> 00:02 bloom -> 6s synchronized breathe */}
      <motion.div
        className="chat-locked-hero__brain"
        aria-hidden="true"
        initial={reduced ? { opacity: 0.48, scale: 1 } : { opacity: 0.18, scale: 0.92 }}
        animate={
          reduced
            ? { opacity: 0.48, scale: 1 }
            : {
                opacity: [0.22, 0.56, 0.44, 0.56],
                scale: [0.94, 1.03, 0.99, 1.03],
              }
        }
        transition={
          reduced
            ? { duration: 0 }
            : {
                duration: 6,
                repeat: Infinity,
                ease: "easeInOut",
                times: [0, 0.34, 0.67, 1],
              }
        }
      >
        {brainFailed ? (
          <div className="chat-locked-hero__brain-fallback" />
        ) : (
          <img
            src="/assets/neural-brain.webp"
            alt=""
            className="chat-locked-hero__brain-img"
            onError={() => setBrainFailed(true)}
          />
        )}
      </motion.div>

      {/* 00:02 Header lock + crystal A tile + unclipped sparkle accent */}
      <motion.div
        className="chat-locked-hero__header"
        initial={reduced ? false : { opacity: 0, y: 12, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: stageDuration(0.72), delay: stageDelay(0.9), ease: LOCKED_EASE }}
      >
        <div className="chat-locked-hero__mode-pill" aria-hidden="true">
          <span>Chat</span>
          <span className="opacity-45">|</span>
          <span className="opacity-65">Work</span>
        </div>

        <motion.div
          className="chat-locked-hero__tile"
          aria-hidden="true"
          animate={reduced ? undefined : { scale: [1, 1.025, 1] }}
          transition={
            reduced
              ? { duration: 0 }
              : { duration: 6, repeat: Infinity, ease: "easeInOut" }
          }
        >
          {tileFailed ? (
            <span className="chat-locked-hero__tile-glyph">A</span>
          ) : (
            <img
              src="/assets/adrian-a-crystal.webp"
              alt=""
              onError={() => setTileFailed(true)}
            />
          )}
          <span className="chat-locked-hero__sparkle">
            {sparkleFailed ? (
              <span className="chat-locked-hero__sparkle-fallback block" />
            ) : (
              <img
                src="/assets/adrian-sparkle.webp"
                alt=""
                onError={() => setSparkleFailed(true)}
              />
            )}
          </span>
        </motion.div>
      </motion.div>

      {/* 00:03 Greeting + staggered 4 quick-action glass cards (4-across desktop / 2x2 <=430px) */}
      <motion.div
        className="relative z-10 flex w-full min-w-0 flex-col items-center gap-4"
        initial={reduced ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: stageDuration(0.65), delay: stageDelay(1.7), ease: LOCKED_EASE }}
      >
        <p className={props.subtitle ? "os-chat-hero-title" : "sr-only"}>{props.title}</p>
        <h2 className="chat-locked-hero__greeting">
          {props.subtitle ?? "Good night, Adrian"}
        </h2>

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
      </motion.div>
    </div>
  );
}
