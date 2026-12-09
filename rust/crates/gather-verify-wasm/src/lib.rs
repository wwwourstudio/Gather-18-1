use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use wasm_bindgen::prelude::*;

type HmacSha256 = Hmac<Sha256>;

const P_LEAF: &[u8] = b"gather/verify/v1/leaf";
const P_NODE: &[u8] = b"gather/verify/v1/node";
const P_ROOT: &[u8] = b"gather/verify/v1/root";
const P_LIVE: &[u8] = b"gather/liveness/v1";

const PHILOX_M0: u32 = 0xD251_1F53;
const PHILOX_M1: u32 = 0xCD9E_8D57;
const PHILOX_W0: u32 = 0x9E37_79B9;
const PHILOX_W1: u32 = 0xBB67_AE85;

/// Normative 32x32 -> 64 product via 16-bit limbs (matches WGSL / Protocol 1 JS bit-for-bit).
#[inline]
pub fn mulhilo32(a: u32, b: u32) -> (u32, u32) {
    let alo = a & 0xFFFF;
    let ahi = a >> 16;
    let blo = b & 0xFFFF;
    let bhi = b >> 16;

    let p0 = alo * blo;
    let p1 = ahi * blo;
    let p2 = alo * bhi;
    let p3 = ahi * bhi;

    let mid = p1 + (p0 >> 16) + (p2 & 0xFFFF);
    let low = (p0 & 0xFFFF) | ((mid & 0xFFFF) << 16);
    let high = p3 + (mid >> 16) + (p2 >> 16);
    (high, low)
}

pub fn philox4x32_10(ctr: [u32; 4], key: [u32; 2]) -> [u32; 4] {
    let [mut c0, mut c1, mut c2, mut c3] = ctr;
    let [mut k0, mut k1] = key;
    for r in 0..10 {
        let (hi0, lo0) = mulhilo32(PHILOX_M0, c0);
        let (hi1, lo1) = mulhilo32(PHILOX_M1, c2);
        c0 = hi1 ^ c1 ^ k0;
        c1 = lo1;
        c2 = hi0 ^ c3 ^ k1;
        c3 = lo0;
        if r < 9 {
            k0 = k0.wrapping_add(PHILOX_W0);
            k1 = k1.wrapping_add(PHILOX_W1);
        }
    }
    [c0, c1, c2, c3]
}

fn round_half_even(v: f64) -> f64 {
    let f = v.floor();
    let d = v - f;
    if d > 0.5 {
        f + 1.0
    } else if d < 0.5 {
        f
    } else if f % 2.0 == 0.0 {
        f
    } else {
        f + 1.0
    }
}

/// IEEE-754 binary16 rounding (round-half-to-even), matching Protocol 1 `f16round`.
pub fn f16round(x: f64) -> f64 {
    if x.is_nan() || !x.is_finite() || x == 0.0 {
        return x;
    }
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let a = x.abs();
    let f16_min_sub = 2.0_f64.powi(-24);
    let f16_min_norm = 2.0_f64.powi(-14);
    let f16_max = 65504.0_f64;

    if a < f16_min_sub / 2.0 {
        return sign * 0.0;
    }
    if a < f16_min_norm {
        return sign * round_half_even(a / f16_min_sub) * f16_min_sub;
    }
    let mut e = a.log2().floor() as i32;
    if a >= 2.0_f64.powi(e + 1) {
        e += 1;
    }
    if a < 2.0_f64.powi(e) {
        e -= 1;
    }
    if e > 15 {
        return sign * f64::INFINITY;
    }
    let q = 2.0_f64.powi(e - 10);
    let r = round_half_even(a / q) * q;
    if r > f16_max {
        sign * f64::INFINITY
    } else {
        sign * r
    }
}

pub fn merkle_leaf(index: u32, row_bytes: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(P_LEAF);
    h.update(index.to_le_bytes());
    h.update(row_bytes);
    h.finalize().into()
}

pub fn merkle_node(left: &[u8; 32], right: &[u8; 32]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(P_NODE);
    h.update(left);
    h.update(right);
    h.finalize().into()
}

/// CVE-2012-2459-safe Merkle root: promotes odd leaf without duplication and binds row count.
pub fn merkle_root(leaves: &[[u8; 32]]) -> Option<[u8; 32]> {
    if leaves.is_empty() {
        return None;
    }
    let mut level = leaves.to_vec();
    while level.len() > 1 {
        let mut up = Vec::with_capacity((level.len() + 1) / 2);
        for pair in level.chunks(2) {
            if pair.len() == 2 {
                up.push(merkle_node(&pair[0], &pair[1]));
            } else {
                up.push(pair[0]);
            }
        }
        level = up;
    }
    let mut h = Sha256::new();
    h.update(P_ROOT);
    h.update((leaves.len() as u32).to_le_bytes());
    h.update(level[0]);
    Some(h.finalize().into())
}

pub fn gcd_u64(mut a: u64, mut b: u64) -> u64 {
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a
}

pub fn factor_distinct_primes(mut n: u64) -> Vec<u64> {
    let mut primes = Vec::new();
    if n < 2 {
        return primes;
    }
    if n % 2 == 0 {
        primes.push(2);
        while n % 2 == 0 {
            n /= 2;
        }
    }
    let mut p = 3_u64;
    while p.saturating_mul(p) <= n {
        if n % p == 0 {
            primes.push(p);
            while n % p == 0 {
                n /= p;
            }
        }
        p += 2;
    }
    if n > 1 {
        primes.push(n);
    }
    primes
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AbcWitness {
    pub a: u64,
    pub b: u64,
    pub c: u64,
    pub rad: u64,
    pub quality: f64,
    pub is_hit: bool,
    pub merkle_root_hex: String,
    pub distinct_primes: Vec<u64>,
}

pub fn verify_abc_triple(a: u64, b: u64, c: u64) -> Result<AbcWitness, String> {
    if a == 0 || b == 0 || c == 0 {
        return Err("abc components must be positive integers".into());
    }
    if a.checked_add(b) != Some(c) {
        return Err("a + b != c".into());
    }
    if gcd_u64(a, b) != 1 {
        return Err("gcd(a, b) != 1".into());
    }
    let mut primes = factor_distinct_primes(a);
    primes.extend(factor_distinct_primes(b));
    primes.extend(factor_distinct_primes(c));
    primes.sort_unstable();
    primes.dedup();

    let rad = primes
        .iter()
        .try_fold(1_u64, |acc, &p| acc.checked_mul(p))
        .ok_or_else(|| "rad(abc) overflowed u64".to_string())?;

    let quality = if rad > 1 {
        (c as f64).ln() / (rad as f64).ln()
    } else {
        0.0
    };
    let leaves: Vec<[u8; 32]> = [a, b, c, rad]
        .iter()
        .enumerate()
        .map(|(i, &val)| merkle_leaf(i as u32, &val.to_le_bytes()))
        .collect();
    let root = merkle_root(&leaves).ok_or_else(|| "failed merkle root".to_string())?;

    Ok(AbcWitness {
        a,
        b,
        c,
        rad,
        quality,
        is_hit: quality > 1.0,
        merkle_root_hex: root.iter().map(|b| format!("{b:02x}")).collect(),
        distinct_primes: primes,
    })
}

/// Quantize a normalized float facial descriptor [-1.0, 1.0] into compact int8 bytes.
pub fn quantize_descriptor(desc: &[f32]) -> Vec<i8> {
    desc.iter()
        .map(|&v| {
            let clamped = if v.is_finite() { v.clamp(-1.0, 1.0) } else { 0.0 };
            (clamped * 127.0).round() as i8
        })
        .collect()
}

/// Exact cosine similarity on float32 descriptors.
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len().min(b.len());
    if n == 0 {
        return 0.0;
    }
    let mut dot = 0.0_f64;
    let mut na = 0.0_f64;
    let mut nb = 0.0_f64;
    for i in 0..n {
        let av = if a[i].is_finite() { a[i] as f64 } else { 0.0 };
        let bv = if b[i].is_finite() { b[i] as f64 } else { 0.0 };
        dot += av * bv;
        na += av * av;
        nb += bv * bv;
    }
    let denom = na.sqrt() * nb.sqrt();
    if denom > 1e-9 {
        (dot / denom) as f32
    } else {
        0.0
    }
}

/// Deterministic integer cosine similarity over quantized int8 descriptors.
pub fn cosine_similarity_quantized(a: &[i8], b: &[i8]) -> f32 {
    let n = a.len().min(b.len());
    if n == 0 {
        return 0.0;
    }
    let mut dot = 0_i64;
    let mut na = 0_i64;
    let mut nb = 0_i64;
    for i in 0..n {
        let av = a[i] as i64;
        let bv = b[i] as i64;
        dot += av * bv;
        na += av * av;
        nb += bv * bv;
    }
    let denom = (na as f64).sqrt() * (nb as f64).sqrt();
    if denom > 1e-9 {
        (dot as f64 / denom) as f32
    } else {
        0.0
    }
}

/// Cryptographic face + liveness frame commitment bound to server nonce, uid, and WGSL metrics.
pub fn compute_liveness_commitment(
    nonce: &str,
    uid: &str,
    quantized_desc: &[i8],
    metrics_scaled: &[i32],
) -> String {
    let desc_bytes: Vec<u8> = quantized_desc.iter().map(|&v| v as u8).collect();
    let mut metric_bytes = Vec::with_capacity(metrics_scaled.len() * 4);
    for &m in metrics_scaled {
        metric_bytes.extend_from_slice(&m.to_le_bytes());
    }
    let leaf0 = merkle_leaf(0, nonce.as_bytes());
    let leaf1 = merkle_leaf(1, uid.as_bytes());
    let leaf2 = merkle_leaf(2, &desc_bytes);
    let leaf3 = merkle_leaf(3, &metric_bytes);
    let root = merkle_root(&[leaf0, leaf1, leaf2, leaf3]).unwrap_or([0_u8; 32]);

    let mut h = Sha256::new();
    h.update(P_LIVE);
    h.update(root);
    h.update(nonce.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LivenessVerificationReceipt {
    pub ok: bool,
    pub reason: String,
    pub commitment_hex: String,
    pub philox_tag_hex: String,
    pub similarity_margin: f32,
}

/// Verifies liveness metrics + builds an HMAC-Philox signed attestation receipt.
pub fn sign_liveness_receipt(
    nonce: &str,
    uid: &str,
    server_key: &[u8],
    quantized_desc: &[i8],
    metrics_scaled: &[i32],
) -> LivenessVerificationReceipt {
    let commitment_hex = compute_liveness_commitment(nonce, uid, quantized_desc, metrics_scaled);
    let luma = *metrics_scaled.get(4).unwrap_or(&0);
    let contrast = *metrics_scaled.get(5).unwrap_or(&0);
    let parallax = *metrics_scaled.get(7).unwrap_or(&0);

    let (ok, reason) = if quantized_desc.len() < 32 {
        (false, "descriptor_too_short".to_string())
    } else if luma < 400 || contrast < 180 {
        (false, "insufficient_face_signal".to_string())
    } else if parallax < 0 {
        (false, "invalid_parallax".to_string())
    } else {
        (true, "verified".to_string())
    };

    let mut mac = HmacSha256::new_from_slice(server_key).unwrap_or_else(|_| HmacSha256::new_from_slice(b"gather").unwrap());
    mac.update(P_LIVE);
    mac.update(commitment_hex.as_bytes());
    let mac_bytes = mac.finalize().into_bytes();
    let c0 = u32::from_le_bytes(mac_bytes[0..4].try_into().unwrap());
    let c1 = u32::from_le_bytes(mac_bytes[4..8].try_into().unwrap());
    let c2 = u32::from_le_bytes(mac_bytes[8..12].try_into().unwrap());
    let c3 = u32::from_le_bytes(mac_bytes[12..16].try_into().unwrap());
    let k0 = u32::from_le_bytes(mac_bytes[16..20].try_into().unwrap());
    let k1 = u32::from_le_bytes(mac_bytes[20..24].try_into().unwrap());
    let tag = philox4x32_10([c0, c1, c2, c3], [k0, k1]);

    LivenessVerificationReceipt {
        ok,
        reason,
        commitment_hex,
        philox_tag_hex: format!("{:08x}{:08x}{:08x}{:08x}", tag[0], tag[1], tag[2], tag[3]),
        similarity_margin: 1.0,
    }
}

#[wasm_bindgen]
pub fn verify_abc_triple_json(a: u64, b: u64, c: u64) -> String {
    match verify_abc_triple(a, b, c) {
        Ok(w) => serde_json::to_string(&w).unwrap_or_default(),
        Err(err) => format!(r#"{{"error":"{}"}}"#, err.replace('"', "")),
    }
}

#[wasm_bindgen]
pub fn philox4x32_10_hex(c0: u32, c1: u32, c2: u32, c3: u32, k0: u32, k1: u32) -> String {
    let out = philox4x32_10([c0, c1, c2, c3], [k0, k1]);
    format!("{:08x} {:08x} {:08x} {:08x}", out[0], out[1], out[2], out[3])
}

#[wasm_bindgen]
pub fn f16_round_f64(x: f64) -> f64 {
    f16round(x)
}

#[wasm_bindgen]
pub fn cosine_similarity_f32(a: &[f32], b: &[f32]) -> f32 {
    cosine_similarity(a, b)
}

#[wasm_bindgen]
pub fn cosine_similarity_i8(a: &[i8], b: &[i8]) -> f32 {
    cosine_similarity_quantized(a, b)
}

#[wasm_bindgen]
pub fn quantize_descriptor_i8(desc: &[f32]) -> Vec<i8> {
    quantize_descriptor(desc)
}

#[wasm_bindgen]
pub fn liveness_commitment_hex(nonce: &str, uid: &str, quantized_desc: &[i8], metrics_scaled: &[i32]) -> String {
    compute_liveness_commitment(nonce, uid, quantized_desc, metrics_scaled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn philox_published_vectors() {
        assert_eq!(
            philox4x32_10_hex(0, 0, 0, 0, 0, 0),
            "6627e8d5 e169c58d bc57ac4c 9b00dbd8"
        );
        assert_eq!(
            philox4x32_10_hex(0xffff_ffff, 0xffff_ffff, 0xffff_ffff, 0xffff_ffff, 0xffff_ffff, 0xffff_ffff),
            "408f276d 41c83b0e a20bc7c6 6d5451fd"
        );
        assert_eq!(
            philox4x32_10_hex(0x243f_6a88, 0x85a3_08d3, 0x1319_8a2e, 0x0370_7344, 0xa409_3822, 0x299f_31d0),
            "d16cfe09 94fdcceb 5001e420 24126ea1"
        );
    }

    #[test]
    fn merkle_promotes_odd_leaf_without_duplication() {
        let l0 = merkle_leaf(0, &[0]);
        let l1 = merkle_leaf(1, &[1]);
        let l2 = merkle_leaf(2, &[2]);
        assert_ne!(merkle_root(&[l0, l1, l2]), merkle_root(&[l0, l1, l2, l2]));
    }

    #[test]
    fn verifies_reyssat_abc_triple() {
        let w = verify_abc_triple(2, 6_436_341, 6_436_343).expect("valid Reyssat triple");
        assert_eq!(w.rad, 15_042);
        assert!(w.is_hit);
        assert!(w.quality > 1.62 && w.quality < 1.64);
    }

    #[test]
    fn face_cosine_and_liveness_receipt() {
        let a = vec![0.5_f32; 128];
        let mut b = vec![0.5_f32; 128];
        assert!((cosine_similarity(&a, &b) - 1.0).abs() < 1e-5);
        b[0] = -0.5;
        assert!(cosine_similarity(&a, &b) < 0.99);

        let qa = quantize_descriptor(&a);
        assert_eq!(qa.len(), 128);
        assert!((cosine_similarity_quantized(&qa, &qa) - 1.0).abs() < 1e-4);

        let metrics = [180, 220, 120, 410, 4800, 1900, 6200, 110];
        let rec = sign_liveness_receipt("nonce-123", "uid-abc", b"test-secret", &qa, &metrics);
        assert!(rec.ok);
        assert_eq!(rec.commitment_hex.len(), 64);
        assert_eq!(rec.philox_tag_hex.len(), 32);
    }
}
