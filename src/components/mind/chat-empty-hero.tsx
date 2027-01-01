import { lazy, Suspense, type ReactNode, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { motion, useReducedMotion, type Variants } from "motion/react";
import { Cpu, LayoutDashboard, Search, Sparkles } from "lucide-react";
import { openOsCommandPalette } from "./os-shell-events";

const EmptyStateBrain3D = lazy(() => import("./empty-state-brain-3d"));
const Rotatable3DLogo = lazy(() => import("./rotatable-3d-logo"));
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

export function ChatEmptyHero(props: { title: string; subtitle?: string; hideBrain?: boolean; children?: ReactNode }) {
  const prefersReduced = useReducedMotion();
  const reduced = Boolean(prefersReduced);
  const [crystalFallback, setCrystalFallback] = useState(false);
  const [clientMounted, setClientMounted] = useState(false);
  const showBrain = !props.hideBrain;

  useEffect(() => {
    setClientMounted(true);
  }, []);

  return (
    <div
      className="os-chat-hero chat-locked-hero"
      data-testid="chat-empty"
      data-brain-visible={showBrain ? "true" : "false"}
    >
      <div className="chat-hero-glow" aria-hidden="true" />

      {showBrain ? (
        <div className="chat-locked-hero__brain chat-locked-hero__brain--3d">
          {clientMounted ? (
            <Suspense fallback={<div className="mind-brain-3d-stage mind-brain-3d-placeholder" aria-hidden="true" />}>
              <EmptyStateBrain3D />
            </Suspense>
          ) : (
            <div className="mind-brain-3d-stage mind-brain-3d-placeholder" aria-hidden="true" />
          )}
        </div>
      ) : null}

      <div className="chat-hero-brand-stack">
        <div className="chat-locked-hero__header chat-hero-fade-header">
          <div className="chat-hero-logo">
            <div className="chat-locked-hero__tile chat-locked-hero__tile--3d">
              {clientMounted ? (
                <Suspense
                  fallback={
                    <img
                      src="/assets/adrian-a-crystal.webp"
                      alt=""
                      width={56}
                      height={56}
                      loading="eager"
                      decoding="sync"
                      className="chat-locked-hero__mark mind-crystal-a-img"
                      onError={() => setCrystalFallback(true)}
                    />
                  }
                >
                  <Rotatable3DLogo />
                </Suspense>
              ) : !crystalFallback ? (
                <img
                  src="/assets/adrian-a-crystal.webp"
                  alt=""
                  width={56}
                  height={56}
                  loading="eager"
                  decoding="sync"
                  className="chat-locked-hero__mark mind-crystal-a-img"
                  onError={() => setCrystalFallback(true)}
                />
              ) : (
                <svg className="chat-locked-hero__mark" viewBox="0 0 80 80" focusable="false" aria-hidden="true">
                  <defs>
                    <linearGradient id="crystal-cyan" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#67e8f9" />
                      <stop offset="100%" stopColor="#22d3ee" />
                    </linearGradient>
                    <linearGradient id="crystal-white" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#f0f9ff" />
                      <stop offset="100%" stopColor="#dbeafe" />
                    </linearGradient>
                    <linearGradient id="crystal-violet" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#a78bfa" />
                      <stop offset="100%" stopColor="#7c3aed" />
                    </linearGradient>
                  </defs>
                  <path d="M40 10 L15 70 L32 70 L40 30 Z" fill="url(#crystal-cyan)" fillOpacity="0.85" />
                  <path d="M40 10 L65 70 L48 70 L40 30 Z" fill="url(#crystal-violet)" fillOpacity="0.85" />
                  <path d="M28 50 L52 50 L50 58 L30 58 Z" fill="url(#crystal-violet)" />
                  <path d="M40 10 L35 22 L45 22 Z" fill="url(#crystal-white)" fillOpacity="0.9" />
                  <path d="M40 10 L41 30 L40 31 L39 30 Z" fill="url(#crystal-white)" fillOpacity="0.6" />
                </svg>
              )}
            </div>
          </div>
        </div>

        <div className="relative z-10 flex w-full min-w-0 flex-col items-center gap-4 chat-hero-greeting">
          <p className="sr-only">{props.title}</p>
          <h2 className="chat-locked-hero__greeting chat-hero-rise">
            {props.subtitle ?? "Good night, Adrian"}
          </h2>
          <p className="chat-locked-hero__subtitle chat-hero-rise chat-hero-rise--sub">What would you like to work on?</p>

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

          <p className="sr-only">Nothing is sent until you press Send.</p>
          {props.children}
        </div>
      </div>

      <svg className="chat-hero-corner-star" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
        <path
          d="M20 2 C21.5 14 26 18.5 38 20 C26 21.5 21.5 26 20 38 C18.5 26 14 21.5 2 20 C14 18.5 18.5 14 20 2 Z"
          fill="currentColor"
        />
      </svg>
    </div>
  );
}
