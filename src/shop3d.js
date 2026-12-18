// Interactive Three.js 3D Product Showcase Stage for Gather Watch Theater & Shop.
// Enforces RoomEnvironment PBR lighting, composite multi-part models, raycast part inspection,
// host-sync lock/override, theme-aware pedestal, software-GL pacing, and zero backdrop-filter over canvas.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const FINISHES = {
  obsidian: { label: 'Obsidian', body: 0x181c26, metal: 0x94a3b8, accent: 0x3b82f6, rough: 0.34, metalness: 0.72 },
  cobalt:   { label: 'Cobalt',   body: 0x1e3a8a, metal: 0xcbd5e1, accent: 0x38bdf8, rough: 0.28, metalness: 0.78 },
  chrome:   { label: 'Silver',   body: 0xe2e8f0, metal: 0xf8fafc, accent: 0x2563eb, rough: 0.20, metalness: 0.90 },
  ember:    { label: 'Ember',    body: 0x7c2d12, metal: 0xfbbf24, accent: 0xf97316, rough: 0.32, metalness: 0.76 },
  emerald:  { label: 'Emerald',  body: 0x064e3b, metal: 0xd1fae5, accent: 0x10b981, rough: 0.29, metalness: 0.74 },
};
const FINISH_ALIASES = { silver: 'chrome' };

const CAM_PRESETS = {
  '3/4':   { pos: [2.25, 1.45, 2.65], target: [0, 0.08, 0] },
  front:   { pos: [0.0,  0.55, 3.25], target: [0, 0.08, 0] },
  side:    { pos: [3.15, 0.70, 0.25], target: [0, 0.08, 0] },
};

const MODEL_ALIASES = {
  hoodie: 'merch',
  cube: 'emblem',
};

function normalizeKind(raw, title = '') {
  const k = String(typeof raw === 'object' && raw ? raw.preset || '' : raw || '').toLowerCase();
  const mapped = MODEL_ALIASES[k] || k;
  if (['watch', 'headphones', 'speaker', 'merch', 'sneaker', 'bottle', 'camera', 'console', 'ring', 'emblem'].includes(mapped)) {
    return mapped;
  }
  return guessModelKind(title);
}

function normalizeFinish(id) {
  const raw = String(id || '').toLowerCase();
  const mapped = FINISH_ALIASES[raw] || raw;
  return FINISHES[mapped] ? mapped : 'obsidian';
}

function detectSoftwareGl() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return { software: true, noWebgl: true };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '') : '';
    const software = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(rendererStr);
    return { software, noWebgl: false };
  } catch {
    return { software: true, noWebgl: true };
  }
}

export function guessModelKind(title = '') {
  const s = String(title || '').toLowerCase();
  if (/watch|chrono|timepiece|bracelet/.test(s)) return 'watch';
  if (/ring|signet|band/.test(s)) return 'ring';
  if (/headphone|earbud|headset|audio|pod/.test(s)) return 'headphones';
  if (/speaker|mic|dac|amp|synth/.test(s)) return 'speaker';
  if (/console|controller|gamepad|handheld/.test(s)) return 'console';
  if (/camera|lens|cam/.test(s)) return 'camera';
  if (/sneaker|shoe|boot|trainer|kicks/.test(s)) return 'sneaker';
  if (/bottle|flask|serum|perfume|tumbler|drink/.test(s)) return 'bottle';
  if (/hoodie|shirt|tee|jacket|hat|cap|apparel|merch|bag/.test(s)) return 'merch';
  return 'emblem';
}

export function createProductStage(container, opts = {}) {
  if (!container) return null;
  container.textContent = '';
  container.classList.add('wv-3d-host');

  const glCaps = detectSoftwareGl();
  if (glCaps.noWebgl) {
    const fb = document.createElement('div');
    fb.className = 'wv-3d-fallback';
    fb.textContent = '3D preview unavailable on this device';
    container.append(fb);
    return { setModel() {}, setFinish() {}, setPreset() {}, setExploded() {}, setAutoSpin() {}, setTheme() {}, applySync() {}, dispose() {} };
  }

  const isSoftwareGl = glCaps.software;
  const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const canvas = document.createElement('canvas');
  canvas.className = 'wv-3d-canvas';
  canvas.setAttribute('aria-label', 'Interactive 3D product preview');
  container.append(canvas);

  // Subtle top part callout badge (solid surface, zero backdrop-filter over canvas)
  const callout = document.createElement('div');
  callout.className = 'wv-3d-callout';
  callout.hidden = true;
  callout.innerHTML = '<b></b><span></span>';
  container.append(callout);

  // Compact bottom dock (zero backdrop-filter over WebGL canvas)
  const dock = document.createElement('div');
  dock.className = 'wv-3d-dock';
  dock.innerHTML = `
    <div class="wv-3d-group" role="group" aria-label="Camera angle">
      <button type="button" class="wv-3d-btn is-on" data-3d-preset="3/4">3/4</button>
      <button type="button" class="wv-3d-btn" data-3d-preset="front">Front</button>
      <button type="button" class="wv-3d-btn" data-3d-preset="side">Side</button>
    </div>
    <div class="wv-3d-group" role="group" aria-label="Finish">
      ${Object.entries(FINISHES).map(([id, f]) => `<button type="button" class="wv-3d-swatch${id === 'obsidian' ? ' is-on' : ''}" data-3d-finish="${id}" title="${f.label}" aria-label="${f.label} finish"><i style="background:#${f.body.toString(16).padStart(6, '0')}"></i></button>`).join('')}
    </div>
    <div class="wv-3d-group">
      <button type="button" class="wv-3d-btn" data-3d-explode aria-pressed="false">Explode</button>
      <button type="button" class="wv-3d-btn${reducedMotion ? '' : ' is-on'}" data-3d-spin aria-pressed="${String(!reducedMotion)}">Spin</button>
    </div>
  `;
  container.append(dock);

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: !isSoftwareGl,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = !isSoftwareGl;
  if (!isSoftwareGl) renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  scene.environmentIntensity = 1.0;

  const width = Math.max(240, container.clientWidth || 320);
  const height = Math.max(180, container.clientHeight || 220);
  renderer.setSize(width, height, false);

  const camera = new THREE.PerspectiveCamera(38, width / height, 0.1, 40);
  camera.position.set(...CAM_PRESETS['3/4'].pos);

  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableZoom = true;
  controls.minDistance = 1.8;
  controls.maxDistance = 5.4;
  controls.minPolarAngle = 0.25;
  controls.maxPolarAngle = Math.PI * 0.56;
  controls.enableDamping = !isSoftwareGl;
  controls.dampingFactor = 0.07;
  controls.autoRotate = !isSoftwareGl && !reducedMotion;
  controls.autoRotateSpeed = 1.35;
  controls.target.set(...CAM_PRESETS['3/4'].target);
  controls.update();

  // Studio Three-Point Lights + Contact Plane
  const hemi = new THREE.HemisphereLight(0xcbe2ff, 0x101726, 0.72);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xfff1dc, 2.15);
  keyLight.position.set(3.2, 4.4, 2.8);
  if (!isSoftwareGl) {
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.radius = 4;
    keyLight.shadow.bias = -0.0005;
  }
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x60a5fa, 1.15);
  rimLight.position.set(-3.0, 2.2, -2.6);
  scene.add(rimLight);

  const isLight = () => document.documentElement.dataset.theme === 'light';
  const groundMat = new THREE.MeshStandardMaterial({
    color: isLight() ? 0xdbe3ef : 0x0b1224,
    roughness: 0.75,
    metalness: 0.15,
    transparent: true,
    opacity: isLight() ? 0.52 : 0.65,
  });
  const ground = new THREE.Mesh(new THREE.CircleGeometry(1.75, 48), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.78;
  ground.receiveShadow = !isSoftwareGl;
  scene.add(ground);

  const root = new THREE.Group();
  scene.add(root);

  const materials = {
    body: new THREE.MeshStandardMaterial({ color: FINISHES.obsidian.body, roughness: 0.34, metalness: 0.72 }),
    metal: new THREE.MeshStandardMaterial({ color: FINISHES.obsidian.metal, roughness: 0.22, metalness: 0.90 }),
    accent: new THREE.MeshStandardMaterial({ color: FINISHES.obsidian.accent, roughness: 0.28, metalness: 0.55, emissive: new THREE.Color(FINISHES.obsidian.accent), emissiveIntensity: 0.18 }),
    matte: new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.84, metalness: 0.08 }),
    glass: isSoftwareGl
      ? new THREE.MeshStandardMaterial({ color: 0xe0f2fe, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.36 })
      : new THREE.MeshPhysicalMaterial({ color: 0xeef6ff, roughness: 0.06, metalness: 0.05, transmission: 0.72, ior: 1.5, thickness: 0.18, transparent: true }),
  };

  let explodeTargets = [];
  let exploded = false;
  let explodeProgress = 0;
  let camGoal = null;
  let viewerInteracted = false;
  let selectedMesh = null;
  let selectedRestoreMat = null;
  let disposed = false;
  let rafId = 0;
  let currentFinish = 'obsidian';
  let currentKind = normalizeKind(opts.model, opts.title || '');
  const _vecA = new THREE.Vector3();
  const _vecB = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  function addPart(parent, mesh, explodeOffset = [0, 0, 0], partName = '', partDetail = '') {
    mesh.castShadow = !isSoftwareGl;
    mesh.receiveShadow = !isSoftwareGl;
    mesh.userData.basePos = mesh.position.clone();
    mesh.userData.expOffset = new THREE.Vector3(...explodeOffset);
    mesh.userData.partName = partName || 'Component';
    mesh.userData.partDetail = partDetail || 'Precision finished element';
    mesh.userData.baseMat = mesh.material;
    parent.add(mesh);
    explodeTargets.push(mesh);
    return mesh;
  }

  function clearSelection() {
    if (selectedMesh && selectedRestoreMat) {
      if (selectedMesh.material && selectedMesh.material !== selectedRestoreMat) {
        selectedMesh.material.dispose();
      }
      selectedMesh.material = selectedRestoreMat;
    }
    selectedMesh = null;
    selectedRestoreMat = null;
    callout.hidden = true;
  }

  function selectPart(mesh) {
    if (!mesh || !mesh.userData?.partName) {
      clearSelection();
      opts.onPartSelect?.(null);
      return;
    }
    if (selectedMesh === mesh) {
      clearSelection();
      opts.onPartSelect?.(null);
      if (isSoftwareGl) renderFrame();
      return;
    }
    clearSelection();
    selectedMesh = mesh;
    selectedRestoreMat = mesh.userData.baseMat || mesh.material;
    const hl = selectedRestoreMat.clone();
    if (hl.emissive) {
      hl.emissive.setHex(FINISHES[currentFinish]?.accent || 0x3b82f6);
      hl.emissiveIntensity = 0.38;
    }
    mesh.material = hl;
    callout.hidden = false;
    callout.querySelector('b').textContent = mesh.userData.partName;
    callout.querySelector('span').textContent = mesh.userData.partDetail;
    opts.onPartSelect?.({ name: mesh.userData.partName, detail: mesh.userData.partDetail });
    if (isSoftwareGl) renderFrame();
  }

  function clearGroup(g) {
    clearSelection();
    while (g.children.length) {
      const child = g.children[0];
      g.remove(child);
      if (child.geometry) child.geometry.dispose();
    }
    explodeTargets = [];
  }

  function buildWatch() {
    clearGroup(root);
    const bodyCase = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.54, 0.18, 40), materials.metal);
    bodyCase.rotation.x = Math.PI / 2;
    addPart(root, bodyCase, [0, 0, -0.25], 'Chassis Housing', '316L brushed alloy case');
    const bezel = new THREE.Mesh(new THREE.TorusGeometry(0.54, 0.055, 18, 48), materials.body);
    bezel.position.z = 0.09;
    addPart(root, bezel, [0, 0, 0.35], 'Tachymeter Bezel', 'Precision-milled outer ring');
    const dial = new THREE.Mesh(new THREE.CylinderGeometry(0.49, 0.49, 0.03, 40), materials.matte);
    dial.rotation.x = Math.PI / 2; dial.position.z = 0.08;
    addPart(root, dial, [0, 0, 0.15], 'Sunburst Dial', 'Matte contrast watch face');
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.12, 16), materials.accent);
    crown.rotation.z = Math.PI / 2; crown.position.set(0.61, 0, 0);
    addPart(root, crown, [0.35, 0, 0], 'Fluted Crown', 'Tactile detent adjustment stem');
    const crystal = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.48, 0.025, 36), materials.glass);
    crystal.rotation.x = Math.PI / 2; crystal.position.z = 0.14;
    addPart(root, crystal, [0, 0, 0.65], 'Sapphire Crystal', 'Anti-reflective domed glass');
    const hHand = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.24, 0.02), materials.metal);
    hHand.position.set(0.04, 0.08, 0.105); hHand.rotation.z = -0.35;
    addPart(root, hHand, [0, 0.05, 0.32], 'Luminova Hands', 'Balanced alloy time indicators');
    const mHand = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.34, 0.02), materials.accent);
    mHand.position.set(-0.08, 0.1, 0.112); mHand.rotation.z = 0.65;
    addPart(root, mHand, [0, 0.05, 0.42], 'Chrono Sweeper', 'Accent-tipped sweep hand');
    const strapTop = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.62, 0.08), materials.matte);
    strapTop.position.set(0, 0.72, -0.05); strapTop.rotation.x = 0.22;
    addPart(root, strapTop, [0, 0.32, 0], 'Quick-Release Strap', 'Contoured elastomeric weave');
    const strapBot = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.62, 0.08), materials.matte);
    strapBot.position.set(0, -0.72, -0.05); strapBot.rotation.x = -0.22;
    addPart(root, strapBot, [0, -0.32, 0], 'Lower Clasp Band', 'Micro-adjust pin strap');
    root.position.y = 0.08;
  }

  function buildHeadphones() {
    clearGroup(root);
    const arch = new THREE.Mesh(new THREE.TorusGeometry(0.66, 0.065, 16, 48, Math.PI), materials.body);
    arch.position.y = 0.24;
    addPart(root, arch, [0, 0.38, 0], 'Spring Steel Band', 'Lightweight structural bridge');
    const pad = new THREE.Mesh(new THREE.TorusGeometry(0.60, 0.045, 12, 36, Math.PI * 0.78), materials.matte);
    pad.position.y = 0.24; pad.rotation.z = Math.PI * 0.11;
    addPart(root, pad, [0, 0.22, 0], 'Cushion Bridge', 'Pressure-relief mesh pad');
    for (const s of [-1, 1]) {
      const sideLabel = s < 0 ? 'Left' : 'Right';
      const yoke = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.36, 12), materials.metal);
      yoke.position.set(s * 0.66, 0.08, 0);
      addPart(root, yoke, [s * 0.22, 0.08, 0], `${sideLabel} Anodized Yoke`, 'Articulated gimbal slider');
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.24, 0.18, 32), materials.body);
      cup.rotation.z = Math.PI / 2; cup.position.set(s * 0.56, -0.18, 0);
      addPart(root, cup, [s * 0.38, 0, 0], `${sideLabel} Acoustic Shell`, 'Damped planar driver chamber');
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.022, 12, 32), materials.accent);
      ring.rotation.y = Math.PI / 2; ring.position.set(s * 0.65, -0.18, 0);
      addPart(root, ring, [s * 0.54, 0, 0], 'ANC Trim Ring', 'Beamforming mic accent bezel');
      const cushion = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.068, 16, 32), materials.matte);
      cushion.rotation.y = Math.PI / 2; cushion.position.set(s * 0.45, -0.18, 0);
      addPart(root, cushion, [s * 0.14, 0, 0], 'Memory Ear Cushion', 'Acoustic seal protein leather');
    }
    root.position.y = 0.06;
  }

  function buildSpeaker() {
    clearGroup(root);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(0.84, 1.18, 0.72), materials.body);
    addPart(root, cab, [0, 0, -0.18], 'Acoustic Cabinet', 'Resonance-damped enclosure');
    const baffle = new THREE.Mesh(new THREE.BoxGeometry(0.76, 1.10, 0.06), materials.matte);
    baffle.position.z = 0.36;
    addPart(root, baffle, [0, 0, 0.22], 'Front Baffle', 'Waveguide acoustic faceplate');
    const wooferRing = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.032, 16, 40), materials.metal);
    wooferRing.position.set(0, -0.18, 0.40);
    addPart(root, wooferRing, [0, 0, 0.45], 'Machined Surround', 'Cast alloy driver basket');
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.12, 32, 1, true), materials.accent);
    cone.rotation.x = -Math.PI / 2; cone.position.set(0, -0.18, 0.36);
    addPart(root, cone, [0, 0, 0.34], 'Long-Throw Woofer', 'High-excursion composite cone');
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.075, 20, 14), materials.matte);
    cap.position.set(0, -0.18, 0.38);
    addPart(root, cap, [0, 0, 0.52], 'Phase Dust Cap', 'High-velocity dispersion dome');
    const tweeter = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.05, 28), materials.metal);
    tweeter.rotation.x = Math.PI / 2; tweeter.position.set(0, 0.28, 0.39);
    addPart(root, tweeter, [0, 0, 0.42], 'Silk Dome Tweeter', 'Wide-dispersion waveguide');
    for (const [fx, fz] of [[-0.32, 0.26], [0.32, 0.26], [-0.32, -0.26], [0.32, -0.26]]) {
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.07, 0.07, 16), materials.metal);
      foot.position.set(fx, -0.63, fz);
      addPart(root, foot, [0, -0.22, 0], 'Isolation Foot', 'Decoupled elastomer pad');
    }
    root.position.y = 0.04;
  }

  function buildMerch() {
    clearGroup(root);
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.44, 0.96, 24), materials.body);
    torso.scale.set(1.08, 1, 0.58);
    addPart(root, torso, [0, 0, 0], '480gsm Heavy Fleece', 'Drop-shoulder combed cotton');
    const pocket = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.26, 0.09), materials.matte);
    pocket.position.set(0, -0.22, 0.25);
    addPart(root, pocket, [0, -0.08, 0.35], 'Reinforced Pocket', 'Double-stitched front pouch');
    const emblem = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), materials.accent);
    emblem.position.set(0.18, 0.18, 0.28); emblem.scale.z = 0.35;
    addPart(root, emblem, [0, 0.05, 0.42], 'Chest Crest', 'High-density raised embroidery');
    const hood = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.095, 16, 28, Math.PI * 1.45), materials.body);
    hood.position.set(0, 0.54, -0.04); hood.rotation.set(0.42, 0, -Math.PI * 0.22);
    addPart(root, hood, [0, 0.32, -0.14], 'Structured Hood', 'Double-lined architectural hood');
    for (const s of [-1, 1]) {
      const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.11, 0.72, 18), materials.body);
      sleeve.position.set(s * 0.62, 0.08, 0); sleeve.rotation.z = s * 0.42;
      addPart(root, sleeve, [s * 0.32, 0.08, 0], 'Tailored Sleeve', 'Relaxed articulated cut');
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.115, 0.09, 18), materials.accent);
      cuff.position.set(s * 0.77, -0.24, 0); cuff.rotation.z = s * 0.42;
      addPart(root, cuff, [s * 0.44, -0.12, 0], 'Ribbed Trim Cuff', '2x2 heavyweight rib knit');
    }
    root.position.y = 0.06;
  }

  function buildSneaker() {
    clearGroup(root);
    const outsole = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.14, 0.48), materials.matte);
    outsole.position.set(0, -0.44, 0);
    addPart(root, outsole, [0, -0.28, 0], 'Traction Outsole', 'High-grip herringbone rubber');
    const midsole = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.18, 0.45), materials.metal);
    midsole.position.set(0, -0.28, 0);
    addPart(root, midsole, [0, -0.12, 0], 'Nitrogen Midsole', 'Responsive sculpted foam core');
    const upper = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.34, 0.41), materials.body);
    upper.position.set(-0.04, -0.02, 0);
    addPart(root, upper, [0, 0.12, 0], 'Knit Upper', 'Breathable engineered mesh');
    const heel = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.23, 0.42, 20), materials.accent);
    heel.position.set(-0.42, 0.02, 0);
    addPart(root, heel, [-0.28, 0.14, 0], 'Heel Stabilizer', 'Molded TPU lockdown counter');
    const tongue = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.28, 0.32), materials.matte);
    tongue.position.set(0.08, 0.18, 0); tongue.rotation.z = -0.35;
    addPart(root, tongue, [0.1, 0.34, 0], 'Gusseted Tongue', 'Padded lace pressure shield');
    root.position.y = 0.12;
  }

  function buildBottle() {
    clearGroup(root);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.40, 0.14, 36), materials.metal);
    base.position.y = -0.56;
    addPart(root, base, [0, -0.26, 0], 'Weighted Foot', 'Machined stainless pedestal');
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.92, 36), materials.glass);
    body.position.y = -0.02;
    addPart(root, body, [0, 0, 0], 'Flint Glass Vessel', 'UV-shielded thick-wall flask');
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.72, 28), materials.accent);
    core.position.y = -0.05;
    addPart(root, core, [0, 0.04, 0.28], 'Active Core', 'Signature infused formulation');
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 0.16, 28), materials.body);
    neck.position.y = 0.50;
    addPart(root, neck, [0, 0.22, 0], 'Precision Collar', 'Anodized crimp seal');
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.24, 28), materials.body);
    cap.position.y = 0.70;
    addPart(root, cap, [0, 0.46, 0], 'Magnetic Cap', 'Self-aligning weighted closure');
    root.position.y = 0.02;
  }

  function buildCamera() {
    clearGroup(root);
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.68, 0.38), materials.body);
    body.position.set(0, -0.04, -0.10);
    addPart(root, body, [0, 0, -0.22], 'Magnesium Chassis', 'Weather-sealed alloy body');
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.66, 20), materials.matte);
    grip.position.set(0.45, -0.04, 0.06);
    addPart(root, grip, [0.26, 0, 0.14], 'Textured Grip', 'Ergonomic elastomer palm grip');
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.29, 0.42, 36), materials.metal);
    barrel.rotation.x = Math.PI / 2; barrel.position.set(-0.08, -0.04, 0.28);
    addPart(root, barrel, [0, 0, 0.26], 'Prime Lens Barrel', 'De-clicked anodized focus ring');
    const glass = new THREE.Mesh(new THREE.SphereGeometry(0.23, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.45), materials.glass);
    glass.rotation.x = Math.PI / 2; glass.position.set(-0.08, -0.04, 0.42);
    addPart(root, glass, [0, 0, 0.54], 'Aspherical Element', 'Multi-coated F1.4 front glass');
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.02, 12, 36), materials.accent);
    ring.position.set(-0.08, -0.04, 0.36);
    addPart(root, ring, [0, 0, 0.42], 'Cinema Trim Ring', 'Signature optics collar');
    const dial = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.09, 24), materials.metal);
    dial.position.set(0.32, 0.34, -0.08);
    addPart(root, dial, [0, 0.28, 0], 'Shutter Speed Dial', 'Knurled aluminum top control');
    root.position.y = 0.04;
  }

  function buildConsole() {
    clearGroup(root);
    const deck = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.54, 0.16), materials.body);
    addPart(root, deck, [0, 0, -0.14], 'Unibody Frame', 'Thermal-vented handheld chassis');
    const screen = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.42, 0.04), materials.matte);
    screen.position.z = 0.08;
    addPart(root, screen, [0, 0, 0.26], 'OLED Display', '120Hz HDR anti-glare panel');
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.03, 0.02), materials.accent);
    strip.position.set(0, -0.24, 0.09);
    addPart(root, strip, [0, -0.16, 0.34], 'Telemetry Bar', 'Dynamic ambient status LED');
    for (const s of [-1, 1]) {
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.06, 0.08, 24), materials.metal);
      stick.rotation.x = Math.PI / 2; stick.position.set(s * 0.48, 0.06, 0.11);
      addPart(root, stick, [s * 0.24, 0.04, 0.22], 'Hall-Effect Stick', 'Zero-drift magnetic thumbstick');
    }
    root.position.y = 0.06;
  }

  function buildRing() {
    clearGroup(root);
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.48, 0.11, 24, 60), materials.metal);
    band.rotation.x = 0.35;
    addPart(root, band, [0, -0.08, 0], 'Comfort-Fit Band', 'Hand-polished precious alloy');
    const core = new THREE.Mesh(new THREE.TorusGeometry(0.48, 0.055, 16, 48), materials.body);
    core.rotation.x = 0.35;
    addPart(root, core, [0, -0.18, -0.12], 'Inlay Sleeve', 'Scratch-resistant ceramic core');
    const stone = new THREE.Mesh(new THREE.OctahedronGeometry(0.18, 0), materials.glass);
    stone.position.set(0, 0.48, 0.18);
    addPart(root, stone, [0, 0.34, 0.18], 'Step-Cut Crown', 'Precision-faceted centerpiece');
    const bezel = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.12, 0.12, 8), materials.accent);
    bezel.position.set(0, 0.39, 0.14); bezel.rotation.x = -0.35;
    addPart(root, bezel, [0, 0.22, 0.12], 'Four-Prong Setting', 'Flush gallery mount');
    root.position.y = 0.04;
  }

  function buildEmblem() {
    clearGroup(root);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.54, 0.64, 0.16, 36), materials.matte);
    base.position.y = -0.58;
    addPart(root, base, [0, -0.25, 0], 'Display Plinth', 'Weighted anodized edition base');
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.44, 0.14, 32), materials.metal);
    collar.position.y = -0.43;
    addPart(root, collar, [0, -0.12, 0], 'Machined Collar', 'Stepped metal mounting neck');
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.38, 1), materials.accent);
    core.position.y = 0.12;
    addPart(root, core, [0, 0.16, 0], 'Prismatic Core', 'Refractive collector center');
    const shell = new THREE.Mesh(new THREE.OctahedronGeometry(0.52, 0), materials.glass);
    shell.position.y = 0.12;
    addPart(root, shell, [0, 0.24, 0.14], 'Crystal Cage', 'Faceted optical outer shell');
    const r1 = new THREE.Mesh(new THREE.TorusGeometry(0.68, 0.025, 12, 48), materials.metal);
    r1.position.y = 0.12; r1.rotation.set(0.55, 0.3, 0);
    addPart(root, r1, [-0.22, 0.16, 0], 'Outer Gimbal', 'Orbital alloy balance ring');
    const r2 = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.022, 12, 44), materials.body);
    r2.position.y = 0.12; r2.rotation.set(-0.6, 0.45, 0.3);
    addPart(root, r2, [0.22, 0.16, 0], 'Inner Axis', 'Stabilizer accent loop');
    root.position.y = 0.08;
  }

  const BUILDERS = {
    watch: buildWatch,
    headphones: buildHeadphones,
    speaker: buildSpeaker,
    merch: buildMerch,
    sneaker: buildSneaker,
    bottle: buildBottle,
    camera: buildCamera,
    console: buildConsole,
    ring: buildRing,
    emblem: buildEmblem,
  };

  function renderFrame() {
    if (disposed) return;
    renderer.render(scene, camera);
  }

  function afterDraw(cb) {
    if (!isSoftwareGl) {
      rafId = requestAnimationFrame(cb);
      return;
    }
    const gl = renderer.getContext();
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const st = gl.clientWaitSync(sync, 0, 0);
        if (st === gl.ALREADY_SIGNALED || st === gl.CONDITION_SATISFIED) {
          gl.deleteSync(sync);
          setTimeout(cb, 80);
        } else {
          setTimeout(poll, 32);
        }
      };
      poll();
    } else {
      setTimeout(cb, 80);
    }
  }

  let lastTs = performance.now();
  function tick() {
    if (disposed) return;
    const now = performance.now();
    const dt = Math.min(0.08, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;

    // Explode animation
    const targetExp = exploded ? 1 : 0;
    if (Math.abs(explodeProgress - targetExp) > 0.002) {
      explodeProgress = THREE.MathUtils.damp(explodeProgress, targetExp, 7, dt);
      for (const m of explodeTargets) {
        m.position.copy(m.userData.basePos).addScaledVector(m.userData.expOffset, explodeProgress);
      }
    }

    // Smooth camera preset glide
    if (camGoal) {
      _vecA.set(...camGoal.pos);
      _vecB.set(...camGoal.target);
      camera.position.lerp(_vecA, Math.min(1, dt * 8));
      controls.target.lerp(_vecB, Math.min(1, dt * 8));
      if (camera.position.distanceTo(_vecA) < 0.02) camGoal = null;
    }

    controls.update();
    renderFrame();
    afterDraw(tick);
  }

  function setModel(kind, title = '') {
    const next = normalizeKind(kind, title);
    if (currentKind === next && root.children.length) return;
    currentKind = next;
    BUILDERS[next]();
    explodeProgress = exploded ? 1 : 0;
    for (const m of explodeTargets) {
      m.position.copy(m.userData.basePos).addScaledVector(m.userData.expOffset, explodeProgress);
    }
    if (isSoftwareGl) renderFrame();
  }

  function setFinish(id) {
    const norm = normalizeFinish(id);
    const f = FINISHES[norm] || FINISHES.obsidian;
    currentFinish = norm;
    materials.body.color.setHex(f.body);
    materials.body.roughness = f.rough;
    materials.body.metalness = f.metalness;
    materials.metal.color.setHex(f.metal);
    materials.accent.color.setHex(f.accent);
    materials.accent.emissive.setHex(f.accent);
    dock.querySelectorAll('[data-3d-finish]').forEach((b) => b.classList.toggle('is-on', b.dataset['3dFinish'] === currentFinish));
    if (isSoftwareGl) renderFrame();
  }

  function setPreset(name) {
    const key = CAM_PRESETS[name] ? name : '3/4';
    const p = CAM_PRESETS[key];
    camGoal = p;
    dock.querySelectorAll('[data-3d-preset]').forEach((b) => b.classList.toggle('is-on', b.dataset['3dPreset'] === key));
    if (isSoftwareGl) {
      camera.position.set(...p.pos);
      controls.target.set(...p.target);
      controls.update();
      camGoal = null;
      renderFrame();
    }
  }

  function setExploded(on) {
    exploded = !!on;
    const btn = dock.querySelector('[data-3d-explode]');
    if (btn) {
      btn.classList.toggle('is-on', exploded);
      btn.setAttribute('aria-pressed', String(exploded));
    }
    if (isSoftwareGl) {
      explodeProgress = exploded ? 1 : 0;
      for (const m of explodeTargets) {
        m.position.copy(m.userData.basePos).addScaledVector(m.userData.expOffset, explodeProgress);
      }
      renderFrame();
    }
  }

  function setAutoSpin(on) {
    const active = !!on && !isSoftwareGl && !reducedMotion;
    controls.autoRotate = active;
    const btn = dock.querySelector('[data-3d-spin]');
    if (btn) {
      btn.classList.toggle('is-on', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function setTheme(theme) {
    const light = theme === 'light';
    groundMat.color.setHex(light ? 0xdbe3ef : 0x0b1224);
    groundMat.opacity = light ? 0.52 : 0.65;
    if (isSoftwareGl) renderFrame();
  }

  // Track user orbit/interaction so host sync doesn't fight viewer inspection unless forced
  controls.addEventListener('start', () => {
    camGoal = null;
    if (!viewerInteracted) {
      viewerInteracted = true;
      opts.onViewerOrbit?.(true);
    }
  });

  // Tap/click raycaster to inspect individual parts without stealing orbit drags
  let downX = 0, downY = 0;
  canvas.addEventListener('pointerdown', (e) => { downX = e.clientX; downY = e.clientY; });
  canvas.addEventListener('pointerup', (e) => {
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(root.children, false);
    selectPart(hits[0]?.object || null);
  });

  dock.addEventListener('click', (e) => {
    const presetBtn = e.target.closest('[data-3d-preset]');
    if (presetBtn) {
      viewerInteracted = false;
      opts.onViewerOrbit?.(false);
      return setPreset(presetBtn.dataset['3dPreset']);
    }
    const finBtn = e.target.closest('[data-3d-finish]');
    if (finBtn) return setFinish(finBtn.dataset['3dFinish']);
    if (e.target.closest('[data-3d-explode]')) return setExploded(!exploded);
    if (e.target.closest('[data-3d-spin]')) return setAutoSpin(!controls.autoRotate);
  });

  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); cancelAnimationFrame(rafId); });
  canvas.addEventListener('webglcontextrestored', () => { renderFrame(); afterDraw(tick); });

  let roRaf = 0;
  const ro = new ResizeObserver(() => {
    if (disposed || roRaf) return;
    roRaf = requestAnimationFrame(() => {
      roRaf = 0;
      if (disposed) return;
      const w = Math.max(220, container.clientWidth || 320);
      const h = Math.max(170, container.clientHeight || 220);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      if (isSoftwareGl) renderFrame();
    });
  });
  ro.observe(container);

  setModel(currentKind, opts.title || '');
  if (opts.finish) setFinish(opts.finish);
  if (isSoftwareGl) renderFrame();
  else afterDraw(tick);

  return {
    setModel,
    setFinish,
    setPreset,
    setExploded,
    setAutoSpin,
    setTheme,
    applySync(msg = {}) {
      const mKind = msg.model || (msg.preset && !CAM_PRESETS[msg.preset] ? msg.preset : null);
      if (mKind || msg.title) setModel(mKind || msg.model, msg.title || '');
      if (msg.finish) setFinish(msg.finish);
      if (typeof msg.exploded === 'boolean') setExploded(msg.exploded);
      const spin = msg.autoSpin !== undefined ? msg.autoSpin : msg.spin;
      if (typeof spin === 'boolean') setAutoSpin(spin);
      const cam = msg.camPreset || (msg.preset && CAM_PRESETS[msg.preset] ? msg.preset : null);
      if (msg.forceSync) {
        viewerInteracted = false;
        opts.onViewerOrbit?.(false);
        setPreset(cam || '3/4');
      } else if (cam && !viewerInteracted) {
        setPreset(cam);
      }
      if (msg.highlightPart) {
        const match = root.children.find((m) => m.userData?.partName === msg.highlightPart);
        if (match) selectPart(match);
      }
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      clearSelection();
      ro.disconnect();
      controls.dispose();
      clearGroup(root);
      ground.geometry.dispose();
      ground.material.dispose();
      Object.values(materials).forEach((m) => m.dispose());
      envTex.dispose();
      pmrem.dispose();
      renderer.dispose();
    },
  };
}
