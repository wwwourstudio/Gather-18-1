// The WGSL shader pack, run in headless Chrome against SwiftShader.
//
// Every numeric check compares the GPU's answer with a CPU reference written in plain JS right
// here, so a shader that compiles but computes the wrong thing still fails.
//
// WebGPU is only exposed on a real origin, so this suite serves tests/pages/ and public/ from its
// own tiny static server rather than borrowing the studio's.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const CHROME = process.env.PW_CHROME || '/opt/pw-browsers/chromium';
const GPU_ARGS = [
  '--no-sandbox',
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-webgpu-adapter=swiftshader',
  '--use-angle=swiftshader',
  '--disable-vulkan-surface',
];

let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wgsl': 'text/plain', '.css': 'text/css', '.cube': 'text/plain' };

/** Serve tests/pages at / and public/shaders at /shaders. */
function serve() {
  const server = http.createServer((req, res) => {
    const url = (req.url || '/').split('?')[0];
    if (url === '/favicon.ico') { res.writeHead(204).end(); return; }
    const rel = url === '/' ? '/shaders.html' : url;
    const file = rel.startsWith('/shaders/')
      ? path.join(ROOT, 'public', rel)
      : path.join(ROOT, 'tests', 'pages', rel);
    if (!file.startsWith(path.join(ROOT, 'public')) && !file.startsWith(path.join(ROOT, 'tests', 'pages'))) {
      res.writeHead(403).end('no');
      return;
    }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ server, port: server.address().port })));
}

// ---------------------------------------------------------------- CPU references
// Plain JS, written from the same specification as the WGSL. Nothing is shared with the shader, so
// agreement between the two is evidence rather than a tautology.

const PQ = { m1: 2610 / 16384, m2: (2523 / 4096) * 128, c1: 3424 / 4096, c2: (2413 / 4096) * 32, c3: (2392 / 4096) * 32 };
const powSafe = (b, e) => Math.pow(Math.max(b, 0), e);
const EPS = 1e-6;

function pqToNits(e) {
  const ep = powSafe(Math.min(Math.max(e, 0), 1), 1 / PQ.m2);
  const num = Math.max(ep - PQ.c1, 0);
  const den = Math.max(PQ.c2 - PQ.c3 * ep, EPS);
  return powSafe(num / den, 1 / PQ.m1) * 10000;
}
function nitsToPq(l) {
  const y = powSafe(Math.min(Math.max(l, 0), 10000) / 10000, PQ.m1);
  const num = PQ.c1 + PQ.c2 * y;
  const den = Math.max(1 + PQ.c3 * y, EPS);
  return Math.min(Math.max(powSafe(num / den, PQ.m2), 0), 1);
}
function hlgToScene(e) {
  const v = Math.min(Math.max(e, 0), 1);
  if (v <= 0.5) return (v * v) / 3;
  return (Math.exp((v - 0.55991073) / 0.17883277) + 0.28466892) / 12;
}
function bt2020ToBt709(c) {
  return [
    c[0] * 1.6604910 + c[1] * -0.5876411 + c[2] * -0.0728499,
    c[0] * -0.1245505 + c[1] * 1.1328999 + c[2] * -0.0083494,
    c[0] * -0.0181508 + c[1] * -0.1005789 + c[2] * 1.1187297,
  ];
}
function eetf(e, lwPq, maxLumPq) {
  const denom = Math.max(lwPq, EPS);
  const e1 = Math.min(Math.max(e / denom, 0), 1);
  const maxLum = Math.min(Math.max(maxLumPq / denom, 0), 1);
  const ks = 1.5 * maxLum - 0.5;
  let e2 = e1;
  if (e1 > ks && ks < 1) {
    const t = Math.min(Math.max((e1 - ks) / Math.max(1 - ks, EPS), 0), 1);
    const t2 = t * t, t3 = t2 * t;
    e2 = (2 * t3 - 3 * t2 + 1) * ks + (t3 - 2 * t2 + t) * (1 - ks) + (-2 * t3 + 3 * t2) * maxLum;
  }
  return Math.min(Math.max(e2 * denom, 0), 1);
}
function gamutFit(c) {
  const l = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  const lo = Math.min(c[0], c[1], c[2]);
  const hi = Math.max(c[0], c[1], c[2]);
  let t = 0;
  if (lo < 0) t = Math.max(t, -lo / Math.max(l - lo, EPS));
  if (hi > 1) t = Math.max(t, (hi - 1) / Math.max(hi - l, EPS));
  t = Math.min(Math.max(t, 0), 1);
  return c.map((v) => Math.min(Math.max(v + (l - v) * t, 0), 1));
}
function srgbEncode(c) {
  const v = Math.min(Math.max(c, 0), 1);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * powSafe(v, 1 / 2.4) - 0.055;
}

/** The whole tone map, on one RGB triplet in [0,1]. Returns [r,g,b] in [0,1]. */
function tonemapRef(rgb, p = {}) {
  const mode = p.mode === 'hlg' ? 1 : 0;
  const peak = Math.max(p.sourcePeakNits ?? 1000, 1);
  const target = Math.max(p.targetNits ?? 203, 1);
  const strength = Math.min(Math.max(p.strength ?? 1, 0), 1);
  const diffuse = p.diffuseWhiteNits ?? 0;
  const signal = rgb.map((c) => Math.min(Math.max(c, 0), 1));

  let lin2020;
  if (mode === 0) {
    lin2020 = signal.map(pqToNits);
  } else {
    const scene = signal.map(hlgToScene);
    const ys = scene[0] * 0.2627 + scene[1] * 0.6780 + scene[2] * 0.0593;
    const ootf = 1000 * powSafe(ys, 1.2 - 1);
    lin2020 = scene.map((c) => c * ootf);
  }
  const lin709 = bt2020ToBt709(lin2020);
  const m = Math.max(lin709[0], lin709[1], lin709[2]);
  let scale = 1;
  if (m > EPS) scale = pqToNits(eetf(nitsToPq(m), nitsToPq(peak), nitsToPq(target))) / m;
  const mapped = lin709.map((c) => c * scale);

  let sdr;
  if (diffuse > 0) {
    const dw = Math.max(diffuse, 1);
    const dwScale = pqToNits(eetf(nitsToPq(dw), nitsToPq(peak), nitsToPq(target)));
    const keep = dwScale > EPS ? dw / Math.max(dwScale, EPS) : 1;
    sdr = mapped.map((c) => (c * keep) / dw);
  } else {
    sdr = mapped.map((c) => c / target);
  }
  const encoded = gamutFit(sdr).map((c) => srgbEncode(c));
  return encoded.map((c, i) => Math.min(Math.max(signal[i] + (c - signal[i]) * strength, 0), 1));
}

/** The sharpen, on one pixel of an RGB image. `get(x,y)` returns [r,g,b] in [0,1], clamped at the edges. */
function sharpenRef(get, x, y, amount) {
  const a = Math.min(Math.max(amount, 0), 1);
  const c = get(x, y);
  if (a <= 0) return c;
  const n = get(x, y - 1), s = get(x, y + 1), w = get(x - 1, y), e = get(x + 1, y);
  const nw = get(x - 1, y - 1), ne = get(x + 1, y - 1), sw = get(x - 1, y + 1), se = get(x + 1, y + 1);
  const luma = (p) => p[0] * 0.2126 + p[1] * 0.7152 + p[2] * 0.0722;
  const around = [n, s, w, e, nw, ne, sw, se];
  let lo = luma(c), hi = luma(c);
  for (const p of around) { const l = luma(p); lo = Math.min(lo, l); hi = Math.max(hi, l); }
  const contrast = Math.max(hi - lo, 0);
  const smoothstep = (a0, b0, v) => { const t = Math.min(Math.max((v - a0) / (b0 - a0), 0), 1); return t * t * (3 - 2 * t); };
  const k = a * 0.6 * (1 - smoothstep(0.08, 0.45, contrast));
  const out = [0, 1, 2].map((i) => {
    const mean = (n[i] + s[i] + w[i] + e[i]) * 0.25;
    let v = c[i] + (c[i] - mean) * k;
    const mn = Math.min(...around.map((p) => p[i]));
    const mx = Math.max(...around.map((p) => p[i]));
    v = Math.min(Math.max(v, Math.min(mn, c[i])), Math.max(mx, c[i]));
    return Math.min(Math.max(v, 0), 1);
  });
  return out;
}

// ---------------------------------------------------------------- .cube fixtures

const cubeIdentity = (n) => {
  const out = [`TITLE "identity ${n}"`, `LUT_3D_SIZE ${n}`, 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0', ''];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    out.push(`${(r / (n - 1)).toFixed(6)} ${(g / (n - 1)).toFixed(6)} ${(b / (n - 1)).toFixed(6)}`);
  }
  return out.join('\n');
};
const cubeInvert = (n) => {
  const out = ['# an inverting look', `LUT_3D_SIZE ${n}`];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    out.push(`${(1 - r / (n - 1)).toFixed(6)} ${(1 - g / (n - 1)).toFixed(6)} ${(1 - b / (n - 1)).toFixed(6)}`);
  }
  return out.join('\n');
};
const cubeWarm = (n) => {
  const out = ['TITLE "warm"', '', '# comments and blank lines are allowed anywhere', `LUT_3D_SIZE ${n}`];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    out.push(`${Math.min(1, (r / (n - 1)) * 1.06).toFixed(6)} ${(g / (n - 1)).toFixed(6)} ${((b / (n - 1)) * 0.94).toFixed(6)}`);
  }
  return out.join('\n');
};

(async () => {
  const { server, port } = await serve();
  const BASE = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ ...(fs.existsSync(CHROME) ? { executablePath: CHROME } : {}), args: GPU_ARGS });
  const errs = [];
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });

  try {
    await page.goto(BASE + '/');
    await page.waitForFunction(() => window.__shaderPackReady === true, null, { timeout: 20000 });
    const gpu = await page.evaluate(async () => {
      try { const d = await window.__gpu(); return { ok: true, limits: d.limits.maxComputeWorkgroupSizeX }; }
      catch (e) { return { ok: false, why: String(e.message || e) }; }
    });
    check('WebGPU is available to the harness', gpu.ok, gpu.why || '');
    if (!gpu.ok) throw new Error(gpu.why);

    // ---- every shader in the pack compiles under Tint, with no errors
    const compiled = await page.evaluate(async (names) => {
      const device = await window.__gpu();
      const out = {};
      for (const n of names) {
        try { await window.__shaderPack.createModule(device, n); out[n] = 'ok'; }
        catch (e) { out[n] = String(e.message || e); }
      }
      return out;
    }, ['tonemap', 'lut3d', 'sharpen']);
    for (const [name, res] of Object.entries(compiled)) check(`${name}.wgsl compiles`, res === 'ok', res === 'ok' ? '' : res);

    // ---- tonemap: GPU against the CPU reference
    // 4,096 random inputs plus 64 edge cases, run as one 64x64 image.
    const inputs = [];
    let seed = 20261129;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const EDGE = [0, 1, 0.0001, 0.9999, 0.5, 0.5804, 0.7541, 0.0031308];
    for (let i = 0; i < 64; i++) {
      const a = EDGE[i % EDGE.length], b = EDGE[(i >> 3) % EDGE.length];
      inputs.push([a, b, EDGE[(i >> 1) % EDGE.length]]);
    }
    while (inputs.length < 4096) inputs.push([rnd(), rnd(), rnd()]);

    for (const mode of ['pq', 'hlg']) {
      const px = new Uint8Array(4096 * 4);
      for (let i = 0; i < 4096; i++) {
        px[i * 4] = Math.round(inputs[i][0] * 255);
        px[i * 4 + 1] = Math.round(inputs[i][1] * 255);
        px[i * 4 + 2] = Math.round(inputs[i][2] * 255);
        px[i * 4 + 3] = 255;
      }
      const got = await page.evaluate(async ({ bytes, mode }) => {
        const device = await window.__gpu();
        const P = window.__shaderPack;
        const src = P.createTextureFrom(device, new Uint8Array(bytes), 64, 64);
        const dst = device.createTexture({
          size: { width: 64, height: 64 }, format: 'rgba8unorm',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });
        await P.runTonemap(device, src.createView(), dst.createView(), { mode }, 'rgba8unorm');
        const out = await P.readTexture(device, dst, 64, 64);
        return Array.from(out);
      }, { bytes: Array.from(px), mode });

      let worst = 0, worstAt = -1, nan = 0;
      for (let i = 0; i < 4096; i++) {
        // The GPU sampled an 8-bit texture, so the reference starts from the same quantized value.
        const q = [px[i * 4] / 255, px[i * 4 + 1] / 255, px[i * 4 + 2] / 255];
        const ref = tonemapRef(q, { mode });
        for (let c = 0; c < 3; c++) {
          const g = got[i * 4 + c];
          if (!Number.isFinite(g)) { nan++; continue; }
          const d = Math.abs(g - Math.round(ref[c] * 255));
          if (d > worst) { worst = d; worstAt = i; }
        }
      }
      check(`tonemap ${mode.toUpperCase()} matches the CPU reference on 4,096 inputs (<= 2/255)`, worst <= 2 && nan === 0, `worst ${worst}/255 at sample ${worstAt}`);
    }

    // Monotonic in luminance: a PQ ramp never gets darker on the way up.
    const ramp = await page.evaluate(async () => {
      const device = await window.__gpu();
      const P = window.__shaderPack;
      const px = new Uint8Array(256 * 4);
      for (let i = 0; i < 256; i++) { px[i * 4] = i; px[i * 4 + 1] = i; px[i * 4 + 2] = i; px[i * 4 + 3] = 255; }
      const src = P.createTextureFrom(device, px, 256, 1);
      const dst = device.createTexture({ size: { width: 256, height: 1 }, format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      await P.runTonemap(device, src.createView(), dst.createView(), { mode: 'pq' }, 'rgba8unorm');
      const out = await P.readTexture(device, dst, 256, 1);
      return Array.from({ length: 256 }, (_, i) => out[i * 4]);
    });
    let drops = 0;
    for (let i = 1; i < ramp.length; i++) if (ramp[i] < ramp[i - 1]) drops++;
    check('tonemap is monotonic in luminance', drops === 0, `${drops} steps go backwards`);
    check('…and never returns NaN or a value out of range', ramp.every((v) => Number.isFinite(v) && v >= 0 && v <= 255));

    // PQ-encoded 203-nit grey lands on SDR white, with diffuse-white preservation on.
    const white = await page.evaluate(async ({ pqWhite }) => {
      const device = await window.__gpu();
      const P = window.__shaderPack;
      const v = Math.round(pqWhite * 255);
      const px = new Uint8Array([v, v, v, 255]);
      const src = P.createTextureFrom(device, px, 1, 1);
      const mk = () => device.createTexture({ size: { width: 1, height: 1 }, format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      const a = mk(), b = mk();
      await P.runTonemap(device, src.createView(), a.createView(), { mode: 'pq', diffuseWhiteNits: 203 }, 'rgba8unorm');
      await P.runTonemap(device, src.createView(), b.createView(), { mode: 'pq' }, 'rgba8unorm');
      return { withDiffuse: (await P.readTexture(device, a, 1, 1))[0], literal: (await P.readTexture(device, b, 1, 1))[0] };
    }, { pqWhite: nitsToPq(203) });
    check('PQ-encoded 203-nit grey maps to sRGB 1.0 with diffuse-white preservation (± 2/255)',
      Math.abs(white.withDiffuse - 255) <= 2, `${white.withDiffuse}/255`);
    check('…and the literal BT.2390 roll-off to a 203-nit target dims it instead, as the maths requires',
      white.literal < 245 && white.literal > 200, `${white.literal}/255 — see audit/shaders/REPORT.md`);

    // strength = 0 is an exact identity.
    const ident = await page.evaluate(async () => {
      const device = await window.__gpu();
      const P = window.__shaderPack;
      const px = new Uint8Array([10, 128, 240, 255, 0, 0, 0, 255, 255, 255, 255, 255, 77, 33, 199, 255]);
      const src = P.createTextureFrom(device, px, 2, 2);
      const dst = device.createTexture({ size: { width: 2, height: 2 }, format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      await P.runTonemap(device, src.createView(), dst.createView(), { mode: 'pq', strength: 0 }, 'rgba8unorm');
      return { out: Array.from(await P.readTexture(device, dst, 2, 2)), src: Array.from(px) };
    });
    check('tonemap at strength 0 returns the input untouched',
      ident.out.every((v, i) => Math.abs(v - ident.src[i]) <= 1), JSON.stringify(ident.out.slice(0, 8)));

    // ---- lut3d
    const lutRes = await page.evaluate(async ({ identityCube, invertCube }) => {
      const device = await window.__gpu();
      const P = window.__shaderPack;
      const px = new Uint8Array(64 * 4);
      for (let i = 0; i < 64; i++) { px[i * 4] = (i * 4) & 255; px[i * 4 + 1] = (255 - i * 4) & 255; px[i * 4 + 2] = (i * 11) & 255; px[i * 4 + 3] = 255; }
      const src = P.createTextureFrom(device, px, 8, 8);
      const run = async (cubeText) => {
        const lut = P.parseCube(cubeText);
        const tex = P.createLutTexture(device, lut);
        const dst = device.createTexture({ size: { width: 8, height: 8 }, format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
        await P.runLut3d(device, src.createView(), dst.createView(), tex, lut.size, 1, 'rgba8unorm');
        return Array.from(await P.readTexture(device, dst, 8, 8));
      };
      return { src: Array.from(px), identity: await run(identityCube), invert: await run(invertCube) };
    }, { identityCube: cubeIdentity(17), invertCube: cubeInvert(17) });

    let idWorst = 0, invWorst = 0;
    for (let i = 0; i < 64; i++) {
      for (let c = 0; c < 3; c++) {
        idWorst = Math.max(idWorst, Math.abs(lutRes.identity[i * 4 + c] - lutRes.src[i * 4 + c]));
        invWorst = Math.max(invWorst, Math.abs(lutRes.invert[i * 4 + c] - (255 - lutRes.src[i * 4 + c])));
      }
    }
    check('an identity LUT returns the input (<= 1/255)', idWorst <= 1, `worst ${idWorst}/255`);
    check('an inverting LUT matches 1 - c (<= 1/255)', invWorst <= 1, `worst ${invWorst}/255`);

    // ---- the .cube parser, on three good files and three broken ones
    const parsed = await page.evaluate(({ good, bad }) => {
      const P = window.__shaderPack;
      const okOut = good.map((t) => { try { const l = P.parseCube(t); return { size: l.size, title: l.title, n: l.data.length }; } catch (e) { return { err: String(e.message || e) }; } });
      const badOut = bad.map((t) => { try { P.parseCube(t); return null; } catch (e) { return String(e.message || e); } });
      return { okOut, badOut };
    }, {
      good: [cubeIdentity(17), cubeInvert(2), cubeWarm(8)],
      bad: [
        cubeIdentity(17).split('\n').slice(0, -5).join('\n'),        // too few rows
        'TITLE "x"\nLUT_1D_SIZE 32\n0 0 0\n1 1 1',                   // a 1D LUT
        'LUT_3D_SIZE 4\nDOMAIN_MIN 1 1 1\nDOMAIN_MAX 0 0 0\n' + Array(64).fill('0 0 0').join('\n'), // inverted domain
      ],
    });
    check('the .cube parser reads three well-formed files',
      parsed.okOut.every((r) => !r.err) && parsed.okOut[0].size === 17 && parsed.okOut[0].n === 17 * 17 * 17 * 4 && parsed.okOut[2].title === 'warm',
      JSON.stringify(parsed.okOut));
    check('…and rejects three broken ones, each with a reason',
      parsed.badOut.every((e) => typeof e === 'string' && e.length > 10), JSON.stringify(parsed.badOut));

    // ---- sharpen
    const sh = await page.evaluate(async () => {
      const device = await window.__gpu();
      const P = window.__shaderPack;
      const W = 32, H = 32;
      const mk = (fill) => { const p = new Uint8Array(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = fill(x, y); const i = (y * W + x) * 4; p[i] = v; p[i + 1] = v; p[i + 2] = v; p[i + 3] = 255; } return p; };
      const run = async (px, amount) => {
        const src = P.createTextureFrom(device, px, W, H);
        const dst = device.createTexture({ size: { width: W, height: H }, format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
        await P.runSharpen(device, src.createView(), dst.createView(), amount, W, H, 'rgba8unorm');
        return Array.from(await P.readTexture(device, dst, W, H));
      };
      const flat = mk(() => 128);
      const step = mk((x) => (x < 16 ? 40 : 210));
      // A smoothstep ramp: a straight line has zero Laplacian, so an unsharp kernel leaves it
      // alone by construction and would prove nothing. Curvature is what sharpening acts on.
      const soft = mk((x) => { const t = Math.min(1, Math.max(0, (x - 12) / 8)); return Math.round(40 + 170 * t * t * (3 - 2 * t)); });
      return {
        flat: await run(flat, 1), flatSrc: Array.from(flat),
        zero: await run(step, 0), stepSrc: Array.from(step),
        step: await run(step, 1),
        soft: await run(soft, 1), softSrc: Array.from(soft),
        W, H,
      };
    });
    const at = (buf, x, y) => buf[(y * sh.W + x) * 4];
    let flatWorst = 0;
    for (let i = 0; i < sh.W * sh.H; i++) flatWorst = Math.max(flatWorst, Math.abs(sh.flat[i * 4] - 128));
    check('a flat image comes back unchanged', flatWorst <= 1, `worst ${flatWorst}/255`);
    check('amount 0 is an exact identity', sh.zero.every((v, i) => Math.abs(v - sh.stepSrc[i]) <= 1));

    let overshoot = 0;
    for (let y = 2; y < sh.H - 2; y++) {
      for (let x = 2; x < sh.W - 2; x++) {
        const v = at(sh.step, x, y), s = at(sh.stepSrc, x, y);
        if (v > 210) overshoot = Math.max(overshoot, v - 210);
        if (v < 40) overshoot = Math.max(overshoot, 40 - v);
        if (Number.isNaN(v) || Number.isNaN(s)) overshoot = 999;
      }
    }
    check('a step edge gains no more than 4/255 of overshoot', overshoot <= 4, `worst ${overshoot}/255`);

    // How wide the transition is, measured the way a lens is: the distance over which the edge
    // climbs from 10% to 90% of its range. Sharpening pulls the toe down and the shoulder up, so
    // that distance shrinks. The gradient at the ramp's own inflection point would not move — the
    // Laplacian is zero there, so an unsharp kernel has nothing to act on.
    const riseWidth = (buf) => {
      const row = [];
      for (let x = 0; x < sh.W; x++) row.push(at(buf, x, 16));
      const lo = 40 + 0.1 * 170, hi = 40 + 0.9 * 170;
      const cross = (lvl) => {
        for (let x = 1; x < row.length; x++) {
          if (row[x - 1] < lvl && row[x] >= lvl) return x - 1 + (lvl - row[x - 1]) / Math.max(row[x] - row[x - 1], 1e-6);
        }
        return NaN;
      };
      return cross(hi) - cross(lo);
    };
    const widthBefore = riseWidth(sh.softSrc), widthAfter = riseWidth(sh.soft);
    check('a soft edge gets measurably steeper', widthAfter < widthBefore - 0.05, `10-90% rise ${widthBefore.toFixed(2)}px -> ${widthAfter.toFixed(2)}px`);

    // GPU against the CPU reference, pixel by pixel, on the soft edge.
    let shWorst = 0;
    const get = (x, y) => {
      const cx = Math.min(Math.max(x, 0), sh.W - 1), cy = Math.min(Math.max(y, 0), sh.H - 1);
      const i = (cy * sh.W + cx) * 4;
      return [sh.softSrc[i] / 255, sh.softSrc[i + 1] / 255, sh.softSrc[i + 2] / 255];
    };
    for (let y = 1; y < sh.H - 1; y++) {
      for (let x = 1; x < sh.W - 1; x++) {
        const ref = sharpenRef(get, x, y, 1);
        shWorst = Math.max(shWorst, Math.abs(at(sh.soft, x, y) - Math.round(ref[0] * 255)));
      }
    }
    check('sharpen matches the CPU reference (<= 2/255)', shWorst <= 2, `worst ${shWorst}/255`);

    // ---- nothing in the pack produces a NaN from hostile input
    const hostile = await page.evaluate(async () => {
      const device = await window.__gpu();
      const P = window.__shaderPack;
      const px = new Uint8Array([0, 0, 0, 0, 255, 255, 255, 255, 0, 255, 0, 128, 255, 0, 255, 0]);
      const src = P.createTextureFrom(device, px, 2, 2);
      const out = [];
      for (const params of [
        { mode: 'pq', sourcePeakNits: 0, targetNits: 0, strength: 1 },
        { mode: 'hlg', sourcePeakNits: 1e9, targetNits: 1e-9, strength: 1 },
        { mode: 'pq', sourcePeakNits: -100, targetNits: -5, strength: 2, diffuseWhiteNits: -1 },
      ]) {
        const dst = device.createTexture({ size: { width: 2, height: 2 }, format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
        await P.runTonemap(device, src.createView(), dst.createView(), params, 'rgba8unorm');
        out.push(Array.from(await P.readTexture(device, dst, 2, 2)));
      }
      return out;
    });
    check('zero, negative and enormous parameters still produce valid pixels',
      hostile.every((o) => o.every((v) => Number.isFinite(v) && v >= 0 && v <= 255)), JSON.stringify(hostile.map((o) => o.slice(0, 4))));

    // ---- motion_grid
    const motion = await page.evaluate(async () => {
      const device = await window.__gpu();
      const P = window.__shaderPack;
      const W = 256, H = 144;
      // A grey field with a bright square, moved between the two frames.
      const frame = (sx, sy) => {
        const px = new Uint8Array(W * H * 4).fill(255);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const inSq = x >= sx && x < sx + 32 && y >= sy && y < sy + 32;
          const v = inSq ? 240 : 40;
          px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255;
        }
        return px;
      };
      const a = P.createTextureFrom(device, frame(16, 16), W, H);   // old position
      const b = P.createTextureFrom(device, frame(160, 80), W, H);  // new position
      const out = P.createMotionBuffer(device);
      await P.runMotionGrid(device, b.createView(), a.createView(), out);
      const moved = Array.from(await P.readBuffer(device, out, P.MOTION_GRID.cells));
      await P.runMotionGrid(device, b.createView(), b.createView(), out);
      const still = Array.from(await P.readBuffer(device, out, P.MOTION_GRID.cells));
      return { moved, still, W, H, grid: P.MOTION_GRID };
    });
    const cellOf = (px, py, w, h, g) => Math.floor((py / h) * g.height) * g.width + Math.floor((px / w) * g.width);
    const oldCell = cellOf(16 + 16, 16 + 16, motion.W, motion.H, motion.grid);
    const newCell = cellOf(160 + 16, 80 + 16, motion.W, motion.H, motion.grid);
    const elsewhere = motion.moved.filter((v, i) => {
      // every cell the square did not touch in either frame
      const gx = i % motion.grid.width, gy = Math.floor(i / motion.grid.width);
      const x = (gx / motion.grid.width) * motion.W, y = (gy / motion.grid.height) * motion.H;
      const near = (sx, sy) => x >= sx - 8 && x < sx + 40 && y >= sy - 8 && y < sy + 40;
      return !near(16, 16) && !near(160, 80);
    });
    check('a moved square lights up the cells it left and the cells it reached',
      motion.moved[oldCell] > 0.2 && motion.moved[newCell] > 0.2,
      `old ${motion.moved[oldCell]?.toFixed(3)}, new ${motion.moved[newCell]?.toFixed(3)}`);
    check('…and nowhere else', elsewhere.every((v) => v < 0.01), `worst elsewhere ${Math.max(...elsewhere).toFixed(4)}`);
    check('two identical frames give an all-zero grid', motion.still.every((v) => v === 0), `worst ${Math.max(...motion.still)}`);

    // ---- template_match
    const match = await page.evaluate(async () => {
      const device = await window.__gpu();
      const P = window.__shaderPack;
      const W = 256, H = 256;
      // A frame with a distinctive pattern planted in a known region, and the same frame without it.
      const pattern = (x, y) => (Math.sin(x * 0.7) * Math.cos(y * 0.9) * 0.5 + 0.5);
      const mkFrame = (planted, bias = 0) => {
        const px = new Uint8Array(W * H * 4);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const inRegion = x >= 64 && x < 192 && y >= 32 && y < 96;
          let v = 0.25 + 0.1 * Math.sin(x * 0.05);          // quiet background
          if (inRegion) v = planted ? pattern(x - 64, y - 32) : 0.3 + 0.08 * Math.cos(y * 0.11);
          v = Math.min(1, Math.max(0, v + bias));
          const b8 = Math.round(v * 255);
          px[i] = b8; px[i + 1] = b8; px[i + 2] = b8; px[i + 3] = 255;
        }
        return px;
      };
      // The template's patch, built the way a real one would be: grab the region out of a reference
      // frame and box-average it down to 64 x 32, then normalize. Re-evaluating the analytic
      // function instead would point-sample a signal the shader averages, and the two would
      // disagree for reasons that have nothing to do with the shader.
      const refFrame = mkFrame(true);
      const raw = new Float32Array(P.PATCH.count);
      const cw = 128 / P.PATCH.width, ch = 64 / P.PATCH.height;
      for (let py = 0; py < P.PATCH.height; py++) for (let px2 = 0; px2 < P.PATCH.width; px2++) {
        let acc = 0, n = 0;
        for (let y = Math.floor(32 + py * ch); y < 32 + (py + 1) * ch; y++) {
          for (let x = Math.floor(64 + px2 * cw); x < 64 + (px2 + 1) * cw; x++) {
            const i = (y * W + x) * 4;
            acc += (refFrame[i] / 255) * 0.2126 + (refFrame[i + 1] / 255) * 0.7152 + (refFrame[i + 2] / 255) * 0.0722;
            n++;
          }
        }
        raw[py * P.PATCH.width + px2] = n ? acc / n : 0;
      }
      const patch = P.normalizePatch(raw);
      const flat = P.normalizePatch(new Float32Array(P.PATCH.count).fill(0.5));
      const region = { regionMin: [64 / W, 32 / H], regionMax: [192 / W, 96 / H] };
      const templates = [
        { ...region, meanRgb: [0.5, 0.5, 0.5], patch },
        { ...region, meanRgb: [0.5, 0.5, 0.5], patch: flat }, // zero variance on the template side
      ];
      const bufs = P.createTemplateBuffers(device, templates);
      const results = P.createMatchResultBuffer(device, bufs.count);
      const score = async (px) => {
        const tex = P.createTextureFrom(device, px, W, H);
        await P.runTemplateMatch(device, tex.createView(), bufs, results);
        return Array.from(await P.readBuffer(device, results, bufs.count * 2));
      };
      const hit = await score(mkFrame(true));
      const miss = await score(mkFrame(false));
      const brighter = await score(mkFrame(true, 0.18));

      // A flat region on the frame side: no variance to correlate with.
      const flatFrame = new Uint8Array(W * H * 4).fill(128);
      for (let i = 3; i < flatFrame.length; i += 4) flatFrame[i] = 255;
      const flatScore = await score(flatFrame);

      // The CPU reference: the same NCC, from the same samples, in plain JS.
      const cpu = (px) => {
        // A point at x falls in texel floor(x) — Math.round would pick the wrong one at exact
        // half-pixel positions, which is precisely where the shader's 2 x 2 taps land.
        const lum = (x, y) => {
          const cx = Math.min(Math.max(Math.floor(x), 0), W - 1), cy = Math.min(Math.max(Math.floor(y), 0), H - 1);
          const i = (cy * W + cx) * 4;
          return (px[i] / 255) * 0.2126 + (px[i + 1] / 255) * 0.7152 + (px[i + 2] / 255) * 0.0722;
        };
        let sx = 0, sxx = 0, sxt = 0;
        const n = P.PATCH.count;
        for (let py = 0; py < P.PATCH.height; py++) for (let px2 = 0; px2 < P.PATCH.width; px2++) {
          const bx = 64 + px2 * cw, by = 32 + py * ch;
          let v = 0;
          for (let j = 0; j < 2; j++) for (let i2 = 0; i2 < 2; i2++) v += lum(bx + (i2 + 0.5) * cw * 0.5, by + (j + 0.5) * ch * 0.5);
          v *= 0.25;
          const t = patch[py * P.PATCH.width + px2];
          sx += v; sxx += v * v; sxt += v * t;
        }
        const variance = Math.max(sxx - (sx * sx) / n, 0);
        const denom = Math.sqrt(n) * Math.sqrt(variance);
        return denom > 1e-6 ? Math.min(Math.max(sxt / denom, -1), 1) : 0;
      };
      return { hit, miss, brighter, flatScore, cpuHit: cpu(mkFrame(true)) };
    });
    check('a planted patch scores above 0.9 at its own region', match.hit[0] > 0.9, match.hit[0]?.toFixed(4));
    check('…the same region without it scores below 0.3', Math.abs(match.miss[0]) < 0.3, match.miss[0]?.toFixed(4));
    check('…and a brightness-shifted copy still scores above 0.9 (NCC is invariant to it)', match.brighter[0] > 0.9, match.brighter[0]?.toFixed(4));
    check('a flat region returns 0, not NaN', match.flatScore[0] === 0 && Number.isFinite(match.flatScore[0]), String(match.flatScore[0]));
    check('a zero-variance template returns 0, not NaN', match.flatScore[2] === 0 && Number.isFinite(match.hit[2]), `${match.hit[2]}, ${match.flatScore[2]}`);
    check('GPU scores match the CPU reference within 1e-3', Math.abs(match.hit[0] - match.cpuHit) < 1e-3, `gpu ${match.hit[0]?.toFixed(6)} vs cpu ${match.cpuHit?.toFixed(6)}`);
    check('colorDist comes back as a finite distance', Number.isFinite(match.hit[1]) && match.hit[1] >= 0, String(match.hit[1]));

    const uncaught = await page.evaluate(() => window.__gpuError || '');
    check('no uncaptured WebGPU error', !uncaught, uncaught);
  } catch (e) {
    check('the shaders suite ran', false, e.message);
    console.log(e.stack);
  }

  await browser.close();
  server.close();
  console.log('errors', JSON.stringify(errs));
  process.exit(ok ? 0 : 1);
})();
