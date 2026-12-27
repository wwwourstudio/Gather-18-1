const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(process.env.GATHER_BASE_PUBLIC),candidate=path.resolve(process.env.WATCH_CANDIDATE_PUBLIC),outDir=path.resolve(process.env.WATCH_OUTPUT_DIR);
const {chromium}=require(require.resolve('playwright',{paths:[path.dirname(root)]}));
const origin='https://watch-fixture.invalid';
const items=Array.from({length:9},(_,i)=>({id:'item-'+i,title:'Synthetic Product '+i,price:'$'+(20+i),stock:10,sold:i,img:'',url:'https://seller.invalid/item/'+i}));
const chat=Array.from({length:28},(_,i)=>({id:'m'+i,name:'Fixture viewer',text:'Synthetic message '+i,ts:1700000000000+i*1000}));
const info=(shop=true,pin='item-2')=>({found:true,code:'fixture',title:'Synthetic watch show',name:'Fixture Host',viewers:12,host:{name:'Fixture Host',id:'host',links:[]},streamType:shop?'shopping':'talk',watch:{chat:true,about:'A synthetic host description.',sam:false},chat,shop:shop?{store:'Fixture store',items,pinned:pin,showcase3d:true}: {items:[]},showcase3d:{active:true,preset:'shoe'},links:[],live:{on:false},reacts:{},queue:{},peers:[],scoreboard:[],notices:[],events:[]});
(async()=>{const browser=await chromium.launch({executablePath:process.env.GATHER_CHROMIUM,headless:true,args:['--no-sandbox','--mute-audio']});try{
for(const fixed of [true])for(const [width,height] of [[320,640],[390,844],[768,1024],[1280,800],[1920,1080]]){
 if(!fixed&&width!==1280&&width!==390)continue;
 const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block'});let state=info(), errors=[],requests=[],three=0;const page=await ctx.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{localStorage.setItem('gather:w:sess:fixture',JSON.stringify({named:true,name:'Fixture viewer',vid:'inert',vtok:'inert'}));for(const f of ['getUserMedia','getDisplayMedia'])if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,f,{value:async()=>{throw Error('Media disabled')}})});
 await page.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();const file=u.pathname.slice(1);if(file==='shop3d.js'){three++;return route.abort()}if(file.startsWith('api/')){requests.push([route.request().method(),u.searchParams.get('action')]);let a=u.searchParams.get('action');return route.fulfill({contentType:'application/json',body:JSON.stringify(a==='wfeed'?state:a==='whello'?{vid:'inert',vtok:'inert',name:'Fixture viewer'}:{})})}if(file==='w/fixture')return route.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(fixed?candidate:root,'watch.html'))});const local=path.join(fixed&&fs.existsSync(path.join(candidate,file))?candidate:root,file);if(!local.startsWith(root)&&!local.startsWith(candidate))return route.abort();if(!fs.existsSync(local)||!fs.statSync(local).isFile())return route.fulfill({status:404,body:''});const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png'};return route.fulfill({contentType:types[path.extname(local)]||'application/octet-stream',body:fs.readFileSync(local)})});
 await page.routeWebSocket(/.*/,ws=>ws.close());
 await page.goto(origin+'/w/fixture');await page.waitForTimeout(1600);const measure=()=>page.evaluate(()=>{const box=id=>{const x=document.getElementById(id),r=x?.getBoundingClientRect();return r?{x:r.x,y:r.y,w:r.width,h:r.height,b:r.bottom,sw:x.scrollWidth,sh:x.scrollHeight,cw:x.clientWidth,ch:x.clientHeight,display:getComputedStyle(x).display}:null};return {mode:document.querySelector('#wv').dataset.mode,viewport:innerHeight,scroll:document.documentElement.scrollHeight,docW:document.documentElement.scrollWidth,video:box('wStageBox'),chat:box('wChat'),msgs:box('wMsgs'),compose:box('wCompose'),current:box('wCurrentProduct'),top:box('wTopBagBtn'),products:box('wTabShop'),text:box('wText'),title:document.getElementById('wTitle').textContent,errors:document.getElementById('wEmptyH')?.textContent}});let m=await measure();
 console.log(JSON.stringify({fixed,width,height,three,m,errors,requests:requests.slice(0,8)}));await page.screenshot({path:path.join(outDir,(fixed?'after':'before')+'-'+width+'.png')});
 if(fixed){
  assert.equal(m.mode,'shopping');assert.equal(three,0);assert.equal(m.scroll,height);assert.equal(m.docW,width);
  assert(m.current.y<=m.products.y && m.current.b<=m.msgs.y+1 && m.msgs.b<=m.compose.y+1 && m.compose.b<=height+1);
  assert(m.msgs.h>=60, 'message viewport too short');assert(m.msgs.sh>m.msgs.ch);assert(m.text.x>=0&&m.text.x+m.text.w<=width+1);
  assert(m.video.y>=0&&m.video.b<=height);assert.equal(errors.length,0);
  console.log('PASS geometry '+width);
  await page.locator('#wTabChat').focus();await page.keyboard.press('ArrowRight');assert.equal(await page.locator('#wTabShop').getAttribute('aria-selected'),'true');assert.equal(await page.locator('#wProducts .wv-lb-card').count(),9);
  await page.locator('#wProducts .wv-lb-card').first().getByRole('button',{name:'+ Bag',exact:true}).click();assert.match(await page.locator('#wTopBagTxt').innerText(),/1/);await page.locator('#wTopBagBtn').click();
  assert.equal(await page.locator('#wBagDrawer').isVisible(),true);await page.screenshot({path:path.join(outDir,'bag-'+width+'.png')});
  await page.keyboard.press('Escape');assert.equal(await page.locator('#wBagDrawer').isVisible(),false);
  await page.locator('#wTopBagBtn').click();assert.match(await page.locator('#wBagDrawerBody').innerText(),/Synthetic Product 0/);await page.locator('#wBagClose').click();
  assert.equal(await page.locator('#wTopBagBtn').evaluate(el=>document.activeElement===el),true);
  console.log('PASS catalogue keyboard bag local persistence '+width);
  await page.locator('#wTabChat').click();state=info(true,'item-5');await page.waitForTimeout(1300);assert.match(await page.locator('#wCurrentProduct').innerText(),/Product 5/);
  assert.equal(three,0);console.log('PASS host pin and legacy 3D ignored '+width);
  await page.locator('#wInfoBtn').click();assert(await page.locator('#wHostDrawer').isVisible());let host=await page.locator('#wHostDrawer').boundingBox();assert(host.height<=height&&host.width<=width);await page.keyboard.press('Escape');assert(!(await page.locator('#wHostDrawer').isVisible()));console.log('PASS host details close '+width);
  // Player control may be auto hidden; dispatch existing real button by keyboard focus.
  await page.locator('#wTheaterBtn').click();await page.waitForTimeout(200);assert(await page.locator('#wExitTheater').isVisible());await page.locator('#wExitTheater').click();await page.waitForTimeout(200);assert(!(await page.locator('#wv').evaluate(e=>e.classList.contains('theater'))));assert(await page.locator('#wChat').isVisible());console.log('PASS expanded restore '+width);
  state=info(false);await page.waitForTimeout(1300);let st=await measure();assert.equal(st.mode,'live');assert.equal(st.scroll,height);assert(st.compose.b<=height+1);assert.equal(await page.locator('#wCurrentProduct').isVisible(),false);assert.equal(await page.locator('#wTabShop').isVisible(),false);
  console.log('PASS standard chat '+width,JSON.stringify({msgs:st.msgs.h,compose:st.compose.h,video:st.video.h}));
  assert(!requests.some(([m,a])=>m==='POST'&&['wshopbuy','wcartbuy','wsend','wsam'].includes(a)));
 }
 await ctx.close();
}
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
