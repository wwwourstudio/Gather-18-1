# Gather creator controls: local rules, no unqualified AI cues

Pinned base `public/creator-ai.js` Git blob `2656a084772c7a7a752ba3cd5c74397087de3bbb`. Final candidate SHA256 `07054da332f515610db532c946304410b3838af5b40356d73a154706e1cea311`.

- Existing Suggest/Auto-Cut/Off and undo remain deterministic presentation/product/comment scene rules under the owner's selected local mode. Dojo transcript/chat cues are disabled without changing saved preferences or reading/transmitting those cues.
- Explicit host scene-builder clicks use the existing bounded local keyword layouts only. Unsupported inputs leave the stage untouched. It cannot generate a new arbitrary model layout.
- Existing captured clips are listed locally without invented ranking scores. Opening the dialog does not read transcript/captions, and the explicit local-review button may read existing local captions for manual editing. No network or credentials; no Super Chat details are accessed by this review. Export controls remain as before and were not executed by tests.

`qualify-creator.mjs` executed the exact candidate function with synthetic local controls in inert Chromium at 390px and 1280px. **50 assertions passed**: honest statuses, disabled cue inference, local Suggest/Apply/Auto-Cut/Off rules, supported/unsupported explicit scene builder, local captured-clip review without false scores, no automatic transcript reads, zero network, credential, chat or superchat reads. No actual live stream, audio/video, customer data, account, provider, transaction, deployment or real Dojo qualification.

Reproduce with exact baseline/candidate source and already installed Chromium:

```
GATHER_BASE_CREATOR=/absolute/baseline/creator-ai.js \\
GATHER_CANDIDATE_CREATOR=/absolute/candidate/creator-ai.js \\
GATHER_CHROMIUM=/absolute/chromium \\
node evidence/gather-dojo-creator-status-v1/qualify-creator.mjs
```
