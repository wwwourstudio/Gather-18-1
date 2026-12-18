/**
 * Monte Carlo simulation over Gather Studio's architecture, live media pipeline, AI workflows,
 * 3D stage layers, persistence tiers, and companion verification nodes.
 *
 *   node scripts/roadmap-mc.ts [samples]      # prints ranking, writes ROADMAP-MC.md and audit/roadmap-mc.json
 */
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

type Tri = [number, number, number];
interface Option {
  id: string;
  group: string;
  name: string;
  service: string;
  reach: Tri;
  impact: Tri;
  success: Tri;
  effort: Tri;
  cost: Tri;
  needs: string;
  note: string;
}

const OPTIONS: Option[] = [
  // ---- Real-time signaling & state sync
  { id: 'rt-ws-sse', group: 'Signaling & Sync', name: 'WebSocket + SSE monotonic push', service: 'Node ws /ws/room + /api/events SSE hub', reach: [0.85, 0.96, 1.0], impact: [6.5, 8.0, 9.2], success: [0.9, 0.96, 0.99], effort: [1.5, 2.2, 3.2], cost: [0, 0, 2], needs: 'WS upgrade + scoped HMAC wsToken', note: 'Eliminates 1s blind polling while keeping automatic SSE fallback.' },
  { id: 'rt-polling', group: 'Signaling & Sync', name: 'Adaptive HTTP polling only', service: 'HTTP inbox polling baseline', reach: [0.85, 0.96, 1.0], impact: [2.5, 4.0, 5.5], success: [0.92, 0.97, 0.99], effort: [0.5, 1.0, 1.5], cost: [0, 3, 12], needs: 'None', note: 'Higher tail latency and serverless invocation volume.' },

  // ---- Broadcast Connectivity & SFU Relay
  { id: 'sfu-str0m-whip', group: 'Scalable WebRTC Delivery', name: '3-layer simulcast + str0m SFU companion', service: 'Rust str0m WHIP/WHEP SFU + ctrl DataChannel', reach: [0.35, 0.55, 0.78], impact: [7.5, 8.8, 9.8], success: [0.8, 0.9, 0.96], effort: [2.5, 3.8, 5.2], cost: [3, 6, 14], needs: 'Rust cargo build in Docker / Fly.io', note: 'Scales studios past full-mesh limits with bandwidth-adaptive l/m/h layers.' },
  { id: 'turn-cloudflare', group: 'Scalable WebRTC Delivery', name: 'Full-mesh + Cloudflare Realtime TURN', service: 'Cloudflare Realtime TURN', reach: [0.18, 0.32, 0.52], impact: [7.5, 8.8, 9.8], success: [0.88, 0.95, 0.99], effort: [0.8, 1.2, 2.0], cost: [0, 0, 4], needs: 'TURN key ID + token', note: 'Solves strict NAT traversal with 1,000 GB free allowance.' },

  // ---- Local Recording Reliability & Hardware Stage Grade
  { id: 'opfs-wgpu', group: 'Recording & Stage Pipeline', name: 'OPFS crash-safe ISO + WebGPU WGSL grade', service: 'Browser OPFS + WGSL compute LUT/tonemap/sharpen', reach: [0.45, 0.68, 0.88], impact: [7.2, 8.6, 9.6], success: [0.86, 0.94, 0.98], effort: [1.5, 2.4, 3.5], cost: [0, 0, 0], needs: 'Origin Private File System + WebGPU', note: 'Zero-drop 35s instant replay buffer plus non-blocking GPU color pass.' },
  { id: 'wgpu-native', group: 'Recording & Stage Pipeline', name: 'Headless Rust wgpu compositor node', service: 'Rust wgpu-node + Protocol 1 f16in/int8 check', reach: [0.22, 0.38, 0.58], impact: [6.0, 7.6, 9.0], success: [0.74, 0.85, 0.93], effort: [3.0, 4.5, 6.5], cost: [5, 12, 25], needs: 'Vulkan/Metal worker VM', note: 'Offloads heavy server-side scene grading and verified compute.' },

  // ---- AI Producer, Live Speech & Media Creation
  { id: 'ai-gemini4-suite', group: 'AI Broadcast Suite', name: 'Gemini 4 Flash/Pro + Live API + Lyria/Omni', service: '@google/genai unified server proxy + Doc RAG', reach: [0.6, 0.8, 0.94], impact: [6.5, 8.2, 9.4], success: [0.85, 0.92, 0.97], effort: [1.8, 2.6, 3.8], cost: [2, 10, 28], needs: 'GEMINI_API_KEY server-side', note: 'Pre-show Deep Research & Docs, On-air strict moderation & Live producer, Post-show semantic search.' },
  { id: 'ai-basic', group: 'AI Broadcast Suite', name: 'Text-only producer notes', service: 'Single-turn text generation', reach: [0.5, 0.68, 0.82], impact: [3.2, 4.6, 6.0], success: [0.9, 0.96, 0.99], effort: [0.6, 1.0, 1.6], cost: [1, 4, 12], needs: 'API key', note: 'Misses Live Audio Producer, B-roll, and music cues.' },

  // ---- Theater UX & 3D Brand Showcase
  { id: 'watch-3d-theater', group: 'Theater & 3D Experience', name: 'Theater Watch UI + Three.js Hero & 3D Shop', service: 'Three.js procedural rigs + modular Watch deck', reach: [0.55, 0.76, 0.92], impact: [6.8, 8.4, 9.5], success: [0.88, 0.95, 0.99], effort: [1.4, 2.1, 3.2], cost: [0, 0, 0], needs: 'three ESM bundle (esbuild)', note: 'DM Sans studio typography, software-GL fallback, zero backdrop-filter blur traps.' },

  // ---- Persistence & Formal Verification
  { id: 'hybrid-db-verify', group: 'Persistence & Verification', name: 'Firestore + Durable Store + Protocol 1 ABC/Lean', service: 'Firebase Rules + Lean 4 AbcConjecture + WASM verifier', reach: [0.4, 0.62, 0.85], impact: [6.2, 7.8, 9.2], success: [0.84, 0.92, 0.97], effort: [1.6, 2.5, 3.6], cost: [0, 2, 8], needs: 'Firebase project + lean/rust toolchains', note: 'Cryptographic Merkle commitments paired with verified squarefree radical witnesses.' },
];

const DEPENDS: Record<string, string> = {};

let seed = 20261115;
const rnd = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const tri = ([a, c, b]: Tri): number => {
  if (a === b) return a;
  const u = rnd();
  const f = (c - a) / (b - a);
  return u < f ? a + Math.sqrt(u * (b - a) * (c - a)) : b - Math.sqrt((1 - u) * (b - a) * (b - c));
};

function main(): void {
  const N = Number(process.argv[2]) || 20000;
  const BUDGET = 10;
  const wins: Record<string, number> = {};
  const picked: Record<string, number> = {};
  const scoreSum: Record<string, number> = {};
  const order: Record<string, number> = {};
  const groups = [...new Set(OPTIONS.map((o) => o.group))];

  for (let n = 0; n < N; n++) {
    const s = OPTIONS.map((o) => {
      const worked = rnd() < tri(o.success);
      const value = tri(o.reach) * tri(o.impact) * (worked ? 1 : 0.1) - tri(o.cost) / 20;
      const effort = tri(o.effort);
      return { o, value, effort, score: value / effort };
    });
    for (const x of s) scoreSum[x.o.id] = (scoreSum[x.o.id] || 0) + x.score;
    const best = groups.map((g) => s.filter((x) => x.o.group === g).sort((a, b) => b.score - a.score)[0]);
    for (const b of best) wins[b.o.id] = (wins[b.o.id] || 0) + 1;

    let days = 0;
    let rank = 0;
    const done = new Set<string>();
    for (const b of [...best].sort((a, b2) => b2.score - a.score)) {
      if (b.value <= 0 || days + b.effort > BUDGET) continue;
      const dep = DEPENDS[b.o.id];
      if (dep && !done.has(dep)) continue;
      days += b.effort;
      done.add(b.o.group);
      rank++;
      picked[b.o.id] = (picked[b.o.id] || 0) + 1;
      order[b.o.id] = (order[b.o.id] || 0) + rank;
    }
  }

  const pct = (x = 0): string => `${Math.round((x / N) * 100)}%`;
  const rows = OPTIONS.map((o) => ({
    o,
    win: wins[o.id] || 0,
    pick: picked[o.id] || 0,
    mean: (scoreSum[o.id] || 0) / N,
    pos: picked[o.id] ? order[o.id] / picked[o.id] : 99,
  }));

  const lines: string[] = [];
  lines.push('# Roadmap Monte Carlo (Waves 1–4)', '', `${N.toLocaleString()} simulated futures, seed 20261115, 10-day build budget. Re-run with \`node scripts/roadmap-mc.ts ${N}\`.`, '');
  lines.push('## Which architecture wins each capability', '', '| Capability Group | Option | Wins group | Mean value per build day |', '|---|---|---|---|');
  for (const g of groups) {
    for (const r of rows.filter((x) => x.o.group === g).sort((a, b) => b.win - a.win)) {
      lines.push(`| ${g} | ${r.o.service} | ${pct(r.win)} | ${r.mean.toFixed(2)} |`);
    }
  }
  lines.push('', '## Optimal 10-day delivery plan', '', '| Milestone | Implementation | In plan | Usual order | Needs |', '|---|---|---|---|---|');
  for (const r of rows.filter((x) => x.pick / N >= 0.05).sort((a, b) => b.pick - a.pick || a.pos - b.pos)) {
    lines.push(`| ${r.o.name} | ${r.o.service} | ${pct(r.pick)} | ${r.pos.toFixed(1)} | ${r.o.needs} |`);
  }
  lines.push('', '## Assumptions', '');
  for (const o of OPTIONS) {
    lines.push(`- **${o.service}** (${o.name}): reach ${o.reach.join('–')}, impact ${o.impact.join('–')}, works ${o.success.join('–')}, ${o.effort.join('–')} days, $${o.cost.join('–')}/month. ${o.note}`);
  }
  lines.push(
    '',
    '## Companion Toolchains & Formal Verification',
    '',
    '- Rust Companion Workspace (`rust/Cargo.toml`): `gather-verify-wasm`, `gather-wgpu-node`, `gather-str0m-sfu`. Install toolchains cleanly in user-space with `./scripts/bootstrap-toolchains.sh`.',
    '- Lean 4 Witness Library (`lean/AbcConjecture.lean`): standalone zero-`sorry` formalization of coprime ABC triples, squarefree radicals, and quality witnesses bridged into `lib/verify.js` & `lib/abc-witness.js`.',
  );

  const md = lines.join('\n') + '\n';
  fs.writeFileSync(path.resolve(__dirname, '..', 'ROADMAP-MC.md'), md);
  fs.mkdirSync(path.resolve(__dirname, '..', 'audit'), { recursive: true });
  fs.writeFileSync(
    path.resolve(__dirname, '..', 'audit', 'roadmap-mc.json'),
    JSON.stringify(
      {
        samples: N,
        seed: 20261115,
        rows: rows.map((r) => ({
          id: r.o.id,
          group: r.o.group,
          service: r.o.service,
          wins: r.win / N,
          inPlan: r.pick / N,
          meanScore: r.mean,
          order: r.pos,
        })),
      },
      null,
      2,
    ),
  );
  console.log(md);
}

main();
