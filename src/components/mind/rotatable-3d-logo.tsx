import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import * as THREE from "three";
import { applyDragRotation, BRAIN_KEY_STEP, clampPitch, type BrainRotation } from "./empty-state-brain-state";

function isReducedMotionActive(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return false;
  const root = document.documentElement;
  if (root.getAttribute("data-motion") === "reduced" || root.getAttribute("data-adrian-motion") === "reduce") {
    return true;
  }
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** Procedural champagne-gold & platinum glitter texture matching photo-2.jpg sparkle feel. */
function buildMetallicGlitterTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const base = ctx.createLinearGradient(0, 0, 128, 128);
  base.addColorStop(0.0, "#fffbeb");
  base.addColorStop(0.35, "#f5c96a");
  base.addColorStop(0.7, "#e2e8f0");
  base.addColorStop(1.0, "#d97706");
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 128, 128);
  let seed = 20270202;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 420; i += 1) {
    const x = rand() * 128;
    const y = rand() * 128;
    const s = 1 + rand() * 2.8;
    const pick = rand();
    ctx.fillStyle =
      pick > 0.65
        ? "rgba(255, 255, 255, 0.92)"
        : pick > 0.3
          ? "rgba(253, 224, 71, 0.88)"
          : "rgba(180, 83, 9, 0.62)";
    ctx.fillRect(x, y, s, s);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1.2, 1.2);
  tex.needsUpdate = true;
  return tex;
}

/** Soft radial sparkle texture for orbiting gold/silver confetti flecks. */
function buildSparkleTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 48;
  canvas.height = 48;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(24, 24, 1, 24, 24, 22);
  grad.addColorStop(0.0, "rgba(255, 255, 255, 1.0)");
  grad.addColorStop(0.32, "rgba(253, 224, 71, 0.9)");
  grad.addColorStop(1.0, "rgba(245, 158, 11, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 48, 48);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/** True extruded beveled 3D prism `A` emblem matching the Mind OS brand mark. */
function buildBeveledAGeometry(): THREE.ExtrudeGeometry {
  const outer = new THREE.Shape();
  outer.moveTo(0, 1.02);
  outer.lineTo(0.84, -0.92);
  outer.lineTo(0.46, -0.92);
  outer.lineTo(0.28, -0.44);
  outer.lineTo(-0.28, -0.44);
  outer.lineTo(-0.46, -0.92);
  outer.lineTo(-0.84, -0.92);
  outer.closePath();

  const hole = new THREE.Path();
  hole.moveTo(0, 0.34);
  hole.lineTo(0.18, -0.14);
  hole.lineTo(-0.18, -0.14);
  hole.closePath();
  outer.holes.push(hole);

  const geom = new THREE.ExtrudeGeometry(outer, {
    depth: 0.34,
    bevelEnabled: true,
    bevelThickness: 0.09,
    bevelSize: 0.06,
    bevelSegments: 4,
    curveSegments: 8,
  });
  geom.center();
  return geom;
}

/**
 * 360° rotatable metallic-gold/platinum 3D Mind OS `A` logo with orbiting gold confetti flecks
 * (inspired by photo-2.jpg Gemini New Year 3D star reference).
 * Lazy-loaded via React.lazy so it shares the existing lazy `vendor-three` chunk (0 KB initial JS).
 */
export default function Rotatable3DLogo() {
  const hostRef = useRef<HTMLDivElement>(null);
  const targetRotRef = useRef<BrainRotation>({ yaw: -0.28, pitch: 0.08 });
  const currentRotRef = useRef<BrainRotation>({ yaw: -0.28, pitch: 0.08 });
  const draggingRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const hoveringRef = useRef(false);
  const autoSpinRef = useRef(true);
  const [rendererMode, setRendererMode] = useState<"webgl" | "fallback">("webgl");
  const [fallbackRot, setFallbackRot] = useState<BrainRotation>({ yaw: -16, pitch: 5 });
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: "low-power",
      });
    } catch {
      setRendererMode("fallback");
      return;
    }

    setRendererMode("webgl");
    const canvas = renderer.domElement;
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    host.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 30);
    camera.position.set(0, 0.08, 3.85);

    const logoGroup = new THREE.Group();
    scene.add(logoGroup);

    const aGeom = buildBeveledAGeometry();
    const glitterTex = buildMetallicGlitterTexture();
    const sparkleTex = buildSparkleTexture();

    const metalMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color("#fde68a"),
      map: glitterTex ?? undefined,
      metalness: 0.88,
      roughness: 0.24,
      clearcoat: 1.0,
      clearcoatRoughness: 0.14,
      emissive: new THREE.Color("#78350f"),
      emissiveIntensity: 0.28,
    });

    const aMesh = new THREE.Mesh(aGeom, metalMat);
    logoGroup.add(aMesh);

    // 24 tiny orbiting gold & silver confetti/diamond shards matching photo-2.jpg.
    const fleckCount = 24;
    const fleckPos = new Float32Array(fleckCount * 3);
    let seed = 20270303;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < fleckCount; i += 1) {
      const ang = (i / fleckCount) * Math.PI * 2 + rand() * 0.4;
      const rad = 1.12 + rand() * 0.56;
      fleckPos[i * 3] = Math.cos(ang) * rad;
      fleckPos[i * 3 + 1] = (rand() - 0.5) * 1.45;
      fleckPos[i * 3 + 2] = Math.sin(ang) * rad * 0.72;
    }
    const fleckGeom = new THREE.BufferGeometry();
    fleckGeom.setAttribute("position", new THREE.BufferAttribute(fleckPos, 3));
    const fleckMat = new THREE.PointsMaterial({
      color: new THREE.Color("#fef08a"),
      map: sparkleTex ?? undefined,
      size: 0.22,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    const flecks = new THREE.Points(fleckGeom, fleckMat);
    scene.add(flecks);

    const shardGeom = new THREE.OctahedronGeometry(0.06, 0);
    const shardGoldMat = new THREE.MeshStandardMaterial({ color: "#f5c96a", metalness: 0.9, roughness: 0.2 });
    const shardSilverMat = new THREE.MeshStandardMaterial({ color: "#e2e8f0", metalness: 0.92, roughness: 0.16 });
    const shardGroup = new THREE.Group();
    for (let i = 0; i < 6; i += 1) {
      const ang = (i / 6) * Math.PI * 2;
      const shard = new THREE.Mesh(shardGeom, i % 2 === 0 ? shardGoldMat : shardSilverMat);
      shard.position.set(Math.cos(ang) * 1.28, (i % 3 - 1) * 0.44, Math.sin(ang) * 0.7);
      shard.rotation.set(i * 0.7, i * 1.1, 0.3);
      shardGroup.add(shard);
    }
    scene.add(shardGroup);

    const ambient = new THREE.AmbientLight("#fffbeb", 0.78);
    const goldKey = new THREE.DirectionalLight("#fde68a", 3.1);
    goldKey.position.set(3.0, 2.8, 3.6);
    const silverFill = new THREE.DirectionalLight("#e0f2fe", 1.8);
    silverFill.position.set(-2.8, 1.4, 2.2);
    const rim = new THREE.PointLight("#a78bfa", 2.1, 10);
    rim.position.set(0.4, -1.8, -2.5);
    scene.add(ambient, goldKey, silverFill, rim);

    const resize = () => {
      if (!host || !renderer) return;
      const width = Math.max(host.clientWidth, 48);
      const height = Math.max(host.clientHeight, 48);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    resize();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(host);

    let rafId = 0;
    let lastTime = performance.now();
    const animate = (now: number) => {
      rafId = window.requestAnimationFrame(animate);
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      const reduced = isReducedMotionActive();

      if (!reduced && autoSpinRef.current && !draggingRef.current) {
        const speed = hoveringRef.current ? 0.95 : 0.32;
        targetRotRef.current.yaw += dt * speed;
      }

      const ease = reduced ? 1 : 0.16;
      currentRotRef.current.yaw += (targetRotRef.current.yaw - currentRotRef.current.yaw) * ease;
      currentRotRef.current.pitch = clampPitch(
        currentRotRef.current.pitch + (targetRotRef.current.pitch - currentRotRef.current.pitch) * ease,
      );

      logoGroup.rotation.y = currentRotRef.current.yaw;
      logoGroup.rotation.x = currentRotRef.current.pitch;
      logoGroup.position.y = reduced ? 0.04 : 0.04 + Math.sin(now * 0.0022) * 0.055;

      flecks.rotation.y = reduced ? 0 : now * (hoveringRef.current ? 0.00055 : 0.00022);
      shardGroup.rotation.y = reduced ? 0 : -now * (hoveringRef.current ? 0.0007 : 0.0003);
      for (const child of shardGroup.children) {
        if (!reduced) {
          child.rotation.x += dt * 1.1;
          child.rotation.z += dt * 0.7;
        }
      }

      renderer?.render(scene, camera);
    };
    rafId = window.requestAnimationFrame(animate);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      aGeom.dispose();
      fleckGeom.dispose();
      shardGeom.dispose();
      glitterTex?.dispose();
      sparkleTex?.dispose();
      metalMat.dispose();
      fleckMat.dispose();
      shardGoldMat.dispose();
      shardSilverMat.dispose();
      renderer?.dispose();
      if (canvas.parentElement === host) host.removeChild(canvas);
    };
  }, []);

  const syncFallback = (next: BrainRotation) => {
    setFallbackRot({
      yaw: (next.yaw * 180) / Math.PI,
      pitch: (next.pitch * 180) / Math.PI,
    });
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    draggingRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = draggingRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    const next = applyDragRotation(targetRotRef.current, dx, dy, 0.015);
    targetRotRef.current = next;
    if (rendererMode === "fallback") syncFallback(next);
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (draggingRef.current?.pointerId !== event.pointerId) return;
    draggingRef.current = null;
    setDragging(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      targetRotRef.current = { ...targetRotRef.current, yaw: targetRotRef.current.yaw - BRAIN_KEY_STEP * 1.4 };
      if (rendererMode === "fallback") syncFallback(targetRotRef.current);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      targetRotRef.current = { ...targetRotRef.current, yaw: targetRotRef.current.yaw + BRAIN_KEY_STEP * 1.4 };
      if (rendererMode === "fallback") syncFallback(targetRotRef.current);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      targetRotRef.current = { ...targetRotRef.current, pitch: clampPitch(targetRotRef.current.pitch - BRAIN_KEY_STEP) };
      if (rendererMode === "fallback") syncFallback(targetRotRef.current);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      targetRotRef.current = { ...targetRotRef.current, pitch: clampPitch(targetRotRef.current.pitch + BRAIN_KEY_STEP) };
      if (rendererMode === "fallback") syncFallback(targetRotRef.current);
    } else if (event.key === " ") {
      event.preventDefault();
      autoSpinRef.current = !autoSpinRef.current;
    } else if (event.key === "r" || event.key === "R") {
      event.preventDefault();
      targetRotRef.current = { yaw: -0.28, pitch: 0.08 };
      autoSpinRef.current = true;
      if (rendererMode === "fallback") syncFallback(targetRotRef.current);
    }
  };

  return (
    <div
      ref={hostRef}
      role="img"
      tabIndex={0}
      data-testid="rotatable-3d-logo"
      data-renderer={rendererMode}
      data-dragging={dragging ? "true" : "false"}
      aria-label="Interactive 3D Mind OS emblem. Drag or use arrow keys to turn in 3D."
      className="mind-logo-3d-stage"
      onPointerEnter={() => { hoveringRef.current = true; }}
      onPointerLeave={() => { hoveringRef.current = false; }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    >
      {rendererMode === "fallback" ? (
        <div
          className="mind-logo-3d-fallback"
          aria-hidden="true"
          style={{ transform: `perspective(420px) rotateX(${fallbackRot.pitch}deg) rotateY(${fallbackRot.yaw}deg)` }}
        >
          <svg viewBox="0 0 80 80" className="chat-locked-hero__mark" focusable="false">
            <defs>
              <linearGradient id="logo-gold-3d" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#fffbeb" />
                <stop offset="48%" stopColor="#f5c96a" />
                <stop offset="100%" stopColor="#b45309" />
              </linearGradient>
            </defs>
            <path d="M40 8 L14 70 L29 70 L40 34 L51 70 L66 70 Z" fill="url(#logo-gold-3d)" stroke="#fde68a" strokeWidth="1.2" />
            <path d="M27 50 L53 50 L50 58 L30 58 Z" fill="#fef08a" />
          </svg>
        </div>
      ) : null}
    </div>
  );
}
