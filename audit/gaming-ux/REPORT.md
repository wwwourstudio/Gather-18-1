# Gaming UX — studio and watch page

Five phases improving the gaming experience without drifting from the current design.
Everything new is scoped to `streamType === 'gamer'` unless marked **all types**; live and
shopping shows look and behave as they did.

Branch: `claude/zen-ritchie-4g0nx3` · PR: wwwourstudio/Gather-18-1#8

## Screenshots

`node scripts/gaming-shots.ts <label>` captures the studio and the watch page at 1440 / 1024 / 390
into `audit/gaming-ux/<label>/`. The sets in this folder:

| Folder | Taken at |
| --- | --- |
| `before/` | merge base `66b6cf8`, before any change |
| `after-phase1/` … `after-phase5/` | after each phase |

Per width, the shots are:

| Shot | What it holds |
| --- | --- |
| `01-studio-live`, `02-studio-shopping` | reference shows that must not drift |
| `03-studio-gamer-nogame` | a gaming studio before a game is added |
| `04-studio-gamer-scenes` | the scene strip |
| `05-studio-gamer-panel` | the Gaming panel |
| `06-studio-controller` | the Stream Controller, docked |
| `07-controller-gaming` | the Gaming view in the floating controller (phase 3 on) |
| `10-watch-gamer`, `11-watch-controls`, `12-watch-theater`, `13-watch-playalong` | the watch page |
| `14-watch-moments` | a prediction running and the viewer in the line (phase 4 on) |

**Drift check.** `01-studio-live` and `02-studio-shopping` were compared between `before/` and each
`after-*` set at all three widths. The live studio still opens on Chat, still shows "Next: Invite a
guest", and its scene strip still starts at Solo; the shopping studio is unchanged. The only
pixel differences are the animated stage canvas and the running clock. **No drift was accepted
outside the gamer paths.**

## Phase 1 — Watch page fixes

| Change | Call site |
| --- | --- |
| The baked watch-link badge is drawn only while an external destination is live | `public/audience.js:1819` `drawWatchBadge`, `externalLive()` at `:1813` |
| …and the host's hint says so | `public/index.html:881` |
| `#wCtrls` scrim built from `--on-media` (**all types**) | `public/watch.css:654` |
| `#wUnmute` is a pill at the bottom-left above the controls (**all types**) | `public/watch.css:575`, mobile at `:1816` |
| One `videoProfile()` decides capture rate, content hint and every viewer encoding | `public/audience.js:41`, used at `:62`, `:111`, `:131` |
| `gameSourceActive()` — the shared answer to "is a game on screen" | `public/app.js:739`, also drives `isStageAnimating` at `:2219` |
| The stats readout shows the delivered frame rate, from `framesDecoded` | `public/watch-stats.js:100` |
| Play along collapses to one line when nothing is open | `public/watch-party.js:139` `renderPlayLull` |
| "Hype &lt;n&gt;%" with the reading in the subtitle | `public/watch.js:146` `syncMoodUI`, `:160` `moodMeta` |
| "Sign in to keep your XP"; the total is marked guest XP | `public/watch.js:1049`, `public/watch-party.js:32` |
| The gamer badge is rendered once | `public/watch-hub.js:34` |
| Theater by default on desktop, then the viewer's choice | `public/watch.js:732` `applyModeTheater` |

### Why the badge gating

The badge is painted into the **program picture**, so it reaches every viewer of every output. On
the watch page the viewer already has the link — and the badge landed exactly where their own
player controls are, which is the collision in `before/1440-11-watch-controls.png`. A show going
out to YouTube or Twitch is the only case where a viewer has no other way to find the page, so
that is the only case where it is drawn. The host's on/off switch and custom label still win.

### Why 720p24 happened

Three things were gated on `S.local.pres?.game`, which is only ever true for a **shared game
window**. A capture card or a cloud-gaming tab was a plain presentation, so the program captured
at 30, the content hint said `detail`, and every direct viewer was sent
`degradationPreference: 'maintain-resolution'` — the encoder was told to hold resolution and drop
frames, which is exactly what a viewer reported. `gameSourceActive()` now covers all three kinds of
game source and `videoProfile()` is the single place those numbers come from. The remaining gap
between 60 and what actually goes out is the stage render loop's CPU guard
(`public/app.js:2240`), which is what the phase-2 Performance strip and "Game first" address.

## Phase 2 — Studio gaming mode

| Change | Call site |
| --- | --- |
| "Add your game": window / capture card / cloud tab | `public/index.html:1413`, `public/studio-tools.js:2124` |
| Capture card through `getUserMedia`, with the HDCP hint | `public/app.js:805` `presentCaptureCard` |
| Cloud-gaming tab, `preferCurrentTab: false` | `public/app.js:830` `presentCloudTab` |
| Auto-select Game + facecam unless the host chose a scene | `public/app.js:856` `afterGameSource`, `applyScene` at `:5974` |
| Gaming scenes first in the strip | `public/app.js:5792` `sceneList` |
| The rail opens on Gaming when the chat is empty | `public/app.js:5756` `openGamerPanelDefault` |
| "Add your game" is the first onboarding step | `public/app.js:5589` `GUIDE`, `:5600` `guideSteps` |
| Performance strip (fps, dropped, encoder reason) | `public/app.js:1545` `S.perf`, `public/studio-tools.js:2192` `syncPerf` |
| "Game first" lowers the studio's own extras | `public/app.js:307` `gameFirstOn`, ambient at `public/audience.js:1934` |
| Game and mic meters, "Duck game when I talk" | `public/app.js:306` `levelMeter`, `:765` `routeGameAudio` |

Two latent bugs were fixed on the way:

- `resolveShareStartTarget` (`public/studio-tools.js:3277`) branched on `streamType === 'gaming'`
  and a scene id `'game'`. Neither value exists — the type is `'gamer'` and the scene is `'p-game'`
  — so the gaming branch had never run.
- `applyScene` treated every call as the host choosing a scene, including the restore at boot and
  the AI director's own switches. It now takes `byHost`, so "unless the host has picked another
  scene" means what it says.

## Phase 3 — The Gaming view in the Stream Controller

Extends the existing Floating Stream Controller (`openDocumentPip`, `public/studio-tools.js:4310`);
there is no second floating window, and the test asserts that.

| Change | Call site |
| --- | --- |
| The Gaming section | `public/index.html:1597`, `public/studio-tools.js:4040` `renderGaming` |
| Keyboard shortcuts, in the PiP document too | `public/studio-tools.js:4106` `gamingKey`, bound at `:4338` |
| Host actions pulled out of their inline handlers | `public/audience.js:1650` `queueCallNext`, `:1660` `queuePass`, `:1463` `pollLock`, `:1471` `pollResolve` |
| "Pass" — drop the head of the line without calling them | `lib/watch.js:416` `hostQueue`, `lib/studio.js:869` |
| One hype reading for the host and the viewer | `public/hype.js`, imported by `public/watch.js` and `public/app.js` |
| The studio keeps the wfeed it already fetches | `public/viewers.js:19` |

The "no duplicated logic" gate is tested by substitution: the test replaces `queueCallNext`,
`queuePass`, `pollLock`, `pollResolve` and `triggerClip` on the studio's tools api, then clicks
every button in the Gaming view and presses every shortcut, and asserts each one arrives at the
replaced function.

## Phase 4 — Predictions and the queue as moments

| Change | Call site |
| --- | --- |
| The prediction card: big outcomes, countdown ring, stake, payout | `public/watch.js:1444` |
| The ring's clock, on the existing 1 s interval | `public/watch.js:1407` |
| Position, wait and the "Your turn" state | `public/watch.js:1552` `waitText`, `:1559` `renderQueueCard` |
| The host's real turn length | `public/audience.js:1636` `recordTurnLength` → `watch.turnAvg` (`lib/studio.js:184`, `lib/watch.js:80`) |
| The studio queue list: position and join time | `public/audience.js:1608` `renderQueue` |
| One-tap prediction presets | `public/index.html:1447`, `public/audience.js:1393` |

**XP only** is asserted structurally: while a viewer stakes XP and votes, the test wraps `fetch`
and fails if anything matching `wcheckout|wshopbuy|wcartbuy|wauctionpay|wcheckdone|wshopdone` is
requested, and checks the card renders no currency text and no payment button.

## Phase 5 — The game strip and the moments timeline

| Change | Call site |
| --- | --- |
| The slim strip under the player | `public/watch-deck.js:265` `renderGameStrip`, markup `public/watch.html:210` |
| The host's HUD reaches the feed | `public/studio-tools.js:2046` `publishHud` → `lib/studio.js:309` → `lib/watch.js:143` |
| The round clock, counted on between feeds | `public/watch-deck.js:250` `hudElapsed` |
| The moments timeline | `public/watch.js:209` `recordMoments`, `:231` `renderTimeline`, `:269` `openMoment` |

The running clock is sent as `elapsedMs` + `running` and re-sent every 5 s, rather than pushing
state ten times a second; the viewer counts on from when the value last changed.

The timeline adds **no store**. Markers come from what the page already has: a prediction settling
and the hype crossing into "hyped" are read off the feed it polls, clips are recorded as they are
taken, and super chats, challenges, captions and chat highlights come from the Catch-up recap
(`wcatchup`) the Catch-up tab already fetches. Tapping a marker seeks when the player has a
seekable range and otherwise opens Catch-up, which is where the detail lives.

## Tests

`tests/gaming.test.js` — **49 checks, all passing** — registered in the `ALL` list in
`tests/run.js`. It covers every gate: the frame-rate contract on both the profile and a real direct
sender, the badge gating, the scrim and pill geometry, the labels, the theater default and its
memory, the empty-state collapse and expansion, the source picker and auto-preset (including the
"host already chose" case), the scene order, the rail default, the performance strip, the Gaming
view's shared actions and shortcuts, the prediction's shape and XP-only rule, the queue's position
and wait, the game strip and its clock, and the timeline's markers from a synthetic feed.

```
node tests/gaming.test.js      # against a server on :8080
npm test -- gaming             # through the runner
```

### `npm test` as a whole

**It is not green, and was not green before this work.** A clean checkout of the merge base
`66b6cf8` was run in a separate worktree: **20 of 30 suites fail** in this sandbox. The failures
are in `auction`, `clips`, `e2e`, `feat`, `fxfollow`, `hand`, `live`, `livebuiltin`, `mod`, `pay`,
`round`, `round4`, `round5`, `round6`, `store`, `twitch`, `v5`, `voice`, `watch` and `google` —
several look like selectors that have drifted from the markup (`auction` waits for
`[data-aud="gaming"]`), and `fxfollow` times out at the 240 s cap. The new `gaming` suite is the
gate used for this work.

One related fix landed on the way: `npm ci` failed on this repo before a single test could start,
because `package-lock.json` predated `@anthropic-ai/sdk`, `@google/genai`, `esbuild`, `eslint` and
`firebase`. It is regenerated in `fc287e7`, so CI now reaches the tests.

## Accepted deviations

1. **"The subtitle says what 100% unlocks."** Nothing is gated on 100% hype today — reactions
   already reach the stream at any level, and there is no threshold behaviour to describe. Rather
   than promise a reward that does not exist, the subtitle names the scale: *"Calm · 100% is the
   loudest this room reads"*, with what fed the number in its tooltip. If a 100% reward is added
   later, that is the line to change.
2. **"Duck game when I talk" defaults to on.** The brief calls it opt-in, but a shared game's sound
   already ducks today (`mixInMedia` defaults to the ducked bus). Defaulting the new toggle to off
   would have silently changed how every existing gaming show sounds. It defaults to on, matching
   today, and the toggle turns it off.
3. **The AI director can still move the stage.** Adding a game source no longer overrides a scene
   the host picked, which is what the brief asked for; the studio's own AI director continues to
   switch scenes on participant-count changes, as it did before. That is pre-existing behaviour and
   out of scope here.
4. **A duplicate sentiment scorer remains in `public/livechat.js`.** The watch page and the studio's
   Gaming view now share `public/hype.js`, but the studio *chat* mood meter keeps its own copy with
   slightly different thresholds and a different paid-message weight. Unifying it would shift the
   numbers in a meter this brief does not cover, so it was left alone.
5. **Marker seeking has no DVR to seek in.** There is no replay or DVR source on the watch page
   today, so in practice every marker opens Catch-up. The seek path is implemented and guarded by a
   check on the player's seekable range, so it starts working the day a replay source exists.
