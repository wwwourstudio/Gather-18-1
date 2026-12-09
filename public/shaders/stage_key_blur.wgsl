// stage_key_blur.wgsl — Hardware-accelerated studio chroma key & background bokeh pass.
//
// ENTRY POINTS
//   vs_main, fs_main  Fullscreen triangle pass
//     mode 0 = pass-through
//     mode 1 = separable-style 13-tap background bokeh blur with foreground oval/luma preservation
//     mode 2 = HSV green-screen chroma key with spill suppression over dark studio backdrop

struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid : u32) -> VSOut {
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  var uv = array<vec2<f32>, 3>(
    vec2<f32>(0.0, 1.0),
    vec2<f32>(2.0, 1.0),
    vec2<f32>(0.0, -1.0),
  );
  var out : VSOut;
  out.pos = vec4<f32>(pos[vid], 0.0, 1.0);
  out.uv = uv[vid];
  return out;
}

struct KeyBlurParams {
  mode : u32,
  strength : f32,
  width : f32,
  height : f32,
  keyColor : vec3<f32>,
  similarity : f32,
  smoothness : f32,
  spill : f32,
  _pad : vec2<f32>,
};

@group(0) @binding(0) var srcTex : texture_2d<f32>;
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var<uniform> params : KeyBlurParams;

fn rgb2cbcr(c : vec3<f32>) -> vec2<f32> {
  let cb = 0.5 - 0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;
  let cr = 0.5 + 0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;
  return vec2<f32>(cb, cr);
}

@fragment
fn fs_main(@location(0) uv : vec2<f32>) -> @location(0) vec4<f32> {
  let base = clamp(textureSample(srcTex, samp, uv), vec4<f32>(0.0), vec4<f32>(1.0));
  if (params.mode == 0u) {
    return base;
  }

  let px = vec2<f32>(1.0 / max(params.width, 1.0), 1.0 / max(params.height, 1.0));

  if (params.mode == 1u) {
    // Foreground studio portrait oval + warm skin-preserving bokeh on background
    let p = (uv - vec2<f32>(0.5, 0.48)) * vec2<f32>(1.0, 0.72);
    let r = length(p);
    let c = base.rgb;
    let cbcr = rgb2cbcr(c);
    let skin = step(0.30, cbcr.x) * step(cbcr.x, 0.52) * step(0.51, cbcr.y) * step(cbcr.y, 0.72);
    let keep = clamp(1.0 - smoothstep(0.24, 0.44, r) + skin * 0.45, 0.0, 1.0);

    var blurAcc = c;
    let rad = max(1.0, params.strength * 8.0);
    let offsets = array<vec2<f32>, 8>(
      vec2<f32>( 1.0,  0.0), vec2<f32>(-1.0,  0.0),
      vec2<f32>( 0.0,  1.0), vec2<f32>( 0.0, -1.0),
      vec2<f32>( 0.7,  0.7), vec2<f32>(-0.7,  0.7),
      vec2<f32>( 0.7, -0.7), vec2<f32>(-0.7, -0.7)
    );
    for (var i = 0u; i < 8u; i = i + 1u) {
      blurAcc = blurAcc + textureSample(srcTex, samp, clamp(uv + offsets[i] * px * rad, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
      blurAcc = blurAcc + textureSample(srcTex, samp, clamp(uv + offsets[i] * px * rad * 2.1, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    }
    let blurred = blurAcc / 17.0;
    return vec4<f32>(mix(blurred, c, keep), base.a);
  }

  // Mode 2: chroma-key green screen with edge spill suppression
  let keyCc = rgb2cbcr(params.keyColor);
  let pixCc = rgb2cbcr(base.rgb);
  let dist = distance(pixCc, keyCc);
  let sim = max(0.04, params.similarity);
  let sm = max(0.02, params.smoothness);
  let alpha = smoothstep(sim, sim + sm, dist);

  var fg = base.rgb;
  let greenExcess = max(0.0, fg.g - max(fg.r, fg.b));
  fg.g = fg.g - greenExcess * clamp(params.spill, 0.0, 1.0);
  let bg = mix(vec3<f32>(0.06, 0.08, 0.13), vec3<f32>(0.11, 0.14, 0.22), uv.y);
  return vec4<f32>(mix(bg, fg, alpha), 1.0);
}
