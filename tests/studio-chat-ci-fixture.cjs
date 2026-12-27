'use strict';
const assert=require('node:assert/strict');
const base=new URL(process.env.GATHER_URL||'http://localhost:8080');
if(!['localhost','127.0.0.1'].includes(base.hostname))throw Error('Synthetic chat fixture requires a loopback server');
const browserOptions=()=>({...(process.env.GATHER_CHROMIUM?{executablePath:process.env.GATHER_CHROMIUM}:{}),args:['--no-sandbox','--mute-audio']});
async function inertContext(browser) {
  const context=await browser.newContext({viewport:{width:1600,height:1000},serviceWorkers:'block'});
  await context.addInitScript(()=>{
    localStorage.setItem('gather:startMic','false');localStorage.setItem('gather:startCam','false');
    for(const fn of ['getUserMedia','getDisplayMedia'])if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,fn,{value:async()=>{throw new DOMException('Inert synthetic fixture','NotAllowedError')}});
  });
  return context;
}
async function inertPage(page){
  await page.route('**/*',r=>new URL(r.request().url()).origin===base.origin?r.continue():r.abort());
  await page.routeWebSocket(/.*/,ws=>{
    const u=new URL(ws.url());
    if(u.hostname===base.hostname&&u.port===base.port&&u.pathname==='/ws/room')ws.connectToServer();else ws.close();
  });
}
async function signInHost(page,label){
  await page.goto(base.href);
  await page.waitForFunction(()=>!!window.__gather);
  await page.locator('#userBtn').click();
  if(await page.locator('#umSignUpBtn').isVisible())await page.locator('#umSignUpBtn').click();
  else{await page.locator('#acctDlg').waitFor({state:'visible'});await page.locator('#acTabs [data-ac=up]').click()}
  await page.locator('#acName').fill('Alex Morgan');
  await page.locator('#acEmail').fill('synthetic-'+label+'-'+Date.now()+'@example.invalid');
  await page.locator('#acPass').fill('synthetic-only-password-123!');
  await page.locator('#acAgree').check();
  await page.locator('#acGo').click();
  await page.locator('#acIn').waitFor({state:'visible'});
  await page.locator('#acctDlg .modal-close').click();
  await page.locator('#enterStage').click();
  await page.locator('#wizDlg').waitFor({state:'visible'});
  await page.locator('#wTitle').fill('Synthetic chat fixture');
  await page.locator('#wOptPrivacy').selectOption('public');
  await page.locator('#wOptAutoRec').uncheck();
  await page.locator('#wOptCountdown').uncheck();
  await page.locator('#wGo').click();
  await page.locator('#enterDlg').waitFor({state:'visible'});
  if(await page.locator('#faceSafetyChk').isEnabled()&&await page.locator('#faceSafetyChk').isChecked())await page.locator('#faceSafetyChk').uncheck();
  await page.locator('#enterName').fill('Alex Morgan');
  await page.locator('#enterGo').click();
  await page.waitForFunction(()=>!!window.__gather?.studio&&!document.querySelector('#enterDlg').open);
  if(await page.locator('#inviteDlg').isVisible())await page.keyboard.press('Escape');
  assert.ok(await page.evaluate(()=>window.__gather.id===window.__gather.host&&!window.__gather.state.live?.on));
}
async function joinGuest(page,studio){
  await page.goto(new URL('/s/'+studio,base).href);
  await page.locator('#enterDlg').waitFor({state:'visible'});
  await page.locator('#enterName').fill('Jordan Lee');
  if(await page.locator('#faceSafetyChk').isEnabled()&&await page.locator('#faceSafetyChk').isChecked())await page.locator('#faceSafetyChk').uncheck();
  await page.locator('#grAudioOnlyWrap').waitFor({state:'visible'});
  await page.locator('#grAudioOnlyChk').check();
  await page.locator('#enterGo').click();
  await page.waitForFunction(()=>!!window.__gather?.studio&&!document.querySelector('#enterDlg').open);
  assert.ok(await page.evaluate(()=>window.__gather.id!==window.__gather.host&&!window.__gather.state.live?.on));
}
async function audienceStudio(page){
  await page.locator('#studioMoreViews').selectOption('audience');
  await page.locator('#side .panel[data-panel=show]').waitFor({state:'visible'});
  await page.locator('.aud-seg:visible [data-aud=stage]').click();
}
module.exports={browserOptions,inertContext,inertPage,signInHost,joinGuest,audienceStudio};
