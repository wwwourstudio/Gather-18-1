const fs=require('fs'),assert=require('node:assert/strict'),path=require('path'),{chromium}=require('playwright');
(async()=>{const read=source=>import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));const old=await read(process.env.BASELINE?fs.readFileSync(process.env.BASELINE,'utf8'):require('node:child_process').execFileSync('git',['show','76e951b46a06e20eb0a9b616f186db1036b4a7fb:public/static-brand.js'],{encoding:'utf8'}));const now=await read(fs.readFileSync(process.env.CANDIDATE||path.resolve('public/static-brand.js'),'utf8'));const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox','--mute-audio']});
try{const page=await browser.newPage();await page.route('**/*',r=>r.abort());let n=0;
const dark=['#000000','#10182a','#280d29','#313a3d'],bright=['#f1c04b','#4baef0','#ffffff'];
for(const [j,style] of now.LOGO_STYLES.entries()){
for(const [i,accent] of dark.entries()){
 const opt={target:'logo',style,title:'Original Workshop',accent},a=old.staticBrandSvg(opt),b=now.staticBrandSvg(opt);assert.notEqual(a,b);assert(b.includes(accent));
 const r=await page.evaluate(async({a,b})=>{
  async function render(s){let img=new Image;img.src='data:image/svg+xml;base64,'+btoa(s);await img.decode();let c=document.createElement('canvas');c.width=512;c.height=512;let g=c.getContext('2d');g.drawImage(img,0,0);return {p:g.getImageData(0,0,512,512).data,url:c.toDataURL()}}
  let x=await render(a),y=await render(b),addedLight=0,oldCenterDiff=0,border=0,changed=0;
  for(let yi=0;yi<512;yi++)for(let xi=0;xi<512;xi++){const k=(yi*512+xi)*4,z=y.p;if(z[k+3]>=240&&z[k]>140&&z[k+1]>150&&z[k+2]>160&&(x.p[k+3]<200||x.p[k]<100)){addedLight++}if(x.p.slice(k,k+4).some((v,i)=>v!==z[k+i])){changed++;if(xi>=115&&xi<397&&yi>=172&&yi<340)oldCenterDiff++}if((xi<12||xi>=500||yi<12||yi>=500)&&z[k+3])border++}
  return {addedLight,changed,oldCenterDiff,border,url:y.url,oldUrl:x.url}
 },{a,b});
 assert(r.addedLight>=250);assert.equal(r.oldCenterDiff,0);assert.equal(r.border,0);assert(r.url.length<850000);n++;console.log('PASS',style,accent,JSON.stringify({addedLight:r.addedLight,changed:r.changed,oldCenterDiff:r.oldCenterDiff,border:r.border}));
 if(i===0&&process.env.OUTPUT){fs.writeFileSync(path.join(process.env.OUTPUT,'old-'+j+'.png'),Buffer.from(r.oldUrl.split(',')[1],'base64'));fs.writeFileSync(path.join(process.env.OUTPUT,'new-'+j+'.png'),Buffer.from(r.url.split(',')[1],'base64'))}
}
for(const accent of bright){const opt={target:'logo',style,title:'Original Workshop',accent};assert.equal(old.staticBrandSvg(opt),now.staticBrandSvg(opt));n++;}
}
for(const style of now.OVERLAY_STYLES){const opt={target:'overlay',style,title:'Existing Overlay',accent:'#000000'};assert.equal(old.staticBrandSvg(opt),now.staticBrandSvg(opt));n++;}
console.log('PASS',n,'actual cold-logo keyline/unchanged styles, external network aborted');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
