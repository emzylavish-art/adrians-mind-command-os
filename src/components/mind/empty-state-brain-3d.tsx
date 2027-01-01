import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import * as THREE from "three";
import { applyDragRotation, BRAIN_KEY_STEP, clampPitch, type BrainRotation } from "./empty-state-brain-state";

function isDaylightActive(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  return root.getAttribute("data-theme") === "light" || root.getAttribute("data-adrian-theme") === "daylight";
}

function isReducedMotionActive(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return false;
  const root = document.documentElement;
  if (root.getAttribute("data-motion") === "reduced" || root.getAttribute("data-adrian-motion") === "reduce") {
    return true;
  }
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** Build one gyri-sculpted cortical hemisphere mesh geometry deterministically. */
function buildHemisphereGeometry(side: -1 | 1): THREE.BufferGeometry {
  const geom = new THREE.IcosahedronGeometry(0.92, 4);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // Flatten medial wall facing the longitudinal fissure.
    const towardsCenter = x * -side;
    if (towardsCenter > 0.12) {
      x -= -side * (towardsCenter - 0.12) * 0.72;
    }

    // Subtle organic gyri / sulci cortical folding.
    const fold =
      Math.sin(x * 7.4 + y * 5.2) * 0.042 +
      Math.cos(y * 8.1 - z * 6.5) * 0.036 +
      Math.sin(z * 7.8 + x * 4.3 * side) * 0.028;
    const scale = 1 + fold;
    x *= 0.78 * scale;
    y *= 0.86 * scale;
    z *= 1.16 * scale;

    // Slight frontal-occipital taper.
    if (z > 0.2) y *= 1 - (z - 0.2) * 0.08;
    if (y < -0.25) z *= 0.92;

    pos.setXYZ(i, x, y, z);
  }
  geom.computeVertexNormals();
  return geom;
}

/** Deterministic golden halo particles distributed in a spherical shell. */
function buildGoldParticles(count = 132): THREE.BufferGeometry {
  const positions = new Float32Array(count * 3);
  let seed = 20270101;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < count; i += 1) {
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    const radius = 1.48 + rand() * 0.88;
    positions[i * 3] = Math.sin(phi) * Math.cos(theta) * radius * 1.1;
    positions[i * 3 + 1] = Math.cos(phi) * radius * 0.78;
    positions[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * radius;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  return geom;
}

/**
 * Interactive rotatable 3D glass/metallic brain with gold particles.
 * Lazy-loaded via React.lazy so `three` splits cleanly out of the initial JS entry chunk.
 * Falls back gracefully to an interactive perspective SVG brain if WebGL is unavailable.
 */
export default function EmptyStateBrain3D() {
  const containerRef = useRef<HTMLDivElement>(null);
  const targetRotRef = useRef<BrainRotation>({ yaw: 0.42, pitch: -0.14 });
  const currentRotRef = useRef<BrainRotation>({ yaw: 0.42, pitch: -0.14 });
  const draggingRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const autoSpinRef = useRef(true);
  const [rendererMode, setRendererMode] = useState<"webgl" | "fallback">("webgl");
  const [fallbackRot, setFallbackRot] = useState<BrainRotation>({ yaw: 24, pitch: -8 });
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const host = containerRef.current;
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
    const camera = new THREE.PerspectiveCamera(36, 1.6, 0.1, 40);
    camera.position.set(0, 0.08, 4.95);

    const brainGroup = new THREE.Group();
    scene.add(brainGroup);

    const leftGeom = buildHemisphereGeometry(-1);
    const rightGeom = buildHemisphereGeometry(1);
    const cerebellumGeom = new THREE.SphereGeometry(0.42, 24, 18);
    const particleGeom = buildGoldParticles(132);
    const ringGeom = new THREE.TorusGeometry(1.56, 0.012, 12, 96);

    const shellMaterial = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color("#1e293b"),
      metalness: 0.36,
      roughness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.12,
      transparent: true,
      opacity: 0.82,
      emissive: new THREE.Color("#3b2806"),
      emissiveIntensity: 0.42,
    });

    const wireMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#f5c96a"),
      wireframe: true,
      transparent: true,
      opacity: 0.24,
    });

    const ringMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#f5c96a"),
      transparent: true,
      opacity: 0.36,
    });

    const particleMaterial = new THREE.PointsMaterial({
      color: new THREE.Color("#f5c96a"),
      size: 0.052,
      transparent: true,
      opacity: 0.85,
      sizeAttenuation: true,
      depthWrite: false,
    });

    const leftMesh = new THREE.Mesh(leftGeom, shellMaterial);
    leftMesh.position.set(-0.46, 0.06, 0);
    const rightMesh = new THREE.Mesh(rightGeom, shellMaterial);
    rightMesh.position.set(0.46, 0.06, 0);

    const leftWire = new THREE.Mesh(leftGeom, wireMaterial);
    leftWire.position.copy(leftMesh.position);
    leftWire.scale.setScalar(1.012);

    const rightWire = new THREE.Mesh(rightGeom, wireMaterial);
    rightWire.position.copy(rightMesh.position);
    rightWire.scale.setScalar(1.012);

    const cerebellum = new THREE.Mesh(cerebellumGeom, shellMaterial);
    cerebellum.scale.set(1.22, 0.66, 0.82);
    cerebellum.position.set(0, -0.56, -0.58);

    const goldRing = new THREE.Mesh(ringGeom, ringMaterial);
    goldRing.rotation.set(Math.PI * 0.42, 0.18, -0.2);

    const particles = new THREE.Points(particleGeom, particleMaterial);

    brainGroup.add(leftMesh, rightMesh, leftWire, rightWire, cerebellum, goldRing);
    scene.add(particles);

    const ambientLight = new THREE.AmbientLight("#dbeafe", 0.55);
    const goldKeyLight = new THREE.DirectionalLight("#f5c96a", 2.2);
    goldKeyLight.position.set(3.2, 2.6, 3.8);
    const cyanRimLight = new THREE.PointLight("#22d3ee", 2.4, 14);
    cyanRimLight.position.set(-3.4, 1.2, 2.4);
    const violetBackLight = new THREE.PointLight("#8b5cf6", 2.0, 12);
    violetBackLight.position.set(0.6, -2.0, -3.2);
    scene.add(ambientLight, goldKeyLight, cyanRimLight, violetBackLight);

    const applyThemePalette = () => {
      const daylight = isDaylightActive();
      if (daylight) {
        shellMaterial.color.set("#e2e8f0");
        shellMaterial.emissive.set("#92600e");
        shellMaterial.emissiveIntensity = 0.22;
        shellMaterial.opacity = 0.9;
        wireMaterial.color.set("#a16207");
        wireMaterial.opacity = 0.34;
        ringMaterial.color.set("#b45309");
        ringMaterial.opacity = 0.42;
        particleMaterial.color.set("#b45309");
        particleMaterial.opacity = 0.72;
        goldKeyLight.color.set("#eab308");
        ambientLight.intensity = 0.9;
      } else {
        shellMaterial.color.set("#1e293b");
        shellMaterial.emissive.set("#3b2806");
        shellMaterial.emissiveIntensity = 0.42;
        shellMaterial.opacity = 0.82;
        wireMaterial.color.set("#f5c96a");
        wireMaterial.opacity = 0.24;
        ringMaterial.color.set("#f5c96a");
        ringMaterial.opacity = 0.36;
        particleMaterial.color.set("#f5c96a");
        particleMaterial.opacity = 0.86;
        goldKeyLight.color.set("#f5c96a");
        ambientLight.intensity = 0.55;
      }
    };
    applyThemePalette();

    const resize = () => {
      if (!host || !renderer) return;
      const width = Math.max(host.clientWidth, 120);
      const height = Math.max(host.clientHeight, 96);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    resize();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(host);

    const mo = new MutationObserver(applyThemePalette);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-adrian-theme"] });

    let rafId = 0;
    let lastTime = performance.now();
    const animate = (now: number) => {
      rafId = window.requestAnimationFrame(animate);
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      const reduced = isReducedMotionActive();

      if (!reduced && autoSpinRef.current && !draggingRef.current) {
        targetRotRef.current.yaw += dt * 0.28;
      }

      const ease = reduced ? 1 : 0.14;
      currentRotRef.current.yaw += (targetRotRef.current.yaw - currentRotRef.current.yaw) * ease;
      currentRotRef.current.pitch = clampPitch(
        currentRotRef.current.pitch + (targetRotRef.current.pitch - currentRotRef.current.pitch) * ease,
      );

      brainGroup.rotation.y = currentRotRef.current.yaw;
      brainGroup.rotation.x = currentRotRef.current.pitch;
      brainGroup.position.y = reduced ? 0 : Math.sin(now * 0.0014) * 0.055;

      goldRing.rotation.z = reduced ? -0.2 : -0.2 + now * 0.00018;
      particles.rotation.y = reduced ? 0 : now * 0.00012;
      particles.rotation.x = reduced ? 0 : Math.sin(now * 0.0003) * 0.08;

      renderer?.render(scene, camera);
    };
    rafId = window.requestAnimationFrame(animate);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      mo.disconnect();
      leftGeom.dispose();
      rightGeom.dispose();
      cerebellumGeom.dispose();
      particleGeom.dispose();
      ringGeom.dispose();
      shellMaterial.dispose();
      wireMaterial.dispose();
      ringMaterial.dispose();
      particleMaterial.dispose();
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
    const next = applyDragRotation(targetRotRef.current, dx, dy);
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
      targetRotRef.current = { ...targetRotRef.current, yaw: targetRotRef.current.yaw - BRAIN_KEY_STEP };
      if (rendererMode === "fallback") syncFallback(targetRotRef.current);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      targetRotRef.current = { ...targetRotRef.current, yaw: targetRotRef.current.yaw + BRAIN_KEY_STEP };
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
      targetRotRef.current = { yaw: 0.42, pitch: -0.14 };
      autoSpinRef.current = true;
      if (rendererMode === "fallback") syncFallback(targetRotRef.current);
    }
  };

  return (
    <div
      ref={containerRef}
      role="img"
      tabIndex={0}
      data-testid="empty-state-brain-3d"
      data-renderer={rendererMode}
      data-dragging={dragging ? "true" : "false"}
      aria-label="Interactive 3D glass brain with gold accents. Drag or use arrow keys to rotate; press Space to pause spin."
      className="mind-brain-3d-stage"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    >
      {rendererMode === "fallback" ? (
        <div
          className="mind-brain-3d-fallback"
          aria-hidden="true"
          style={{ transform: `perspective(620px) rotateX(${fallbackRot.pitch}deg) rotateY(${fallbackRot.yaw}deg)` }}
        >
          <svg viewBox="0 0 180 120" className="mind-brain-3d-fallback-svg" focusable="false">
            <defs>
              <linearGradient id="mind-brain-gold" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#fde68a" />
                <stop offset="50%" stopColor="#f5c96a" />
                <stop offset="100%" stopColor="#22d3ee" />
              </linearGradient>
            </defs>
            <ellipse cx="90" cy="60" rx="74" ry="22" fill="none" stroke="url(#mind-brain-gold)" strokeWidth="1.2" opacity="0.55" transform="rotate(-12 90 60)" />
            <path d="M58 92 C32 90 22 68 30 44 C36 26 56 18 76 22 C84 23 89 32 89 44 L89 78 C89 88 74 93 58 92 Z" fill="rgba(30,41,59,0.72)" stroke="url(#mind-brain-gold)" strokeWidth="1.6" />
            <path d="M122 92 C148 90 158 68 150 44 C144 26 124 18 104 22 C96 23 91 32 91 44 L91 78 C91 88 106 93 122 92 Z" fill="rgba(30,41,59,0.72)" stroke="url(#mind-brain-gold)" strokeWidth="1.6" />
            <circle cx="40" cy="24" r="2.2" fill="#f5c96a" />
            <circle cx="144" cy="28" r="1.8" fill="#f5c96a" />
            <circle cx="24" cy="66" r="1.5" fill="#fde68a" />
            <circle cx="158" cy="70" r="2" fill="#f5c96a" />
          </svg>
        </div>
      ) : null}
    </div>
  );
}
