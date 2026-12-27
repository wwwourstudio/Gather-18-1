const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const root=path.resolve(process.argv[2]),dir=path.resolve(process.argv[3]),{chromium}=require(path.join(root,'node_modules/playwright'));
const read=p=>fs.readFileSync(path.join(root,'public',p),'utf8'),local=p=>fs.readFileSync(path.join(dir,p),'utf8');
const h=read('index.html'),smart=read('smart-highlights.js');
const template=(needle)=>{const a=smart.indexOf(needle),b=smart.indexOf('li.innerHTML = `',a)+('li.innerHTML = `').length,c=smart.indexOf('`;',b);return smart.slice(b,c)};
const seq=template("li.className = 'hl-seq-item'"),bin=template("li.className = 'hl-bin-item'");
const html=(kind)=>h.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace('<body class="pre">','<body class="is-host">')
.replace('</head>',()=> (kind==='candidate'?'<link rel="stylesheet" href="/reports-panel.css?v=1">':'')+'</head>')
.replace('</body>',()=>`<script type="module">
import {initPanels,refreshSections} from '/panels.js';import {mountAnalyticsPanel} from '/analytics-panel.js';
document.querySelector('#boot')?.remove();document.documentElement.classList.remove('booting');
document.querySelectorAll('.main > :not(.side), #dock').forEach(e=>e.style.pointerEvents='none');
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
window.fixtureSelect=name=>$$('.panel').forEach(p=>p.hidden=p.dataset.panel!==name);
window.fixtureSelect('highlights');localStorage.setItem('gather:panelFocus','false');
window.syntheticSnapshot={samples:[],supers:[],currentViewers:0,liveOn:false};
window.fixtureOpen=0;mountAnalyticsPanel($('#analyticsMount'),{getSnapshot:()=>window.syntheticSnapshot,onOpenWatchCfg:()=>window.fixtureOpen++});
window.fixtureUpdate=()=>{const now=Date.now();window.syntheticSnapshot={samples:Array.from({length:12},(_,i)=>({ts:now-(11-i)*120000,viewers:i*1000})),supers:[{id:'inert',name:'Synthetic Long Viewer Name',text:'Synthetic tip entry only',amount:12345.67,status:'confirmed',ts:now}],currentViewers:11000,liveOn:true};window.dispatchEvent(new Event('gather:analytics-update'))};
window.fixtureFillClips=()=>{const add=(id,cls,markup)=>{const li=document.createElement('li');li.className=cls;li.innerHTML=markup;li.querySelector('.hl-item-title').textContent='Synthetic long clip title for layout only';li.querySelector('.hl-item-meta').textContent='120s · Example metadata, no media file';li.querySelector('.hl-seq-num')?.replaceChildren('01');li.querySelector('.hl-bin-add')?.replaceChildren('+ Add');$('#'+id).append(li)};add('hlSeqList','hl-seq-item',${JSON.stringify(seq)});add('hlBinList','hl-bin-item',${JSON.stringify(bin)});$('#hlSeqEmpty').hidden=true;$('#hlBinEmpty').hidden=true};
window.fixtureClicks=[];document.addEventListener('click',e=>{const b=e.target.closest('button');if(b?.id)window.fixtureClicks.push(b.id)},true);
setTimeout(()=>{initPanels({});refreshSections();window.fixtureReady=true},80);
</script></body>`);
(async()=>{
 const browser=await chromium.launch({executablePath:'/tmp/chromium',args:['--no-sandbox','--mute-audio']});
 let results=[],checks=0;const ok=(n,c)=>{checks++;assert.ok(c,n)};
 try{
 for(const width of [320,390,768,1280,1920])for(const kind of ['baseline','candidate']){
  const ctx=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce',serviceWorkers:'block',acceptDownloads:true});
  const pg=await ctx.newPage(),errors=[];pg.on('pageerror',e=>errors.push(e.message));
  await pg.route('**/*',async r=>{let u=new URL(r.request().url());if(u.hostname!=='reports.fixture')return r.abort();
    if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:html(kind)});
    if(['/audience-panel.css','/gaming-panel.css','/reports-panel.css','/chat-tools.css','/stage-control-compact.css'].includes(u.pathname))return r.fulfill({contentType:'text/css',body:local(u.pathname.slice(1))});
    if(u.pathname==='/panels.js')return r.fulfill({contentType:'application/javascript',body:local('panels.js')});
    if(['/tokens.css','/ui.css','/style.css','/panels.css','/ui.js','/icons.svg','/analytics-panel.js'].includes(u.pathname))return r.fulfill({contentType:u.pathname.endsWith('.css')?'text/css':u.pathname.endsWith('.svg')?'image/svg+xml':'application/javascript',body:read(u.pathname.slice(1))});
    return r.abort()});
  await pg.goto('http://reports.fixture/');await pg.waitForFunction(()=>window.fixtureReady===true&&document.querySelector('.an-root'),{}, {timeout:15000});
  const measure=async panel=>pg.evaluate(n=>{const p=document.querySelector('[data-panel="'+n+'"]'),b=p.querySelector('.panel-body'),g=e=>e?.getBoundingClientRect(),m=p.querySelector('.hl-monitor'),nav=p.querySelector('.ph-chips'),t=p.querySelector('.hl-transport'),k=[...p.querySelectorAll('.an-kpi-lbl,.an-kpi-val,.an-kpi-sub')],ids=[...p.querySelectorAll('button[id],input[id],select[id],textarea[id]')].map(x=>x.id).sort();return {panel:n,bodyWidth:b.clientWidth,bodyOverflow:Math.max(0,b.scrollWidth-b.clientWidth),navOverflow:nav?Math.max(0,nav.scrollWidth-nav.clientWidth):0,monitorHeight:g(m)?.height||0,monitorWidth:g(m)?.width||0,transportOverflow:t?Math.max(0,t.scrollWidth-t.clientWidth):0,kpiClip:k.filter(e=>e.scrollWidth>e.clientWidth+2).length,ids,buttons:[...p.querySelectorAll('.an-toolbar button')].map(x=>x.textContent),allDisabled:[...p.querySelectorAll('button[id]:disabled')].map(x=>x.id).sort()}},panel);
  const clips=await measure('highlights');
  if(kind==='candidate'){
   ok('empty preview compact '+width,clips.monitorHeight===116);ok('transport no horizontal overflow '+width,clips.transportOverflow<=2);ok('clips body no horizontal overflow '+width,clips.bodyOverflow<=2);
   const p=pg.locator('[data-panel=highlights]'),search=p.locator('.ph-find input');await search.fill('Clip library');ok('actual Finder reveals clip library '+width,await p.locator('[data-jump="Clip library"]').isVisible()&&await p.locator('[data-jump="Preview"]').isHidden());await search.press('Escape');ok('clear restores preview '+width,await p.locator('[data-jump="Preview"]').isVisible());
   await p.locator('.ph-chip').filter({hasText:'Reel sequence'}).click();ok('jump chip present and selected '+width,await p.locator('.ph-chip.on').count()===1);
   await pg.evaluate(()=>window.fixtureFillClips());
   ok('synthetic sequence/library rows visible '+width,await p.locator('.hl-seq-item').isVisible()&&await p.locator('.hl-bin-item').isVisible());
   ok('synthetic rows no clipped horizontal controls '+width,await p.locator('.hl-seq-item,.hl-bin-item').evaluateAll(es=>es.every(e=>e.scrollWidth<=e.clientWidth+2)));
   await p.locator('#hlTransitionSel').selectOption('cut');ok('transition selector unchanged '+width,(await p.locator('#hlTransitionSel').inputValue())==='cut');
   await p.locator('#hlShowTitlesChk').uncheck();ok('lower third toggle unchanged '+width,!(await p.locator('#hlShowTitlesChk').isChecked()));
   // Empty preview height override must disappear if a real preview were present.
   // No canvas rendering or playback is performed here.
   await pg.evaluate(()=>document.querySelector('#hlPreviewEmpty').hidden=true);const m=await measure('highlights');ok('nonempty preview retains true aspect ratio '+width,Math.abs(m.monitorWidth/m.monitorHeight-16/9)<.05);
  }
  await pg.evaluate(()=>window.fixtureSelect('analytics'));await pg.waitForTimeout(100);
  const analyticsEmpty=await measure('analytics');
  const a=pg.locator('[data-panel=analytics]');if(kind==='candidate'){ok('actual empty message and config action '+width,await a.getByText('Configure super chats').isVisible());await a.getByText('Configure super chats').click();ok('inert existing configure callback '+width,await pg.evaluate(()=>window.fixtureOpen===1))}
  await pg.evaluate(()=>window.fixtureUpdate());await pg.waitForFunction(()=>document.querySelector('.an-ledger-row')!==null);
  const analytics=await measure('analytics');
  if(kind==='candidate'){
   ok('analytics all labels and values untrimmed '+width,analytics.kpiClip===0&&analytics.bodyOverflow<=2);ok('actual synthetic counter rendered '+width,(await a.locator('.an-kpi-val').first().innerText()).includes('11,000'));ok('actual synthetic ledger text reachable '+width,await a.getByText('Synthetic tip entry only').isVisible());
   await a.locator('.an-range-seg button').filter({hasText:'15m'}).click();ok('actual timeframe selector '+width,await a.locator('.an-range-seg button.on').innerText()==='15m');
   const dl=pg.waitForEvent('download');await a.getByRole('button',{name:'Export CSV'}).click();const f=await dl;ok('actual local synthetic CSV export '+width,f.suggestedFilename().endsWith('.csv'));
   await a.locator('#anPanelReportBtn').focus();ok('full report control focus '+width,await pg.evaluate(()=>document.activeElement.id==='anPanelReportBtn'));
  }
  ok(kind+' no JS error '+width,errors.length===0);
  results.push({width,kind,clips,analyticsEmpty,analytics,errors});await ctx.close();
 }
 for(const width of [320,390,768,1280,1920]){const a=results.find(r=>r.width===width&&r.kind==='baseline'),b=results.find(r=>r.width===width&&r.kind==='candidate');ok('exact static control inventory '+width,JSON.stringify(a.clips.ids)===JSON.stringify(b.clips.ids)&&JSON.stringify(a.clips.allDisabled)===JSON.stringify(b.clips.allDisabled)&&JSON.stringify(a.analytics.buttons)===JSON.stringify(b.analytics.buttons))}
 console.log(JSON.stringify({checks,results:results.map(r=>({width:r.width,kind:r.kind,clips:{...r.clips,ids:r.clips.ids.length,allDisabled:r.clips.allDisabled.length},analytics:{...r.analytics,ids:r.analytics.ids.length,allDisabled:r.analytics.allDisabled.length},errors:r.errors}))},null,2));
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
