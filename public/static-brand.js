// Original deterministic renderer of small branded marks/transparent overlays.
// Only fixed styles and validated colour enter SVG; no prompt, references, provider, or model.
export const LOGO_STYLES=Object.freeze(['Monogram','Geometric mark','Badge','Neon sign']);
export const OVERLAY_STYLES=Object.freeze(['Corner accents','Lower-third','Soft edge glow','Glass corner','Sports label']);
// Deterministic title composition for the existing camera-safe Lower-third only.
// No generated photo, reference handling or learned model. Very long names fail
// explicitly without changing the show title, draft, or currently applied asset.
function lowerThird(title,accent){
  const normalized=String(title||'Gather').trim().replace(/\s+/gu,' ')||'Gather';
  if(/[\u0000-\u001f\u007f]/u.test(normalized))throw new Error('Use a plain-text show title for this overlay.');
  const chars=Array.from(normalized);
  if(chars.length>96)throw new Error('Lower-third supports show titles up to 96 characters. Choose another overlay style for a longer title.');
  let lines=[normalized];
  if(chars.length>48){
    const words=normalized.split(' '), candidates=[];
    for(let i=1;i<words.length;i++){
      const a=words.slice(0,i).join(' '),b=words.slice(i).join(' ');
      candidates.push([a,b]);
    }
    candidates.sort((a,b)=>Math.max(...a.map(x=>Array.from(x).length))-Math.max(...b.map(x=>Array.from(x).length)));
    // Keep grapheme/word boundaries; don't split arbitrary Unicode code units.
    if(!candidates.length||Math.max(...candidates[0].map(x=>Array.from(x).length))>64)throw new Error('This long show title needs a word break. Choose another overlay style.');
    lines=candidates[0];
  }
  const escape=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const size=lines.length===1?31:20, maxChars=Math.max(...lines.map(x=>Array.from(x).length));
  const width=Math.min(1228,Math.max(270,Math.ceil(maxChars*size*.72)+48));
  const text=lines.map((line,i)=>{
    const estimated=Math.ceil(Array.from(line).length*size*.72);
    const fit=Math.min(width-48,estimated);
    // SVG constrains rendered glyph advance on fallback fonts without discarding text.
    return `<text x="48" y="${lines.length===1?683:668+i*22}" font-family="monospace" font-size="${size}" font-weight="700" fill="#fff" textLength="${fit}" lengthAdjust="spacingAndGlyphs">${escape(line)}</text>`;
  }).join('');
  return `<rect x="24" y="650" width="${width}" height="65" rx="7" fill="#0b1020"/><rect x="24" y="655" width="6" height="55" rx="3" fill="${accent}"/>${text}<text x="48" y="709" font-family="sans-serif" font-size="15" font-weight="700" fill="#e7ecf4">ON GATHER</text>`;
}
export function staticBrandSvg({target,style,accent,title}) {
  const styles=target==='logo'?LOGO_STYLES:target==='overlay'?OVERLAY_STYLES:[];
  if(!styles.includes(style)||typeof accent!=='string'||!/^#[0-9a-f]{6}$/i.test(accent))throw new Error('Choose a supported local style and valid colour.');
  const mark=String(title||'Gather').normalize('NFKD').replace(/[^a-zA-Z0-9 ]/g,' ').trim().split(/ +/).filter(Boolean).slice(0,2).map(s=>s[0].toUpperCase()).join('')||'G';
  const svg=(w,h,body)=>`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;
  if(target==='logo'){
    const decoration={
      'Monogram':`<rect x="53" y="53" width="406" height="406" rx="100" fill="#0b1020" stroke="${accent}" stroke-width="18"/><circle cx="256" cy="256" r="145" fill="none" stroke="${accent}" stroke-width="8" opacity=".6"/>`,
      'Geometric mark':`<path d="M256 36 463 155 463 357 256 476 49 357 49 155Z" fill="#0b1020" stroke="${accent}" stroke-width="15"/><path d="M100 350 412 162M100 162 412 350" stroke="${accent}" stroke-opacity=".28" stroke-width="13"/>`,
      'Badge':`<path d="M84 74H428V298Q405 410 256 470Q107 410 84 298Z" fill="#0b1020" stroke="${accent}" stroke-width="15"/><path d="M130 132H382M130 366H382" stroke="${accent}" stroke-width="9"/>`,
      'Neon sign':`<rect x="58" y="58" width="396" height="396" rx="72" fill="#090d17" stroke="${accent}" stroke-width="29" opacity=".33"/><rect x="58" y="58" width="396" height="396" rx="72" fill="#090d17" stroke="${accent}" stroke-width="10"/><path d="M118 118H198M314 394H394" stroke="${accent}" stroke-width="8" stroke-linecap="round"/>`
    }[style];
    // Preserve the exact selected brand colour; add a narrow neutral external keyline
    // only when that colour cannot distinguish the original silhouette from its dark fill.
    const lum=hex=>hex.slice(1).match(/../g).map(x=>parseInt(x,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
    const dark=style==='Neon sign'?'#090d17':'#0b1020',a=lum(accent),b=lum(dark),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    const keyline=ratio>=3?'':({
      'Monogram':`<rect x="53" y="53" width="406" height="406" rx="100" fill="none" stroke="#b9c4d6" stroke-width="26"/>`,
      'Geometric mark':`<path d="M256 36 463 155 463 357 256 476 49 357 49 155Z" fill="none" stroke="#b9c4d6" stroke-width="23"/>`,
      'Badge':`<path d="M84 74H428V298Q405 410 256 470Q107 410 84 298Z" fill="none" stroke="#b9c4d6" stroke-width="23"/>`,
      'Neon sign':`<rect x="43" y="43" width="426" height="426" rx="87" fill="none" stroke="#b9c4d6" stroke-width="4"/>`
    }[style]);
    return svg(512,512,`${style==='Neon sign'?'':keyline}${decoration}${style==='Neon sign'?keyline:''}<rect x="115" y="172" width="282" height="168" rx="44" fill="#0b1020"/><text x="256" y="298" text-anchor="middle" font-family="sans-serif" font-size="128" font-weight="800" fill="#fff">${mark}</text>`);
  }
  // Camera-safe: marks occupy edge bands only; the protected central region
  // x=[128,1152], y=[72,648] is transparent. No full-frame outer box.
  const decoration={
    'Corner accents':`<path d="M22 59V22H98 M1182 22H1258V59 M22 661V698H98 M1182 698H1258V661" fill="none" stroke="${accent}" stroke-width="6" stroke-linecap="round"/>`,
    'Lower-third':null,
    'Soft edge glow':`<defs><linearGradient id="g"><stop stop-color="${accent}" stop-opacity=".8"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></linearGradient></defs><rect x="0" y="0" width="420" height="10" fill="url(#g)"/><rect x="860" y="710" width="420" height="10" fill="url(#g)" transform="rotate(180 1070 715)"/>`,
    'Glass corner':`<rect x="16" y="16" width="108" height="47" rx="12" fill="#101828" fill-opacity=".6" stroke="${accent}" stroke-opacity=".8" stroke-width="3"/><rect x="28" y="29" width="40" height="6" rx="3" fill="${accent}"/><rect x="28" y="42" width="70" height="4" rx="2" fill="#fff" opacity=".55"/>`,
    'Sports label':`<path d="M16 12H230L252 60H16Z" fill="#101828" fill-opacity=".92"/><path d="M16 12H230" stroke="${accent}" stroke-width="6"/><text x="30" y="46" font-family="sans-serif" font-size="23" font-weight="800" fill="#fff">${mark}</text><path d="M94 27H208M94 42H178" stroke="${accent}" stroke-width="5"/>`
  }[style];
  return svg(1280,720,style==='Lower-third'?lowerThird(title,accent):decoration);
}
