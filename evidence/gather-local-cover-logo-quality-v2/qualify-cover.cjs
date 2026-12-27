const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path'),{chromium}=require('playwright');
const root=__dirname, baseline=process.env.BASELINE?fs.readFileSync(process.env.BASELINE,'utf8'):require('node:child_process').execFileSync('git',['show','d7f93e2dd345093c52adcc3790976c72f7f4989b:public/designer.js'],{encoding:'utf8'}),candidate=fs.readFileSync(process.env.CANDIDATE||path.resolve('public/designer.js'),'utf8');
const extract=s=>{const start=s.indexOf('  function cover(gx,');const end=s.indexOf('\n  function saveWizDefaults',start);return s.slice(start,end)};
const fallbackTitles=['SUNDAY MARKET MAKERS','SOMETHING LONGER THAN THIS ONE LINE','W'.repeat(56),'Small stories from the mountain and a place by the sea','A very long conversation about independent creators and design and how we work together today','a short title with glyph descenders gypqj','MOUNTAIN LIGHTS IN WINTER','Café & Ceramics','A second chapter: discovering small ideas and taking time to listen to neighbours','ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789','THE OLD CITY RADIO HOUR','W'.repeat(100)];
const titles=process.env.PROTOCOL?JSON.parse(fs.readFileSync(process.env.PROTOCOL,'utf8')).titles:fallbackTitles;
const styles=['bold','split','center'];const accents=['#000000','#112136','#ffffff','#f9a553','#870d4c','#398afa'];
(async()=>{let b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox','--mute-audio']});try{const p=await b.newPage();await p.route('**/*',r=>r.abort());let oldPass=0,newPass=0,rows=[];
for(let i=0;i<titles.length;i++)for(let j=0;j<styles.length;j++){
 let cfg={title:titles[i],style:styles[j],accent:accents[(i+j)%accents.length],photo:(i%3)!==0,background:i%3===2,streamType:['live','shopping','gamer'][j]};
 let compare=async cfg=>p.evaluate(({old,now,cfg})=>{
  const run=source=>{
   const c=document.createElement('canvas');c.width=1280;c.height=720;const ctx=c.getContext('2d',{willReadFrequently:true});let ops=[],beforeText=null;
   const tg=new Proxy(ctx,{get(t,k){if(k==='fillText')return(text,x,y,maxWidth)=>{if(!beforeText)beforeText=t.getImageData(0,0,1280,720).data;const m=t.measureText(text),left=x-(t.textAlign==='center'?m.width/2:0),width=maxWidth===undefined?m.width:Math.min(m.width,maxWidth);
      const scale=width/m.width, minX=x-(m.actualBoundingBoxLeft||0)*scale, maxX=x+(m.actualBoundingBoxRight||0)*scale, minY=y-m.actualBoundingBoxAscent,maxY=y+m.actualBoundingBoxDescent;
      // Underlying sampled rectangle confirms title/pill contrast for all occupied test pixels, independent of actual drawing.
      const xa=Math.max(0,Math.floor(minX)),xb=Math.min(1280,Math.ceil(maxX)),ya=Math.max(0,Math.floor(minY)),yb=Math.min(720,Math.ceil(maxY));
      let contrast=99; if(xb>xa&&yb>ya){const data=t.getImageData(xa,ya,xb-xa,yb-ya).data;
       const lc=a=>{let z=a/255;return z<=.04045?z/12.92:((z+.055)/1.055)**2.4};
       const f=t.fillStyle,hex=/^#[0-9a-f]{6}$/i.test(f)?f:'#ffffff';const rgb=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));const L=.2126*lc(rgb[0])+.7152*lc(rgb[1])+.0722*lc(rgb[2]);
       // Measure min against every pixel in glyph-bounding rectangle, conservative.
       for(let n=0;n<data.length;n+=4){const B=.2126*lc(data[n])+.7152*lc(data[n+1])+.0722*lc(data[n+2]);contrast=Math.min(contrast,(Math.max(B,L)+.05)/(Math.min(B,L)+.05));}}
      ops.push({text,minX,maxX,minY,maxY,contrast,size:parseInt(t.font.match(/(\d+)px/)[1])});if(maxWidth===undefined)t.fillText(text,x,y);else t.fillText(text,x,y,maxWidth);
    };const v=t[k];return typeof v==='function'?v.bind(t):v},set(t,k,v){t[k]=v;return true}});
   const picture=document.createElement('canvas');picture.width=800;picture.height=1000;let p=picture.getContext('2d');const grad=p.createLinearGradient(0,0,800,1000);grad.addColorStop(0,'#e3b885');grad.addColorStop(1,'#404e79');p.fillStyle=grad;p.fillRect(0,0,800,1000);p.fillStyle='#f0dfa9';p.beginPath();p.arc(400,310,150,0,2*Math.PI);p.fill();p.fillStyle='#314858';p.fillRect(230,510,340,470);
   const back=document.createElement('canvas');back.width=1280;back.height=720;let q=back.getContext('2d');q.fillStyle='#faf0da';q.fillRect(0,0,1280,720);q.fillStyle='#db934c';q.fillRect(640,0,640,720);
   const S={state:{brand:{color:cfg.accent}}},wiz={upload:cfg.upload?picture:null,aiBg:cfg.background?back:null,photo:cfg.photo?picture:null,style:cfg.style,streamType:cfg.streamType};
   const $=id=>({value:cfg.title}),stageFont=()=>['Arial','Georgia','monospace'][cfg.streamType==='live'?0:cfg.streamType==='shopping'?1:2],hexA=(v,a)=>'rgba('+[1,3,5].map(i=>parseInt(v.slice(i,i+2),16)).join(',')+','+a+')',hexLuminance=v=>parseInt(v.slice(1,3),16)/255;
   new Function('tg','S','wiz','$','stageFont','hexA','hexLuminance',source+'\n drawThumb()')(tg,S,wiz,$,stageFont,hexA,hexLuminance);
   if(cfg.upload)return {ops,pass:ops.length===0,fidelity:true,url:c.toDataURL()};
   let photoProtected=true;if(cfg.style!=='center'&&beforeText){const final=ctx.getImageData(0,0,1280,720).data;for(let y=0;y<720;y++)for(let x=614;x<1280;x++){let k=(y*1280+x)*4;for(let ch=0;ch<4;ch++)if(beforeText[k+ch]!==final[k+ch])photoProtected=false;}}
   const headline=ops.slice(0,-1),badge=ops.at(-1),bound=cfg.style==='center'?1200:590;
   const fidelity=headline.map(x=>x.text).join('').replace(/\s/g,'')===cfg.title.toUpperCase().replace(/\s/g,'');
   const pass=fidelity&&headline.length>0&&headline.every(t=>t.minX>=24&&t.maxX<=bound&&t.minY>=100&&t.maxY<=666&&t.contrast>=4.5)&&badge.contrast>=4.5;
   return {ops,pass,fidelity,photoProtected,url:c.toDataURL()};
  };return {old:run(old),now:run(now)}
 },{old:extract(baseline),now:extract(candidate),cfg});
 let r=await compare(cfg);
 if(i===0){let uploaded=await compare({...cfg,upload:true});assert.equal(uploaded.now.url,uploaded.old.url);assert.equal(uploaded.now.ops.length,0);console.log('PASS upload exact image bypass',cfg.style);}
 oldPass+=r.old.pass;newPass+=r.now.pass;assert.equal(r.now.photoProtected,true);
 if([1,2,8].includes(i)&&j===0){fs.writeFileSync(path.join(process.env.OUTPUT||root,`old-${i}.png`),Buffer.from(r.old.url.split(',')[1],'base64'));fs.writeFileSync(path.join(process.env.OUTPUT||root,`new-${i}.png`),Buffer.from(r.now.url.split(',')[1],'base64'));}
 console.log(cfg.title.slice(0,35),cfg.style,r.old.pass,r.now.pass,Math.min(...r.now.ops.map(x=>x.contrast)),r.now.ops.length);
 rows.push({cfg,old:{ops:r.old.ops,pass:r.old.pass,fidelity:r.old.fidelity},now:{ops:r.now.ops,pass:r.now.pass,fidelity:r.now.fidelity,photoProtected:r.now.photoProtected}});
}
fs.writeFileSync(path.join(process.env.OUTPUT||root,'readout.json'),JSON.stringify({oldPass,newPass,n:rows.length,rows},null,2));console.log('Totals',oldPass,newPass,rows.length);assert.equal(newPass,rows.length);
}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
