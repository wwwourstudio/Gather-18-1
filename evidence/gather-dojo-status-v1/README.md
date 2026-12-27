# Gather unqualified Dojo status and manual studio rules

Source base `public/studio-tools.js` Git blob `facb159d14a30ac1481994e39f66a2fe716d369f` at Gather `9c81c9d571ae192dcff6ad7dacb2b0d052040565`. The candidate replaces only this source file. It removes the false green provider-ready pill and labels deterministic scene rules honestly. Scoreboard vision, automatic highlight evaluation, recap inference, live voice and unsupported Sam/vision remote actions refuse without reading stage images, credentials or transcript. Existing manual scene rules, score, recap fields, highlights, captions, poll/hype controls and saved preferences remain. Dojo is not connected. Creator scene director cue qualification remains separate.

Candidate SHA256 `b18a51579a86a07d9b0a8b3fe2a713e4c9be9def175f1c2fec5d4410e8ddf311`. Proof: 56 actual Chromium DOM checks at 390 and 1280 pixels. The test executes the exact extracted candidate functions with synthetic DOM fields and instrumented APIs; no full app, real account, provider, media, microphone, live broadcast or deployment. Zero network, media, credentials, transcript access or browser errors. The initial test fixture omitted the existing open controller details attribute; corrected fixture then passed both widths. This is not a real Dojo qualification or a full renderer regression.

Reproduce using the exact baseline source blob, candidate `public/studio-tools.js`, an already available Playwright module and Chromium binary:

```
GATHER_BASE_STUDIO_TOOLS=/absolute/baseline/studio-tools.js \\
GATHER_CANDIDATE_STUDIO_TOOLS=/absolute/candidate/studio-tools.js \\
GATHER_CHROMIUM=/absolute/chromium \\
node evidence/gather-dojo-status-v1/qualify-status.mjs
```
