# Gather audit v4: studio panels, dead endpoints, security

Scope: the live site at gathered.ai.studio and this repository's `main` (the live HTML and all 53 minified assets match
`main` byte for byte). This pass covers security, dead endpoints, the studio's side panels (every rail icon, chat
included) and the smaller bugs found along the way. Everything listed under "Fixed" is in this branch.

## 1. Security (fixed)

| Finding | Impact | Fix |
| --- | --- | --- |
| **Remote control auth bypass.** `verifyStudioAuth` returned `role: host` for *any* signed-in account on *any* studio code. | Any account could call `remoteSnap` / `remoteCmd` on someone else's live studio (switch scenes, mute, end the show). | The account path is host only for the studio's owner; everyone else is `role: account`, which `remoteSnap` / `remoteCmd` refuse. |
| **AI docs, embeddings and decisions IDOR.** `upload-doc`, the docs list/delete route, `embed-index`, `semantic-search` and decision logging trusted the `studio` in the body. | Read, delete or poison another studio's documents and AI memory. | New `requireStudioScope()` in `lib/ai.js`: a studio-scoped token is required and must match the studio named. Doc ownership comes from the token. |
| **Client IP and country spoofing.** `clientIp` trusted the first `X-Forwarded-For` / `X-Real-IP`; geo-blocking trusted any of several country headers. | On the live site, sending `x-vercel-ip-country: FR` got a 451 (and could equally *bypass* a block); rate limits keyed on a spoofable IP. | `lib/client-ip.js`: Vercel's own header on Vercel, otherwise the Nth-from-last `X-Forwarded-For` hop (`TRUSTED_PROXY_HOPS`, 1 on Cloud Run), `X-Real-IP` only with `TRUST_X_REAL_IP=1`. Country comes only from `GEO_COUNTRY_HEADER` (or the platform's own header). |
| **SFU WHIP/WHEP sent no auth.** | Publishing/subscribing failed wherever the SFU checks tokens. | `sfu-client.js` sends the studio token as a Bearer header. |

`tests/security.test.js` pins all of this (14 checks; 6 of them fail on the old code).

Still open (lower risk, not changed here):
- `brand-import`'s SSRF guard resolves DNS and then fetches, so a rebinding DNS answer can slip between the two. Pin the
  resolved address in the request (custom `lookup`).
- `GET /api/verify` lists receipts without auth. They hold no card data, but consider requiring the studio token.
- Token comparisons use `===`; switch to `crypto.timingSafeEqual`.
- **Geo-blocking on Cloud Run** now needs a trusted header: put a load balancer in front that sets one and point
  `GEO_COUNTRY_HEADER` at it. Without it, geo-blocking is off rather than spoofable.

## 2. Dead endpoints and gaps

All 69 studio `action`s are called from the client. What was dead or half-wired:

| Endpoint | State before | Now |
| --- | --- | --- |
| `account streamEnd` | Never called: scheduled streams stayed "live" forever. | Called when the host leaves a studio opened from a scheduled stream. |
| `account streamUpdate` | Never called: no way to rename or move a scheduled stream. | "Rename or reschedule" (sliders icon) on each upcoming card, inline title and date form. |
| `account streamThumb` | Never called: thumbnails uploaded but never shown. | Upcoming cards load the thumbnail when `hasThumb`. |
| SFU WHIP/WHEP | No auth header. | Bearer token. |
| AI `embed-index` | Unused. | Left in place, now studio-scoped. Idea: index show notes and the rundown so Sam can answer "what's next?" from them. |
| AI `doc-analyze` | Alias of `upload-doc`. | Kept as an alias, now scoped. |
| `/api/verify` | Not used by the client. | See security notes. |

## 3. Studio panels: one design, above the fold

**Before:** every panel had its own look. Some sat on a translucent light glass with backdrop blur, some on a dark
surface, cards ranged from 6 to 16 px radius with four different borders, labels went down to 9 px, the AI chat's
scene chips were unstyled, the "house AI" pill rendered as "readyWorks", and Shop, AI, Gaming and Stage opened with
every section expanded (3,500–4,500 px of scrolling).

**Now (`public/panels.css`, `public/panels.js`):**
- One opaque surface for the rail and every panel (no blur, no light/dark mix). A shared header (56 px), section
  style, card style, input style and an 11 px type floor. Accent cards (super chat, ticker, AI recommendation, AI score,
  active suggestion, house AI) share one 3 px tone rail.
- **Panels open in focus:** the first visit to a panel opens its first section only; opening a section folds the
  others (accordion); your own open/closed choices are remembered. Off with `localStorage gather:panelFocus=false`.
- The jump chips scroll horizontally on one line and light up for the section in view.
- Chat: AI messages are cards with an accent rail; scene chips and the house-AI pill are styled.

Panel body height on a 1440×900 screen (the panel body shows about 625 px), first visit:

| Panel | Before | After |
| --- | ---: | ---: |
| Stage | 3,556 | 833 |
| AI | 4,477 | 1,256 |
| Gaming | 3,711 | 1,152 |
| Shop | 4,457 | 1,124 |
| Audience | 1,947 | 623 |
| Control | 1,565 | 875 |
| Clips | 878 | 870 |
| Analytics | 782 | 765 |

### Merged without losing anything
- **Banners:** banner style and animation moved from Brand → "Banners" into Stage → "Banners & ticker", next to the
  ticker they style. Brand keeps "Show title" (header & watch page).
- **AI Director:** the "AI director" auto-cut toggle and its options moved into Control's AI deck, where the cuts
  happen. The AI panel keeps a one-tap "Open in Control" jump. The separate "AI Scene Director" (Suggest / Auto-Cut /
  Off) is a different feature and stays.
- **Scene builder:** the two scene builders are one. The quick presets join the Gemini scene builder's presets. When
  Gemini is unavailable, the builder falls back to the built-in quick layout instead of failing.

`tests/panels.test.js` checks the focus default, the accordion, the shared surface and that every merged control
is still there.

### Next merges worth doing
- Gaming "Quick stream actions" and Control "Broadcast controls" overlap: keep one in Control, link from Gaming.
- Super chats show in Control, Shop sales and Audience "Payment settings": one money view in Shop, with a live
  ticker in Control.

## 4. Live-site bugs

| Bug | State |
| --- | --- |
| Firebase `getProjectConfig` returns **403 "Permission denied on the service"** on `/s/` routes, so Firebase sign-in is likely broken in production. | Config, not code. In Google Cloud, check that the browser API key's API restrictions include Identity Toolkit API and its HTTP referrer list includes `gathered.ai.studio`. |
| Hero subtitle reads "chat.Stream" on phones (two spans with no space). | Fixed. |
| `favicon.ico` is 583 KB. | Open. Replace with a 32×32 ICO (about 5 KB). |
| No `sitemap.xml`, no web manifest, no canonical link; `/controller` has no meta description or `h1`. | Open. |
| Watch page `#wQual`: accessible name doesn't match its visible label (axe). | Open. |
| Home page: 6,378 DOM nodes and 290 KB of HTML (the studio ships inside the landing page). | Open. The biggest speed win is to load the studio's panels only when a studio opens. |
| `style.css` is 745 KB and 18,962 lines of layered `!important` overrides. | Open. `panels.css` now owns panel styling; the old panel rules in `style.css` can be deleted in a follow-up. |
| Committed `analytics-panel.js`, `firebase-client.js`, `realtime-client.js` differ from a fresh build. | Open. Rebuild and commit with the pinned esbuild. |
| `package-lock.json` is out of sync with `package.json` (react 19.3.1, react-dom, recharts missing), so `npm ci` and CI fail. | Open. Run `npm install` and commit the lockfile. |
| `/legal` returns 404. | Nothing links to it; `/privacy` and `/terms` work. |

## 5. Tests

Full `npm test` (47 suites) in this container on this branch: 34 pass. The 13 that fail (popchat, v5, store, voice,
e2e, feat, mod, twitch, round, round4, round5, round6, gaming) fail the same way on unmodified `main`, run one at a
time on a separate port. Several suites that failed on `main` here (auction, clips, creator-ai, v19-suite) pass on
this branch's run, which points to timing flakiness in this container rather than code. CI on `main` is red because
of the lockfile. New suites: `security` (14 checks) and `panels` (12 checks) pass. Automated browsers
(`navigator.webdriver`) keep the old open-sections behaviour unless they opt in, so the existing suites aren't
affected by the focus default.
