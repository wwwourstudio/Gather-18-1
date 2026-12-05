// tonemap.wgsl — HDR10 / HLG shown as SDR.
//
// PURPOSE
//   A capture card handing us an HDR signal that nothing tone maps looks washed out and grey. This
//   pass reads the nonlinear BT.2100 (BT.2020 primaries) signal, recovers display light in nits,
//   maps it into the SDR range with the BT.2390 EETF, and writes sRGB.
//
// ENTRY POINTS
//   vs_main  @vertex    — a 3-vertex fullscreen triangle; no vertex buffers.
//   fs_main  @fragment  — the tone map.
//
// BIND GROUP 0 (pipeline layout 'auto')
//   0  texture_2d<f32>   src    the HDR signal, nonlinear, BT.2020 primaries
//   1  sampler           samp   filtering: linear, clamp-to-edge
//   2  uniform Params    U      see below
//
// UNIFORM Params — std140-compatible, 32 bytes, one 256-byte dynamic-offset slot per invocation
//   offset  0   u32  mode               0 = PQ (ST 2084), 1 = HLG
//   offset  4   f32  sourcePeakNits     mastering peak of the source      (default 1000)
//   offset  8   f32  targetNits         SDR reference white               (default 203)
//   offset 12   f32  strength           0 = the input untouched, 1 = fully tone mapped
//   offset 16   f32  diffuseWhiteNits   0 = off; otherwise the nit level pinned to SDR white
//   offset 20   f32  _pad0
//   offset 24   f32  _pad1
//   offset 28   f32  _pad2
//
// TEXTURE FORMATS
//   src: any filterable float format (rgba16float for a real HDR source; rgba8unorm works for tests).
//   target: rgba8unorm, rgba8unorm-srgb or rgba16float. This shader writes sRGB-encoded values, so
//           an '-srgb' target would encode twice — use a linear-storage format.
//
// COST
//   One fullscreen pass. ~40 scalar ops plus three pow() per pixel (two in the EOTF, one in the
//   OETF). At 1920x1080 on SwiftShader it is the most expensive pass in the pack; on real hardware
//   it is bandwidth-bound.
//
// NO NaN / Inf
//   Every pow() takes a clamped, non-negative base; every division has a guarded denominator; the
//   input is clamped to [0,1] before the EOTF and the result to [0,1] after the OETF. Out-of-gamut
//   triplets are desaturated toward luma rather than clipped per channel, so white stays white.

struct Params {
  mode : u32,
  sourcePeakNits : f32,
  targetNits : f32,
  strength : f32,
  diffuseWhiteNits : f32,
  _pad0 : f32,
  _pad1 : f32,
  _pad2 : f32,
};

@group(0) @binding(0) var src : texture_2d<f32>;
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var<uniform> U : Params;

struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vi : u32) -> VSOut {
  // One oversized triangle covering the viewport: (-1,-1), (3,-1), (-1,3) in clip space.
  var out : VSOut;
  let x = f32((vi << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(vi & 2u) * 2.0 - 1.0;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
  return out;
}

// ---- ST 2084 (PQ) constants -------------------------------------------------------------------
const PQ_M1 : f32 = 0.1593017578125;      // 2610 / 16384
const PQ_M2 : f32 = 78.84375;             // 2523 / 4096 * 128
const PQ_C1 : f32 = 0.8359375;            // 3424 / 4096
const PQ_C2 : f32 = 18.8515625;           // 2413 / 4096 * 32
const PQ_C3 : f32 = 18.6875;              // 2392 / 4096 * 32

// ---- HLG constants (BT.2100) ------------------------------------------------------------------
const HLG_A : f32 = 0.17883277;
const HLG_B : f32 = 0.28466892;
const HLG_C : f32 = 0.55991073;
const HLG_GAMMA : f32 = 1.2;              // system gamma at Lw = 1000 nits
const HLG_LW : f32 = 1000.0;

const EPS : f32 = 1e-6;

/** A pow() that never sees a negative base, so it never returns NaN. */
fn powSafe(base : f32, e : f32) -> f32 {
  return pow(max(base, 0.0), e);
}

/** ST 2084 EOTF: a PQ-encoded value in [0,1] to display light in nits. */
fn pqToNits(e : f32) -> f32 {
  let ep = powSafe(clamp(e, 0.0, 1.0), 1.0 / PQ_M2);
  let num = max(ep - PQ_C1, 0.0);
  let den = max(PQ_C2 - PQ_C3 * ep, EPS);
  return powSafe(num / den, 1.0 / PQ_M1) * 10000.0;
}

/** ST 2084 inverse EOTF: display light in nits to a PQ-encoded value in [0,1]. */
fn nitsToPq(l : f32) -> f32 {
  let y = powSafe(clamp(l, 0.0, 10000.0) / 10000.0, PQ_M1);
  let num = PQ_C1 + PQ_C2 * y;
  let den = max(1.0 + PQ_C3 * y, EPS);
  return clamp(powSafe(num / den, PQ_M2), 0.0, 1.0);
}

/** HLG inverse OETF: a signal value in [0,1] to scene light in [0,1]. */
fn hlgToScene(e : f32) -> f32 {
  let v = clamp(e, 0.0, 1.0);
  if (v <= 0.5) {
    return (v * v) / 3.0;
  }
  return (exp((v - HLG_C) / HLG_A) + HLG_B) / 12.0;
}

// BT.2020 -> BT.709, both linear-light. Rows of the standard matrix.
fn bt2020ToBt709(c : vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    dot(c, vec3<f32>( 1.6604910, -0.5876411, -0.0728499)),
    dot(c, vec3<f32>(-0.1245505,  1.1328999, -0.0083494)),
    dot(c, vec3<f32>(-0.0181508, -0.1005789,  1.1187297)),
  );
}

/**
 * BT.2390 EETF: a Hermite knee applied in the PQ domain, with Lb = 0 so there is no black lift.
 * `e` is the PQ-encoded source value; the curve is identity below the knee and rolls the top of the
 * source range down onto maxLum. Returns a PQ-encoded value.
 */
fn eetf(e : f32, lwPq : f32, maxLumPq : f32) -> f32 {
  let denom = max(lwPq, EPS);
  let e1 = clamp(e / denom, 0.0, 1.0);
  let maxLum = clamp(maxLumPq / denom, 0.0, 1.0);
  let ks = 1.5 * maxLum - 0.5;
  var e2 = e1;
  if (e1 > ks && ks < 1.0) {
    let t = clamp((e1 - ks) / max(1.0 - ks, EPS), 0.0, 1.0);
    let t2 = t * t;
    let t3 = t2 * t;
    e2 = (2.0 * t3 - 3.0 * t2 + 1.0) * ks
       + (t3 - 2.0 * t2 + t) * (1.0 - ks)
       + (-2.0 * t3 + 3.0 * t2) * maxLum;
  }
  return clamp(e2 * denom, 0.0, 1.0);
}

/**
 * Bring a triplet the BT.2020 -> BT.709 matrix pushed out of gamut back into [0,1] by desaturating
 * it toward its own luma — the least it can move and still fit. Clipping each channel on its own
 * would shift the hue; a knee below 1.0 would dim legitimate white, which is exactly what a viewer
 * complaining about a washed-out picture does not need. A triplet already in range is untouched.
 */
fn gamutFit(c : vec3<f32>) -> vec3<f32> {
  let l = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722)); // Rec. 709 luma
  let lo = min(min(c.r, c.g), c.b);
  let hi = max(max(c.r, c.g), c.b);
  var t = 0.0;
  if (lo < 0.0) { t = max(t, -lo / max(l - lo, EPS)); }      // how far to blend to lift lo to 0
  if (hi > 1.0) { t = max(t, (hi - 1.0) / max(hi - l, EPS)); } // …and to bring hi down to 1
  t = clamp(t, 0.0, 1.0);
  return clamp(mix(c, vec3<f32>(l), vec3<f32>(t)), vec3<f32>(0.0), vec3<f32>(1.0));
}

/** sRGB OETF (IEC 61966-2-1). */
fn srgbEncode(c : f32) -> f32 {
  let v = clamp(c, 0.0, 1.0);
  if (v <= 0.0031308) { return v * 12.92; }
  return 1.055 * powSafe(v, 1.0 / 2.4) - 0.055;
}

@fragment
fn fs_main(in : VSOut) -> @location(0) vec4<f32> {
  let srcTex = textureSampleLevel(src, samp, in.uv, 0.0);
  let signal = clamp(srcTex.rgb, vec3<f32>(0.0), vec3<f32>(1.0));

  // 1. Signal to display light, in nits, on BT.2020 primaries.
  var lin2020 : vec3<f32>;
  if (U.mode == 0u) {
    lin2020 = vec3<f32>(pqToNits(signal.r), pqToNits(signal.g), pqToNits(signal.b));
  } else {
    // HLG: inverse OETF to scene light, then the OOTF with system gamma at Lw.
    let scene = vec3<f32>(hlgToScene(signal.r), hlgToScene(signal.g), hlgToScene(signal.b));
    let ys = dot(scene, vec3<f32>(0.2627, 0.6780, 0.0593)); // BT.2020 luma weights
    let ootf = HLG_LW * powSafe(ys, HLG_GAMMA - 1.0);
    lin2020 = scene * ootf;
  }

  // 2. BT.2020 -> BT.709, still linear light in nits. The matrix can push a channel negative.
  var lin709 = bt2020ToBt709(lin2020);

  // 3. Tone map maxRGB with the EETF and scale the triplet by the ratio, which preserves hue.
  let peak = max(U.sourcePeakNits, 1.0);
  let targetN = max(U.targetNits, 1.0);
  let m = max(max(lin709.r, lin709.g), lin709.b);
  var scale = 1.0;
  if (m > EPS) {
    let mapped = pqToNits(eetf(nitsToPq(m), nitsToPq(peak), nitsToPq(targetN)));
    scale = mapped / m;
  }
  var mappedRgb = lin709 * scale;

  // 4. To SDR-relative values. With diffuseWhiteNits set, that nit level is what lands on SDR
  //    white, which is what stops a 203-nit grey from being dimmed by the knee above it.
  var sdr : vec3<f32>;
  if (U.diffuseWhiteNits > 0.0) {
    let dw = max(U.diffuseWhiteNits, 1.0);
    let dwScale = pqToNits(eetf(nitsToPq(dw), nitsToPq(peak), nitsToPq(targetN)));
    let keep = select(1.0, dw / max(dwScale, EPS), dwScale > EPS);
    sdr = mappedRgb * keep / dw;
  } else {
    sdr = mappedRgb / targetN;
  }

  // 5. Fit to gamut, then encode.
  let clipped = gamutFit(sdr);
  let encoded = vec3<f32>(srgbEncode(clipped.r), srgbEncode(clipped.g), srgbEncode(clipped.b));

  // 6. strength mixes against the untouched input, so 0 is a guaranteed identity.
  let s = clamp(U.strength, 0.0, 1.0);
  let outRgb = mix(signal, encoded, vec3<f32>(s));
  return vec4<f32>(clamp(outRgb, vec3<f32>(0.0), vec3<f32>(1.0)), srcTex.a);
}
