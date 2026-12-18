use bytemuck::{Pod, Zeroable};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use wgpu::util::DeviceExt;

/// Headless WGSL compute kernel for native wgpu broadcast stage grading (ACES + exposure + gamma).
pub const STAGE_TONEMAP_WGSL: &str = r#"
struct GradeParams {
  width: u32,
  height: u32,
  exposure: f32,
  gamma: f32,
}

@group(0) @binding(0) var<uniform> params: GradeParams;
@group(0) @binding(1) var<storage, read> src_rgba: array<u32>;
@group(0) @binding(2) var<storage, read_write> dst_rgba: array<u32>;

fn aces_filmic(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let total = params.width * params.height;
  let idx = gid.x;
  if (idx >= total) { return; }
  let packed = src_rgba[idx];
  let r = f32(packed & 255u) / 255.0;
  let g = f32((packed >> 8u) & 255u) / 255.0;
  let b = f32((packed >> 16u) & 255u) / 255.0;
  let a = (packed >> 24u) & 255u;

  let graded = pow(aces_filmic(vec3<f32>(r, g, b) * params.exposure), vec3<f32>(1.0 / max(0.4, params.gamma)));
  let or_u = u32(round(graded.r * 255.0)) & 255u;
  let og_u = u32(round(graded.g * 255.0)) & 255u;
  let ob_u = u32(round(graded.b * 255.0)) & 255u;
  dst_rgba[idx] = or_u | (og_u << 8u) | (ob_u << 16u) | (a << 24u);
}
"#;

/// Headless WGSL compute kernel for face descriptor & anti-spoof liveness extraction over packed RGBA buffers.
pub const FACE_LIVENESS_NODE_WGSL: &str = r#"
struct RoiNodeParams {
  width: u32,
  height: u32,
  _pad0: u32,
  _pad1: u32,
}

@group(0) @binding(0) var<uniform> params: RoiNodeParams;
@group(0) @binding(1) var<storage, read> curr_rgba: array<u32>;
@group(0) @binding(2) var<storage, read> prev_rgba: array<u32>;
@group(0) @binding(3) var<storage, read_write> out_desc: array<f32>;
@group(0) @binding(4) var<storage, read_write> out_metrics: array<f32>;

var<workgroup> s_desc: array<f32, 128>;
var<workgroup> s_int_mot: array<f32, 64>;
var<workgroup> s_brd_mot: array<f32, 64>;
var<workgroup> s_eye_mot: array<f32, 64>;
var<workgroup> s_left: array<f32, 64>;
var<workgroup> s_right: array<f32, 64>;
var<workgroup> s_sharp: array<f32, 64>;
var<workgroup> s_luma: array<f32, 64>;

fn unpack_rgb(p: u32) -> vec3<f32> {
  return vec3<f32>(
    f32(p & 255u) / 255.0,
    f32((p >> 8u) & 255u) / 255.0,
    f32((p >> 16u) & 255u) / 255.0,
  );
}

fn luma_rgb(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn sample_luma(buf: ptr<storage, array<u32>, read>, x: u32, y: u32) -> f32 {
  let cx = min(x, params.width - 1u);
  let cy = min(y, params.height - 1u);
  return luma_rgb(unpack_rgb((*buf)[cy * params.width + cx]));
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(local_invocation_id) lid: vec3<u32>) {
  if (params.width < 8u || params.height < 8u) { return; }
  let gx = lid.x;
  let gy = lid.y;
  let cid = gy * 8u + gx;
  let px = ((gx * 7u + 12u) * params.width) / 80u;
  let py = ((gy * 7u + 12u) * params.height) / 80u;
  let step_x = max(1u, params.width / 32u);
  let step_y = max(1u, params.height / 32u);

  let rgb = unpack_rgb(curr_rgba[py * params.width + px]);
  let y0 = luma_rgb(rgb);
  let py0 = luma_rgb(unpack_rgb(prev_rgba[py * params.width + px]));
  let yL = sample_luma(&curr_rgba, select(0u, px - step_x, px >= step_x), py);
  let yR = sample_luma(&curr_rgba, px + step_x, py);
  let yU = sample_luma(&curr_rgba, px, select(0u, py - step_y, py >= step_y));
  let yD = sample_luma(&curr_rgba, px, py + step_y);

  let grad_x = yR - yL;
  let grad_y = yD - yU;
  let mag = sqrt(grad_x * grad_x + grad_y * grad_y);
  let lap = abs(4.0 * y0 - yL - yR - yU - yD);
  let mot = abs(y0 - py0);

  s_desc[cid * 2u] = (grad_x + grad_y) * 0.7071;
  s_desc[cid * 2u + 1u] = (rgb.r - rgb.b) * 0.5 + mag * 0.5;

  let nx = (f32(gx) + 0.5) / 8.0 - 0.5;
  let ny = (f32(gy) + 0.5) / 8.0 - 0.5;
  let interior = select(0.0, 1.0, length(vec2<f32>(nx, ny * 0.88)) < 0.36);
  s_int_mot[cid] = mot * interior;
  s_brd_mot[cid] = mot * (1.0 - interior);
  s_eye_mot[cid] = (mot + lap * 0.25) * select(0.0, 1.0, gy >= 2u && gy <= 3u && gx >= 1u && gx <= 6u);
  s_left[cid] = (y0 + mag) * select(0.0, 1.0, gx < 4u) * interior;
  s_right[cid] = (y0 + mag) * select(0.0, 1.0, gx >= 4u) * interior;
  s_sharp[cid] = lap;
  s_luma[cid] = y0;

  workgroupBarrier();

  if (cid == 0u) {
    var norm_sq = 0.0;
    for (var i = 0u; i < 128u; i = i + 1u) {
      norm_sq = norm_sq + s_desc[i] * s_desc[i];
    }
    let inv = 1.0 / max(sqrt(norm_sq), 1e-4);
    for (var i = 0u; i < 128u; i = i + 1u) {
      out_desc[i] = s_desc[i] * inv;
    }

    var sum_im = 0.0;
    var sum_bm = 0.0;
    var sum_eye = 0.0;
    var sum_l = 0.0;
    var sum_r = 0.0;
    var sum_sh = 0.0;
    var sum_y = 0.0;
    for (var i = 0u; i < 64u; i = i + 1u) {
      sum_im = sum_im + s_int_mot[i];
      sum_bm = sum_bm + s_brd_mot[i];
      sum_eye = sum_eye + s_eye_mot[i];
      sum_l = sum_l + s_left[i];
      sum_r = sum_r + s_right[i];
      sum_sh = sum_sh + s_sharp[i];
      sum_y = sum_y + s_luma[i];
    }
    let mean_im = sum_im / 36.0;
    let mean_bm = sum_bm / 28.0;
    out_metrics[0] = mean_im;
    out_metrics[1] = sum_eye / 12.0;
    out_metrics[2] = (sum_l - sum_r) / max(sum_l + sum_r, 1e-6);
    out_metrics[3] = sum_sh / 64.0;
    out_metrics[4] = sum_y / 64.0;
    out_metrics[5] = max(0.0, mean_im - mean_bm * 0.85);
  }
}
"#;

/// Exact Protocol 1 int8 matrix multiply WGSL kernel (`int8in-int32acc`).
pub const INT8_MATMUL_WGSL: &str = r#"
struct MatParams {
  n: u32,
  _p0: u32,
  _p1: u32,
  _p2: u32,
}

@group(0) @binding(0) var<uniform> params: MatParams;
@group(0) @binding(1) var<storage, read> a_i32: array<i32>;
@group(0) @binding(2) var<storage, read> b_i32: array<i32>;
@group(0) @binding(3) var<storage, read_write> c_i32: array<i32>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let n = params.n;
  if (gid.x >= n || gid.y >= n) { return; }
  let row = gid.y;
  let col = gid.x;
  var acc: i32 = 0;
  for (var t: u32 = 0u; t < n; t = t + 1u) {
    acc = acc + a_i32[row * n + t] * b_i32[t * n + col];
  }
  c_i32[row * n + col] = acc;
}
"#;

#[repr(C)]
#[derive(Copy, Clone, Debug, Pod, Zeroable, Serialize, Deserialize)]
pub struct FrameGradeParams {
    pub width: u32,
    pub height: u32,
    pub exposure: f32,
    pub gamma: f32,
}

#[repr(C)]
#[derive(Copy, Clone, Debug, Pod, Zeroable)]
struct RoiNodeParams {
    width: u32,
    height: u32,
    _pad0: u32,
    _pad1: u32,
}

#[repr(C)]
#[derive(Copy, Clone, Debug, Pod, Zeroable)]
struct MatParams {
    n: u32,
    _p0: u32,
    _p1: u32,
    _p2: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FaceLivenessOutput {
    pub descriptor: Vec<f32>,
    pub interior_motion: f32,
    pub eye_delta: f32,
    pub yaw_proxy: f32,
    pub sharpness: f32,
    pub mean_luma: f32,
    pub parallax: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdapterSummary {
    pub name: String,
    pub backend: String,
    pub device_type: String,
}

pub struct WgpuComputeNode {
    pub instance: wgpu::Instance,
    pub adapter: wgpu::Adapter,
    pub device: wgpu::Device,
    pub queue: wgpu::Queue,
}

impl WgpuComputeNode {
    /// Attempts to acquire a native headless GPU adapter (Vulkan/Metal/DX12/GL).
    pub fn try_init() -> Result<Self, String> {
        let instance = wgpu::Instance::default();
        let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            compatible_surface: None,
            force_fallback_adapter: false,
        }))
        .ok_or_else(|| "no suitable wgpu adapter found".to_string())?;

        let (device, queue) = pollster::block_on(adapter.request_device(
            &wgpu::DeviceDescriptor {
                label: Some("gather-wgpu-node"),
                required_features: wgpu::Features::empty(),
                required_limits: wgpu::Limits::downlevel_defaults(),
                memory_hints: wgpu::MemoryHints::Performance,
            },
            None,
        ))
        .map_err(|e| format!("request_device failed: {e}"))?;

        Ok(Self {
            instance,
            adapter,
            device,
            queue,
        })
    }

    pub fn summary(&self) -> AdapterSummary {
        let info = self.adapter.get_info();
        AdapterSummary {
            name: info.name,
            backend: format!("{:?}", info.backend),
            device_type: format!("{:?}", info.device_type),
        }
    }

    fn read_staging_bytes(&self, src_buf: &wgpu::Buffer, size: u64) -> Result<Vec<u8>, String> {
        let staging = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("staging-read"),
            size,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("copy-to-staging"),
            });
        encoder.copy_buffer_to_buffer(src_buf, 0, &staging, 0, size);
        self.queue.submit(Some(encoder.finish()));

        let slice = staging.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        self.device.poll(wgpu::Maintain::Wait);
        rx.recv()
            .map_err(|e| format!("staging recv failed: {e}"))?
            .map_err(|e| format!("staging map failed: {e:?}"))?;

        let data = slice.get_mapped_range().to_vec();
        staging.unmap();
        Ok(data)
    }

    /// Runs full headless WGSL ACES tonemap + exposure + gamma compute pass on an RGBA pixel buffer.
    pub fn grade_frame_rgba(&self, rgba: &[u8], params: FrameGradeParams) -> Result<Vec<u8>, String> {
        let pixels = (params.width as usize).saturating_mul(params.height as usize);
        if pixels == 0 || rgba.len() != pixels * 4 {
            return Err("invalid RGBA buffer dimensions".into());
        }
        let packed_words: Vec<u32> = bytemuck::cast_slice(rgba).to_vec();
        let byte_size = (pixels * 4) as u64;

        let shader = self.device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("stage-tonemap"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(STAGE_TONEMAP_WGSL)),
        });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("stage-tonemap-pipe"),
            layout: None,
            module: &shader,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });

        let ubo = self.device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("grade-ubo"),
            contents: bytemuck::bytes_of(&params),
            usage: wgpu::BufferUsages::UNIFORM,
        });
        let src_buf = self.device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("grade-src"),
            contents: bytemuck::cast_slice(&packed_words),
            usage: wgpu::BufferUsages::STORAGE,
        });
        let dst_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("grade-dst"),
            size: byte_size,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });

        let bgl = pipeline.get_bind_group_layout(0);
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("grade-bg"),
            layout: &bgl,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: ubo.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: src_buf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: dst_buf.as_entire_binding() },
            ],
        });

        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("grade-dispatch"),
        });
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor::default());
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &bg, &[]);
            pass.dispatch_workgroups(((pixels as u32) + 63) / 64, 1, 1);
        }
        self.queue.submit(Some(encoder.finish()));
        self.read_staging_bytes(&dst_buf, byte_size)
    }

    /// Runs headless GPU face descriptor + liveness motion extraction across two RGBA frames.
    pub fn extract_face_liveness_rgba(
        &self,
        curr_rgba: &[u8],
        prev_rgba: &[u8],
        width: u32,
        height: u32,
    ) -> Result<FaceLivenessOutput, String> {
        let expect = (width as usize).saturating_mul(height as usize).saturating_mul(4);
        if expect == 0 || curr_rgba.len() != expect || prev_rgba.len() != expect {
            return Err("invalid RGBA dimensions for face liveness".into());
        }
        let shader = self.device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("face-liveness-node"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(FACE_LIVENESS_NODE_WGSL)),
        });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("face-liveness-pipe"),
            layout: None,
            module: &shader,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });
        let ubo_val = RoiNodeParams { width, height, _pad0: 0, _pad1: 0 };
        let ubo = self.device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("face-ubo"),
            contents: bytemuck::bytes_of(&ubo_val),
            usage: wgpu::BufferUsages::UNIFORM,
        });
        let curr_buf = self.device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("face-curr"),
            contents: curr_rgba,
            usage: wgpu::BufferUsages::STORAGE,
        });
        let prev_buf = self.device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("face-prev"),
            contents: prev_rgba,
            usage: wgpu::BufferUsages::STORAGE,
        });
        let desc_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("face-desc"),
            size: 128 * 4,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });
        let metrics_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("face-metrics"),
            size: 6 * 4,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });

        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("face-bg"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: ubo.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: curr_buf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: prev_buf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: desc_buf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 4, resource: metrics_buf.as_entire_binding() },
            ],
        });
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor::default());
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &bg, &[]);
            pass.dispatch_workgroups(1, 1, 1);
        }
        self.queue.submit(Some(encoder.finish()));

        let desc_raw = self.read_staging_bytes(&desc_buf, 128 * 4)?;
        let met_raw = self.read_staging_bytes(&metrics_buf, 6 * 4)?;
        let descriptor: Vec<f32> = bytemuck::cast_slice(&desc_raw).to_vec();
        let met: &[f32] = bytemuck::cast_slice(&met_raw);
        Ok(FaceLivenessOutput {
            descriptor,
            interior_motion: met[0],
            eye_delta: met[1],
            yaw_proxy: met[2],
            sharpness: met[3],
            mean_luma: met[4],
            parallax: met[5],
        })
    }

    /// Executes Protocol 1 exact int8xint8->int32 matrix multiplication on the GPU.
    pub fn verify_int8_matmul_gpu(&self, a: &[i8], b: &[i8], n: usize) -> Result<Vec<i32>, String> {
        if n == 0 || a.len() != n * n || b.len() != n * n {
            return Err("matrix dimension mismatch".into());
        }
        let a_i32: Vec<i32> = a.iter().map(|&v| v as i32).collect();
        let b_i32: Vec<i32> = b.iter().map(|&v| v as i32).collect();
        let out_bytes = (n * n * 4) as u64;

        let shader = self.device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("int8-matmul"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(INT8_MATMUL_WGSL)),
        });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("int8-matmul-pipe"),
            layout: None,
            module: &shader,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });
        let ubo = self.device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("mat-ubo"),
            contents: bytemuck::bytes_of(&MatParams { n: n as u32, _p0: 0, _p1: 0, _p2: 0 }),
            usage: wgpu::BufferUsages::UNIFORM,
        });
        let a_buf = self.device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("mat-a"),
            contents: bytemuck::cast_slice(&a_i32),
            usage: wgpu::BufferUsages::STORAGE,
        });
        let b_buf = self.device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("mat-b"),
            contents: bytemuck::cast_slice(&b_i32),
            usage: wgpu::BufferUsages::STORAGE,
        });
        let c_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("mat-c"),
            size: out_bytes,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });

        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("mat-bg"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: ubo.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: a_buf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: b_buf.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: c_buf.as_entire_binding() },
            ],
        });
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor::default());
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &bg, &[]);
            let wg = ((n as u32) + 7) / 8;
            pass.dispatch_workgroups(wg, wg, 1);
        }
        self.queue.submit(Some(encoder.finish()));
        let raw = self.read_staging_bytes(&c_buf, out_bytes)?;
        Ok(bytemuck::cast_slice(&raw).to_vec())
    }
}

/// Deterministic CPU parity reference for exact int8 matrix multiplication (`int8in-int32acc`).
pub fn verify_int8_matmul_cpu(a: &[i8], b: &[i8], n: usize) -> Result<Vec<i32>, String> {
    if a.len() != n * n || b.len() != n * n {
        return Err("matrix dimension mismatch".into());
    }
    let mut c = vec![0_i32; n * n];
    for i in 0..n {
        for t in 0..n {
            let av = a[i * n + t] as i32;
            for j in 0..n {
                c[i * n + j] += av * (b[t * n + j] as i32);
            }
        }
    }
    Ok(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shaders_define_compute_entrypoints() {
        assert!(STAGE_TONEMAP_WGSL.contains("@compute @workgroup_size(64, 1, 1)"));
        assert!(STAGE_TONEMAP_WGSL.contains("aces_filmic"));
        assert!(FACE_LIVENESS_NODE_WGSL.contains("@compute @workgroup_size(8, 8, 1)"));
        assert!(INT8_MATMUL_WGSL.contains("@compute @workgroup_size(8, 8, 1)"));
    }

    #[test]
    fn exact_int8_reference_matmul() {
        let a = [1_i8, 2, -3, 4];
        let b = [5_i8, -1, 2, 3];
        let c = verify_int8_matmul_cpu(&a, &b, 2).unwrap();
        assert_eq!(c, vec![9, 5, -7, 15]);
    }
}
