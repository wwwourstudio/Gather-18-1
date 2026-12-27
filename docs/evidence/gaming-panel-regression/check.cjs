const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const root='/workspace/scratch/d14f62fc703a/gather-repair',dir=__dirname;
const {chromium}=require(root+'/node_modules/playwright');
const read=(p)=>fs.readFileSync(root+'/public/'+p,'utf8');
const h=read('index.html'),start=h.indexOf('      <!-- Gaming: Gamer Stream Control Center -->'),end=h.indexOf('      <!-- Stage: Music',start),candidate=h.slice(0,start)+fs.readFileSync(dir+'/gaming-block.html','utf8').trimEnd()+'\n\n'+h.slice(end);
const old=read('live-events.js'),s=old.slice(old.indexOf('function section('),old.indexOf('function armConfirm(')),sh=old.slice(old.indexOf('function buildShoutout('),old.indexOf('// ---------------------------------------------------------------- panel state'));
const tools=read('studio-tools.js'),gm=tools.slice(tools.indexOf('function initGamingPanel('),tools.indexOf('  // Built-in Web Audio Hype SFX stingers',tools.indexOf('function initGamingPanel(')))+'syncHud(); syncGameSource(); syncPerf(); }';
const fixture=(html,kind)=>html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace('<body class="pre">','<body class="is-host">').replace('<link rel="stylesheet" href="/panels.css?v=20261224a">',kind==='candidate'?'<link rel="stylesheet" href="/audience-panel.css?v=20261227b"><link rel="stylesheet" href="/panels.css?v=20261224a"><link rel="stylesheet" href="/gaming-panel.css?v=20261227b">':'<link rel="stylesheet" href="/panels.css?v=20261224a">').replace('</body>',()=>`<script type="module">
import {initPanels,refreshSections} from '/panels.js';
document.querySelector('#boot')?.remove();document.documentElement.classList.remove('booting');
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
document.querySelectorAll('.main > :not(.side), #dock').forEach(e=>e.style.pointerEvents='none');
const store={get(k,d){return d},set(){}};
${s}
${sh}
${gm}
const api={onStateSync(){},isHost:()=>false,gameSource:()=>'',getPerf:()=>({fps:30,encoding:false}),requestStageRender(){},getGameFirst:()=>true,getDuckGame:()=>true};
const play=$('.panel[data-panel="gaming"] .panel-body');if(play)play.${kind==='candidate'?'append':'prepend'}(buildShoutout(api));
initGamingPanel(api);
localStorage.setItem('gather:panelFocus','true');
$$('.panel').forEach(p=>p.hidden=p.dataset.panel!=='gaming');
initPanels({});refreshSections();
window.ready=true;
</script></body>`);
(async()=>{const browser=await chromium.launch({executablePath:'/tmp/chromium',args:['--no-sandbox','--mute-audio']});let checks=0;const ok=(x,v)=>{checks++;assert.ok(v,x)};let results=[];
for(const width of [320,390,768,1280,1920]){
let baseIds;
for(const kind of ['baseline','candidate']){
let ctx=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce',serviceWorkers:'block'}),pg=await ctx.newPage(),errors=[];pg.on('pageerror',e=>errors.push(e.message));
await pg.route('**/*',async r=>{let u=new URL(r.request().url());if(u.hostname!=='gaming.fixture')return r.abort();if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:fixture(kind==='candidate'?candidate:h,kind)});if(['/gaming-panel.css','/audience-panel.css'].includes(u.pathname))return r.fulfill({contentType:'text/css',body:fs.readFileSync(dir+u.pathname,'utf8')});if(u.pathname==='/panels.js')return r.fulfill({contentType:'application/javascript',body:kind==='candidate'?fs.readFileSync(dir+'/panels.js','utf8'):read('panels.js')});if(['/ui.js','/icons.svg','/style.css','/tokens.css','/ui.css','/panels.css'].includes(u.pathname))return r.fulfill({contentType:u.pathname.endsWith('.css')?'text/css':u.pathname.endsWith('.svg')?'image/svg+xml':'application/javascript',body:read(u.pathname.slice(1))});return r.abort()});
await pg.goto('http://gaming.fixture/');await pg.waitForFunction(()=>window.ready===true,{},{timeout:7000});
let p=pg.locator('[data-panel=gaming]'),measure=()=>pg.evaluate(()=>{const p=document.querySelector('[data-panel=gaming]'),b=p.querySelector('.panel-body'),n=p.querySelector('.ph-chips'),r=b.getBoundingClientRect();return {order:[...b.querySelectorAll(':scope>details.psec')].map(d=>d.dataset.sec),open:[...b.querySelectorAll(':scope>details.psec[open]')].map(d=>d.dataset.sec),ids:[...b.querySelectorAll('button[id],input[id],select[id],textarea[id]')].map(a=>a.id).sort(),scrollOverflow:b.scrollWidth-b.clientWidth,navOverflow:n?n.scrollWidth-n.clientWidth:0,navDisplay:n?getComputedStyle(n).display:null,navGrid:n?getComputedStyle(n).gridTemplateColumns:null,navVerticalOverflow:n?Math.max(0,n.scrollHeight-n.clientHeight):0,navWidth:n?.clientWidth,navBoxes:n?[...n.children].map(x=>[x.getBoundingClientRect().x,x.getBoundingClientRect().y,x.getBoundingClientRect().width]):[],bodyHeight:r.height,sourceTop:p.querySelector('#gmSourceSec').getBoundingClientRect().top,bodyTop:r.top,scoreHeader:p.querySelector('[data-sec=gaming-score] summary').getBoundingClientRect().bottom,queueHeader:p.querySelector('[data-sec=gaming-queue] summary').getBoundingClientRect().bottom,bodyBottom:r.bottom}});
let m=await measure();if(kind==='candidate')await pg.screenshot({path:dir+'/gaming-initial-'+width+'.png'});if(kind==='baseline')baseIds=m.ids;
else {ok('identical controls '+width,JSON.stringify(baseIds)===JSON.stringify(m.ids));ok('game first '+width,m.order[0]==='gaming-source');ok('default open '+width,m.open[0]==='gaming-source');ok('shoutout last '+width,m.order.at(-1)==='gaming-shoutout');ok('source visible '+width,m.sourceTop>=m.bodyTop-2&&m.sourceTop<m.bodyBottom);ok('navigation no horizontal overflow '+width,m.navOverflow<=2);ok('body no horizontal overflow '+width,m.scrollOverflow<=2);ok('all chips fit vertical '+width,m.navVerticalOverflow<=2);
let search=p.locator('.ph-find input');await search.fill('scoreboard');ok('search finds score '+width,await p.locator('details[data-sec=gaming-score]').isVisible());await search.press('Escape');
let get=(key)=>p.locator('[data-sec=gaming-'+key+'] > summary');
await get('hud').click();ok('timer visible '+width,await p.locator('#gmTimerToggle').isVisible());await p.locator('#gmTimerToggle').click();await pg.waitForTimeout(130);await p.locator('#gmTimerSplit').click();ok('real split '+width,await p.locator('#gmSplits').isVisible());await p.locator('#gmTimerToggle').click();await p.locator('#gmTimerReset').click();ok('real timer reset '+width,await p.locator('#gmTimerDisplay').innerText()==='00:00.0');await p.locator('#gmCounters [data-stat=wins] [data-delta="1"]').click();ok('real wins '+width,await p.locator('#gmStatWins').innerText()==='1');await p.locator('#gmStatsReset').click();ok('real stats reset '+width,await p.locator('#gmStatWins').innerText()==='0');
await get('queue').click();ok('queue control visible '+width,await p.locator('#wpQueue').isVisible());await get('score').click();ok('score control visible '+width,await p.locator('#scoreAdd').isVisible());await get('shoutout').click();ok('raid settings reachable only '+width,await p.locator('#soRaid').isVisible());await get('source').focus();ok('source keyboard focus '+width,await pg.evaluate(()=>document.activeElement?.closest('details')?.dataset.sec==='gaming-source'));await pg.keyboard.press('Enter');ok('source keyboard open '+width,await p.locator('#gmSourceSec').evaluate(d=>d.open));
await p.locator('.ph-fold-btn').click();await p.locator('.ph-fold-btn').click();ok('fold reachable '+width,await p.locator('.ph-fold-btn').isVisible());ok('no runtime errors '+width,errors.length===0);
await pg.screenshot({path:dir+'/gaming-'+width+'.png'});
}
results.push({width,kind,...m,errors});await ctx.close();
}}
await browser.close();console.log(JSON.stringify({checks,results},null,2));
})().catch(e=>{console.error(e);process.exit(1)});
