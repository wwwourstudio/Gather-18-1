// motion_grid.wgsl — where the movement is, for the 9:16 follow crop.
//
// PURPOSE
//   The tall companion picture has to decide what to keep. Reading a whole frame back to the CPU
//   every time would cost more than the crop is worth, so the GPU reduces the frame to a 64 x 36
//   grid of motion energy and only those 2,304 floats are ever read back — 9 KB a frame.
//
// ENTRY POINT
//   cs_main  @compute @workgroup_size(8, 4)
//     dispatchWorkgroups(8, 9)  ->  64 x 36 invocations, one per cell.
//
// BIND GROUP 0 (pipeline layout 'auto')
//   0  texture_2d<f32>              curr   this frame
//   1  texture_2d<f32>              prev   the frame before it
//   2  sampler                      samp   filtering: linear, clamp-to-edge
//   3  storage buffer, read_write   out    array<f32, 2304>, row-major, 64 wide
//
// There is no uniform: the grid is fixed at 64 x 36 and the sampling is in normalized coordinates,
// so the same pipeline works for any source size.
//
// WHAT A CELL HOLDS
//   The mean of |luma(curr) - luma(prev)| over a 4 x 4 grid of sample points inside the cell, in
//   [0,1]. Rec. 709 luma weights. Linear filtering means each of the sixteen samples is already an
//   average of the texels around it, so a cell is a cheap 16-tap estimate rather than 16 texels.
//
// COST
//   2,304 invocations, 32 samples each. Trivial next to a fullscreen pass.
//
// NO NaN
//   Both inputs are clamped to [0,1] before the difference, and the divisor is the constant 16.

const GRID_W : u32 = 64u;
const GRID_H : u32 = 36u;
const SAMPLES : u32 = 4u;    // per axis, so 16 per cell

@group(0) @binding(0) var curr : texture_2d<f32>;
@group(0) @binding(1) var prev : texture_2d<f32>;
@group(0) @binding(2) var samp : sampler;
@group(0) @binding(3) var<storage, read_write> out : array<f32>;

fn luma(c : vec3<f32>) -> f32 {
  return dot(clamp(c, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(0.2126, 0.7152, 0.0722));
}

@compute @workgroup_size(8, 4)
fn cs_main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= GRID_W || gid.y >= GRID_H) { return; }

  let cell = vec2<f32>(1.0 / f32(GRID_W), 1.0 / f32(GRID_H));
  let origin = vec2<f32>(f32(gid.x), f32(gid.y)) * cell;
  let step = cell / f32(SAMPLES);

  var total = 0.0;
  for (var sy = 0u; sy < SAMPLES; sy = sy + 1u) {
    for (var sx = 0u; sx < SAMPLES; sx = sx + 1u) {
      // Sample at the centre of each sub-cell, so the 4 x 4 grid covers the cell evenly.
      let uv = origin + (vec2<f32>(f32(sx), f32(sy)) + vec2<f32>(0.5)) * step;
      let a = luma(textureSampleLevel(curr, samp, uv, 0.0).rgb);
      let b = luma(textureSampleLevel(prev, samp, uv, 0.0).rgb);
      total = total + abs(a - b);
    }
  }

  out[gid.y * GRID_W + gid.x] = total / f32(SAMPLES * SAMPLES);
}
