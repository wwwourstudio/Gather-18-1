// face_liveness.wgsl — GPU facial descriptor extraction + active anti-spoof liveness telemetry.
//
// ENTRY POINTS
//   cs_extract  @compute @workgroup_size(8, 8)  -> 1 workgroup (64 cells over the face ROI)
//     Extracts an 8x8 grid of cell summaries, reduces across the workgroup in shared memory,
//     writes a 128-D L2-normalized illumination-invariant facial descriptor plus 8 liveness metrics:
//       metrics[0] = interiorMotion (mean inter-frame delta inside face oval)
//       metrics[1] = eyeDelta       (upper-ROI blink/micro-saccade energy)
//       metrics[2] = yawProxy       (left-minus-right luma + edge balance for head turn)
//       metrics[3] = laplacianSharp (high-frequency micro-texture sharpness)
//       metrics[4] = meanLuma       (center ROI brightness in [0,1])
//       metrics[5] = contrastStd    (ROI luminance standard deviation)
//       metrics[6] = skinRatio      (YCbCr skin-chrominance fraction)
//       metrics[7] = parallaxScore  (interior motion minus border motion -> rejects rigid photo tilt)

const GRID_X : u32 = 8u;
const GRID_Y : u32 = 8u;
const CELLS : u32 = 64u;
const DESC_DIM : u32 = 128u;
const EPS : f32 = 1e-6;

struct RoiParams {
  roiMin : vec2<f32>,
  roiMax : vec2<f32>,
  texSize : vec2<f32>,
  _pad : vec2<f32>,
};

@group(0) @binding(0) var currFrame : texture_2d<f32>;
@group(0) @binding(1) var prevFrame : texture_2d<f32>;
@group(0) @binding(2) var samp : sampler;
@group(0) @binding(3) var<uniform> params : RoiParams;
@group(0) @binding(4) var<storage, read_write> outDesc : array<f32>;
@group(0) @binding(5) var<storage, read_write> outMetrics : array<f32>;

var<workgroup> sRawDesc : array<f32, 128>;
var<workgroup> sInteriorMot : array<f32, 64>;
var<workgroup> sBorderMot : array<f32, 64>;
var<workgroup> sEyeMot : array<f32, 64>;
var<workgroup> sLeftEnergy : array<f32, 64>;
var<workgroup> sRightEnergy : array<f32, 64>;
var<workgroup> sSharp : array<f32, 64>;
var<workgroup> sLuma : array<f32, 64>;
var<workgroup> sLuma2 : array<f32, 64>;
var<workgroup> sSkin : array<f32, 64>;

fn luma(c : vec3<f32>) -> f32 {
  return dot(clamp(c, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn isSkinRgb(c : vec3<f32>) -> f32 {
  let cb = 0.5 - 0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;
  let cr = 0.5 + 0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;
  let cbOk = step(0.30, cb) * step(cb, 0.52);
  let crOk = step(0.51, cr) * step(cr, 0.72);
  return cbOk * crOk;
}

@compute @workgroup_size(8, 8)
fn cs_extract(@builtin(local_invocation_id) lid : vec3<u32>) {
  let gx = lid.x;
  let gy = lid.y;
  let cellIdx = gy * GRID_X + gx;

  let lo = clamp(params.roiMin, vec2<f32>(0.0), vec2<f32>(0.98));
  let hi = clamp(params.roiMax, lo + vec2<f32>(0.02), vec2<f32>(1.0));
  let roiSpan = hi - lo;
  let cellSpan = roiSpan / vec2<f32>(f32(GRID_X), f32(GRID_Y));
  let uvCenter = lo + (vec2<f32>(f32(gx), f32(gy)) + vec2<f32>(0.5)) * cellSpan;

  let dx = vec2<f32>(max(cellSpan.x * 0.45, 1.0 / max(params.texSize.x, 64.0)), 0.0);
  let dy = vec2<f32>(0.0, max(cellSpan.y * 0.45, 1.0 / max(params.texSize.y, 64.0)));

  let c0 = clamp(textureSampleLevel(currFrame, samp, uvCenter, 0.0).rgb, vec3<f32>(0.0), vec3<f32>(1.0));
  let p0 = clamp(textureSampleLevel(prevFrame, samp, uvCenter, 0.0).rgb, vec3<f32>(0.0), vec3<f32>(1.0));

  let cL = luma(textureSampleLevel(currFrame, samp, clamp(uvCenter - dx, lo, hi), 0.0).rgb);
  let cR = luma(textureSampleLevel(currFrame, samp, clamp(uvCenter + dx, lo, hi), 0.0).rgb);
  let cU = luma(textureSampleLevel(currFrame, samp, clamp(uvCenter - dy, lo, hi), 0.0).rgb);
  let cD = luma(textureSampleLevel(currFrame, samp, clamp(uvCenter + dy, lo, hi), 0.0).rgb);

  let y0 = luma(c0);
  let py0 = luma(p0);
  let gxGrad = cR - cL;
  let gyGrad = cD - cU;
  let mag = sqrt(gxGrad * gxGrad + gyGrad * gyGrad);
  let lap = abs(4.0 * y0 - cL - cR - cU - cD);
  let motion = abs(y0 - py0);

  // Two illumination-invariant channels per cell: signed gradient energy & chroma warm-cool axis.
  let edgeSig = gxGrad * 0.7071 + gyGrad * 0.7071;
  let chromaDiff = (c0.r - c0.b) * 0.5 + mag * 0.5;
  sRawDesc[cellIdx * 2u] = edgeSig;
  sRawDesc[cellIdx * 2u + 1u] = chromaDiff;

  // Radial face oval mask (center pixels = face interior, outer corners = background border).
  let normPos = (vec2<f32>(f32(gx), f32(gy)) + vec2<f32>(0.5)) / vec2<f32>(f32(GRID_X), f32(GRID_Y)) - vec2<f32>(0.5);
  let radial = length(normPos * vec2<f32>(1.0, 0.88));
  let isInterior = select(0.0, 1.0, radial < 0.36);
  let isBorder = 1.0 - isInterior;

  // Eye band: rows 2..3 inside interior columns 1..6.
  let isEyeBand = select(0.0, 1.0, gy >= 2u && gy <= 3u && gx >= 1u && gx <= 6u);
  let isLeft = select(0.0, 1.0, gx < 4u);
  let isRight = 1.0 - isLeft;

  sInteriorMot[cellIdx] = motion * isInterior;
  sBorderMot[cellIdx] = motion * isBorder;
  sEyeMot[cellIdx] = (motion + lap * 0.25) * isEyeBand;
  sLeftEnergy[cellIdx] = (y0 + mag) * isLeft * isInterior;
  sRightEnergy[cellIdx] = (y0 + mag) * isRight * isInterior;
  sSharp[cellIdx] = lap;
  sLuma[cellIdx] = y0;
  sLuma2[cellIdx] = y0 * y0;
  sSkin[cellIdx] = isSkinRgb(c0) * isInterior;

  workgroupBarrier();

  if (cellIdx == 0u) {
    var normSq = 0.0;
    for (var i = 0u; i < DESC_DIM; i = i + 1u) {
      let v = sRawDesc[i];
      normSq = normSq + v * v;
    }
    let invNorm = 1.0 / max(sqrt(normSq), 1e-4);
    for (var i = 0u; i < DESC_DIM; i = i + 1u) {
      outDesc[i] = sRawDesc[i] * invNorm;
    }

    var sumIntMot = 0.0;
    var sumBordMot = 0.0;
    var sumEye = 0.0;
    var sumL = 0.0;
    var sumR = 0.0;
    var sumSharp = 0.0;
    var sumY = 0.0;
    var sumY2 = 0.0;
    var sumSkin = 0.0;
    for (var i = 0u; i < CELLS; i = i + 1u) {
      sumIntMot = sumIntMot + sInteriorMot[i];
      sumBordMot = sumBordMot + sBorderMot[i];
      sumEye = sumEye + sEyeMot[i];
      sumL = sumL + sLeftEnergy[i];
      sumR = sumR + sRightEnergy[i];
      sumSharp = sumSharp + sSharp[i];
      sumY = sumY + sLuma[i];
      sumY2 = sumY2 + sLuma2[i];
      sumSkin = sumSkin + sSkin[i];
    }

    let meanIntMot = sumIntMot / 36.0;
    let meanBordMot = sumBordMot / 28.0;
    let meanY = sumY / f32(CELLS);
    let varY = max(sumY2 / f32(CELLS) - meanY * meanY, 0.0);

    outMetrics[0] = meanIntMot;
    outMetrics[1] = sumEye / 12.0;
    outMetrics[2] = (sumL - sumR) / max(sumL + sumR, EPS);
    outMetrics[3] = sumSharp / f32(CELLS);
    outMetrics[4] = meanY;
    outMetrics[5] = sqrt(varY);
    outMetrics[6] = clamp(sumSkin / 36.0, 0.0, 1.0);
    outMetrics[7] = max(0.0, meanIntMot - meanBordMot * 0.85);
  }
}
