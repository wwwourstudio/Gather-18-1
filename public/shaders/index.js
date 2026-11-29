// The WGSL shader pack: loading, pipelines and small typed helpers.
//
// Every pipeline is created with layout 'auto' and its compilation info is checked, so a shader
// that fails to compile throws here with Tint's own message and line, rather than drawing nothing.
//
// No dependencies.

/** Where the .wgsl files live, relative to this module. */
const SHADER_DIR = new URL('./', import.meta.url);

/** @type {Map<string, Promise<string>>} */
const sourceCache = new Map();

/**
 * Read a shader's source, once per page.
 * @param {string} name file name without the extension, e.g. 'tonemap'
 * @returns {Promise<string>} the WGSL source
 */
export function loadShaderSource(name) {
  const key = String(name);
  if (!sourceCache.has(key)) {
    sourceCache.set(key, fetch(new URL(`${key}.wgsl`, SHADER_DIR)).then(async (r) => {
      if (!r.ok) throw new Error(`shader ${key}.wgsl: HTTP ${r.status}`);
      return r.text();
    }));
  }
  return sourceCache.get(key);
}

/**
 * Compile a shader module and throw on any compilation error.
 * @param {GPUDevice} device
 * @param {string} name file name without the extension
 * @param {string} [code] source, if it has already been read
 * @returns {Promise<GPUShaderModule>}
 */
export async function createModule(device, name, code) {
  const src = code ?? await loadShaderSource(name);
  const module = device.createShaderModule({ code: src, label: `${name}.wgsl` });
  if (module.getCompilationInfo) {
    const info = await module.getCompilationInfo();
    const errors = (info.messages || []).filter((m) => m.type === 'error');
    if (errors.length) {
      const detail = errors.map((m) => `${name}.wgsl:${m.lineNum}:${m.linePos} ${m.message}`).join('\n');
      throw new Error(`shader ${name}.wgsl failed to compile:\n${detail}`);
    }
  }
  return module;
}

/** @type {WeakMap<GPUDevice, Map<string, unknown>>} */
const deviceCache = new WeakMap();
/** Per-device memo, so a pipeline is built once and reused. */
function memo(device, key, make) {
  let byKey = deviceCache.get(device);
  if (!byKey) { byKey = new Map(); deviceCache.set(device, byKey); }
  if (!byKey.has(key)) byKey.set(key, make());
  return byKey.get(key);
}

/**
 * A fullscreen-triangle render pipeline from one of the pack's fragment shaders.
 * @param {GPUDevice} device
 * @param {string} name file name without the extension
 * @param {GPUTextureFormat} format the colour target's format
 * @returns {Promise<GPURenderPipeline>}
 */
export function createFullscreenPipeline(device, name, format) {
  return memo(device, `fs:${name}:${format}`, async () => {
    const module = await createModule(device, name);
    return device.createRenderPipeline({
      label: `${name} fullscreen`,
      layout: 'auto',
      vertex: { module, entryPoint: 'vs_main' },
      fragment: { module, entryPoint: 'fs_main', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
  });
}

/**
 * A compute pipeline from one of the pack's compute shaders.
 * @param {GPUDevice} device
 * @param {string} name file name without the extension
 * @param {string} entryPoint the @compute function's name
 * @returns {Promise<GPUComputePipeline>}
 */
export function createComputePipeline(device, name, entryPoint) {
  return memo(device, `cs:${name}:${entryPoint}`, async () => {
    const module = await createModule(device, name);
    return device.createComputePipeline({ label: `${name}:${entryPoint}`, layout: 'auto', compute: { module, entryPoint } });
  });
}

/** A linear, clamp-to-edge sampler, one per device. */
export function linearSampler(device) {
  return memo(device, 'sampler:linear', () => device.createSampler({
    magFilter: 'linear', minFilter: 'linear',
    addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge',
  }));
}

/**
 * Write a uniform struct and return the buffer. Reuses a buffer of the same size under the same key.
 * @param {GPUDevice} device
 * @param {string} key a stable name for this uniform slot
 * @param {ArrayBufferView} data the packed struct
 * @returns {GPUBuffer}
 */
export function writeUniform(device, key, data) {
  const size = Math.max(256, Math.ceil(data.byteLength / 256) * 256); // one 256-byte-aligned slot
  const buf = memo(device, `ubo:${key}:${size}`, () => device.createBuffer({
    label: `uniform ${key}`, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  }));
  device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
  return buf;
}

/** Run one fullscreen pass into `dstView`, with the bind group entries after the uniform. */
function runFullscreen(device, pipeline, dstView, entries, label) {
  const bindGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
  const enc = device.createCommandEncoder({ label });
  const pass = enc.beginRenderPass({
    colorAttachments: [{ view: dstView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.draw(3);
  pass.end();
  device.queue.submit([enc.finish()]);
}

// ---------------------------------------------------------------- tonemap

/**
 * @typedef {object} TonemapParams
 * @property {'pq'|'hlg'} [mode='pq']            the source's transfer function
 * @property {number} [sourcePeakNits=1000]      the source's mastering peak
 * @property {number} [targetNits=203]           SDR reference white
 * @property {number} [strength=1]               0 leaves the input alone, 1 is fully tone mapped
 * @property {number} [diffuseWhiteNits=0]       0 = off; otherwise the nit level pinned to SDR white
 */

/** Pack TonemapParams into the shader's 32-byte uniform struct. */
export function packTonemapParams(p = {}) {
  const buf = new ArrayBuffer(32);
  new Uint32Array(buf, 0, 1)[0] = p.mode === 'hlg' ? 1 : 0;
  const f = new Float32Array(buf, 4, 4);
  f[0] = p.sourcePeakNits ?? 1000;
  f[1] = p.targetNits ?? 203;
  f[2] = p.strength ?? 1;
  f[3] = p.diffuseWhiteNits ?? 0;
  return new Uint8Array(buf);
}

/**
 * Tone map `srcView` into `dstView`.
 * @param {GPUDevice} device
 * @param {GPUTextureView} srcView
 * @param {GPUTextureView} dstView
 * @param {TonemapParams} [params]
 * @param {GPUTextureFormat} [format='rgba8unorm'] the destination's format
 */
export async function runTonemap(device, srcView, dstView, params = {}, format = 'rgba8unorm') {
  const pipeline = await createFullscreenPipeline(device, 'tonemap', format);
  const ubo = writeUniform(device, 'tonemap', packTonemapParams(params));
  runFullscreen(device, pipeline, dstView, [
    { binding: 0, resource: srcView },
    { binding: 1, resource: linearSampler(device) },
    { binding: 2, resource: { buffer: ubo, size: 32 } },
  ], 'tonemap');
}

// ---------------------------------------------------------------- 3D LUT

/**
 * @typedef {object} CubeLut
 * @property {string} title
 * @property {number} size              N, the cube's edge length
 * @property {Float32Array} data        N*N*N*4 floats, RGBA, red varying fastest
 * @property {[number,number,number]} domainMin
 * @property {[number,number,number]} domainMax
 */

/**
 * Parse an Adobe .cube 3D LUT.
 *
 * Understands TITLE, LUT_3D_SIZE, DOMAIN_MIN, DOMAIN_MAX, `#` comments and blank lines. A 1D LUT
 * (LUT_1D_SIZE) is rejected: this pack only has a 3D sampler. Every failure throws an Error that
 * says which line was wrong and why.
 *
 * @param {string} text the file's contents
 * @returns {CubeLut}
 */
export function parseCube(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('.cube: the file is empty');
  const lines = text.split(/\r?\n/);
  let title = '';
  let size = 0;
  let domainMin = [0, 0, 0];
  let domainMax = [1, 1, 1];
  /** @type {number[]} */
  const rows = [];
  const triple = (parts, lineNo, what) => {
    if (parts.length !== 3) throw new Error(`.cube line ${lineNo}: ${what} needs three numbers`);
    const v = parts.map(Number);
    if (v.some((x) => !Number.isFinite(x))) throw new Error(`.cube line ${lineNo}: ${what} has a value that is not a number`);
    return v;
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i];
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const head = parts[0].toUpperCase();

    if (head === 'TITLE') {
      const m = raw.match(/"([^"]*)"/);
      title = m ? m[1] : parts.slice(1).join(' ');
      continue;
    }
    if (head === 'LUT_1D_SIZE') throw new Error(`.cube line ${lineNo}: this is a 1D LUT; a 3D LUT is required`);
    if (head === 'LUT_3D_SIZE') {
      size = Number(parts[1]);
      if (!Number.isInteger(size) || size < 2 || size > 128) throw new Error(`.cube line ${lineNo}: LUT_3D_SIZE must be a whole number from 2 to 128, got "${parts[1]}"`);
      continue;
    }
    if (head === 'DOMAIN_MIN') { domainMin = triple(parts.slice(1), lineNo, 'DOMAIN_MIN'); continue; }
    if (head === 'DOMAIN_MAX') { domainMax = triple(parts.slice(1), lineNo, 'DOMAIN_MAX'); continue; }
    if (/^[-+.\d]/.test(head)) {
      const v = triple(parts, lineNo, 'a table row');
      rows.push(v[0], v[1], v[2]);
      continue;
    }
    throw new Error(`.cube line ${lineNo}: "${parts[0]}" is not a keyword this parser knows`);
  }

  if (!size) throw new Error('.cube: LUT_3D_SIZE is missing');
  const want = size * size * size;
  const got = rows.length / 3;
  if (got !== want) throw new Error(`.cube: LUT_3D_SIZE is ${size}, so ${want} rows were expected, but the file has ${got}`);
  for (let i = 0; i < 3; i++) {
    if (!(domainMax[i] > domainMin[i])) throw new Error(`.cube: DOMAIN_MAX must be greater than DOMAIN_MIN on every channel (channel ${i})`);
  }

  // To RGBA, which is what a 3D texture wants. A .cube varies red fastest, which is the same order
  // a 3D texture walks x fastest, so the rows go straight in.
  const data = new Float32Array(want * 4);
  for (let i = 0; i < want; i++) {
    data[i * 4] = rows[i * 3];
    data[i * 4 + 1] = rows[i * 3 + 1];
    data[i * 4 + 2] = rows[i * 3 + 2];
    data[i * 4 + 3] = 1;
  }
  return { title, size, data, domainMin, domainMax };
}

/** Float32 to IEEE-754 half, for rgba16float uploads. */
function toHalf(value) {
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = value;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0); // Inf / NaN
  exp = exp - 127 + 15;
  if (exp >= 0x1f) return sign | 0x7c00;                       // overflow to Inf
  if (exp <= 0) {
    if (exp < -10) return sign;                                // underflow to zero
    mant = (mant | 0x800000) >> (1 - exp);
    return sign | ((mant + 0x1000) >> 13);
  }
  return sign | (exp << 10) | ((mant + 0x1000) >> 13);
}

/**
 * Upload a parsed .cube to an rgba16float 3D texture.
 * @param {GPUDevice} device
 * @param {CubeLut} lut
 * @returns {GPUTexture}
 */
export function createLutTexture(device, lut) {
  const n = lut.size;
  const tex = device.createTexture({
    label: `LUT ${lut.title || n}`,
    size: { width: n, height: n, depthOrArrayLayers: n },
    dimension: '3d',
    format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const half = new Uint16Array(lut.data.length);
  for (let i = 0; i < lut.data.length; i++) half[i] = toHalf(lut.data[i]);
  device.queue.writeTexture(
    { texture: tex },
    half,
    { bytesPerRow: n * 8, rowsPerImage: n },
    { width: n, height: n, depthOrArrayLayers: n },
  );
  return tex;
}

/** An identity LUT of edge length `n`, useful as a default and as a test fixture. */
export function identityLut(n = 17) {
  const data = new Float32Array(n * n * n * 4);
  let i = 0;
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        data[i++] = r / (n - 1);
        data[i++] = g / (n - 1);
        data[i++] = b / (n - 1);
        data[i++] = 1;
      }
    }
  }
  return { title: 'identity', size: n, data, domainMin: [0, 0, 0], domainMax: [1, 1, 1] };
}

/** Pack the LUT pass's 16-byte uniform struct. */
export function packLutParams(size, strength = 1) {
  return new Uint8Array(new Float32Array([size, strength, 0, 0]).buffer);
}

/**
 * Apply a 3D LUT to `srcView`, writing `dstView`.
 * @param {GPUDevice} device
 * @param {GPUTextureView} srcView
 * @param {GPUTextureView} dstView
 * @param {GPUTexture} lutTexture a 3D texture from createLutTexture
 * @param {number} size the LUT's N
 * @param {number} [strength=1]
 * @param {GPUTextureFormat} [format='rgba8unorm']
 */
export async function runLut3d(device, srcView, dstView, lutTexture, size, strength = 1, format = 'rgba8unorm') {
  const pipeline = await createFullscreenPipeline(device, 'lut3d', format);
  const ubo = writeUniform(device, 'lut3d', packLutParams(size, strength));
  runFullscreen(device, pipeline, dstView, [
    { binding: 0, resource: srcView },
    { binding: 1, resource: linearSampler(device) },
    { binding: 2, resource: lutTexture.createView({ dimension: '3d' }) },
    { binding: 3, resource: linearSampler(device) },
    { binding: 4, resource: { buffer: ubo, size: 16 } },
  ], 'lut3d');
}

// ---------------------------------------------------------------- sharpen

/** Pack the sharpen pass's 16-byte uniform struct. */
export function packSharpenParams(amount, width, height) {
  return new Uint8Array(new Float32Array([amount, width, height, 0]).buffer);
}

/**
 * Sharpen `srcView` into `dstView`.
 * @param {GPUDevice} device
 * @param {GPUTextureView} srcView
 * @param {GPUTextureView} dstView
 * @param {number} amount 0 = identity, 1 = the full effect
 * @param {number} width source width in pixels
 * @param {number} height source height in pixels
 * @param {GPUTextureFormat} [format='rgba8unorm']
 */
export async function runSharpen(device, srcView, dstView, amount, width, height, format = 'rgba8unorm') {
  const pipeline = await createFullscreenPipeline(device, 'sharpen', format);
  const ubo = writeUniform(device, 'sharpen', packSharpenParams(amount, width, height));
  runFullscreen(device, pipeline, dstView, [
    { binding: 0, resource: srcView },
    { binding: 1, resource: linearSampler(device) },
    { binding: 2, resource: { buffer: ubo, size: 16 } },
  ], 'sharpen');
}

// ---------------------------------------------------------------- small texture helpers

/**
 * A texture holding `pixels`, ready to be sampled.
 * @param {GPUDevice} device
 * @param {Uint8Array} pixels width*height*4 bytes, RGBA
 * @param {number} width
 * @param {number} height
 * @param {GPUTextureFormat} [format='rgba8unorm']
 */
export function createTextureFrom(device, pixels, width, height, format = 'rgba8unorm') {
  const tex = device.createTexture({
    size: { width, height },
    format,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.writeTexture({ texture: tex }, pixels, { bytesPerRow: width * 4, rowsPerImage: height }, { width, height });
  return tex;
}

/**
 * Read a texture back as RGBA bytes.
 * @param {GPUDevice} device
 * @param {GPUTexture} texture
 * @param {number} width
 * @param {number} height
 * @returns {Promise<Uint8Array>} width*height*4 bytes
 */
export async function readTexture(device, texture, width, height) {
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256; // the copy's row pitch must be 256-aligned
  const buf = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer: buf, bytesPerRow, rowsPerImage: height }, { width, height });
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const padded = new Uint8Array(buf.getMappedRange());
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) out.set(padded.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
  buf.unmap();
  buf.destroy();
  return out;
}

/**
 * Read a storage buffer back as floats.
 * @param {GPUDevice} device
 * @param {GPUBuffer} buffer must have COPY_SRC
 * @param {number} floats how many f32 to read
 * @returns {Promise<Float32Array>}
 */
export async function readBuffer(device, buffer, floats) {
  const size = floats * 4;
  const staging = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(buffer, 0, staging, 0, size);
  device.queue.submit([enc.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const out = new Float32Array(staging.getMappedRange().slice(0));
  staging.unmap();
  staging.destroy();
  return out;
}
