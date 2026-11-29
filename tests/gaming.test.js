// Gaming shows: the studio in gamer mode and the gamer watch page.
// Covers the frame-rate contract (a game source streams at 60, a camera-only show at 30), the watch-link
// badge only being drawn while an external destination is live, and the gamer watch page's labels,
// collapsed empty state and theater default.
const { chromium } = require('playwright');
const B = process.env.GATHER_URL || 'http://localhost:8080';

let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };

/** Open a studio as host, the way a person does: the broadcast wizard, then the green room. */
async function openStudio(p) {
  await p.goto(B + '/');
  await p.click('#enterStage');
  await p.click('#wGo');
  await p.waitForSelector('#enterDlg[open]', { timeout: 20000 });
  await p.fill('#enterName', 'Gamer Host');
  await p.click('#enterGo');
  await p.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 20000 });
  await p.keyboard.press('Escape');
  return (await p.evaluate(() => window.__gather.studio)).trim();
}

const setStreamType = (p, type) => p.evaluate((t) => {
  const sel = document.querySelector('#wpStreamType');
  sel.value = t;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}, type);

(async () => {
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const errs = [];
  const mk = async (vp) => {
    const ctx = await browser.newContext({ viewport: vp || { width: 1440, height: 900 }, hasTouch: false });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push(e.message));
    return p;
  };
  try {
    const a = await mk();
    const code = await openStudio(a);

    // ---- frame rate: the one profile the capture, the content hint and every viewer sender are built from
    const camOnly = await a.evaluate(() => window.__gatherVideoProfile());
    check('a camera-only show captures and sends at 30 fps, holding resolution',
      camOnly.captureFps === 30 && camOnly.maxFramerate === 30 && camOnly.degradationPreference === 'maintain-resolution' && camOnly.contentHint === 'detail',
      JSON.stringify(camOnly));

    await setStreamType(a, 'gamer');
    await a.waitForTimeout(400);
    const gamerNoSource = await a.evaluate(() => window.__gatherVideoProfile());
    check('a gaming show with no game source yet still streams at 30', gamerNoSource.captureFps === 30 && gamerNoSource.maxFramerate === 30, JSON.stringify(gamerNoSource));

    // A capture card or a cloud-gaming tab is a game source just as much as a shared game window is.
    await a.evaluate(() => { window.__gather.local.gameSrc = 'card'; });
    const withCard = await a.evaluate(() => window.__gatherVideoProfile());
    check('a capture-card game source allows 60 fps and keeps frames over resolution',
      withCard.captureFps === 60 && withCard.maxFramerate === 60 && withCard.degradationPreference === 'maintain-framerate' && withCard.contentHint === 'motion',
      JSON.stringify(withCard));
    const scaled = await a.evaluate(() => window.__gatherVideoProfile(360));
    check('…at every quality a viewer can pick', scaled.maxFramerate === 60 && scaled.scaleResolutionDownBy === 2, JSON.stringify(scaled));

    // The program canvas is actually captured at that rate.
    await a.evaluate(() => { document.querySelector('#wpQueue')?.click(); });
    const w = await mk();
    await w.goto(B + '/w/' + code);
    const playing = await w.waitForFunction(() => document.querySelector('#wDirect')?.videoWidth > 0, null, { timeout: 30000 }).then(() => true).catch(() => false);
    check('a viewer gets the gaming show over WebRTC', playing);

    const sender = await a.evaluate(async () => {
      const v = [...(window.__gather.viewers?.values() || [])][0];
      const s = v?.pc?.getSenders?.().find((x) => x.track?.kind === 'video');
      if (!s) return null;
      const p = s.getParameters();
      return { maxFramerate: p.encodings?.[0]?.maxFramerate || 0, degradationPreference: p.degradationPreference || '' };
    });
    check('the Direct sender is given 60 fps while a game source is active',
      !!sender && sender.maxFramerate === 60 && sender.degradationPreference === 'maintain-framerate', JSON.stringify(sender));

    await a.evaluate(() => { window.__gather.local.gameSrc = ''; });
    await a.waitForTimeout(1600); // the watcher hands every viewer the 30 fps picture back
    const backTo30 = await a.evaluate(async () => {
      const v = [...(window.__gather.viewers?.values() || [])][0];
      const s = v?.pc?.getSenders?.().find((x) => x.track?.kind === 'video');
      return s ? (s.getParameters().encodings?.[0]?.maxFramerate || 0) : null;
    });
    check('…and back to 30 when the game source goes away', backTo30 === 30, String(backTo30));

    // ---- the baked watch-link badge: only while an external destination is live
    const badgeOff = await a.evaluate(() => window.__gather.badgeRect);
    check('a direct-only show doesn’t bake the watch-link badge over the player controls', badgeOff === null, JSON.stringify(badgeOff));
    await a.evaluate(() => { window.__gather.state.live = { on: true, since: Date.now(), links: [] }; });
    await a.waitForTimeout(500);
    const badgeOn = await a.evaluate(() => window.__gather.badgeRect);
    check('…and does bake it once the show is going out to YouTube/Twitch', !!badgeOn && badgeOn.w > 0, JSON.stringify(badgeOn));
    await a.evaluate(() => { window.__gather.state.live = null; });

    // ---- the watch page: controls, labels, collapsed empty state, theater
    const scrim = await w.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('#wCtrls'));
      return { bg: cs.backgroundImage, padTop: parseFloat(cs.paddingTop) };
    });
    check('the player controls sit on a scrim, so the icons read over any picture',
      /gradient/.test(scrim.bg) && scrim.padTop >= 30, JSON.stringify(scrim));

    const unmute = await w.evaluate(() => {
      const b = document.querySelector('#wUnmute');
      b.hidden = false;
      const r = b.getBoundingClientRect(), pl = document.querySelector('#wPlayerWrap').getBoundingClientRect();
      const row = document.querySelector('#wMute').getBoundingClientRect();
      return { left: r.left - pl.left, bottom: pl.bottom - r.bottom, w: r.width, plW: pl.width, overCentre: r.left < pl.left + pl.width * 0.5 && r.right > pl.left + pl.width * 0.5, aboveCtrls: r.bottom <= row.top + 2, label: b.textContent.trim() };
    });
    check('sound-on is a pill at the bottom-left, clear of the middle of the stage and of the controls',
      !unmute.overCentre && unmute.left < unmute.plW * 0.25 && unmute.aboveCtrls && /sound/i.test(unmute.label), JSON.stringify(unmute));

    const labels = await w.evaluate(() => ({
      mood: document.querySelector('#wRoomLvl').textContent.trim(),
      meta: document.querySelector('#wRoomMeta').textContent.trim(),
      metaShown: !document.querySelector('#wRoomMeta').hidden,
      xpServer: document.querySelector('#wXpServer').textContent.trim(),
      ptXp: document.querySelector('#wPtXp').textContent.trim(),
      gamerBadges: [...document.querySelectorAll('#wWatchBadgeTxt, #wCreatorType')].filter((e) => !e.closest('[hidden]') && !e.hidden && /gamer/i.test(e.textContent)).length,
    }));
    check('the hype meter says one thing: "Hype <n>%"', labels.mood === 'Hype', labels.mood);
    check('…and the subtitle names the top of the scale', labels.metaShown && /100% is the loudest/.test(labels.meta), labels.meta);
    check('signed out, XP says what signing in is for', labels.xpServer === 'Sign in to keep your XP', labels.xpServer);
    check('…and the running total is marked as guest XP', /guest XP$/.test(labels.ptXp), labels.ptXp);
    check('the gamer badge is on the page once, not twice', labels.gamerBadges === 1, String(labels.gamerBadges));

    const theater = await w.evaluate(() => document.querySelector('#wv').classList.contains('theater'));
    check('a gaming show opens in theater mode on a desktop', theater);
    await w.evaluate(() => document.querySelector('#wTheaterBtn').click()); // the top bar hides in theater mode
    await w.waitForTimeout(150);
    const remembered = await w.evaluate(() => ({ on: document.querySelector('#wv').classList.contains('theater'), pref: localStorage.getItem('gather:w:wTheater') }));
    check('…and the viewer’s own choice is remembered', remembered.on === false && remembered.pref === 'false', JSON.stringify(remembered));

    // ---- the collapsed empty state
    await a.evaluate(() => { const q = document.querySelector('#wpQueue'); if (q.checked) q.click(); });
    await w.waitForFunction(() => !document.querySelector('#wModeLull')?.hidden, null, { timeout: 15000 }).catch(() => undefined);
    const lull = await w.evaluate(() => ({
      lull: !document.querySelector('#wModeLull')?.hidden,
      play: !document.querySelector('#wModePlay')?.hidden,
      text: document.querySelector('#wModeLull')?.textContent.trim() || '',
      lines: document.querySelectorAll('#wModeLull .wv-play-lull-t').length,
    }));
    check('with no line and no prediction, the play-along card is one line, not two empty cards',
      lull.lull && !lull.play && lull.lines === 1 && /Queue opens when .+ calls it/.test(lull.text), JSON.stringify(lull));

    await a.evaluate(() => { const q = document.querySelector('#wpQueue'); if (!q.checked) q.click(); });
    const expanded = await w.waitForFunction(() => !document.querySelector('#wModePlay')?.hidden, null, { timeout: 15000 }).then(() => true).catch(() => false);
    check('…and it opens back out the moment the line opens', expanded && await w.evaluate(() => !!document.querySelector('#wModeLull')?.hidden));

    await w.close();

    // ---- studio gaming mode: the scene strip, the rail default and the source picker
    const strip = await a.evaluate(() => ({
      first: [...document.querySelectorAll('#sceneStrip .scene .sc-name')].slice(0, 4).map((e) => e.firstChild.textContent.trim()),
      hasGame: [...document.querySelectorAll('#sceneStrip .scene .sc-name')].some((e) => /Game \+ facecam/.test(e.textContent)),
      total: document.querySelectorAll('#sceneStrip .scene:not(.add)').length,
    }));
    check('on a gaming show the gaming scenes come first in the strip',
      strip.first.includes('Game + facecam') && strip.hasGame && strip.total > 4, JSON.stringify(strip));

    const panelOpen = await a.evaluate(() => ({
      tab: window.__gather.tab,
      gamingShown: !document.querySelector('.panel[data-panel="gaming"]')?.hidden,
      chatEmpty: !document.querySelector('#msgs').children.length,
    }));
    check('a gaming show with an empty chat opens on the Gaming panel',
      panelOpen.gamingShown && panelOpen.tab === 'gaming', JSON.stringify(panelOpen));

    const sources = await a.evaluate(() => [...document.querySelectorAll('#gmSourceActions [data-gmsrc]')].filter((b) => !b.hidden).map((b) => b.dataset.gmsrc));
    check('Add your game offers the three ways in', JSON.stringify(sources) === JSON.stringify(['window', 'card', 'tab']), JSON.stringify(sources));
    check('…with the capture-card HDCP hint in the panel', /HDCP/.test(await a.textContent('#gmSourceHint')));

    // A capture card is a video input: pick one and the studio treats it as a game source.
    await a.click('#gmSourceActions [data-gmsrc="card"]');
    await a.waitForSelector('#gmCardPick:not([hidden])', { timeout: 10000 });
    const devices = await a.evaluate(() => document.querySelectorAll('#gmCardSelect option').length);
    check('the capture-card picker lists the machine’s video inputs', devices >= 1, String(devices));
    await a.click('#gmCardGo');
    await a.waitForFunction(() => !!window.__gather.local.gameSrc, null, { timeout: 15000 }).catch(() => undefined);
    const added = await a.evaluate(() => ({
      src: window.__gather.local.gameSrc,
      game: !!window.__gather.local.pres?.game,
      profile: window.__gatherVideoProfile(),
      scene: window.__gather.state.scene,
      state: document.querySelector('#gmSourceState').textContent,
    }));
    check('a capture card becomes the game source, at 60 fps', added.src === 'card' && added.game && added.profile.captureFps === 60, JSON.stringify({ src: added.src, fps: added.profile.captureFps }));
    check('…and the studio cuts to Game + facecam by itself', added.scene === 'p-game', added.scene);
    check('…and the panel says which source is on', /Capture card/.test(added.state), added.state);

    // A scene the host picked wins: adding a source again must not move them.
    await a.evaluate(() => { document.querySelector('#gmSourceStop').click(); });
    await a.evaluate(() => {
      const other = [...document.querySelectorAll('#sceneStrip .scene')].find((b) => /Side by side|Grid|Solo/.test(b.textContent));
      if (other) other.click();
    });
    const chosen = await a.evaluate(() => window.__gather.state.scene);
    await a.click('#gmSourceActions [data-gmsrc="card"]');
    await a.waitForSelector('#gmCardPick:not([hidden])', { timeout: 10000 });
    await a.click('#gmCardGo');
    await a.waitForFunction(() => !!window.__gather.local.gameSrc, null, { timeout: 15000 }).catch(() => undefined);
    const kept = await a.evaluate(() => ({ scene: window.__gather.state.scene, chosen: !!window.__gather.sceneChosen }));
    // The studio's own AI director may still move the stage on its own; what must not happen is the
    // game source cutting to Game + facecam over a scene the host reached for.
    check('once the host has picked a scene, adding a game source doesn’t cut to Game + facecam',
      kept.chosen && kept.scene !== 'p-game', `${chosen} -> ${kept.scene}`);

    const perf = await a.evaluate(() => ({ fps: document.querySelector('#gmPerfFps').textContent, limit: document.querySelector('#gmPerfLimit').textContent, first: document.querySelector('#gmGameFirst').checked }));
    check('the performance strip reads the program’s real rate', /\d+ \/ 60 fps/.test(perf.fps), JSON.stringify(perf));
    check('…with Game first on by default', perf.first === true);

    await a.close();
  } catch (e) {
    check('the gaming suite ran', false, e.message);
    console.log(e.stack);
  }
  await browser.close();
  console.log('errors', JSON.stringify(errs));
  process.exit(ok ? 0 : 1);
})();
