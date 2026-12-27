const assert=require('node:assert/strict'), fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require('playwright');
(async()=>{
const readModule=async source=>import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const {staticBrandSvg,LOGO_STYLES,OVERLAY_STYLES}=await readModule(fs.readFileSync(process.env.CANDIDATE||path.resolve('public/static-brand.js'),'utf8'));
const originalSource=process.env.BASELINE?fs.readFileSync(process.env.BASELINE,'utf8'):require('node:child_process').execFileSync('git',['show','c718c69c77b25334556a650023ee4273922b4abd:public/static-brand.js'],{encoding:'utf8'});
const original=await import('data:text/javascript;base64,'+Buffer.from(originalSource).toString('base64'));
const b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox','--mute-audio']});let count=0;
try{
const context=await b.newContext({serviceWorkers:'block'});const page=await context.newPage();await page.route('**/*',r=>r.abort());let errors=0;page.on('pageerror',()=>errors++);
const cases=['NEW LOCAL PROGRAMME','Stories from the quiet corner','Measure twice & talk <more>','Long community design title for a fresh independent local broadcast tonight','A bright creative conversation about buildings and community events in our city','GATHER 123','éclair et café','文字の番組テスト','a title with descenders and overlapping glyphs gyjpq','The tiny heart of a very long community creative show with useful ideas and good music'];
for(const [i,title] of cases.entries()){
 const accent=['#ee9a47','#71a9df','#a595c8'][i%3],svg=staticBrandSvg({target:'overlay',style:'Lower-third',accent,title});
 const result=await page.evaluate(async ({svg,title})=>{
   const parsed=new DOMParser().parseFromString(svg,'image/svg+xml'),nodes=[...parsed.querySelectorAll('text')],expected=title.trim().replace(/\s+/gu,' ');
   const actual=nodes.slice(0,-1).map(n=>n.textContent).join(' ');
   const raster=async s=>{const img=new Image();img.src='data:image/svg+xml;base64,'+btoa(unescape(encodeURIComponent(s)));await img.decode();const c=document.createElement('canvas');c.width=1280;c.height=720;const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0);return {p:ctx.getImageData(0,0,1280,720).data,url:c.toDataURL('image/png')};};
   const full=await raster(svg); const original=parsed.documentElement.cloneNode(true);original.querySelectorAll('text').forEach(n=>n.remove());const bg=await raster(new XMLSerializer().serializeToString(original));
   let center=0,alpha=0,opaque=0,ink=0,underBad=0;const ranges=[];
   for(let y=0;y<720;y++)for(let x=0;x<1280;x++){const k=(y*1280+x)*4;if(full.p[k+3])alpha++;if(full.p[k+3]===255)opaque++;if(x>=128&&x<1152&&y>=72&&y<648&&full.p[k+3])center++;}
   for(let j=0;j<nodes.length;j++){const single=original.cloneNode(true);single.appendChild(nodes[j].cloneNode(true));const rendered=await raster(new XMLSerializer().serializeToString(single));let minx=1280,miny=720,maxx=-1,maxy=-1,solid=0;
    for(let y=648;y<720;y++)for(let x=0;x<1280;x++){let k=(y*1280+x)*4;if(rendered.p[k]-bg.p[k]>100 && rendered.p[k+1]-bg.p[k+1]>100 && rendered.p[k+2]-bg.p[k+2]>100){ink++;solid++; if(bg.p[k+3]!==255||bg.p[k]>32||bg.p[k+1]>32||bg.p[k+2]>40)underBad++;minx=Math.min(minx,x);miny=Math.min(miny,y);maxx=Math.max(maxx,x);maxy=Math.max(maxy,y);}}
    ranges.push({minx,miny,maxx,maxy,solid,height:maxy-miny+1});
   }
   const overlapping=ranges.some((r,i)=>i&&r.miny<=ranges[i-1].maxy);
   return {full:actual===expected,center,alpha,opaque,ink,underBad,ranges,overlapping,url:full.url};
 },{svg,title});
 assert(result.full);assert.equal(result.center,0);assert(result.alpha>1000&&result.opaque>1000);assert.equal(result.underBad,0);assert(!result.overlapping);assert(result.ranges.every(r=>r.solid>20&&r.minx>=35&&r.miny>=650&&r.maxx<=1250&&r.maxy<=714));assert(result.ranges.slice(0,-1).every(r=>r.height>=1.2*result.ranges.at(-1).height));assert(result.url.length<850000); count++;console.log('PASS actual PNG title, center alpha, opaque backing, ink hierarchy, no overlap, budget',i,JSON.stringify(result.ranges));
 if(i<4&&process.env.PREVIEW_DIR)fs.writeFileSync(path.join(process.env.PREVIEW_DIR,'preview-'+i+'.png'),Buffer.from(result.url.split(',')[1],'base64'));
}
for(const target of ['logo','overlay'])for(const style of target==='logo'?LOGO_STYLES:OVERLAY_STYLES){if(style==='Lower-third')continue;const x={target,style,title:'Old behavior',accent:'#1188ff'};assert.equal(staticBrandSvg(x),original.staticBrandSvg(x));count++;}
assert.throws(()=>staticBrandSvg({target:'overlay',style:'Lower-third',title:'x'.repeat(97),accent:'#1188ff'}));count++;
assert.throws(()=>staticBrandSvg({target:'overlay',style:'Lower-third',title:'x'.repeat(80),accent:'#1188ff'}));count++;
assert.doesNotThrow(()=>staticBrandSvg({target:'overlay',style:'Corner accents',title:'x'.repeat(100),accent:'#1188ff'}));count++;
assert.throws(()=>staticBrandSvg({target:'overlay',style:'Lower-third',title:'ok',accent:'bad'}));count++;
assert.equal(errors,0);console.log('PASS total',count,'zero page errors, network aborted; SVG raster only, no application/provider');
}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
