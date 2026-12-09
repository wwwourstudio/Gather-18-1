import {
  MOTION_GRID,
  createFullscreenPipeline,
  createLutTexture,
  createMotionBuffer,
  identityLut,
  linearSampler,
  packKeyBlurParams,
  packLutParams,
  packSharpenParams,
  packTonemapParams,
  readBuffer,
  runMotionGrid,
  writeUniform,
} from './shaders/index.js';

function makeStyledLut(preset = 'studio') {
  const base = identityLut(16);
  if (preset === 'identity') return base;
  const out = new Float32Array(base.data.length);
  for (let i = 0; i < base.data.length; i += 4) {
    let r = base.data[i];
    let g = base.data[i + 1];
    let b = base.data[i + 2];
    if (preset === 'cinema') {
      const lum = r * 0.299 + g * 0.587 + b * 0.114;
      r = Math.min(1, Math.max(0, r + lum * 0.055 - (1 - lum) * 0.025));
      g = Math.min(1, Math.max(0, g + 0.008));
      b = Math.min(1, Math.max(0, b + (1 - lum) * 0.045 - lum * 0.025));
    } else if (preset === 'crisp') {
      const s = (v) => v * v * (3 - 2 * v);
      r = r * 0.72 + s(r) * 0.28;
      g = g * 0.72 + s(g) * 0.28;
      b = b * 0.72 + s(b) * 0.28;
    } else {
      const avg = (r + g + b) / 3;
      r = Math.min(1, Math.max(0, avg + (r - avg) * 1.12));
      g = Math.min(1, Math.max(0, avg + (g - avg) * 1.12));
      b = Math.min(1, Math.max(0, avg + (b - avg) * 1.12));
    }
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = 1;
  }
  return { title: preset, size: base.size, data: out, domainMin: [0, 0, 0], domainMax: [1, 1, 1] };
}

const BLIT_WGSL = /* wgsl */ `
struct VSOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VSOut {
  var pos = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var uv = array<vec2f, 3>(vec2f(0.0, 1.0), vec2f(2.0, 1.0), vec2f(0.0, -1.0));
  var out: VSOut;
  out.pos = vec4f(pos[vid], 0.0, 1.0);
  out.uv = uv[vid];
  return out;
}

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;

@fragment
fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  return textureSample(srcTex, samp, uv);
}
`;

export function createWebGpuStageProcessor() {
  let device = null;
  let ready = false;
  let busy = false;
  let width = 0;
  let height = 0;
  let texA = null;
  let texB = null;
  let prevTex = null;
  let hasPrev = false;
  let lutTex = null;
  let lutPresetLoaded = '';
  let tonemapPipe = null;
  let lutPipe = null;
  let sharpenPipe = null;
  let keyBlurPipe = null;
  let blitPipe = null;
  let motionBuf = null;
  let motionReading = false;
  let frameCounter = 0;
  let lastFrameMs = 0;
  let lastMotion = 0;
  let canvasFormat = 'bgra8unorm';
  let opts = {
    enabled: false,
    tonemap: true,
    lut: true,
    sharpen: false,
    keyBlurMode: 'none',
    lutPreset: 'studio',
    exposure: 1.05,
    lutStrength: 0.72,
    sharpenStrength: 0.35,
  };

  function destroyTextures() {
    for (const t of [texA, texB, prevTex]) {
      try { t?.destroy(); } catch {}
    }
    texA = null;
    texB = null;
    prevTex = null;
    hasPrev = false;
    width = 0;
    height = 0;
  }

  function ensureSize(w, h) {
    if (!device || (width === w && height === h && texA && texB && prevTex)) return;
    destroyTextures();
    width = w;
    height = h;
    const usage =
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_DST |
      GPUTextureUsage.COPY_SRC |
      GPUTextureUsage.RENDER_ATTACHMENT;
    texA = device.createTexture({ label: 'wgpu-a', size: [w, h, 1], format: 'rgba8unorm', usage });
    texB = device.createTexture({ label: 'wgpu-b', size: [w, h, 1], format: 'rgba8unorm', usage });
    prevTex = device.createTexture({ label: 'wgpu-prev', size: [w, h, 1], format: 'rgba8unorm', usage });
  }

  function ensureLut(preset) {
    if (!device || (lutTex && lutPresetLoaded === preset)) return;
    try { lutTex?.destroy(); } catch {}
    lutTex = createLutTexture(device, makeStyledLut(preset));
    lutPresetLoaded = preset;
  }

  async function init() {
    if (ready && device) return true;
    if (typeof navigator === 'undefined' || !navigator.gpu) return false;
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return false;
      device = await adapter.requestDevice();
      canvasFormat = navigator.gpu.getPreferredCanvasFormat?.() || 'bgra8unorm';

      const blitMod = device.createShaderModule({ label: 'stage-blit', code: BLIT_WGSL });
      blitPipe = device.createRenderPipeline({
        label: 'stage-blit',
        layout: 'auto',
        vertex: { module: blitMod, entryPoint: 'vs_main' },
        fragment: { module: blitMod, entryPoint: 'fs_main', targets: [{ format: canvasFormat }] },
        primitive: { topology: 'triangle-list' },
      });

      [tonemapPipe, lutPipe, sharpenPipe, keyBlurPipe] = await Promise.all([
        createFullscreenPipeline(device, 'tonemap', 'rgba8unorm'),
        createFullscreenPipeline(device, 'lut3d', 'rgba8unorm'),
        createFullscreenPipeline(device, 'sharpen', 'rgba8unorm'),
        createFullscreenPipeline(device, 'stage_key_blur', 'rgba8unorm'),
      ]);
      motionBuf = createMotionBuffer(device);
      ensureLut(opts.lutPreset);
      ready = true;
      device.lost.then(() => {
        ready = false;
        destroyTextures();
      });
      return true;
    } catch {
      ready = false;
      return false;
    }
  }

  function setOptions(next = {}) {
    opts = { ...opts, ...next };
    if (ready && device && next.lutPreset && next.lutPreset !== lutPresetLoaded) {
      ensureLut(next.lutPreset);
    }
  }

  function getOptions() {
    return { ...opts };
  }

  function encodeFullscreen(encoder, pipeline, dstView, entries) {
    const bg = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: dstView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.draw(3);
    pass.end();
  }

  function processCanvas(srcCanvas, targetCanvas) {
    if (!ready || !device || busy || !opts.enabled || !srcCanvas || !targetCanvas) return false;
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    if (!w || !h) return false;

    const ctx = targetCanvas.getContext('webgpu');
    if (!ctx) return false;
    if (targetCanvas.width !== w || targetCanvas.height !== h) {
      targetCanvas.width = w;
      targetCanvas.height = h;
    }
    if (!targetCanvas.__wgpuConfigured) {
      ctx.configure({ device, format: canvasFormat, alphaMode: 'premultiplied' });
      targetCanvas.__wgpuConfigured = true;
    }

    busy = true;
    const t0 = performance.now();
    try {
      ensureSize(w, h);
      ensureLut(opts.lutPreset);
      device.queue.copyExternalImageToTexture({ source: srcCanvas }, { texture: texA }, [w, h]);

      const encoder = device.createCommandEncoder({ label: 'gather-stage-wgpu' });
      const samp = linearSampler(device);
      let curIn = texA;
      let curOut = texB;
      const swap = () => {
        const tmp = curIn;
        curIn = curOut;
        curOut = tmp;
      };

      if (opts.tonemap && tonemapPipe) {
        const ubo = writeUniform(device, 'stage-tonemap', packTonemapParams({
          mode: 'pq',
          sourcePeakNits: Math.round(900 * (opts.exposure || 1)),
          targetNits: 203,
          strength: 0.42,
        }));
        encodeFullscreen(encoder, tonemapPipe, curOut.createView(), [
          { binding: 0, resource: curIn.createView() },
          { binding: 1, resource: samp },
          { binding: 2, resource: { buffer: ubo, size: 32 } },
        ]);
        swap();
      }

      if (opts.lut && lutPipe && lutTex) {
        const ubo = writeUniform(device, 'stage-lut3d', packLutParams(16, opts.lutStrength ?? 0.72));
        encodeFullscreen(encoder, lutPipe, curOut.createView(), [
          { binding: 0, resource: curIn.createView() },
          { binding: 1, resource: samp },
          { binding: 2, resource: lutTex.createView({ dimension: '3d' }) },
          { binding: 3, resource: samp },
          { binding: 4, resource: { buffer: ubo, size: 16 } },
        ]);
        swap();
      }

      if (opts.sharpen && sharpenPipe) {
        const ubo = writeUniform(device, 'stage-sharpen', packSharpenParams(opts.sharpenStrength ?? 0.35, w, h));
        encodeFullscreen(encoder, sharpenPipe, curOut.createView(), [
          { binding: 0, resource: curIn.createView() },
          { binding: 1, resource: samp },
          { binding: 2, resource: { buffer: ubo, size: 16 } },
        ]);
        swap();
      }

      if (opts.keyBlurMode && opts.keyBlurMode !== 'none' && keyBlurPipe) {
        const ubo = writeUniform(device, 'stage-keyblur', packKeyBlurParams({
          mode: opts.keyBlurMode,
          width: w,
          height: h,
          strength: 0.75,
        }));
        encodeFullscreen(encoder, keyBlurPipe, curOut.createView(), [
          { binding: 0, resource: curIn.createView() },
          { binding: 1, resource: samp },
          { binding: 2, resource: { buffer: ubo, size: 48 } },
        ]);
        swap();
      }

      const view = ctx.getCurrentTexture().createView();
      encodeFullscreen(encoder, blitPipe, view, [
        { binding: 0, resource: curIn.createView() },
        { binding: 1, resource: samp },
      ]);

      frameCounter++;
      const runCompute = hasPrev && motionBuf && !motionReading && frameCounter % 8 === 0;
      if (!runCompute) {
        encoder.copyTextureToTexture({ texture: curIn }, { texture: prevTex }, [w, h, 1]);
        hasPrev = true;
      }

      device.queue.submit([encoder.finish()]);

      if (runCompute) {
        motionReading = true;
        runMotionGrid(device, curIn.createView(), prevTex.createView(), motionBuf)
          .then(() => readBuffer(device, motionBuf, MOTION_GRID.cells))
          .then((cells) => {
            let sum = 0;
            for (let i = 0; i < cells.length; i++) sum += cells[i];
            lastMotion = sum / (cells.length || 1);
            const enc2 = device.createCommandEncoder({ label: 'wgpu-prev-copy' });
            enc2.copyTextureToTexture({ texture: curIn }, { texture: prevTex }, [w, h, 1]);
            device.queue.submit([enc2.finish()]);
          })
          .catch(() => {})
          .finally(() => { motionReading = false; });
      }

      const dt = performance.now() - t0;
      lastFrameMs = lastFrameMs ? lastFrameMs * 0.8 + dt * 0.2 : dt;
      return true;
    } catch {
      return false;
    } finally {
      busy = false;
    }
  }

  function getTelemetry() {
    return {
      active: !!(ready && opts.enabled),
      frameMs: Number(lastFrameMs.toFixed(2)),
      motionLevel: Number((lastMotion * 100).toFixed(1)),
      grid: `${MOTION_GRID.width}×${MOTION_GRID.height}`,
      gpu: ready,
    };
  }

  function dispose() {
    ready = false;
    destroyTextures();
    try { lutTex?.destroy(); } catch {}
    try { motionBuf?.destroy(); } catch {}
    lutTex = null;
    motionBuf = null;
  }

  return {
    init,
    isSupported: () => typeof navigator !== 'undefined' && !!navigator.gpu,
    isReady: () => ready,
    setOptions,
    getOptions,
    getTelemetry,
    processCanvas,
    dispose,
  };
}
