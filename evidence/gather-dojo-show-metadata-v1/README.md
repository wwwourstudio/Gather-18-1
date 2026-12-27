# Gather broadcast metadata: working local interview and explicit preview

Author: Uncle Ted.

The observed defect was that both existing wizard buttons immediately returned a disconnected Dojo toast. The retired branch would have posted provider/key fields and changed the draft directly. This change replaces that branch with the real local structured interview; it does not claim Axiom/Dojo inference. The actual wizard buttons are now Prepare copy and Prepare show kit. The owner confirms format, exact title or explicit format-prefix choice, literal description facts, literal tags (or deliberately none), and cover headline for whole-kit intent. The preview never writes a draft. An explicit Use metadata applies title/description/tags and the selected kit headline only. It refuses a stale draft or changed format. Current launch destination, invite, timing, upload and manual editing controls remain outside this module.

For whole-kit intent, existing visual designer opens separately after the metadata review. The reviewed local static cover background remains usable, but no logo/overlay or cover generation is triggered automatically. Dojo's actual creative model is unqualified. The offline static evidence Field Notes logo and overlay source bytes were checked against the prior 272-gate qualification (`4c171a67544b04677699fa756ed3554f1f7401231d4869ae50d73ae9cacbf3d9`); exact hashes `20bede797087d5405ddc4fdcb03805052c7a17fdad08ebef68c217efaf9aac10` and `90b9727775b068d3b7058a3cc0d2eb15db5054f416e07a71300afb8978d6c3c3`. The fixture refuses wrong headline/hash/capability and holds missing cover. It never applies those static assets.

Base main `5e9138bf4e115ef8d2b6525758e06a06c85c0ad1`, base designer blob `7e7efa956713829de2c5bce75de8938997d52b48`. Tested designer SHA256 `aab8f1c974eb43a46d4992830a6e9806c5eff56a9f85c9e9280418b7ac994f6f`; metadata module SHA256 `64bf6f764a0c5381e9ff3b5115cc6d18dee0919ec04ac80e1afb2a69d0927160`.

**4/4 native tests and 28/28 actual anonymous local wizard Chromium checks passed at 390px and 1280px.** Explicit controls, missing choices, literal preview, stale draft refusal, actual separate cover editor, unsupported logo/overlay and absence of provider POST/media/page error checked. External network and real media APIs were denied. Initial fixture was corrected to open the existing details accordion; an accessibility label defect was fixed and final tests passed. No user draft, credential, actual show, payment, Go Live, real media, provider or deployment was involved.

```
node --test tests/dojo-show-metadata.test.mjs
GATHER_CHROMIUM=/absolute/available/chromium node evidence/gather-dojo-show-metadata-v1/qualify-browser.cjs /absolute/Gather-checkout
```
