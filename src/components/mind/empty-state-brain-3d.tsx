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

/** Deterministic PRNG so brain filaments & sparkles stay identical across renders. */
function makeRng(seedStart: number) {
  let seed = seedStart;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

/** Soft circular radial bokeh texture so particles glow cleanly like photo-1.png (no square pixels). */
function buildBokehTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(32, 32, 1, 32, 32, 30);
  grad.addColorStop(0.0, "rgba(255, 250, 224, 1.0)");
  grad.addColorStop(0.24, "rgba(253, 224, 71, 0.92)");
  grad.addColorStop(0.55, "rgba(245, 158, 11, 0.36)");
  grad.addColorStop(1.0, "rgba(245, 158, 11, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/** Higher-detail gyri/sulci cortical hemisphere geometry matching crystal-glass brain reference. */
function buildHemisphereGeometry(side: -1 | 1): THREE.BufferGeometry {
  const geom = new THREE.IcosahedronGeometry(0.94, 5);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // Flatten medial wall facing longitudinal fissure.
    const towardsCenter = x * -side;
    if (towardsCenter > 0.1) {
      x -= -side * (towardsCenter - 0.1) * 0.78;
    }

    // Multi-frequency smooth organic gyri & sulci folding ridges.
    const ridgeA = Math.abs(Math.sin(x * 8.2 + y * 5.8 + z * 2.1));
    const ridgeB = Math.abs(Math.cos(y * 9.0 - z * 7.2 + x * 2.4 * side));
    const ridgeC = Math.sin(z * 8.4 + x * 5.0 * side - y * 3.1);
    const fold = (ridgeA - 0.5) * 0.075 + (ridgeB - 0.5) * 0.055 + ridgeC * 0.025;
    const scale = 1 + fold;
    x *= 0.76 * scale;
    y *= 0.84 * scale;
    z *= 1.18 * scale;

    // Subtle frontal/occipital curvature and temporal dip.
    if (z > 0.22) y *= 1 - (z - 0.22) * 0.11;
    if (y < -0.18 && z > -0.15 && z < 0.55) {
      x += side * 0.045;
      y -= 0.03;
    }
    if (y < -0.26) z *= 0.9;

    pos.setXYZ(i, x, y, z);
  }
  geom.computeVertexNormals();
  return geom;
}

/** Deterministic inner golden neural synaptic filament tubes winding through both hemispheres. */
function buildSynapticFilaments(count = 18): THREE.BufferGeometry[] {
  const rand = makeRng(20270420);
  const tubes: THREE.BufferGeometry[] = [];
  for (let i = 0; i < count; i += 1) {
    const side = i % 2 === 0 ? -1 : 1;
    const pts: THREE.Vector3[] = [];
    const segments = 5;
    // Anchor near luminous central synaptic hub, arc outward inside the glass shell.
    let cx = side * (0.08 + rand() * 0.14);
    let cy = -0.06 + (rand() - 0.5) * 0.22;
    let cz = -0.04 + (rand() - 0.5) * 0.26;
    pts.push(new THREE.Vector3(cx, cy, cz));
    for (let s = 1; s < segments; s += 1) {
      const t = s / (segments - 1);
      const r = 0.22 + t * 0.62;
      const theta = rand() * Math.PI * 2;
      const phi = (rand() - 0.5) * Math.PI * 0.85;
      cx = side * Math.abs(Math.cos(theta) * Math.cos(phi)) * r * 0.86 + side * 0.14;
      cy = Math.sin(phi) * r * 0.72 + 0.04;
      cz = Math.sin(theta) * Math.cos(phi) * r * 1.15;
      pts.push(new THREE.Vector3(cx, cy, cz));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    tubes.push(new THREE.TubeGeometry(curve, 22, 0.013 + (i % 3) * 0.004, 6, false));
  }
  return tubes;
}

/** Deterministic floating golden bokeh halo particles. */
function buildGoldParticles(count = 160): THREE.BufferGeometry {
  const positions = new Float32Array(count * 3);
  const rand = makeRng(20270101);
  for (let i = 0; i < count; i += 1) {
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    const radius = 1.24 + rand() * 1.18;
    positions[i * 3] = Math.sin(phi) * Math.cos(theta) * radius * 1.18;
    positions[i * 3 + 1] = Math.cos(phi) * radius * 0.78;
    positions[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * radius;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  return geom;
}

/** Fresnel crystal-glass ShaderMaterial (reliable on both hardware GPU & SwiftShader WebGL). */
function createGlassShellMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    uniforms: {
      uBaseColor: { value: new THREE.Color("#0f172a") },
      uRimColor: { value: new THREE.Color("#f8fafc") },
      uGoldColor: { value: new THREE.Color("#f5c96a") },
      uBaseAlpha: { value: 0.24 },
      uRimStrength: { value: 1.05 },
    },
    vertexShader: `
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uBaseColor;
      uniform vec3 uRimColor;
      uniform vec3 uGoldColor;
      uniform float uBaseAlpha;
      uniform float uRimStrength;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      varying vec3 vLocalPos;
      void main() {
        float ndotv = clamp(abs(dot(normalize(vNormalWorld), normalize(vViewDir))), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.2) * uRimStrength;
        float gyri = 0.5 + 0.5 * sin(vLocalPos.x * 16.0 + vLocalPos.y * 12.0 + vLocalPos.z * 14.0);
        float coreGlow = smoothstep(1.05, 0.0, length(vLocalPos));
        vec3 col = mix(uBaseColor, uRimColor, clamp(fresnel * 0.85, 0.0, 1.0));
        col += uGoldColor * (coreGlow * 0.52 + fresnel * gyri * 0.34);
        float alpha = clamp(uBaseAlpha + fresnel * 0.72 + coreGlow * 0.16, 0.0, 0.92);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Interactive rotatable 3D crystal-glass anatomical brain with radiant golden neural
 * synapses and soft bokeh particles (target: photo-1.png reference).
 * Lazy-loaded via React.lazy so `three` stays out of the initial JS entry chunk.
 */
export default function EmptyStateBrain3D() {
  const containerRef = useRef<HTMLDivElement>(null);
  const targetRotRef = useRef<BrainRotation>({ yaw: 0.62, pitch: -0.1 });
  const currentRotRef = useRef<BrainRotation>({ yaw: 0.62, pitch: -0.1 });
  const draggingRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const autoSpinRef = useRef(true);
  const [rendererMode, setRendererMode] = useState<"webgl" | "fallback">("webgl");
  const [fallbackRot, setFallbackRot] = useState<BrainRotation>({ yaw: 35, pitch: -6 });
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
    const camera = new THREE.PerspectiveCamera(35, 1.65, 0.1, 40);
    camera.position.set(0, 0.04, 4.7);

    const brainGroup = new THREE.Group();
    scene.add(brainGroup);

    const leftGeom = buildHemisphereGeometry(-1);
    const rightGeom = buildHemisphereGeometry(1);
    const cerebellumGeom = new THREE.SphereGeometry(0.42, 24, 18);
    const brainstemGeom = new THREE.CylinderGeometry(0.14, 0.08, 0.62, 18);
    const coreGeom = new THREE.SphereGeometry(0.32, 20, 16);
    const filamentGeoms = buildSynapticFilaments(18);
    const particleGeom = buildGoldParticles(160);
    const bokehTex = buildBokehTexture();

    const glassMaterial = createGlassShellMaterial();

    const innerFilamentBright = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#fde047"),
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerFilamentAmber = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#f59e0b"),
      transparent: true,
      opacity: 0.84,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const coreMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#f59e0b"),
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const particleMaterial = new THREE.PointsMaterial({
      color: new THREE.Color("#fde68a"),
      map: bokehTex ?? undefined,
      size: 0.14,
      transparent: true,
      opacity: 0.92,
      sizeAttenuation: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const leftMesh = new THREE.Mesh(leftGeom, glassMaterial);
    leftMesh.position.set(-0.42, 0.12, 0);
    leftMesh.renderOrder = 3;
    const rightMesh = new THREE.Mesh(rightGeom, glassMaterial);
    rightMesh.position.set(0.42, 0.12, 0);
    rightMesh.renderOrder = 3;

    const cerebellum = new THREE.Mesh(cerebellumGeom, glassMaterial);
    cerebellum.scale.set(1.24, 0.66, 0.84);
    cerebellum.position.set(0, -0.5, -0.56);
    cerebellum.renderOrder = 3;

    const brainstem = new THREE.Mesh(brainstemGeom, glassMaterial);
    brainstem.position.set(0, -0.78, -0.18);
    brainstem.rotation.x = 0.28;
    brainstem.renderOrder = 3;

    const synapticCore = new THREE.Mesh(coreGeom, coreMaterial);
    synapticCore.scale.set(1.05, 0.72, 1.15);
    synapticCore.position.set(0, -0.02, 0.04);
    synapticCore.renderOrder = 1;

    const filamentGroup = new THREE.Group();
    filamentGeoms.forEach((geom, idx) => {
      const mat = idx % 2 === 0 ? innerFilamentBright : innerFilamentAmber;
      const mesh = new THREE.Mesh(geom, mat);
      mesh.renderOrder = 2;
      filamentGroup.add(mesh);
    });

    const particles = new THREE.Points(particleGeom, particleMaterial);
    particles.renderOrder = 4;

    brainGroup.add(synapticCore, filamentGroup, leftMesh, rightMesh, cerebellum, brainstem);
    scene.add(particles);

    const applyThemePalette = () => {
      const daylight = isDaylightActive();
      if (daylight) {
        glassMaterial.uniforms.uBaseColor.value.set("#1e293b");
        glassMaterial.uniforms.uRimColor.value.set("#475569");
        glassMaterial.uniforms.uGoldColor.value.set("#d97706");
        glassMaterial.uniforms.uBaseAlpha.value = 0.42;
        glassMaterial.uniforms.uRimStrength.value = 1.15;
        innerFilamentBright.blending = THREE.NormalBlending;
        innerFilamentBright.color.set("#fde047");
        innerFilamentBright.opacity = 0.95;
        innerFilamentAmber.blending = THREE.NormalBlending;
        innerFilamentAmber.color.set("#b45309");
        innerFilamentAmber.opacity = 0.85;
        coreMaterial.blending = THREE.NormalBlending;
        coreMaterial.color.set("#f59e0b");
        coreMaterial.opacity = 0.35;
        particleMaterial.blending = THREE.NormalBlending;
        particleMaterial.color.set("#b45309");
        particleMaterial.opacity = 0.78;
      } else {
        glassMaterial.uniforms.uBaseColor.value.set("#0f172a");
        glassMaterial.uniforms.uRimColor.value.set("#f8fafc");
        glassMaterial.uniforms.uGoldColor.value.set("#f5c96a");
        glassMaterial.uniforms.uBaseAlpha.value = 0.24;
        glassMaterial.uniforms.uRimStrength.value = 1.08;
        innerFilamentBright.blending = THREE.AdditiveBlending;
        innerFilamentBright.color.set("#fef08a");
        innerFilamentBright.opacity = 0.92;
        innerFilamentAmber.blending = THREE.AdditiveBlending;
        innerFilamentAmber.color.set("#f59e0b");
        innerFilamentAmber.opacity = 0.74;
        coreMaterial.blending = THREE.AdditiveBlending;
        coreMaterial.color.set("#fde047");
        coreMaterial.opacity = 0.42;
        particleMaterial.blending = THREE.AdditiveBlending;
        particleMaterial.color.set("#fde68a");
        particleMaterial.opacity = 0.92;
      }
      innerFilamentBright.needsUpdate = true;
      innerFilamentAmber.needsUpdate = true;
      coreMaterial.needsUpdate = true;
      particleMaterial.needsUpdate = true;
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
        targetRotRef.current.yaw += dt * 0.24;
      }

      const ease = reduced ? 1 : 0.14;
      currentRotRef.current.yaw += (targetRotRef.current.yaw - currentRotRef.current.yaw) * ease;
      currentRotRef.current.pitch = clampPitch(
        currentRotRef.current.pitch + (targetRotRef.current.pitch - currentRotRef.current.pitch) * ease,
      );

      brainGroup.rotation.y = currentRotRef.current.yaw;
      brainGroup.rotation.x = currentRotRef.current.pitch;
      brainGroup.position.y = reduced ? 0.05 : 0.05 + Math.sin(now * 0.0014) * 0.05;

      const pulse = reduced ? 1 : 0.92 + Math.sin(now * 0.0026) * 0.12;
      synapticCore.scale.set(1.05 * pulse, 0.72 * pulse, 1.15 * pulse);

      particles.rotation.y = reduced ? 0 : now * 0.0001;
      particles.rotation.x = reduced ? 0 : Math.sin(now * 0.00028) * 0.06;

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
      brainstemGeom.dispose();
      coreGeom.dispose();
      for (const g of filamentGeoms) g.dispose();
      particleGeom.dispose();
      bokehTex?.dispose();
      glassMaterial.dispose();
      innerFilamentBright.dispose();
      innerFilamentAmber.dispose();
      coreMaterial.dispose();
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
      targetRotRef.current = { yaw: 0.62, pitch: -0.1 };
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
      aria-label="Interactive 3D crystal-glass brain with golden neural core. Drag or use arrow keys to rotate; press Space to pause spin."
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
          <svg viewBox="0 0 180 124" className="mind-brain-3d-fallback-svg" focusable="false">
            <defs>
              <radialGradient id="mind-brain-synapse" cx="50%" cy="50%" r="48%">
                <stop offset="0%" stopColor="#fef08a" stopOpacity="0.95" />
                <stop offset="55%" stopColor="#f59e0b" stopOpacity="0.55" />
                <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
              </radialGradient>
              <linearGradient id="mind-brain-glass" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#f8fafc" stopOpacity="0.9" />
                <stop offset="50%" stopColor="#f5c96a" stopOpacity="0.7" />
                <stop offset="100%" stopColor="#cbd5e1" stopOpacity="0.85" />
              </linearGradient>
            </defs>
            <ellipse cx="90" cy="58" rx="46" ry="30" fill="url(#mind-brain-synapse)" />
            <path d="M58 86 C30 84 22 62 32 38 C40 20 62 14 82 22 C88 24 91 34 91 46 L91 74 C91 84 74 88 58 86 Z" fill="rgba(15,23,42,0.52)" stroke="url(#mind-brain-glass)" strokeWidth="2" />
            <path d="M122 86 C150 84 158 62 148 38 C140 20 118 14 98 22 C92 24 89 34 89 46 L89 74 C89 84 106 88 122 86 Z" fill="rgba(15,23,42,0.52)" stroke="url(#mind-brain-glass)" strokeWidth="2" />
            <path d="M84 86 L82 108 Q90 114 98 108 L96 86 Z" fill="rgba(15,23,42,0.52)" stroke="url(#mind-brain-glass)" strokeWidth="1.4" />
            <path d="M56 54 Q76 42 92 58 T126 50" fill="none" stroke="#fef08a" strokeWidth="1.8" opacity="0.9" />
            <path d="M62 66 Q84 78 106 60 T130 68" fill="none" stroke="#f59e0b" strokeWidth="1.4" opacity="0.8" />
            <circle cx="38" cy="24" r="2.2" fill="#fde68a" />
            <circle cx="144" cy="26" r="2" fill="#f5c96a" />
            <circle cx="24" cy="68" r="1.6" fill="#fef08a" />
            <circle cx="156" cy="70" r="2.2" fill="#fde68a" />
          </svg>
        </div>
      ) : null}
    </div>
  );
}
