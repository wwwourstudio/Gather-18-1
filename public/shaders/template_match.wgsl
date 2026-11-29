// template_match.wgsl — "has this game moment just happened?"
//
// PURPOSE
//   A kill feed, a VICTORY card, a boss health bar: each is a small picture that appears in a known
//   part of the frame. Normalized cross-correlation says how well the live frame matches one,
//   independently of how bright the scene is, which is what makes it usable on a game that changes
//   its exposure constantly.
//
// ENTRY POINT
//   cs_main  @compute @workgroup_size(256)
//     dispatchWorkgroups(T)  with T <= 16  ->  one workgroup per template.
//
// BIND GROUP 0 (pipeline layout 'auto')
//   0  texture_2d<f32>             frame      the current game frame
//   1  sampler                     samp       filtering: linear, clamp-to-edge
//   2  storage buffer, read        templates  array<Template, T>, 32 bytes each
//   3  storage buffer, read        patches    array<f32>, 2048 f32 per template (64 x 32)
//   4  storage buffer, read_write  results    array<vec2<f32>, T> — [ncc, colorDist]
//
// Template — 32 bytes, std430
//   offset  0   vec2<f32>  regionMin   top-left of the region, normalized
//   offset  8   vec2<f32>  regionMax   bottom-right, normalized
//   offset 16   vec3<f32>  meanRgb     the template's own mean colour
//   offset 28   f32        _pad
//
// THE PATCHES BUFFER
//   64 x 32 = 2,048 grayscale floats per template, already normalized on the CPU to zero mean and
//   unit variance. Doing that once on the CPU means the shader only needs the live side's
//   statistics, which is what the workgroup reduction below computes.
//
// THE MATH
//   256 threads cover 2,048 patch positions, 8 each. Each sample of the frame is 2 x 2
//   supersampled, because a 64 x 32 patch read off a 1080p region is a heavy downscale and point
//   sampling it would alias into noise that NCC reads as a mismatch.
//
//   Each thread accumulates sum(x), sum(x^2) and sum(x*t) over its 8 positions; a workgroup
//   reduction in shared memory adds the 256 partials. Because t is already zero-mean and unit-
//   variance, NCC collapses to
//
//       NCC = sum(x*t) / ( sqrt(N) * sqrt( sum(x^2) - sum(x)^2 / N ) )
//
//   The denominator is the live patch's standard deviation times sqrt(N). A flat region has zero
//   variance, so it is guarded: a region with nothing in it scores 0, never NaN.
//
//   colorDist is the Euclidean distance between the region's mean RGB and the template's, which
//   separates two templates that correlate well but are differently coloured.
//
// COST
//   T workgroups x 256 threads x 8 positions x 4 taps = 8,192 texture reads per template. At 16
//   templates that is 131k reads, well under a fullscreen pass at 1080p.

const PATCH_W : u32 = 64u;
const PATCH_H : u32 = 32u;
const PATCH_N : u32 = 2048u;        // PATCH_W * PATCH_H
const THREADS : u32 = 256u;
const PER_THREAD : u32 = 8u;        // PATCH_N / THREADS
const EPS : f32 = 1e-6;

struct Template {
  regionMin : vec2<f32>,
  regionMax : vec2<f32>,
  meanRgb : vec3<f32>,
  _pad : f32,
};

@group(0) @binding(0) var frame : texture_2d<f32>;
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var<storage, read> templates : array<Template>;
@group(0) @binding(3) var<storage, read> patches : array<f32>;
@group(0) @binding(4) var<storage, read_write> results : array<vec2<f32>>;

var<workgroup> sX : array<f32, THREADS>;
var<workgroup> sXX : array<f32, THREADS>;
var<workgroup> sXT : array<f32, THREADS>;
var<workgroup> sR : array<f32, THREADS>;
var<workgroup> sG : array<f32, THREADS>;
var<workgroup> sB : array<f32, THREADS>;

fn luma(c : vec3<f32>) -> f32 {
  return dot(clamp(c, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(0.2126, 0.7152, 0.0722));
}

/** One patch position, 2 x 2 supersampled. Returns the colour; the caller takes its luma. */
fn sampleCell(lo : vec2<f32>, size : vec2<f32>, px : u32, py : u32) -> vec3<f32> {
  let cell = size / vec2<f32>(f32(PATCH_W), f32(PATCH_H));
  let base = lo + vec2<f32>(f32(px), f32(py)) * cell;
  var acc = vec3<f32>(0.0);
  for (var j = 0u; j < 2u; j = j + 1u) {
    for (var i = 0u; i < 2u; i = i + 1u) {
      let uv = base + (vec2<f32>(f32(i), f32(j)) + vec2<f32>(0.5)) * cell * 0.5;
      acc = acc + clamp(textureSampleLevel(frame, samp, uv, 0.0).rgb, vec3<f32>(0.0), vec3<f32>(1.0));
    }
  }
  return acc * 0.25;
}

@compute @workgroup_size(256)
fn cs_main(
  @builtin(workgroup_id) wg : vec3<u32>,
  @builtin(local_invocation_index) lid : u32,
) {
  let t = wg.x;
  let tpl = templates[t];
  let lo = clamp(tpl.regionMin, vec2<f32>(0.0), vec2<f32>(1.0));
  let hi = clamp(tpl.regionMax, vec2<f32>(0.0), vec2<f32>(1.0));
  // A region with no area would make every sample land on one texel: zero variance, which the
  // guard below turns into a score of 0 rather than a NaN.
  let size = max(hi - lo, vec2<f32>(EPS));

  var x = 0.0;
  var xx = 0.0;
  var xt = 0.0;
  var rgb = vec3<f32>(0.0);

  for (var k = 0u; k < PER_THREAD; k = k + 1u) {
    let idx = lid * PER_THREAD + k;
    let px = idx % PATCH_W;
    let py = idx / PATCH_W;
    let c = sampleCell(lo, size, px, py);
    let v = luma(c);
    let tv = patches[t * PATCH_N + idx];
    x = x + v;
    xx = xx + v * v;
    xt = xt + v * tv;
    rgb = rgb + c;
  }

  sX[lid] = x;
  sXX[lid] = xx;
  sXT[lid] = xt;
  sR[lid] = rgb.r;
  sG[lid] = rgb.g;
  sB[lid] = rgb.b;
  workgroupBarrier();

  // Tree reduction over the 256 partials.
  var stride = THREADS / 2u;
  loop {
    if (stride == 0u) { break; }
    if (lid < stride) {
      sX[lid] = sX[lid] + sX[lid + stride];
      sXX[lid] = sXX[lid] + sXX[lid + stride];
      sXT[lid] = sXT[lid] + sXT[lid + stride];
      sR[lid] = sR[lid] + sR[lid + stride];
      sG[lid] = sG[lid] + sG[lid + stride];
      sB[lid] = sB[lid] + sB[lid + stride];
    }
    workgroupBarrier();
    stride = stride / 2u;
  }

  if (lid == 0u) {
    let n = f32(PATCH_N);
    // The live patch's variance about its own mean. Clamped at zero: floating-point subtraction of
    // two nearly equal sums can land a hair below it.
    let variance = max(sXX[0] - (sX[0] * sX[0]) / n, 0.0);
    let denom = sqrt(n) * sqrt(variance);
    var ncc = 0.0;
    if (denom > EPS) {
      ncc = clamp(sXT[0] / denom, -1.0, 1.0);
    }
    let meanRgb = vec3<f32>(sR[0], sG[0], sB[0]) / n;
    let colorDist = distance(meanRgb, clamp(tpl.meanRgb, vec3<f32>(0.0), vec3<f32>(1.0)));
    results[t] = vec2<f32>(ncc, colorDist);
  }
}
