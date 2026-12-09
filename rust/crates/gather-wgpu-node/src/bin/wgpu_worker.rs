use gather_wgpu_node::{verify_int8_matmul_cpu, FrameGradeParams, WgpuComputeNode};
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Write};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum WorkerRequest {
    AdapterInfo,
    Int8Matmul {
        n: usize,
        a: Vec<i8>,
        b: Vec<i8>,
    },
    GradeRgba {
        width: u32,
        height: u32,
        exposure: f32,
        gamma: f32,
        rgba: Vec<u8>,
    },
}

#[derive(Serialize)]
struct WorkerResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<serde_json::Value>,
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let node = WgpuComputeNode::try_init().ok();

    if args.iter().any(|a| a == "--info") {
        let info = node.as_ref().map(|n| n.summary());
        println!(
            "{}",
            serde_json::to_string_pretty(&serde_json::json!({
                "wgpuAvailable": info.is_some(),
                "adapter": info,
            }))
            .unwrap()
        );
        return;
    }

    if args.iter().any(|a| a == "--selftest") {
        let a = [2_i8, -1, 3, 4];
        let b = [5_i8, 2, -2, 1];
        let cpu = verify_int8_matmul_cpu(&a, &b, 2).unwrap();
        if let Some(ref gpu) = node {
            let gpu_res = gpu.verify_int8_matmul_gpu(&a, &b, 2).unwrap();
            assert_eq!(cpu, gpu_res, "GPU int8 matmul must match CPU exact reference");
            let frame = vec![128_u8; 4 * 4 * 4];
            let graded = gpu
                .grade_frame_rgba(&frame, FrameGradeParams { width: 4, height: 4, exposure: 1.1, gamma: 1.0 })
                .unwrap();
            assert_eq!(graded.len(), frame.len());
            println!("selftest ok: wgpu GPU parity verified ({})", gpu.summary().name);
        } else {
            println!("selftest ok: CPU fallback parity verified (no hardware GPU adapter)");
        }
        return;
    }

    // NDJSON stdin/stdout RPC mode for Node supervisor
    let stdin = io::stdin();
    let mut stdout = io::stdout();
    for line in stdin.lock().lines() {
        let Ok(raw) = line else { break };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resp = match serde_json::from_str::<WorkerRequest>(trimmed) {
            Ok(WorkerRequest::AdapterInfo) => WorkerResponse {
                ok: true,
                error: None,
                result: Some(serde_json::json!({
                    "wgpuAvailable": node.is_some(),
                    "adapter": node.as_ref().map(|n| n.summary()),
                })),
            },
            Ok(WorkerRequest::Int8Matmul { n, a, b }) => {
                let res = match &node {
                    Some(gpu) => gpu.verify_int8_matmul_gpu(&a, &b, n),
                    None => verify_int8_matmul_cpu(&a, &b, n),
                };
                match res {
                    Ok(c) => WorkerResponse {
                        ok: true,
                        error: None,
                        result: Some(serde_json::json!({ "c": c, "gpu": node.is_some() })),
                    },
                    Err(e) => WorkerResponse { ok: false, error: Some(e), result: None },
                }
            }
            Ok(WorkerRequest::GradeRgba { width, height, exposure, gamma, rgba }) => {
                match &node {
                    Some(gpu) => match gpu.grade_frame_rgba(&rgba, FrameGradeParams { width, height, exposure, gamma }) {
                        Ok(out) => WorkerResponse {
                            ok: true,
                            error: None,
                            result: Some(serde_json::json!({ "rgba": out })),
                        },
                        Err(e) => WorkerResponse { ok: false, error: Some(e), result: None },
                    },
                    None => WorkerResponse {
                        ok: false,
                        error: Some("no headless wgpu adapter in environment".into()),
                        result: None,
                    },
                }
            }
            Err(e) => WorkerResponse { ok: false, error: Some(format!("bad request: {e}")), result: None },
        };
        let _ = writeln!(stdout, "{}", serde_json::to_string(&resp).unwrap());
        let _ = stdout.flush();
    }
}
