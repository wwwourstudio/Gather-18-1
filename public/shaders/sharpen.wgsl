// sharpen.wgsl — a light, contrast-adaptive sharpen for upscaled game sources.
//
// PURPOSE
//   A 720p game stretched to 1080p goes soft. This puts the edges back without the white halo an
//   unsharp mask leaves, by spending less sharpening where the picture is already high-contrast.
//
// ENTRY POINTS
//   vs_main  @vertex    — a 3-vertex fullscreen triangle; no vertex buffers.
//   fs_main  @fragment  — the sharpen.
//
// BIND GROUP 0 (pipeline layout 'auto')
//   0  texture_2d<f32>   src    the frame
//   1  sampler           samp   filtering: linear, clamp-to-edge (only texel centres are read)
//   2  uniform Params    U      see below
//
// UNIFORM Params — 16 bytes
//   offset  0   f32  amount     0 = identity, 1 = the full effect
//   offset  4   f32  width      source width in pixels, for the texel step
//   offset  8   f32  height     source height in pixels
//   offset 12   f32  _pad0
//
// TEXTURE FORMATS
//   Any filterable float format in, any colour target out. Operates on whatever encoding it is
//   given; in this pack it runs after the tone map, on sRGB-encoded values.
//
// COST
//   One fullscreen pass, nine texture fetches per pixel. Cheap next to the tone map.
//
// HOW IT WORKS (original implementation, written from the description — no third-party code)
//   Read the 3x3 neighbourhood. The centre is pulled away from the mean of its four edge-adjacent
//   neighbours, which is a standard unsharp kernel:
//
//       sharp = c + k * (c - mean(n, s, e, w))
//
//   What makes it adaptive is k. Local contrast is the spread of luma over the neighbourhood,
//   max - min. Where that spread is already large the edge needs no help and sharpening it only
//   adds overshoot, so k falls off:
//
//       k = amount * KMAX * (1 - smoothstep(LO, HI, contrast))
//
//   Flat areas (contrast ~ 0) get the full k but have nothing to sharpen, so they come back
//   unchanged; soft edges in the middle of the range get most of it; hard edges get almost none,
//   which is what holds the overshoot down.
//
//   The result is then clamped to the neighbourhood's own min and max. That is the part that makes
//   the overshoot bound a guarantee rather than a hope: a sharpened pixel can never be brighter
//   than the brightest pixel near it, nor darker than the darkest.

struct Params {
  amount : f32,
  width : f32,
  height : f32,
  _pad0 : f32,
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
  var out : VSOut;
  let x = f32((vi << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(vi & 2u) * 2.0 - 1.0;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
  return out;
}

const KMAX : f32 = 0.6;   // the strongest the kernel ever gets, at amount = 1 on a soft edge
const LO : f32 = 0.08;    // below this spread, the picture counts as flat
const HI : f32 = 0.45;    // above this spread, the edge is left alone

fn luma(c : vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722)); // Rec. 709
}

@fragment
fn fs_main(in : VSOut) -> @location(0) vec4<f32> {
  let texel = vec2<f32>(1.0 / max(U.width, 1.0), 1.0 / max(U.height, 1.0));
  let c4 = textureSampleLevel(src, samp, in.uv, 0.0);
  let amount = clamp(U.amount, 0.0, 1.0);
  if (amount <= 0.0) { return c4; } // exact identity, not an almost-identity

  let c = c4.rgb;
  let n = textureSampleLevel(src, samp, in.uv + vec2<f32>(0.0, -texel.y), 0.0).rgb;
  let s = textureSampleLevel(src, samp, in.uv + vec2<f32>(0.0, texel.y), 0.0).rgb;
  let w = textureSampleLevel(src, samp, in.uv + vec2<f32>(-texel.x, 0.0), 0.0).rgb;
  let e = textureSampleLevel(src, samp, in.uv + vec2<f32>(texel.x, 0.0), 0.0).rgb;
  let nw = textureSampleLevel(src, samp, in.uv + vec2<f32>(-texel.x, -texel.y), 0.0).rgb;
  let ne = textureSampleLevel(src, samp, in.uv + vec2<f32>(texel.x, -texel.y), 0.0).rgb;
  let sw = textureSampleLevel(src, samp, in.uv + vec2<f32>(-texel.x, texel.y), 0.0).rgb;
  let se = textureSampleLevel(src, samp, in.uv + vec2<f32>(texel.x, texel.y), 0.0).rgb;

  // Local contrast over the whole 3x3, in luma.
  let lc = luma(c);
  var lo = lc;
  var hi = lc;
  for (var i = 0u; i < 8u; i = i + 1u) {
    var p : vec3<f32>;
    switch (i) {
      case 0u: { p = n; }
      case 1u: { p = s; }
      case 2u: { p = w; }
      case 3u: { p = e; }
      case 4u: { p = nw; }
      case 5u: { p = ne; }
      case 6u: { p = sw; }
      default: { p = se; }
    }
    let l = luma(p);
    lo = min(lo, l);
    hi = max(hi, l);
  }
  let contrast = max(hi - lo, 0.0);

  // Less sharpening where the edge is already hard.
  let k = amount * KMAX * (1.0 - smoothstep(LO, HI, contrast));

  let mean = (n + s + w + e) * 0.25;
  var outRgb = c + (c - mean) * k;

  // Never leave the range of the pixels around it: this is what bounds the overshoot.
  let minRgb = min(min(min(n, s), min(w, e)), min(min(nw, ne), min(sw, se)));
  let maxRgb = max(max(max(n, s), max(w, e)), max(max(nw, ne), max(sw, se)));
  outRgb = clamp(outRgb, min(minRgb, c), max(maxRgb, c));

  return vec4<f32>(clamp(outRgb, vec3<f32>(0.0), vec3<f32>(1.0)), c4.a);
}
