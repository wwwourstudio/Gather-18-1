# Gather / Dojo producer evidence gate (offline research only)

Author: Uncle Ted.

This is a bounded **local qualification, not an AI release**. It uses the exact Gather provider-boundary tree `e3edd62d664db6fa5cd23595fef474dc11414f60` ([main checkpoint](https://github.com/wwwourstudio/Gather-18-1/commit/e71bba454b702c28a8d6bb989689e05f8cb4f407)), actual pinned Axiom offline registry and evidence adapter at [205b244](https://github.com/wwwourstudio/Axiom/commit/205b244c67584dfb3cbcf3c280c2e3938b0bd547), and the previously fitted numeric note-selector checkpoint `ceb9b50b5e59f14df5a2c7c6c96741db2e0eb4f3c65b4a7fef83a234d5e0be69` (`eligibleForRelease:false`). No training, new weights, actual creative rendering, live provider, audio/video, private show data, media, user credentials, funds, AI chat response or deployment.

## Reproduce

Use clean local checkouts of the two exact commits, pinned Gather npm dependencies already installed, and Node 24.24.0 with node:sqlite. The runner takes trusted absolute local source paths, verifies all five Axiom Git blobs and the exact Gather tree and two route blobs, rejects dirty tracked Gather source or local .env/.env.local, and starts a temporary anonymous synthetic-fixture local process with persistence and relay disabled. All test HTTP requests use loopback in the isolated cloud environment; existing server.js listens on 0.0.0.0, not a verified loopback-only bind. No external exposure proof or deployment. It creates and removes only its own temporary private SQLite state. It does not install packages or start a real show.

```sh
GATHER_SOURCE_DIR=/absolute/clean/Gather-18-1-e71bba4 \
AXIOM_SOURCE_DIR=/absolute/clean/Axiom-205b244 \
node evidence/gather-dojo-producer-offline-v1/qualify-gather.mjs
```

[qualification.txt](qualification.txt) contains the actual 35/35 gate output and exact model scores. Two runs were byte-identical (receipt SHA256 `4ff9199d2e1d8663a8948e852e4efa7a5f0b17195626b645c1fad17dd182bedf`; script SHA256 `bcf2a22254e39c1aa4a2d2d94603d6685318582a5560bb7553414844c68b4c18`). The first narrower readiness pilot passed 14 gates; this extension incorporates the independent review: complete verified receipt custody is retained regardless of learned selection, with an injected synthetic conflict test. The frozen classifier selects retain even for valid conflicting flags; the independent controller correctly holds the contradictory fact. This is not autonomous discovery of evidence or learned summarization: the four numerical flags come from checked fixture records, and the digest-summary is deterministic.

## Producer microtask: exact run-of-show time budget

All show names, durations, and limits below are original synthetic **caller-supplied** inputs, not output composed by Axiom. Separate BigInt arithmetic checks the exact numerical witness. The actual learned selector sees four structural flags only, and chooses retain/omit/request on independent checked timing, duplicate note, and unchecked readiness. All 12 selected producer actions agreed with the checker. The actual source-linked Dojo controller (local synthetic owner scope) preserved duplicate source custody and withheld unchecked readiness while requesting the specific missing prerequisite.

| Fixture | Known duration / slot | Exact balance | Missing prerequisite |
|---|---:|---:|---|
| Science panel | 1,680 / 1,800 s | +120 s | host creative content approval |
| Makers show | 1,260 / 1,200 s | −60 s | host creative content approval |
| Interview | 1,500 / 1,500 s | 0 s | host creative content approval |
| Community | 1,300 / 2,400 s | +1,100 s **known subtotal only** | remaining segment duration |

Not a novel creative generation test; these are fresh domain-shaped inputs from the same structural feature families, not a semantic held-out exam. All receipt execution is `none`, `productionAuthorized:false`. No Lean executable was available in this test environment; these checks are actual Node/BigInt exact arithmetic, not native Lean theorems. Actual independent source comparison verifies the local HTTP status and refusal; the registry/catalog trust root is synthetic, not real authentication.

## Creative capability audit and next exact gates

The current active Gather route remains fail-closed. Actual Axiom artifacts do not establish a studio creative head:

- [Compact core v1](https://github.com/wwwourstudio/Axiom/blob/4ff3e0574718b21f7f031381c9b07588aa074f14/kits/axiom-core-v1/README.md): fixed numeric curriculum plus math/Rust proposal heads and 8×8 grayscale estimates. Not general chat, vision or graphics composition.
- [Structured worker-note selector](https://github.com/wwwourstudio/Axiom/blob/205b244c67584dfb3cbcf3c280c2e3938b0bd547/experiments/jepa-structured-worker-notes/README.md): synthetic typed evidence choices only; baseline equally correct, no semantic text model. Local run confirms the relevant bounded primitive, not a general producer.
- [Figma bridge](https://github.com/wwwourstudio/Axiom/blob/4ff3e0574718b21f7f031381c9b07588aa074f14/integrations/figma/README.md) is a deterministic scripted planner. [Scoped edit](https://github.com/wwwourstudio/Axiom/blob/4ff3e0574718b21f7f031381c9b07588aa074f14/experiments/scoped_edit/README.md) lexical router scored 8/24 vs 24/24 explicit rule; caller supplies the actual edit. Neither qualifies creative title/banner/scene authoring.
- [World transition](https://github.com/wwwourstudio/Axiom/blob/4ff3e0574718b21f7f031381c9b07588aa074f14/experiments/world-transition-v1/README.md) learned fixed-family latent marker motion, a fixed decoder, deterministic equivalent baseline. [Fixed photo coordinate test](https://github.com/wwwourstudio/Axiom/blob/4ff3e0574718b21f7f031381c9b07588aa074f14/experiments/fixed-photo-coordinate-v1/README.md) loses to direct interpolation on both held-out strips. Neither qualifies thumbnail/logo/overlay/backdrop/photo/video generation.
- [Real English voice qualification](https://github.com/wwwourstudio/Axiom/blob/4ff3e0574718b21f7f031381c9b07588aa074f14/experiments/voice_real_english_qualification/README.md): STT v2 WER 100.68%, prosody worse than baseline, acoustic forecast narrow gain only. No promoted transcription or natural voice weights. [Synthetic voice](https://github.com/wwwourstudio/Axiom/blob/4ff3e0574718b21f7f031381c9b07588aa074f14/experiments/voice_dojo/README.md) is not English speech, and no audio was generated or played here.

Needed before activation: authenticated exact Gather owner/site scope and approved manifest; private receipt authority; approved site facts and independent validators; frozen, relevant **producer proposal** training examples (original fictional show facts, human-approved time budgets/scene schemas/rundown and explicitly missing context); fresh test split by show/topic/format family, semantic correctness, exact geometry/timing, factual/source correctness, refusal on missing/contradictory facts, comparison to deterministic manual baseline and explicit human review. Title/script/scene/design creative heads require independent original or licensed text/layout training and human quality/generalization tests. Image/video need separately qualified visual generation under authorized corpus/licensing, distinct test scenes and human quality review. Natural ASR/TTS needs consented multi-speaker training and sealed independent speaker/semantic tests. Do not infer music, speech, image, video or arbitrary-text capability from this timing experiment; no fallback external models, no silent execution, no live customer data. Preserve manual controls and existing brand until each capability is actually qualified.

The original website still needs comprehensive end-to-end browser work and its prior 16/48 failed-suite checks. This evidence is not their repair or a deployment.

Independent review accepted the scoped 35-gate receipt, exact source hash, arithmetic, conflict custody and synthetic authorization limits. It separately noted the server listener distinction reflected above.
