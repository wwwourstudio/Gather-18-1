// Fake Twitch IRC server inside the page: verifies login handshake, PING/PONG, and message parsing.
const { chromium } = require('playwright');
const {browserOptions,inertContext,inertPage,signInHost,audienceStudio}=require('./studio-chat-ci-fixture.cjs');
const assert=require('node:assert/strict');
const SP = process.argv[2];
(async () => {
  const browser = await chromium.launch(browserOptions());
  const p=await (await inertContext(browser)).newPage();await inertPage(p);
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.addInitScript(() => {
    window.__sent = [];
    const Real = window.WebSocket;
    window.WebSocket = class extends EventTarget {
      constructor(url) {
        super(); this.url = url; this.readyState = 0;
        if (!url.includes('twitch')) return new Real(url);
        setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 20);
      }
      send(line) {
        window.__sent.push(line);
        const emit = (data) => setTimeout(() => this.onmessage && this.onmessage({ data }), 10);
        if (line.startsWith('JOIN')) {
          emit(':tmi.twitch.tv 366 justinfan :End of /NAMES list\r\n@room-id=1 :tmi.twitch.tv ROOMSTATE #somechannel\r\n');
          emit('PING :tmi.twitch.tv\r\n');
          emit('@badge-info=;color=#FF4500;display-name=PixelPete;id=abc-1;tmi-sent-ts=' + Date.now() + ' :pixelpete!pixelpete@pixelpete.tmi.twitch.tv PRIVMSG #somechannel :This studio looks clean. What mic is that?\r\n');
          emit('@color=;display-name=night\\sowl;id=abc-2;tmi-sent-ts=' + Date.now() + ' :nightowl!nightowl@nightowl.tmi.twitch.tv PRIVMSG #somechannel :\u0001ACTION waves from Lisbon\u0001\r\n');
        }
      }
      close() { this.readyState = 3; }
    };
  });
  await signInHost(p,'twitch');
  await p.click('#settingsTop');await p.fill('#twitchInput','SomeChannel');await p.click('#twitchGo');await p.keyboard.press('Escape');await audienceStudio(p);
  await p.waitForFunction(() => window.__gather.feed.length >= 2, null, { timeout: 5000 });
  const handshake=await p.evaluate(()=>window.__sent);
  assert.ok(['CAP REQ :twitch.tv/tags','PASS SCHMOOPIIE','JOIN #somechannel','PONG :tmi.twitch.tv'].every(x=>handshake.includes(x))&&handshake.some(x=>x.startsWith('NICK justinfan')));
  console.log('handshake:',handshake.join(' | '));
  const feed=await p.evaluate(()=>window.__gather.feed.map(m=>[m.src,m.name,m.color,m.text]));
  assert.ok(feed.some(m=>m[0]==='twitch'&&m[1]==='PixelPete'&&m[2]==='#FF4500'&&m[3]==='This studio looks clean. What mic is that?'));
  assert.ok(feed.some(m=>m[0]==='twitch'&&m[1]==='night owl'&&m[3]==='waves from Lisbon'));
  console.log('feed:',JSON.stringify(feed));
  const status=await p.textContent('#twitchStatus');assert.match(status,/Reading #somechannel/);console.log('status:',status);
  await p.click('.toggle-row:has(#overlaySwitch)'); await p.click('[data-tab="chat"]');
  await p.hover('#msgs .msg.ext >> nth=0'); await p.click('#msgs .msg.ext >> nth=0 >> .feat');
  await p.waitForTimeout(700);
  const featured=await p.evaluate(()=>window.__gather.state.featured);
  assert.ok(featured&&feed.some(m=>m[1]===featured.name&&m[3]===featured.text));
  console.log('featured:',JSON.stringify(featured));
  const overflow=await p.evaluate(()=>{const b=document.querySelector('.chat-body');return b.scrollWidth-b.clientWidth});
  assert.ok(overflow<=1);console.log('chat panel horizontal overflow:',overflow);
  await p.screenshot({ path: SP + '/twitch.png' });
  assert.deepEqual(errs,[]);console.log('errors',errs);
  await browser.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
