import * as THREE from 'three';

function detectSoftwareGl(gl) {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const ren = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '') : '';
    const ven = ext ? String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || '') : '';
    return /llvmpipe|swiftshader|software|mesa offscreen|basic render/i.test(`${ven} ${ren}`);
  } catch {
    return false;
  }
}

function readThemeState() {
  const dark = document.documentElement.getAttribute('data-theme') !== 'light';
  let accent = '#3b82f6';
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    if (/^#[0-9a-f]{6}$/i.test(raw)) accent = raw;
  } catch {}
  return { dark, accent };
}

/**
 * Analytical SDF rounded-square frosted glass pane shader:
 * - True 3D perspective & damped rotation in Three.js camera space
 * - Smooth per-pane optical DOF softness (`uBlur`) so deeper panes softly defocus
 * - Directional specular glass rim highlight + subtle translucent glass fill
 */
function createGlassPaneMaterial({
  size,
  radius,
  blur,
  fillAlpha,
  rimAlpha,
  rimDir,
  tintTop,
  tintBot,
  rimColor,
  dark,
}) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uSize: { value: new THREE.Vector2(size[0], size[1]) },
      uRadius: { value: radius },
      uBlur: { value: blur },
      uFillAlpha: { value: fillAlpha },
      uRimAlpha: { value: rimAlpha },
      uRimDir: { value: new THREE.Vector2(rimDir[0], rimDir[1]).normalize() },
      uTintTop: { value: new THREE.Color(tintTop) },
      uTintBot: { value: new THREE.Color(tintBot) },
      uRimColor: { value: new THREE.Color(rimColor) },
      uDark: { value: dark ? 1.0 : 0.0 },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec2 uSize;
      uniform float uRadius;
      uniform float uBlur;
      uniform float uFillAlpha;
      uniform float uRimAlpha;
      uniform vec2 uRimDir;
      uniform vec3 uTintTop;
      uniform vec3 uTintBot;
      uniform vec3 uRimColor;
      uniform float uDark;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      float sdRoundedBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + r;
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
      }

      void main() {
        // Local coordinates in world units centered at (0, 0)
        vec2 halfSize = uSize * 0.5;
        vec2 p = (vUv - 0.5) * uSize;
        // Inset by margin so outer optical DOF glow never clips at quad bounds
        vec2 innerHalf = max(vec2(0.1), halfSize - vec2(uBlur * 2.2 + 0.06));
        float d = sdRoundedBox(p, innerHalf, uRadius);

        float edgeSoft = max(0.012, uBlur);
        float fillMask = 1.0 - smoothstep(-edgeSoft * 0.45, edgeSoft, d);

        // Directional sheen gradient across the glass surface
        vec2 nPos = p / max(innerHalf, vec2(0.001));
        float gradT = clamp(0.5 - nPos.y * 0.45 + nPos.x * 0.22, 0.0, 1.0);
        vec3 fillCol = mix(uTintBot, uTintTop, gradT);

        // Gentle fresnel & studio reflection sheen
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - abs(dot(normalize(vWorldNormal), viewDir)), 2.2);
        fillCol += uRimColor * (0.10 * gradT + 0.16 * fresnel);

        // Crisp beveled rim highlight weighted smoothly toward uRimDir
        float rimWidth = mix(0.018, 0.095, clamp(uBlur * 6.5, 0.0, 1.0));
        float rimBand = exp(-pow(d / rimWidth, 2.0));
        float dirWeight = clamp(0.46 + 0.54 * dot(normalize(nPos + vec2(1e-4)), uRimDir), 0.16, 1.0);
        float rim = rimBand * uRimAlpha * dirWeight;

        float alpha = fillMask * uFillAlpha * (0.72 + 0.28 * gradT) + rim;
        vec3 col = mix(fillCol, uRimColor, clamp(rim / max(alpha, 0.001), 0.0, 0.92));

        if (alpha < 0.002) discard;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
      }
    `,
  });
}

/**
 * Full-viewport 3D frosted-glass landing backdrop (`canvas.hero3d` inside `.backdrop`):
 * Calm deep midnight-navy/cobalt/indigo ambient shader + 3 translucent beveled rounded-square
 * glass panes floating gently in 3D space with optical depth-of-field edge softness.
 */
export function startHero3D(opts = {}) {
  if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 900px)')?.matches) return null;
  const backdrop = opts.container || document.querySelector('.backdrop');
  if (!backdrop) return null;
  if (backdrop.querySelector('canvas.hero3d')) return null;

  let probeCtx = null;
  try {
    const probe = document.createElement('canvas');
    probeCtx = probe.getContext('webgl2') || probe.getContext('webgl');
  } catch {}
  if (!probeCtx) return null;

  const isSoftwareGl = detectSoftwareGl(probeCtx);
  try { probeCtx.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}

  let renderer = null;
  let canvas = null;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      alpha: false,
      powerPreference: isSoftwareGl ? 'low-power' : 'high-performance',
    });
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = false;

    canvas = renderer.domElement;
    canvas.className = 'hero3d';
    canvas.setAttribute('aria-hidden', 'true');
    backdrop.prepend(canvas);

    const scene = new THREE.Scene();
    let theme = readThemeState();
    const bgColor = new THREE.Color(theme.dark ? 0x060a14 : 0xf4f7fc);
    scene.background = bgColor;

    const camera = new THREE.PerspectiveCamera(40, window.innerWidth / Math.max(1, window.innerHeight), 0.5, 48);
    camera.position.set(0, 0, 10.0);

  // 1. Smooth Velvety Midnight Navy / Cobalt / Indigo Backdrop Shader
  const atmoUniforms = {
    uTime: { value: 0 },
    uPointer: { value: new THREE.Vector2(0, 0) },
    uScroll: { value: 0 },
    uAccent: { value: new THREE.Color(theme.accent) },
    uBg: { value: new THREE.Color(theme.dark ? 0x060a14 : 0xf4f7fc) },
    uDark: { value: theme.dark ? 1.0 : 0.0 },
  };
  const skyGeo = new THREE.PlaneGeometry(56, 34, 1, 1);
  const skyMat = new THREE.ShaderMaterial({
    uniforms: atmoUniforms,
    depthWrite: false,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec2 uPointer;
      uniform float uScroll;
      uniform vec3 uAccent;
      uniform vec3 uBg;
      uniform float uDark;
      varying vec2 vUv;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      void main() {
        vec2 uv = vUv;
        float driftX = sin(uTime * 0.18) * 0.035 + uPointer.x * 0.025;
        float driftY = cos(uTime * 0.14) * 0.025 - uPointer.y * 0.02 - uScroll * 0.06;

        // Upper-center sapphire glow & soft center-bottom hero light
        vec2 c1 = vec2(0.44 + driftX, 0.78 + driftY);
        vec2 c2 = vec2(0.50 - driftX * 0.5, 0.34 + driftY * 0.6);
        vec2 c3 = vec2(0.86 - driftX * 0.7, 0.52 - driftY * 0.5);

        float g1 = exp(-dot((uv - c1) * vec2(1.15, 1.65), (uv - c1) * vec2(1.15, 1.65)) * 2.5);
        float g2 = exp(-dot((uv - c2) * vec2(1.35, 1.8), (uv - c2) * vec2(1.35, 1.8)) * 3.0);
        float g3 = exp(-dot((uv - c3) * vec2(1.4, 1.4), (uv - c3) * vec2(1.4, 1.4)) * 2.8);

        float dither = (hash21(gl_FragCoord.xy) - 0.5) * 0.006;

        if (uDark > 0.5) {
          vec3 baseNavy = vec3(0.024, 0.039, 0.082);
          vec3 sapphire = mix(vec3(0.067, 0.135, 0.295), uAccent * 0.42, 0.32);
          vec3 cobalt = mix(vec3(0.082, 0.165, 0.360), uAccent * 0.5, 0.28);
          vec3 indigo = vec3(0.115, 0.095, 0.265);
          float vignette = smoothstep(1.15, 0.18, length((uv - 0.5) * vec2(0.95, 1.1)));

          vec3 col = baseNavy;
          col = mix(col, sapphire, g1 * 0.88);
          col = mix(col, cobalt, g2 * 0.62);
          col += indigo * (g3 * 0.38);
          col = mix(vec3(0.020, 0.031, 0.067), col, vignette);
          col += dither;
          gl_FragColor = vec4(max(col, 0.0), 1.0);
        } else {
          vec3 baseLight = vec3(0.955, 0.968, 0.992);
          vec3 skyTint = mix(vec3(0.84, 0.90, 0.99), uAccent, 0.18);
          vec3 violetTint = vec3(0.91, 0.89, 0.99);
          vec3 col = baseLight;
          col = mix(col, skyTint, (g1 * 0.55 + g2 * 0.38));
          col = mix(col, violetTint, g3 * 0.28);
          col += dither;
          gl_FragColor = vec4(col, 1.0);
        }
      }
    `,
  });
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.position.set(0, 0, -14);
  scene.add(skyMesh);

  // 2. Three Calm Translucent Beveled Rounded-Square 3D Glass Panels
  const panesGroup = new THREE.Group();
  scene.add(panesGroup);

  const paneConfigs = [
    // Top-left large tilted rounded-square glass pane
    {
      size: [4.2, 4.4],
      radius: 0.64,
      blur: 0.018,
      fillAlpha: theme.dark ? 0.18 : 0.34,
      rimAlpha: theme.dark ? 0.34 : 0.55,
      rimDir: [0.85, -0.55],
      tintTop: theme.dark ? 0x3b5998 : 0xffffff,
      tintBot: theme.dark ? 0x162447 : 0xdbeafe,
      rimColor: theme.dark ? 0x93c5fd : 0xffffff,
      pos: [-6.5, 2.25, -2.0],
      rot: [0.10, 0.22, -0.18],
      floatAmp: [0.06, 0.12],
      floatSpeed: 0.36,
      phase: 0.4,
    },
    // Mid-right large frosted glass rounded-square pane
    {
      size: [4.4, 4.6],
      radius: 0.72,
      blur: 0.016,
      fillAlpha: theme.dark ? 0.19 : 0.36,
      rimAlpha: theme.dark ? 0.40 : 0.62,
      rimDir: [-0.75, 0.75],
      tintTop: theme.dark ? 0x4f569c : 0xffffff,
      tintBot: theme.dark ? 0x1b2048 : 0xe0e7ff,
      rimColor: theme.dark ? 0xa5b4fc : 0xffffff,
      pos: [6.7, -0.35, -1.6],
      rot: [-0.08, -0.26, -0.14],
      floatAmp: [0.07, 0.14],
      floatSpeed: 0.31,
      phase: 2.1,
    },
    // Bottom-left deeper out-of-focus bokeh glass square
    {
      size: [2.7, 2.8],
      radius: 0.54,
      blur: 0.095,
      fillAlpha: theme.dark ? 0.12 : 0.24,
      rimAlpha: theme.dark ? 0.16 : 0.30,
      rimDir: [0.7, 0.8],
      tintTop: theme.dark ? 0x2f4376 : 0xffffff,
      tintBot: theme.dark ? 0x111a34 : 0xe2e8f0,
      rimColor: theme.dark ? 0x64748b : 0xffffff,
      pos: [-5.1, -3.55, -4.4],
      rot: [0.16, 0.18, 0.22],
      floatAmp: [0.05, 0.10],
      floatSpeed: 0.28,
      phase: 4.0,
    },
  ];

  const paneMeshes = [];
  for (const cfg of paneConfigs) {
    const geo = new THREE.PlaneGeometry(cfg.size[0], cfg.size[1], 1, 1);
    const mat = createGlassPaneMaterial({ ...cfg, dark: theme.dark });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
    mesh.rotation.set(cfg.rot[0], cfg.rot[1], cfg.rot[2]);
    mesh.userData = {
      cfg,
      basePos: mesh.position.clone(),
      baseRot: mesh.rotation.clone(),
    };
    paneMeshes.push(mesh);
    panesGroup.add(mesh);
  }

  // Lifecycle state declared BEFORE applySize / syncTheme / kick
  let disposed = false;
  let rafId = 0;
  let resizeRaf = 0;
  let contextLost = false;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  const scrollState = { y: 0, ty: 0 };
  const tStart = performance.now();
  const camTarget = new THREE.Vector3(0, 0, 10.0);
  const lookTarget = new THREE.Vector3(0, 0, -2.5);

  function renderOnce() {
    renderer.render(scene, camera);
  }

  function syncTheme() {
    theme = readThemeState();
    bgColor.setHex(theme.dark ? 0x060a14 : 0xf4f7fc);
    scene.background.copy(bgColor);
    atmoUniforms.uAccent.value.set(theme.accent);
    atmoUniforms.uBg.value.copy(bgColor);
    atmoUniforms.uDark.value = theme.dark ? 1.0 : 0.0;

    for (let i = 0; i < paneMeshes.length; i++) {
      const m = paneMeshes[i];
      const u = m.material.uniforms;
      u.uDark.value = theme.dark ? 1.0 : 0.0;
      if (i === 0) {
        u.uFillAlpha.value = theme.dark ? 0.18 : 0.34;
        u.uRimAlpha.value = theme.dark ? 0.34 : 0.55;
        u.uTintTop.value.setHex(theme.dark ? 0x3b5998 : 0xffffff);
        u.uTintBot.value.setHex(theme.dark ? 0x162447 : 0xdbeafe);
        u.uRimColor.value.setHex(theme.dark ? 0x93c5fd : 0xffffff);
      } else if (i === 1) {
        u.uFillAlpha.value = theme.dark ? 0.19 : 0.36;
        u.uRimAlpha.value = theme.dark ? 0.40 : 0.62;
        u.uTintTop.value.setHex(theme.dark ? 0x4f569c : 0xffffff);
        u.uTintBot.value.setHex(theme.dark ? 0x1b2048 : 0xe0e7ff);
        u.uRimColor.value.setHex(theme.dark ? 0xa5b4fc : 0xffffff);
      } else {
        u.uFillAlpha.value = theme.dark ? 0.12 : 0.24;
        u.uRimAlpha.value = theme.dark ? 0.16 : 0.30;
        u.uTintTop.value.setHex(theme.dark ? 0x2f4376 : 0xffffff);
        u.uTintBot.value.setHex(theme.dark ? 0x111a34 : 0xe2e8f0);
        u.uRimColor.value.setHex(theme.dark ? 0x64748b : 0xffffff);
      }
    }

    if (still.matches) renderOnce();
    else kick();
  }

  function applySize() {
    resizeRaf = 0;
    if (disposed) return;
    const w = Math.max(320, window.innerWidth || 1280);
    const h = Math.max(240, window.innerHeight || 720);
    const dpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    const aspect = w / h;

    renderer.setPixelRatio(dpr);
    camera.aspect = aspect;
    camera.updateProjectionMatrix();

    if (aspect < 1.0) {
      const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
      const s = THREE.MathUtils.clamp(aspect * 1.12, 0.56, 0.90);
      for (let i = 0; i < paneMeshes.length; i++) {
        const m = paneMeshes[i];
        const { cfg, basePos } = m.userData;
        const halfH = (10.0 - cfg.pos[2]) * tanHalfFov;
        const halfW = halfH * aspect;
        m.scale.setScalar(s);
        if (i === 0) basePos.set(-halfW * 0.86, halfH * 0.58, cfg.pos[2]);
        else if (i === 1) basePos.set(halfW * 0.90, -halfH * 0.08, cfg.pos[2]);
        else basePos.set(-halfW * 0.70, -halfH * 0.68, cfg.pos[2]);
      }
      panesGroup.scale.set(1, 1, 1);
    } else {
      for (const m of paneMeshes) {
        m.scale.setScalar(1);
        m.userData.basePos.set(m.userData.cfg.pos[0], m.userData.cfg.pos[1], m.userData.cfg.pos[2]);
      }
      const edgeScale = Math.max(0.58, Math.min(1.22, aspect / 1.75));
      panesGroup.scale.x = edgeScale;
      panesGroup.scale.y = 1.0;
    }
    renderer.setSize(w, h, false);
    renderOnce();
  }
  function scheduleResize() {
    if (!resizeRaf && !disposed) resizeRaf = requestAnimationFrame(applySize);
  }
  applySize();
  backdrop.classList.add('gl');
  window.addEventListener('resize', scheduleResize, { passive: true });
  window.addEventListener('orientationchange', scheduleResize, { passive: true });

  const onPointerMove = (e) => {
    if (!document.body.classList.contains('pre')) return;
    pointer.tx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
    pointer.ty = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
  };
  window.addEventListener('pointermove', onPointerMove, { passive: true });

  const onScroll = () => {
    scrollState.ty = Math.min(1, Math.max(0, window.scrollY / Math.max(1, window.innerHeight)));
  };
  window.addEventListener('scroll', onScroll, { passive: true });

  const afterDraw = () => {
    if (!isSoftwareGl) return Promise.resolve();
    const gl = renderer.getContext();
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      return new Promise((resolve) => {
        setTimeout(() => {
          try {
            if (sync) gl.deleteSync(sync);
          } catch {}
          resolve();
        }, 80);
      });
    }
    return new Promise((resolve) => setTimeout(resolve, 80));
  };

  const onContextLost = (ev) => {
    ev.preventDefault();
    contextLost = true;
  };
  const onContextRestored = () => {
    contextLost = false;
    kick();
  };
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  const accentObserver = new MutationObserver(syncTheme);
  accentObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });

  const bodyObserver = new MutationObserver(() => {
    if (!document.body.classList.contains('pre')) {
      dispose();
    }
  });
  bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  let lastNow = performance.now();
  async function renderFrame(now) {
    rafId = 0;
    if (disposed || contextLost || !document.body.classList.contains('pre') || document.hidden) return;
    const dt = Math.min(0.06, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    const t = still.matches ? 0 : (now - tStart) / 1000;

    pointer.x = THREE.MathUtils.damp(pointer.x, pointer.tx, 4.2, dt);
    pointer.y = THREE.MathUtils.damp(pointer.y, pointer.ty, 4.2, dt);
    scrollState.y = THREE.MathUtils.damp(scrollState.y, scrollState.ty, 4.8, dt);

    atmoUniforms.uTime.value = t;
    atmoUniforms.uPointer.value.set(pointer.x, pointer.y);
    atmoUniforms.uScroll.value = scrollState.y;

    const ambientX = still.matches ? 0 : Math.sin(t * 0.14) * 0.09;
    const ambientY = still.matches ? 0 : Math.cos(t * 0.11) * 0.06;
    camTarget.set(
      pointer.x * 0.28 + ambientX,
      -pointer.y * 0.20 + ambientY - scrollState.y * 0.45,
      10.0 - scrollState.y * 0.65,
    );
    camera.position.lerp(camTarget, Math.min(1, dt * 4.2));
    camera.lookAt(lookTarget);

    for (const mesh of paneMeshes) {
      const { cfg, basePos, baseRot } = mesh.userData;
      const ph = cfg.phase;
      mesh.position.x = basePos.x + Math.cos(t * (cfg.floatSpeed * 0.8) + ph) * cfg.floatAmp[0];
      mesh.position.y = basePos.y + Math.sin(t * cfg.floatSpeed + ph) * cfg.floatAmp[1];
      mesh.rotation.x = baseRot.x + Math.sin(t * 0.28 + ph) * 0.03 + pointer.y * 0.045;
      mesh.rotation.y = baseRot.y + Math.cos(t * 0.24 + ph) * 0.035 + pointer.x * 0.055;
      mesh.rotation.z = baseRot.z + Math.sin(t * 0.18 + ph) * 0.018;
      mesh.material.uniforms.uTime.value = t;
    }

    renderOnce();
    await afterDraw();

    if (!disposed && !still.matches && document.body.classList.contains('pre') && !document.hidden) {
      rafId = requestAnimationFrame(renderFrame);
    }
  }

  function kick() {
    if (!disposed && !rafId && document.body.classList.contains('pre') && !document.hidden) {
      rafId = requestAnimationFrame(renderFrame);
    }
  }

  const onVis = () => kick();
  document.addEventListener('visibilitychange', onVis);
  still.addEventListener?.('change', onVis);
  kick();

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    accentObserver.disconnect();
    bodyObserver.disconnect();
    document.removeEventListener('visibilitychange', onVis);
    still.removeEventListener?.('change', onVis);
    window.removeEventListener('resize', scheduleResize);
    window.removeEventListener('orientationchange', scheduleResize);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('scroll', onScroll);
    canvas.removeEventListener('webglcontextlost', onContextLost);
    canvas.removeEventListener('webglcontextrestored', onContextRestored);
    scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => m.dispose?.());
      }
    });
    renderer.dispose();
    backdrop.classList.remove('gl');
    canvas.remove();
  }

    return { dispose };
  } catch (err) {
    console.warn('[hero3d] WebGL fallback to CSS glass panes:', err);
    backdrop.classList.remove('gl');
    try { renderer?.dispose?.(); } catch {}
    try { canvas?.remove(); } catch {}
    return null;
  }
}

/**
 * Interactive landing studio mockup animation:
 * live chat messages glide in, $10 super chats trigger stage alerts & emoji bursts,
 * Sam AI types answers live with a blinking cursor, viewer count ticks, and speakers alternate.
 */
export function startLandingPreview() {
  const win = document.querySelector('.hz-win');
  const feed = document.querySelector('.hz-feed');
  if (!win || !feed || win.dataset.hzRunning === '1') return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  win.dataset.hzRunning = '1';

  const POOL = [
    { n: 'Dev', h: 20, t: 'What camera is that?' },
    { n: 'Ana', h: 200, t: 'Hi from Lisbon 👋' },
    { n: 'Kai', h: 300, t: 'The new layout looks so clean' },
    { n: 'Jason', h: 140, t: 'Love this format!', paid: '$10' },
    { ai: 1, t: 'A Sony ZV-E10. Link’s on screen.' },
    { n: 'Lena', h: 260, t: '🔥🔥🔥' },
    { n: 'Marco', h: 40, t: 'Watching from Austin 🤠' },
    { n: 'Noah', h: 170, t: '@Sam can we get the slides after?' },
    { ai: 1, t: 'Yes. They go out by email right after the show.' },
    { n: 'Zoe', h: 330, t: 'Best setup I’ve seen on a stream', paid: '$5' },
    { n: 'Omar', h: 90, t: 'First time here, this is great' },
    { n: 'Kai', h: 300, t: 'gg 👏' },
  ];
  const REACT = ['❤️', '🔥', '👏', '😂', '🎉', '💙'];
  const stage = document.querySelector('.hz-stage');
  const floats = document.querySelector('.hz-floats');
  const views = document.querySelector('.hz-views');
  const typing = document.querySelector('.hz-typing');
  const tiles = [...document.querySelectorAll('.hz-tile')];

  let i = 0;
  let visible = true;
  let count = 1284;
  let first = true;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const running = () => visible && !document.hidden && document.body.classList.contains('pre') && !document.documentElement.classList.contains('booting');
  const el = (tag, cls, txt) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  };
  const drop = (node, ms) => setTimeout(() => node.remove(), ms);

  function bubble(m) {
    const li = el('div', 'hz-msg in' + (m.paid ? ' paid' : '') + (m.ai ? ' ai' : ''));
    const av = el('span', 'hz-mav' + (m.ai ? ' orb' : ''), m.ai ? '' : m.n[0]);
    if (!m.ai) av.style.setProperty('--h', String(m.h));
    const body = el('div');
    const name = el('b', '', m.ai ? 'Sam ' : m.n + ' ');
    if (m.paid || m.ai) name.append(el('em', '', m.ai ? 'AI' : m.paid));
    body.append(name, el('p', '', m.t));
    li.append(av, body);
    return li;
  }

  function push(li) {
    feed.append(li);
    const h = li.offsetHeight;
    li.animate([{ height: '0px', marginTop: '-8px' }, { height: h + 'px', marginTop: '0px' }], {
      duration: 380,
      easing: 'cubic-bezier(.2,.8,.2,1)',
    });
    while (feed.children.length > 8) feed.firstElementChild.remove();
  }

  function spawnFloat(n = 1) {
    if (!floats) return;
    for (let k = 0; k < n; k++) {
      const f = el('span', 'hz-float', REACT[Math.floor(Math.random() * REACT.length)]);
      f.style.setProperty('--dx', (Math.random() * -90 - 10).toFixed(0) + 'px');
      f.style.setProperty('--r', (Math.random() * 40 - 20).toFixed(0) + 'deg');
      f.style.setProperty('--t', (2.4 + Math.random() * 1.2).toFixed(2) + 's');
      f.style.right = (5 + Math.random() * 6).toFixed(1) + '%';
      f.style.animationDelay = (k * 0.12).toFixed(2) + 's';
      floats.append(f);
      drop(f, 4200);
    }
  }

  function alertPaid(m) {
    if (!stage) return;
    const t = el('div', 'hz-toast');
    t.append(el('b', '', m.paid), document.createTextNode(`${m.n} sent a super chat`));
    stage.append(t);
    drop(t, 3300);
  }

  async function say(m) {
    if (m.ai) {
      if (typing) typing.hidden = false;
      const li = bubble({ ...m, t: '' });
      const p = li.querySelector('p');
      const dots = el('span', 'hz-dots');
      dots.append(el('i'), el('i'), el('i'));
      p.replaceChildren(dots);
      push(li);
      await sleep(1100);
      if (typing) typing.hidden = true;
      const txt = document.createTextNode('');
      const cur = el('span', 'cur');
      p.replaceChildren(txt, cur);
      for (const ch of m.t) {
        txt.data += ch;
        await sleep(22);
      }
      await sleep(500);
      cur.remove();
      return;
    }
    push(bubble(m));
    if (m.paid) {
      alertPaid(m);
      spawnFloat(5);
    } else if (/🔥|👏|👋|🤠/u.test(m.t)) {
      spawnFloat(2);
    }
  }

  async function loop() {
    for (;;) {
      if (!running()) {
        await sleep(500);
        continue;
      }
      if (first) {
        first = false;
        i = 5;
        await sleep(900);
      }
      const m = POOL[i++ % POOL.length];
      await say(m);
      if (Math.random() < 0.55) spawnFloat(1 + Math.floor(Math.random() * 2));
      if (views && Math.random() < 0.6) {
        count += 1 + Math.floor(Math.random() * 9);
        views.textContent = count.toLocaleString('en-US');
        views.classList.remove('tick');
        void views.offsetWidth;
        views.classList.add('tick');
      }
      if (i % 3 === 0) tiles.forEach((t) => t.classList.toggle('talk'));
      await sleep(i <= 7 ? 1100 : 1600 + Math.random() * 900);
    }
  }

  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
  }).observe(win);
  loop();
}

export function tiltPreview() {
  const art = document.querySelector('.land-art');
  const win = document.querySelector('.land-art .hz-win');
  if (!win || matchMedia('(prefers-reduced-motion: reduce)').matches || matchMedia('(hover: none)').matches) return;
  let raf = 0;
  let tx = 0;
  let ty = 0;
  let x = 0;
  let y = 0;
  const step = () => {
    x += (tx - x) * 0.08;
    y += (ty - y) * 0.08;
    win.style.setProperty('--rx', (y * -5.2).toFixed(2) + 'deg');
    win.style.setProperty('--ry', (x * 7.2).toFixed(2) + 'deg');
    win.style.setProperty('--gx', (50 + x * 32).toFixed(1) + '%');
    win.style.setProperty('--gy', (38 + y * 30).toFixed(1) + '%');
    if (art) {
      art.style.setProperty('--px', x.toFixed(3));
      art.style.setProperty('--py', y.toFixed(3));
    }
    raf = Math.abs(tx - x) + Math.abs(ty - y) > 0.002 ? requestAnimationFrame(step) : 0;
  };
  addEventListener(
    'pointermove',
    (e) => {
      if (!document.body.classList.contains('pre')) return;
      tx = e.clientX / innerWidth - 0.5;
      ty = e.clientY / innerHeight - 0.5;
      if (!raf) raf = requestAnimationFrame(step);
    },
    { passive: true },
  );
}
