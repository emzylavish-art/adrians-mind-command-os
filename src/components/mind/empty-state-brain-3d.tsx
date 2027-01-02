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

function makeRng(seedStart: number) {
  let seed = seedStart;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Domain-warped meandering cortical folding field (gyri crests near 1.0, deep sulci near 0.0).
 * Perpendicular warp waves eliminate artificial sinusoidal stripes and mimic real cortex folding.
 */
function corticalFold(x: number, y: number, z: number, side: number): number {
  const sx = x * side;
  const wx = x + 0.24 * Math.sin(y * 3.8 + z * 3.1) + 0.14 * Math.cos(z * 5.2 - sx * 2.9);
  const wy = y + 0.22 * Math.cos(z * 4.1 - sx * 3.4) + 0.13 * Math.sin(sx * 5.4 + y * 2.8);
  const wz = z + 0.25 * Math.sin(sx * 3.6 + y * 4.3) + 0.13 * Math.cos(y * 5.1 - z * 3.2);

  // Ridged gyri lobes: rounded crests, sharp tucked-in sulci valleys
  const g1 = 1.0 - Math.abs(Math.sin(wx * 5.6 + wy * 3.2 + wz * 4.5));
  const g2 = 1.0 - Math.abs(Math.cos(wy * 7.1 - wz * 5.8 + wx * 2.7));
  const g3 = 1.0 - Math.abs(Math.sin(wz * 8.4 + wx * 6.2 - wy * 3.8));
  const g4 = 0.5 + 0.5 * Math.sin(wx * 11.2 - wy * 9.8 + wz * 10.6);

  const raw = Math.pow(g1, 0.72) * 0.44 + Math.pow(g2, 0.78) * 0.31 + Math.pow(g3, 0.85) * 0.17 + g4 * 0.08;
  return Math.max(0, Math.min(1, raw));
}

/** Soft circular bokeh texture so floating motes glow seamlessly with zero square edges. */
function buildBokehTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(32, 32, 0.5, 32, 32, 30);
  grad.addColorStop(0.0, "rgba(255, 253, 240, 1.0)");
  grad.addColorStop(0.2, "rgba(254, 232, 130, 0.94)");
  grad.addColorStop(0.5, "rgba(245, 168, 38, 0.36)");
  grad.addColorStop(1.0, "rgba(245, 158, 11, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * High-resolution anatomically sculpted cerebral hemisphere:
 * - Distinct frontal, parietal, occipital, and lower-lateral temporal lobes
 * - Deep diagonal Sylvian fissure (lateral sulcus)
 * - Subtle central sulcus dividing frontal & parietal domes
 * - Flat medial longitudinal fissure + concave posterior-inferior cerebellar fossa
 * - Domain-warped organic gyri/sulci with per-vertex `aSulcus` occlusion attribute
 */
function buildHemisphereGeometry(side: -1 | 1): THREE.BufferGeometry {
  const geom = new THREE.IcosahedronGeometry(1.0, 6);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const sulcusAttr = new Float32Array(pos.count);

  for (let i = 0; i < pos.count; i += 1) {
    const nx = pos.getX(i);
    const ny = pos.getY(i);
    const nz = pos.getZ(i);

    let x = nx;
    let y = ny;
    let z = nz;

    // 1. Base real-human cerebral hemisphere aspect ratio (elongated A-P, rounded crown)
    x *= 0.68;
    y *= 0.78;
    z *= 1.18;

    // 2. Sculpt Frontal pole (fuller, slightly narrower laterally) & Occipital pole (tapered posteriorly)
    const anterior = smoothstep(-0.1, 1.0, nz);
    const posterior = smoothstep(-0.1, -1.0, nz);
    x *= 1.0 - anterior * 0.14 - posterior * 0.24;
    y *= 1.0 - anterior * 0.09 - posterior * 0.18;
    y += anterior * 0.04;

    // 3. Parietal high crown arc
    const crown = Math.exp(-Math.pow((nz + 0.1) / 0.68, 2)) * smoothstep(0.15, 0.9, ny);
    y += crown * 0.09;

    // 4. Temporal lobe lateral-inferior sweep curving anteriorly
    const isLateral = smoothstep(-0.1, 0.7, nx * side);
    const tempZone =
      isLateral *
      Math.exp(-Math.pow((nz - 0.12) / 0.46, 2)) *
      Math.exp(-Math.pow((ny + 0.36) / 0.3, 2));
    x += side * tempZone * 0.2;
    y -= tempZone * 0.16;
    z += tempZone * 0.08;

    // 5. Deep Sylvian fissure (lateral sulcus) separating temporal lobe from frontal/parietal operculum
    const sylvianY = -0.14 - nz * 0.28;
    const distSylvian = Math.abs(ny - sylvianY);
    const sylvianMask =
      isLateral *
      smoothstep(-0.48, -0.18, nz) *
      smoothstep(0.76, 0.34, nz) *
      Math.exp(-Math.pow(distSylvian / 0.075, 2));
    x -= side * sylvianMask * 0.17;

    // 6. Central sulcus dividing frontal and parietal lobes across the upper dome
    const centralZ = -0.08 - (1.0 - Math.max(0, ny)) * 0.26;
    const centralMask =
      smoothstep(-0.1, 0.9, ny) *
      isLateral *
      Math.exp(-Math.pow((nz - centralZ) / 0.055, 2));
    x -= side * centralMask * 0.06;
    y -= centralMask * 0.055;

    // 7. Flat medial longitudinal wall facing the opposite hemisphere
    const medialSide = -side;
    const medialAmt = x * medialSide;
    if (medialAmt > 0.05) {
      x -= medialSide * (medialAmt - 0.05) * 0.88;
    }

    // 8. Flat orbital frontal undersurface + concave posterior fossa for cerebellum
    if (y < -0.22 && nz > 0.22) {
      y = -0.22 + (y + 0.22) * 0.42;
    }
    const fossaMask = smoothstep(-0.18, -0.82, nz) * smoothstep(0.05, -0.68, ny);
    y += fossaMask * 0.28;
    z += fossaMask * 0.06;

    // 9. Organic domain-warped cortical gyri & sulci
    const medialAtten = smoothstep(-0.08, 0.25, nx * side);
    const fold = corticalFold(nx * 1.15, ny * 1.15, nz * 1.15, side);
    const foldDisp = (fold - 0.48) * (0.092 + 0.025 * medialAtten);

    // Push slightly along outward radial direction of the hemisphere
    const len = Math.hypot(x, y, z) || 1;
    x += (x / len) * foldDisp;
    y += (y / len) * foldDisp;
    z += (z / len) * foldDisp;

    // Reduce sulcus brightness inside fissures so they read as glowing gold seams
    const grooveFactor = Math.max(0, Math.min(1, fold - sylvianMask * 0.65 - centralMask * 0.35));
    sulcusAttr[i] = grooveFactor;

    pos.setXYZ(i, x, y, z);
  }

  geom.setAttribute("aSulcus", new THREE.BufferAttribute(sulcusAttr, 1));
  geom.computeVertexNormals();
  return geom;
}

/** Anatomically folia-ribbed twin-lobe cerebellum nesting under the occipital fossa. */
function buildCerebellumGeometry(): THREE.BufferGeometry {
  const geom = new THREE.SphereGeometry(0.46, 56, 40);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const sulcusAttr = new Float32Array(pos.count);

  for (let i = 0; i < pos.count; i += 1) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // Twin rounded lobes separated by shallow central vermis groove
    const vermisDip = Math.exp(-Math.pow(x / 0.12, 2));
    const folia = 0.5 + 0.5 * Math.sin(y * 54.0 + Math.abs(x) * 6.0);
    const foliaDisp = (folia - 0.5) * 0.032;

    x *= 1.38;
    y *= 0.62 * (1.0 - vermisDip * 0.16);
    z *= 0.88 * (1.0 - vermisDip * 0.22);

    const len = Math.hypot(x, y, z) || 1;
    x += (x / len) * foliaDisp;
    y += (y / len) * foliaDisp * 0.6;
    z += (z / len) * foliaDisp;

    sulcusAttr[i] = folia;
    pos.setXYZ(i, x, y, z);
  }

  geom.setAttribute("aSulcus", new THREE.BufferAttribute(sulcusAttr, 1));
  geom.computeVertexNormals();
  return geom;
}

/** Sculpted anatomical brainstem with midbrain, bulging pons, and tapered medulla. */
function buildBrainstemGeometry(): THREE.BufferGeometry {
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0.06, -0.44),
    new THREE.Vector2(0.095, -0.34),
    new THREE.Vector2(0.115, -0.2),
    new THREE.Vector2(0.145, -0.06),
    new THREE.Vector2(0.205, 0.08), // Pons bulge
    new THREE.Vector2(0.21, 0.16),
    new THREE.Vector2(0.165, 0.26), // Midbrain constriction
    new THREE.Vector2(0.19, 0.34),
    new THREE.Vector2(0.08, 0.38),
  ];
  const geom = new THREE.LatheGeometry(profile, 32);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const sulcusAttr = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i += 1) {
    let x = pos.getX(i);
    const y = pos.getY(i);
    let z = pos.getZ(i);
    // Anterior pons bulge sits forward (+z) while curving gently posteriorly inferiorly
    const pons = Math.exp(-Math.pow((y - 0.12) / 0.11, 2)) * smoothstep(-0.05, 0.2, z);
    z += pons * 0.09;
    z -= (0.2 - y) * 0.18;
    const striations = 0.5 + 0.5 * Math.sin(x * 36.0);
    x *= 1.06;
    pos.setXYZ(i, x, y, z);
    sulcusAttr[i] = 0.45 + striations * 0.35;
  }
  geom.setAttribute("aSulcus", new THREE.BufferAttribute(sulcusAttr, 1));
  geom.computeVertexNormals();
  return geom;
}

/** Internal translucent golden corpus callosum arch bridging both hemispheres. */
function buildCorpusCallosumGeometry(): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.05, 0.44),
    new THREE.Vector3(0, 0.21, 0.22),
    new THREE.Vector3(0, 0.24, -0.08),
    new THREE.Vector3(0, 0.13, -0.38),
    new THREE.Vector3(0, -0.04, -0.42),
  ]);
  const geom = new THREE.TubeGeometry(curve, 36, 0.095, 14, false);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    pos.setX(i, pos.getX(i) * 2.1);
  }
  geom.computeVertexNormals();
  return geom;
}

type FilamentBundle = {
  tubes: THREE.BufferGeometry[];
  curves: THREE.CatmullRomCurve3[];
};

/** 30 graceful branching axonal curves arcing from thalamus/callosum outward through every lobe. */
function buildSynapticNetwork(count = 30): FilamentBundle {
  const rand = makeRng(20270519);
  const tubes: THREE.BufferGeometry[] = [];
  const curves: THREE.CatmullRomCurve3[] = [];

  for (let i = 0; i < count; i += 1) {
    const side = i % 2 === 0 ? -1 : 1;
    const lobe = i % 5; // 0: frontal, 1: parietal, 2: occipital, 3: temporal, 4: callosum-bridge
    const pts: THREE.Vector3[] = [];

    if (lobe === 4) {
      // Interhemispheric callosal commissural arc
      const z = -0.35 + rand() * 0.72;
      const y = 0.08 + rand() * 0.34;
      pts.push(
        new THREE.Vector3(-0.56 - rand() * 0.18, y + (rand() - 0.5) * 0.18, z),
        new THREE.Vector3(-0.22, y + 0.12, z + (rand() - 0.5) * 0.08),
        new THREE.Vector3(0, y + 0.14, z),
        new THREE.Vector3(0.22, y + 0.12, z + (rand() - 0.5) * 0.08),
        new THREE.Vector3(0.56 + rand() * 0.18, y + (rand() - 0.5) * 0.18, z),
      );
    } else {
      // Start near central thalamic hub and arc gracefully into the target lobe
      pts.push(new THREE.Vector3(side * (0.06 + rand() * 0.12), -0.04 + (rand() - 0.5) * 0.16, (rand() - 0.5) * 0.22));
      const segments = 5;
      for (let s = 1; s < segments; s += 1) {
        const t = s / (segments - 1);
        let tx = 0;
        let ty = 0;
        let tz = 0;
        if (lobe === 0) {
          tx = side * (0.14 + t * (0.34 + rand() * 0.26));
          ty = 0.08 + t * (0.18 + (rand() - 0.3) * 0.36);
          tz = t * (0.72 + rand() * 0.3);
        } else if (lobe === 1) {
          tx = side * (0.16 + t * (0.4 + rand() * 0.26));
          ty = 0.12 + t * (0.5 + rand() * 0.18);
          tz = -0.05 + (rand() - 0.5) * 0.55;
        } else if (lobe === 2) {
          tx = side * (0.12 + t * (0.3 + rand() * 0.24));
          ty = 0.02 + t * (0.18 + (rand() - 0.5) * 0.26);
          tz = -t * (0.68 + rand() * 0.3);
        } else {
          tx = side * (0.24 + t * (0.46 + rand() * 0.18));
          ty = -0.08 - t * (0.2 + (rand() - 0.4) * 0.16);
          tz = 0.12 + (rand() - 0.45) * 0.54;
        }
        pts.push(new THREE.Vector3(tx, ty, tz));
      }
    }

    const curve = new THREE.CatmullRomCurve3(pts);
    curves.push(curve);
    tubes.push(new THREE.TubeGeometry(curve, 26, lobe === 4 ? 0.0085 : 0.0095 + (i % 3) * 0.0032, 6, false));
  }

  return { tubes, curves };
}

/** Traveling golden action-potential pulses riding along the exact axonal curves. */
function buildPulseData(curves: THREE.CatmullRomCurve3[], pulsesPerCurve = 4) {
  const total = curves.length * pulsesPerCurve;
  const positions = new Float32Array(total * 3);
  const meta: { curveIndex: number; offset: number; speed: number }[] = [];
  const rand = makeRng(20270999);
  for (let c = 0; c < curves.length; c += 1) {
    for (let p = 0; p < pulsesPerCurve; p += 1) {
      meta.push({
        curveIndex: c,
        offset: (p / pulsesPerCurve + rand() * 0.2) % 1,
        speed: 0.16 + rand() * 0.24,
      });
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  return { geom, meta };
}

/** Two-layer floating golden bokeh halo dust motes. */
function buildGoldParticles(count: number, minR: number, maxR: number, seed: number): THREE.BufferGeometry {
  const positions = new Float32Array(count * 3);
  const rand = makeRng(seed);
  for (let i = 0; i < count; i += 1) {
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    const radius = minR + rand() * (maxR - minR);
    positions[i * 3] = Math.sin(phi) * Math.cos(theta) * radius * 1.15;
    positions[i * 3 + 1] = Math.cos(phi) * radius * 0.78;
    positions[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * radius * 1.12;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  return geom;
}

/**
 * Dual-pass Fresnel crystal-glass cortical shader with per-vertex sulcus occlusion,
 * golden subsurface glow nestled inside winding gyri crevices, studio specular key/rim,
 * and subtle iridescent edge refraction.
 */
function createGlassShellMaterial(side: THREE.Side, isInner: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side,
    uniforms: {
      uBaseColor: { value: new THREE.Color("#0a1022") },
      uRimColor: { value: new THREE.Color("#f8fafc") },
      uCyanEdge: { value: new THREE.Color("#a5f3fc") },
      uGoldColor: { value: new THREE.Color("#f6c95b") },
      uHotGold: { value: new THREE.Color("#fef08a") },
      uBaseAlpha: { value: isInner ? 0.14 : 0.22 },
      uRimStrength: { value: isInner ? 0.55 : 1.28 },
      uIsInner: { value: isInner ? 1.0 : 0.0 },
      uTime: { value: 0.0 },
    },
    vertexShader: `
      attribute float aSulcus;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      varying vec3 vLocalPos;
      varying float vSulcus;
      void main() {
        vLocalPos = position;
        vSulcus = aSulcus;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uBaseColor;
      uniform vec3 uRimColor;
      uniform vec3 uCyanEdge;
      uniform vec3 uGoldColor;
      uniform vec3 uHotGold;
      uniform float uBaseAlpha;
      uniform float uRimStrength;
      uniform float uIsInner;
      uniform float uTime;
      varying vec3 vNormalWorld;
      varying vec3 vViewDir;
      varying vec3 vLocalPos;
      varying float vSulcus;
      void main() {
        vec3 N = normalize(vNormalWorld);
        vec3 V = normalize(vViewDir);
        float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 2.35) * uRimStrength;
        float sharpRim = pow(1.0 - ndotv, 4.4);

        // Two studio specular lights for genuine sculpted crystal glass curvature
        vec3 L1 = normalize(vec3(0.65, 0.85, 0.72));
        vec3 H1 = normalize(L1 + V);
        float spec1 = pow(max(dot(N, H1), 0.0), 42.0) * 0.9;

        vec3 L2 = normalize(vec3(-0.75, -0.35, 0.5));
        vec3 H2 = normalize(L2 + V);
        float spec2 = pow(max(dot(N, H2), 0.0), 22.0) * 0.34;

        // Warm golden subsurface glow tucked deep inside winding sulci crevices
        float groove = smoothstep(0.68, 0.12, vSulcus);
        float pulseWave = 0.78 + 0.22 * sin(uTime * 1.4 + vLocalPos.z * 3.8 + vLocalPos.x * 2.6);
        float coreGlow = smoothstep(1.18, 0.0, length(vLocalPos));

        // Base crystal gradient (deeper in sulci, brighter platinum on rounded gyri crests)
        float crestLight = smoothstep(0.25, 0.95, vSulcus);
        vec3 col = mix(uBaseColor * 0.8, uBaseColor * 1.45, crestLight);
        // Subtle silver-cyan crystal rim refraction
        vec3 rimTint = mix(uRimColor, uCyanEdge, 0.22 * (1.0 - uIsInner));
        col = mix(col, rimTint, clamp(fresnel * 0.72, 0.0, 0.95));
        // Molten gold tracing sulci & glowing from the neural core
        col += uGoldColor * (coreGlow * (uIsInner > 0.5 ? 0.58 : 0.44) + groove * (0.28 + 0.34 * pulseWave));
        col += uHotGold * (groove * coreGlow * 0.45 * pulseWave + sharpRim * 0.22);
        // Crisp glass specular glint along rounded ridges
        col += uRimColor * (spec1 * (0.5 + 0.5 * crestLight) + spec2) * (1.0 - uIsInner * 0.65);

        float alpha = uBaseAlpha + fresnel * (uIsInner > 0.5 ? 0.34 : 0.68) + groove * 0.18 + spec1 * 0.32;
        alpha = clamp(alpha, 0.0, uIsInner > 0.5 ? 0.45 : 0.94);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Museum-grade interactive rotatable 3D crystal-glass anatomical human brain with
 * domain-warped gyri/sulci, lateral Sylvian fissure, twin folia-ribbed cerebellum,
 * sculpted pons/medulla brainstem, luminous corpus callosum, 30 branching golden
 * neural pathways, and traveling action-potential light pulses.
 * Lazy-loaded via React.lazy so `three` stays out of the initial JS entry chunk.
 */
export default function EmptyStateBrain3D() {
  const containerRef = useRef<HTMLDivElement>(null);
  const targetRotRef = useRef<BrainRotation>({ yaw: 0.96, pitch: -0.14 });
  const currentRotRef = useRef<BrainRotation>({ yaw: 0.96, pitch: -0.14 });
  const draggingRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const autoSpinRef = useRef(true);
  const [rendererMode, setRendererMode] = useState<"webgl" | "fallback">("webgl");
  const [fallbackRot, setFallbackRot] = useState<BrainRotation>({ yaw: 55, pitch: -8 });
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
    const camera = new THREE.PerspectiveCamera(34, 1.65, 0.1, 40);
    camera.position.set(0, 0.08, 4.75);

    const brainGroup = new THREE.Group();
    scene.add(brainGroup);

    const leftGeom = buildHemisphereGeometry(-1);
    const rightGeom = buildHemisphereGeometry(1);
    const cerebellumGeom = buildCerebellumGeometry();
    const brainstemGeom = buildBrainstemGeometry();
    const callosumGeom = buildCorpusCallosumGeometry();
    const coreGeom = new THREE.SphereGeometry(0.28, 24, 18);
    const network = buildSynapticNetwork(30);
    const pulses = buildPulseData(network.curves, 4);
    const innerMotesGeom = buildGoldParticles(120, 1.05, 1.72, 20270101);
    const outerMotesGeom = buildGoldParticles(100, 1.55, 2.38, 20270808);
    const bokehTex = buildBokehTexture();

    const glassInnerMat = createGlassShellMaterial(THREE.BackSide, true);
    const glassOuterMat = createGlassShellMaterial(THREE.FrontSide, false);

    const callosumMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#fde68a"),
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerFilamentBright = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#fef08a"),
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerFilamentAmber = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#f59e0b"),
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#fde047"),
      transparent: true,
      opacity: 0.48,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const pulseMat = new THREE.PointsMaterial({
      color: new THREE.Color("#fffbeb"),
      map: bokehTex ?? undefined,
      size: 0.145,
      transparent: true,
      opacity: 0.98,
      sizeAttenuation: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const innerMoteMat = new THREE.PointsMaterial({
      color: new THREE.Color("#fde68a"),
      map: bokehTex ?? undefined,
      size: 0.11,
      transparent: true,
      opacity: 0.88,
      sizeAttenuation: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const outerMoteMat = new THREE.PointsMaterial({
      color: new THREE.Color("#f5c96a"),
      map: bokehTex ?? undefined,
      size: 0.16,
      transparent: true,
      opacity: 0.56,
      sizeAttenuation: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    // Dual-pass glass hemispheres (inner refraction + outer Fresnel shell)
    const leftInner = new THREE.Mesh(leftGeom, glassInnerMat);
    leftInner.position.set(-0.24, 0.16, 0);
    leftInner.renderOrder = 2;
    const rightInner = new THREE.Mesh(rightGeom, glassInnerMat);
    rightInner.position.set(0.24, 0.16, 0);
    rightInner.renderOrder = 2;

    const leftOuter = new THREE.Mesh(leftGeom, glassOuterMat);
    leftOuter.position.set(-0.24, 0.16, 0);
    leftOuter.renderOrder = 4;
    const rightOuter = new THREE.Mesh(rightGeom, glassOuterMat);
    rightOuter.position.set(0.24, 0.16, 0);
    rightOuter.renderOrder = 4;

    const cerebellumInner = new THREE.Mesh(cerebellumGeom, glassInnerMat);
    cerebellumInner.position.set(0, -0.44, -0.56);
    cerebellumInner.renderOrder = 2;
    const cerebellumOuter = new THREE.Mesh(cerebellumGeom, glassOuterMat);
    cerebellumOuter.position.set(0, -0.44, -0.56);
    cerebellumOuter.renderOrder = 4;

    const brainstemInner = new THREE.Mesh(brainstemGeom, glassInnerMat);
    brainstemInner.position.set(0, -0.78, -0.14);
    brainstemInner.rotation.x = 0.22;
    brainstemInner.renderOrder = 2;
    const brainstemOuter = new THREE.Mesh(brainstemGeom, glassOuterMat);
    brainstemOuter.position.set(0, -0.78, -0.14);
    brainstemOuter.rotation.x = 0.22;
    brainstemOuter.renderOrder = 4;

    const callosumMesh = new THREE.Mesh(callosumGeom, callosumMat);
    callosumMesh.position.set(0, 0.08, 0.02);
    callosumMesh.renderOrder = 1;

    const synapticCore = new THREE.Mesh(coreGeom, coreMat);
    synapticCore.scale.set(1.18, 0.72, 1.32);
    synapticCore.position.set(0, 0.02, 0.04);
    synapticCore.renderOrder = 1;

    const filamentGroup = new THREE.Group();
    network.tubes.forEach((geom, idx) => {
      const mat = idx % 3 === 0 ? innerFilamentBright : innerFilamentAmber;
      const mesh = new THREE.Mesh(geom, mat);
      mesh.renderOrder = 3;
      filamentGroup.add(mesh);
    });

    const pulsePoints = new THREE.Points(pulses.geom, pulseMat);
    pulsePoints.renderOrder = 3;

    const innerMotes = new THREE.Points(innerMotesGeom, innerMoteMat);
    innerMotes.renderOrder = 5;
    const outerMotes = new THREE.Points(outerMotesGeom, outerMoteMat);
    outerMotes.renderOrder = 5;

    brainGroup.add(
      synapticCore,
      callosumMesh,
      leftInner,
      rightInner,
      cerebellumInner,
      brainstemInner,
      filamentGroup,
      pulsePoints,
      leftOuter,
      rightOuter,
      cerebellumOuter,
      brainstemOuter,
    );
    scene.add(innerMotes, outerMotes);

    const applyThemePalette = () => {
      const daylight = isDaylightActive();
      const mats = [glassInnerMat, glassOuterMat];
      if (daylight) {
        for (const m of mats) {
          m.uniforms.uBaseColor.value.set("#1e293b");
          m.uniforms.uRimColor.value.set("#0f172a");
          m.uniforms.uCyanEdge.value.set("#4c1d95");
          m.uniforms.uGoldColor.value.set("#b45309");
          m.uniforms.uHotGold.value.set("#d97706");
        }
        glassInnerMat.uniforms.uBaseAlpha.value = 0.09;
        glassInnerMat.uniforms.uRimStrength.value = 0.42;
        glassOuterMat.uniforms.uBaseAlpha.value = 0.16;
        glassOuterMat.uniforms.uRimStrength.value = 1.48;
        callosumMat.blending = THREE.NormalBlending;
        callosumMat.color.set("#b45309");
        callosumMat.opacity = 0.48;
        innerFilamentBright.blending = THREE.NormalBlending;
        innerFilamentBright.color.set("#d97706");
        innerFilamentBright.opacity = 0.96;
        innerFilamentAmber.blending = THREE.NormalBlending;
        innerFilamentAmber.color.set("#78350f");
        innerFilamentAmber.opacity = 0.88;
        coreMat.blending = THREE.NormalBlending;
        coreMat.color.set("#d97706");
        coreMat.opacity = 0.2;
        pulseMat.blending = THREE.NormalBlending;
        pulseMat.color.set("#f59e0b");
        pulseMat.opacity = 0.95;
        innerMoteMat.blending = THREE.NormalBlending;
        innerMoteMat.color.set("#92400e");
        innerMoteMat.opacity = 0.72;
        outerMoteMat.blending = THREE.NormalBlending;
        outerMoteMat.color.set("#b45309");
        outerMoteMat.opacity = 0.44;
      } else {
        for (const m of mats) {
          m.uniforms.uBaseColor.value.set("#0a1022");
          m.uniforms.uRimColor.value.set("#f8fafc");
          m.uniforms.uCyanEdge.value.set("#a5f3fc");
          m.uniforms.uGoldColor.value.set("#f6c95b");
          m.uniforms.uHotGold.value.set("#fef08a");
        }
        glassInnerMat.uniforms.uBaseAlpha.value = 0.14;
        glassOuterMat.uniforms.uBaseAlpha.value = 0.22;
        glassOuterMat.uniforms.uRimStrength.value = 1.3;
        callosumMat.blending = THREE.AdditiveBlending;
        callosumMat.color.set("#fde68a");
        callosumMat.opacity = 0.38;
        innerFilamentBright.blending = THREE.AdditiveBlending;
        innerFilamentBright.color.set("#fef08a");
        innerFilamentBright.opacity = 0.9;
        innerFilamentAmber.blending = THREE.AdditiveBlending;
        innerFilamentAmber.color.set("#f59e0b");
        innerFilamentAmber.opacity = 0.74;
        coreMat.blending = THREE.AdditiveBlending;
        coreMat.color.set("#fde047");
        coreMat.opacity = 0.46;
        pulseMat.blending = THREE.AdditiveBlending;
        pulseMat.color.set("#fffbeb");
        pulseMat.opacity = 0.98;
        innerMoteMat.blending = THREE.AdditiveBlending;
        innerMoteMat.color.set("#fde68a");
        innerMoteMat.opacity = 0.9;
        outerMoteMat.blending = THREE.AdditiveBlending;
        outerMoteMat.color.set("#f5c96a");
        outerMoteMat.opacity = 0.54;
      }
      for (const mat of [callosumMat, innerFilamentBright, innerFilamentAmber, coreMat, pulseMat, innerMoteMat, outerMoteMat]) {
        mat.needsUpdate = true;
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

    const tmpPt = new THREE.Vector3();
    const pulsePos = pulses.geom.attributes.position as THREE.BufferAttribute;
    const updatePulses = (elapsedSec: number) => {
      const safeElapsed = Math.max(0, elapsedSec);
      for (let i = 0; i < pulses.meta.length; i += 1) {
        const m = pulses.meta[i]!;
        const raw = (m.offset + safeElapsed * m.speed) % 1;
        const t = Math.min(0.9999, Math.max(0, raw < 0 ? raw + 1 : raw));
        const curve = network.curves[m.curveIndex];
        if (!curve) continue;
        curve.getPointAt(t, tmpPt);
        pulsePos.setXYZ(i, tmpPt.x, tmpPt.y, tmpPt.z);
      }
      pulsePos.needsUpdate = true;
    };
    updatePulses(0.35);

    let rafId = 0;
    let lastTime = performance.now();
    const startTime = lastTime;
    const animate = (now: number) => {
      rafId = window.requestAnimationFrame(animate);
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      const elapsedSec = (now - startTime) * 0.001;
      lastTime = now;
      const reduced = isReducedMotionActive();

      if (!reduced && autoSpinRef.current && !draggingRef.current) {
        targetRotRef.current.yaw += dt * 0.22;
      }

      const ease = reduced ? 1 : 0.14;
      currentRotRef.current.yaw += (targetRotRef.current.yaw - currentRotRef.current.yaw) * ease;
      currentRotRef.current.pitch = clampPitch(
        currentRotRef.current.pitch + (targetRotRef.current.pitch - currentRotRef.current.pitch) * ease,
      );

      brainGroup.rotation.y = currentRotRef.current.yaw;
      brainGroup.rotation.x = currentRotRef.current.pitch;
      brainGroup.position.y = reduced ? 0.06 : 0.06 + Math.sin(elapsedSec * 1.15) * 0.045;

      const timeVal = reduced ? 0.4 : elapsedSec;
      glassInnerMat.uniforms.uTime.value = timeVal;
      glassOuterMat.uniforms.uTime.value = timeVal;

      const breathe = reduced ? 1 : 0.9 + Math.sin(elapsedSec * 2.1) * 0.14;
      synapticCore.scale.set(1.18 * breathe, 0.72 * breathe, 1.32 * breathe);

      if (!reduced) {
        updatePulses(elapsedSec);
        innerMotes.rotation.y = elapsedSec * 0.075;
        innerMotes.rotation.x = Math.sin(elapsedSec * 0.22) * 0.05;
        outerMotes.rotation.y = -elapsedSec * 0.042;
        outerMotes.rotation.z = Math.cos(elapsedSec * 0.19) * 0.04;
      }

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
      callosumGeom.dispose();
      coreGeom.dispose();
      for (const g of network.tubes) g.dispose();
      pulses.geom.dispose();
      innerMotesGeom.dispose();
      outerMotesGeom.dispose();
      bokehTex?.dispose();
      glassInnerMat.dispose();
      glassOuterMat.dispose();
      callosumMat.dispose();
      innerFilamentBright.dispose();
      innerFilamentAmber.dispose();
      coreMat.dispose();
      pulseMat.dispose();
      innerMoteMat.dispose();
      outerMoteMat.dispose();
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
      targetRotRef.current = { yaw: 0.96, pitch: -0.14 };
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
      aria-label="Interactive 3D anatomical crystal-glass brain with golden neural pathways. Drag or use arrow keys to rotate; press Space to pause spin."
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
          <svg viewBox="0 0 220 156" className="mind-brain-3d-fallback-svg" focusable="false">
            <defs>
              <radialGradient id="mind-brain-synapse" cx="50%" cy="46%" r="48%">
                <stop offset="0%" stopColor="#fef08a" stopOpacity="0.95" />
                <stop offset="52%" stopColor="#f59e0b" stopOpacity="0.52" />
                <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
              </radialGradient>
              <linearGradient id="mind-brain-glass" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#f8fafc" stopOpacity="0.96" />
                <stop offset="48%" stopColor="#f6c95b" stopOpacity="0.78" />
                <stop offset="100%" stopColor="#a5f3fc" stopOpacity="0.82" />
              </linearGradient>
            </defs>
            <ellipse cx="112" cy="70" rx="64" ry="38" fill="url(#mind-brain-synapse)" />
            <path
              d="M42 74 C36 46 56 22 92 18 C128 14 164 26 178 52 C188 70 180 94 156 102 C142 106 128 100 116 98 C100 96 86 106 66 100 C50 96 46 86 42 74 Z"
              fill="rgba(10,16,34,0.62)"
              stroke="url(#mind-brain-glass)"
              strokeWidth="2.1"
            />
            <path d="M58 66 C78 62 106 58 134 50 M98 20 C96 38 92 52 96 64 M62 84 C84 74 114 74 148 80 M120 34 C132 42 146 42 158 56 M76 34 C66 44 64 56 72 66" fill="none" stroke="#fef08a" strokeWidth="1.5" strokeLinecap="round" opacity="0.88" />
            <path d="M126 100 C138 94 160 96 164 110 C166 124 148 132 132 126 C122 122 120 110 126 100 Z" fill="rgba(10,16,34,0.6)" stroke="url(#mind-brain-glass)" strokeWidth="1.6" />
            <path d="M129 108 H160 M127 115 H160 M130 121 H154" fill="none" stroke="#f5c96a" strokeWidth="0.9" opacity="0.7" />
            <path d="M104 98 C98 110 98 124 96 140 L108 140 C110 126 116 114 122 102 Z" fill="rgba(10,16,34,0.62)" stroke="url(#mind-brain-glass)" strokeWidth="1.4" />
            <circle cx="48" cy="24" r="2.2" fill="#fde68a" />
            <circle cx="176" cy="28" r="2.1" fill="#f5c96a" />
            <circle cx="30" cy="88" r="1.8" fill="#fef08a" />
            <circle cx="192" cy="82" r="2.1" fill="#fde68a" />
          </svg>
        </div>
      ) : null}
    </div>
  );
}
