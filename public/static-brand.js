// Original deterministic renderer of small branded marks/transparent overlays.
// Only fixed styles and validated colour enter SVG; no prompt, references, provider, or model.
export const LOGO_STYLES=Object.freeze(['Monogram','Geometric mark','Badge','Neon sign']);
export const OVERLAY_STYLES=Object.freeze(['Corner accents','Lower-third','Soft edge glow','Glass corner','Sports label']);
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
    return svg(512,512,`${decoration}<rect x="115" y="172" width="282" height="168" rx="44" fill="#0b1020"/><text x="256" y="298" text-anchor="middle" font-family="sans-serif" font-size="128" font-weight="800" fill="#fff">${mark}</text>`);
  }
  // Camera-safe: marks occupy edge bands only; the protected central region
  // x=[128,1152], y=[72,648] is transparent. No full-frame outer box.
  const decoration={
    'Corner accents':`<path d="M22 59V22H98 M1182 22H1258V59 M22 661V698H98 M1182 698H1258V661" fill="none" stroke="${accent}" stroke-width="6" stroke-linecap="round"/>`,
    'Lower-third':`<path d="M24 657H322L356 695H24Z" fill="#0b1020" fill-opacity=".88"/><path d="M24 657H322" stroke="${accent}" stroke-width="5"/><rect x="38" y="669" width="46" height="18" rx="6" fill="${accent}"/><path d="M102 678H264" stroke="#fff" stroke-width="3" opacity=".7"/>`,
    'Soft edge glow':`<defs><linearGradient id="g"><stop stop-color="${accent}" stop-opacity=".8"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></linearGradient></defs><rect x="0" y="0" width="420" height="10" fill="url(#g)"/><rect x="860" y="710" width="420" height="10" fill="url(#g)" transform="rotate(180 1070 715)"/>`,
    'Glass corner':`<rect x="16" y="16" width="108" height="47" rx="12" fill="#101828" fill-opacity=".6" stroke="${accent}" stroke-opacity=".8" stroke-width="3"/><rect x="28" y="29" width="40" height="6" rx="3" fill="${accent}"/><rect x="28" y="42" width="70" height="4" rx="2" fill="#fff" opacity=".55"/>`,
    'Sports label':`<path d="M16 12H230L252 60H16Z" fill="#101828" fill-opacity=".92"/><path d="M16 12H230" stroke="${accent}" stroke-width="6"/><text x="30" y="46" font-family="sans-serif" font-size="23" font-weight="800" fill="#fff">${mark}</text><path d="M94 27H208M94 42H178" stroke="${accent}" stroke-width="5"/>`
  }[style];
  return svg(1280,720,decoration);
}
