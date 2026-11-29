// lut3d.wgsl — a brand look, as a 3D colour lookup table.
//
// PURPOSE
//   A show's grade, authored once in a .cube file, applied to the composited frame. The LUT is
//   display-referred: it maps sRGB-encoded values to sRGB-encoded values, which is what a .cube
//   exported from a grading tool expects.
//
// ENTRY POINTS
//   vs_main  @vertex    — a 3-vertex fullscreen triangle; no vertex buffers.
//   fs_main  @fragment  — sample the LUT and mix.
//
// BIND GROUP 0 (pipeline layout 'auto')
//   0  texture_2d<f32>   src       the frame, display-referred sRGB values
//   1  sampler           samp      filtering: linear, clamp-to-edge (used for the frame)
//   2  texture_3d<f32>   lut       N x N x N, rgba16float, N = 17 or 33
//   3  sampler           lutSamp   filtering: linear, clamp-to-edge. Linear filtering is what makes
//                                  a 17-cube usable; nearest would band.
//   4  uniform Params    U         see below
//
// UNIFORM Params — 16 bytes
//   offset  0   f32  size       the LUT's N, as a float (17.0, 33.0, ...)
//   offset  4   f32  strength   0 = the input untouched, 1 = fully graded
//   offset  8   f32  _pad0
//   offset 12   f32  _pad1
//
// TEXTURE FORMATS
//   src: any filterable float format. lut: rgba16float (float16 keeps a 33-cube well under a
//   quarter of a megabyte and avoids the rounding an 8-bit LUT shows in dark gradients).
//
// COST
//   One fullscreen pass, one 3D sample per pixel. Trilinear filtering on a 33-cube is eight texel
//   fetches; on real hardware this is close to free next to the tone map.
//
// THE HALF-TEXEL RULE
//   A .cube's N entries are samples at 0, 1/(N-1), ... 1. A 3D texture's texels sit at the centres
//   of N slabs. Sampling at the raw colour would read the wrong slab at both ends, so the colour is
//   mapped onto the texel centres:  uvw = c * (N-1)/N + 0.5/N.
//   Without it an identity LUT is not an identity, which is exactly what the first test checks.

struct Params {
  size : f32,
  strength : f32,
  _pad0 : f32,
  _pad1 : f32,
};

@group(0) @binding(0) var src : texture_2d<f32>;
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var lut : texture_3d<f32>;
@group(0) @binding(3) var lutSamp : sampler;
@group(0) @binding(4) var<uniform> U : Params;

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

@fragment
fn fs_main(in : VSOut) -> @location(0) vec4<f32> {
  let srcTex = textureSampleLevel(src, samp, in.uv, 0.0);
  let c = clamp(srcTex.rgb, vec3<f32>(0.0), vec3<f32>(1.0));

  // A size of 0 or 1 would divide by zero; fall back to leaving the colour alone.
  let n = max(U.size, 2.0);
  let scale = (n - 1.0) / n;
  let offset = 0.5 / n;
  let uvw = c * scale + vec3<f32>(offset);

  let graded = textureSampleLevel(lut, lutSamp, uvw, 0.0).rgb;
  let s = clamp(U.strength, 0.0, 1.0);
  let outRgb = mix(c, clamp(graded, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(s));
  return vec4<f32>(outRgb, srcTex.a);
}
