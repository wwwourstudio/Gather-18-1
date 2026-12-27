import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('playwright');
const base=readFileSync(process.env.GATHER_BASE_STUDIO_TOOLS || new URL('./studio-tools.base.js',import.meta.url)),candidate=readFileSync(process.env.GATHER_CANDIDATE_STUDIO_TOOLS || new URL('./studio-tools.candidate.js',import.meta.url),'utf8');
const hash=createHash('sha1').update('blob '+base.length+'\0').update(base).digest('hex');assert.equal(hash,'facb159d14a30ac1481994e39f66a2fe716d369f');
assert(!candidate.includes("fetch('/api/ai'"));assert(!candidate.includes('Built-in Gemini ready'));assert(!candidate.includes('createGeminiLiveClient'));
assert(candidate.includes('let agentEnabled = false'));assert(candidate.includes("if (!agentEnabled || !ev?.text) return;"));assert(candidate.includes("payload?.kind === 'sam' || payload?.kind === 'vision'"));assert(candidate.includes("payload?.kind === 'poll') api.openQuickPoll"));
function excerpt(start,end){const i=candidate.indexOf(start),j=candidate.indexOf(end,i);assert(i>=0&&j>i);return candidate.slice(i,j);}
const workflow=excerpt('function initAiWorkflowUpgrade(api) {','// ---------------------------------------------------------------- 5. HOT SEAT'),score=excerpt('function initAiScoreboardVision(api) {','// ---------------------------------------------------------------- SHARED EVENT BUS'),recap=excerpt('function initAiRecap(api) {','// ---------------------------------------------------------------- 15. CHAT'),voice=excerpt('function initGeminiLive(api) {','// ---------------------------------------------------------------- 22. SYNCHRONIZED TRANSCRIPT');
const highlight=excerpt('  async function evaluateTransitionsWithAI({ manual = false } = {}) {','  function recordSpeakerTransition');
const browser=await chromium.launch({executablePath:process.env.GATHER_CHROMIUM||'/tmp/chromium',headless:true,args:['--no-sandbox']});let checks=0;
try{
 for(const width of [390,1280]){
 const p=await browser.newPage({viewport:{width,height:850}});const requests=[],errors=[];p.on('pageerror',e=>errors.push(e.message));await p.route('**/*',r=>{requests.push(r.request().url());r.abort()});
 await p.setContent(`<div class="panel" data-panel="ai"><div class="ai-body"><div id="aiQuick"></div><section id="aiSceneBuilderSec"><div id="sceneBuildPresets"></div></section></div></div><details id="ctrlAiDeck" open><summary><b>AI Director & Workflow</b></summary><div class="psec-body"></div></details><input id="gmScoreVisionOn" type="checkbox" checked><input id="gmScoreManualOverride" type="checkbox" checked><span id="gmScoreVisionStat">Ready</span><button id="gmScoreScanNow">Scan</button><button id="aiRecapBtn">Recap</button><input id="layoutName" value="Existing scene"><textarea id="layoutDesc">Manual summary</textarea><input id="layoutParticipants" value="Manual participant"><span id="layoutDescCount"></span><span id="layoutPartCount"></span><div id="layoutPartChips"></div><p id="aiRecapStatus"></p><button id="gemLiveBtn">Live</button><span id="gemLiveBadge">Ready</span>`);
 await p.addScriptTag({content:`const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];window.calls={network:0,canvas:0,credentials:0,transcript:0,media:0,stage:[],toasts:[]};window.fetch=()=>{calls.network++;throw Error('network forbidden')};if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=()=>{calls.media++;throw Error('media forbidden')};const api={isHost:()=>true,setStage:x=>calls.stage.push(x),toast:m=>calls.toasts.push(m),getCanvas:()=>{calls.canvas++;throw Error('canvas forbidden')},getCreds:()=>{calls.credentials++;throw Error('credentials forbidden')},getTranscript:()=>{calls.transcript++;throw Error('transcript forbidden')}};const setAgentStatus=(msg)=>calls.toasts.push(msg);${workflow}\n${score}\n${recap}\n${voice}\n${highlight}\ninitAiWorkflowUpgrade(api);initAiScoreboardVision(api);initAiRecap(api);initGeminiLive(api);window.evaluateUnavailableHighlight=evaluateTransitionsWithAI;window.fixtureAPI=api;`});
 assert.match(await p.locator('[data-dojo-state]').innerText(),/Dojo unavailable/);checks++;
 assert.equal(await p.locator('.ai-house-pill').count(),0);checks++;
 assert.equal(await p.locator('#gmScoreVisionOn').isDisabled(),true);checks++;assert.equal(await p.locator('#gmScoreVisionOn').isChecked(),false);checks++;
 assert.equal(await p.locator('#gmScoreManualOverride').isChecked(),true);checks++;assert.equal(await p.locator('#gmScoreManualOverride').isEnabled(),true);checks++;
 assert.equal(await p.locator('#gmScoreScanNow').isDisabled(),true);checks++;assert.equal(await p.locator('#aiRecapBtn').isDisabled(),true);checks++;
 const recapResult=await p.evaluate(()=>window.__gatherRunAiRecap({quiet:true}));assert.equal(recapResult.ok,false);checks++;assert.equal(recapResult.summary,'Manual summary');checks++;assert.deepEqual(recapResult.participants,['Manual participant']);checks++;
 assert.equal(await p.locator('#layoutDesc').inputValue(),'Manual summary');checks++;assert.equal(await p.locator('#layoutName').inputValue(),'Existing scene');checks++;
 assert.equal(await p.locator('#gemLiveBtn').isDisabled(),true);checks++;assert.match(await p.locator('#gemLiveBadge').innerText(),/Unavailable/);checks++;
 assert.equal(await p.evaluate(async()=>{try{await window.__gatherGeminiLive.start();return false}catch(e){return e.message==='Dojo live unavailable.'}}),true);checks++;
 await p.evaluate(()=>window.evaluateUnavailableHighlight({manual:true}));checks++;
 await p.evaluate(()=>window.__gatherQuickScene('Interview with chat overlay on right'));const stage=await p.evaluate(()=>calls.stage[0]);assert.equal(stage.layout,'custom');checks++;assert.equal(stage.elements.filter(x=>x.type==='slot').length,2);checks++;
 assert.equal(await p.locator('#dirSpeaker').isEnabled(),true);checks++;await p.locator('#dirSpeaker').check();assert.equal(await p.evaluate(()=>window.__gatherDirector.activeSpeaker),true);checks++;
 assert.equal(await p.locator('#dirScore').isEnabled(),true);checks++;await p.locator('#dirScore').uncheck();assert.equal(await p.evaluate(()=>window.__gatherDirector.autoSettleScore),false);checks++;
 await p.locator('#dirCloseup').click();assert.equal(await p.evaluate(()=>calls.stage.at(-1).layout),'solo');checks++;await p.locator('#dirReset').click();assert.equal(await p.evaluate(()=>calls.stage.at(-1).layout),'split');checks++;
 const actual=await p.evaluate(()=>({network:calls.network,canvas:calls.canvas,credentials:calls.credentials,transcript:calls.transcript,media:calls.media}));assert.deepEqual(actual,{network:0,canvas:0,credentials:0,transcript:0,media:0});checks++;assert.deepEqual(requests,[]);checks++;assert.deepEqual(errors,[]);checks++;
 await p.close();
 }
 console.log(JSON.stringify({baseBlob:hash,candidateSha256:createHash('sha256').update(candidate).digest('hex'),browserChecks:checks,widths:[390,1280],scope:'actual source function excerpts in inert Chromium fixture, not full studio/Dojo integration',network:0,media:0,credentials:0,transcript:0}));
}finally{await browser.close()}
