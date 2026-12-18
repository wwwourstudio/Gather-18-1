# Roadmap Monte Carlo (Waves 1–4)

20,000 simulated futures, seed 20261115, 10-day build budget. Re-run with `node scripts/roadmap-mc.ts 20000`.

## Which architecture wins each capability

| Capability Group | Option | Wins group | Mean value per build day |
|---|---|---|---|
| Signaling & Sync | HTTP inbox polling baseline | 59% | 3.53 |
| Signaling & Sync | Node ws /ws/room + /api/events SSE hub | 41% | 3.14 |
| Scalable WebRTC Delivery | Cloudflare Realtime TURN | 90% | 2.12 |
| Scalable WebRTC Delivery | Rust str0m WHIP/WHEP SFU + ctrl DataChannel | 10% | 1.06 |
| Recording & Stage Pipeline | Browser OPFS + WGSL compute LUT/tonemap/sharpen | 94% | 2.20 |
| Recording & Stage Pipeline | Rust wgpu-node + Protocol 1 f16in/int8 check | 6% | 0.40 |
| AI Broadcast Suite | Single-turn text generation | 74% | 2.57 |
| AI Broadcast Suite | @google/genai unified server proxy + Doc RAG | 26% | 1.91 |
| Theater & 3D Experience | Three.js procedural rigs + modular Watch deck | 100% | 2.67 |
| Persistence & Verification | Firebase Rules + Lean 4 AbcConjecture + WASM verifier | 100% | 1.71 |

## Optimal 10-day delivery plan

| Milestone | Implementation | In plan | Usual order | Needs |
|---|---|---|---|---|
| Theater Watch UI + Three.js Hero & 3D Shop | Three.js procedural rigs + modular Watch deck | 92% | 2.8 | three ESM bundle (esbuild) |
| OPFS crash-safe ISO + WebGPU WGSL grade | Browser OPFS + WGSL compute LUT/tonemap/sharpen | 78% | 3.6 | Origin Private File System + WebGPU |
| Full-mesh + Cloudflare Realtime TURN | Cloudflare Realtime TURN | 78% | 3.8 | TURN key ID + token |
| Text-only producer notes | Single-turn text generation | 73% | 2.8 | API key |
| Adaptive HTTP polling only | HTTP inbox polling baseline | 59% | 1.3 | None |
| Firestore + Durable Store + Protocol 1 ABC/Lean | Firebase Rules + Lean 4 AbcConjecture + WASM verifier | 49% | 4.4 | Firebase project + lean/rust toolchains |
| WebSocket + SSE monotonic push | Node ws /ws/room + /api/events SSE hub | 41% | 1.5 | WS upgrade + scoped HMAC wsToken |
| Gemini 4 Flash/Pro + Live API + Lyria/Omni | @google/genai unified server proxy + Doc RAG | 21% | 3.3 | GEMINI_API_KEY server-side |

## Assumptions

- **Node ws /ws/room + /api/events SSE hub** (WebSocket + SSE monotonic push): reach 0.85–0.96–1, impact 6.5–8–9.2, works 0.9–0.96–0.99, 1.5–2.2–3.2 days, $0–0–2/month. Eliminates 1s blind polling while keeping automatic SSE fallback.
- **HTTP inbox polling baseline** (Adaptive HTTP polling only): reach 0.85–0.96–1, impact 2.5–4–5.5, works 0.92–0.97–0.99, 0.5–1–1.5 days, $0–3–12/month. Higher tail latency and serverless invocation volume.
- **Rust str0m WHIP/WHEP SFU + ctrl DataChannel** (3-layer simulcast + str0m SFU companion): reach 0.35–0.55–0.78, impact 7.5–8.8–9.8, works 0.8–0.9–0.96, 2.5–3.8–5.2 days, $3–6–14/month. Scales studios past full-mesh limits with bandwidth-adaptive l/m/h layers.
- **Cloudflare Realtime TURN** (Full-mesh + Cloudflare Realtime TURN): reach 0.18–0.32–0.52, impact 7.5–8.8–9.8, works 0.88–0.95–0.99, 0.8–1.2–2 days, $0–0–4/month. Solves strict NAT traversal with 1,000 GB free allowance.
- **Browser OPFS + WGSL compute LUT/tonemap/sharpen** (OPFS crash-safe ISO + WebGPU WGSL grade): reach 0.45–0.68–0.88, impact 7.2–8.6–9.6, works 0.86–0.94–0.98, 1.5–2.4–3.5 days, $0–0–0/month. Zero-drop 35s instant replay buffer plus non-blocking GPU color pass.
- **Rust wgpu-node + Protocol 1 f16in/int8 check** (Headless Rust wgpu compositor node): reach 0.22–0.38–0.58, impact 6–7.6–9, works 0.74–0.85–0.93, 3–4.5–6.5 days, $5–12–25/month. Offloads heavy server-side scene grading and verified compute.
- **@google/genai unified server proxy + Doc RAG** (Gemini 4 Flash/Pro + Live API + Lyria/Omni): reach 0.6–0.8–0.94, impact 6.5–8.2–9.4, works 0.85–0.92–0.97, 1.8–2.6–3.8 days, $2–10–28/month. Pre-show Deep Research & Docs, On-air strict moderation & Live producer, Post-show semantic search.
- **Single-turn text generation** (Text-only producer notes): reach 0.5–0.68–0.82, impact 3.2–4.6–6, works 0.9–0.96–0.99, 0.6–1–1.6 days, $1–4–12/month. Misses Live Audio Producer, B-roll, and music cues.
- **Three.js procedural rigs + modular Watch deck** (Theater Watch UI + Three.js Hero & 3D Shop): reach 0.55–0.76–0.92, impact 6.8–8.4–9.5, works 0.88–0.95–0.99, 1.4–2.1–3.2 days, $0–0–0/month. DM Sans studio typography, software-GL fallback, zero backdrop-filter blur traps.
- **Firebase Rules + Lean 4 AbcConjecture + WASM verifier** (Firestore + Durable Store + Protocol 1 ABC/Lean): reach 0.4–0.62–0.85, impact 6.2–7.8–9.2, works 0.84–0.92–0.97, 1.6–2.5–3.6 days, $0–2–8/month. Cryptographic Merkle commitments paired with verified squarefree radical witnesses.

## Companion Toolchains & Formal Verification

- Rust Companion Workspace (`rust/Cargo.toml`): `gather-verify-wasm`, `gather-wgpu-node`, `gather-str0m-sfu`. Install toolchains cleanly in user-space with `./scripts/bootstrap-toolchains.sh`.
- Lean 4 Witness Library (`lean/AbcConjecture.lean`): standalone zero-`sorry` formalization of coprime ABC triples, squarefree radicals, and quality witnesses bridged into `lib/verify.js` & `lib/abc-witness.js`.
