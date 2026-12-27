// Local, deterministic cover background. The existing wizard layers the editable headline/photo on top.
// This is not Dojo model inference and never accepts a free-text image prompt or reference media.
export const COVER_STYLES=Object.freeze(['Cinematic studio','Neon night','Clean minimal','Bold gradient','Retro VHS','Natural daylight']);
export function staticCoverBackground({style,accent}) {
  if (!COVER_STYLES.includes(style) || typeof accent!=='string' || !/^#[0-9a-f]{6}$/i.test(accent)) throw new Error('Choose a static cover style and a valid brand colour.');
  const [r,g,b]=accent.slice(1).match(/../g).map(x=>parseInt(x,16));
  const dark=`rgb(${Math.max(7,Math.round(r*.18))},${Math.max(11,Math.round(g*.18))},${Math.max(19,Math.round(b*.23))})`;
  const defs=`<defs><linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#090d17"/><stop offset=".58" stop-color="${dark}"/><stop offset="1" stop-color="#0b1223"/></linearGradient><radialGradient id="glow"><stop stop-color="${accent}" stop-opacity=".55"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient></defs>`;
  const shapes={
   'Cinematic studio':`<circle cx="1120" cy="90" r="520" fill="url(#glow)"/><path d="M970 0H1280V720H880L1135 280Z" fill="${accent}" opacity=".11"/><path d="M780 700L1190 70" stroke="${accent}" stroke-width="4" opacity=".35"/>`,
   'Neon night':`<circle cx="1080" cy="310" r="500" fill="url(#glow)"/><path d="M870 95H1210V560H870Z M900 125H1180V530H900Z" fill="none" stroke="${accent}" stroke-width="6" opacity=".55"/><path d="M0 650H1280" stroke="${accent}" stroke-width="3" opacity=".28"/>`,
   'Clean minimal':`<rect x="824" y="98" width="355" height="524" rx="36" fill="${accent}" opacity=".16"/><rect x="850" y="125" width="300" height="470" rx="18" fill="none" stroke="${accent}" stroke-width="3" opacity=".55"/><rect x="880" y="550" width="140" height="8" fill="${accent}" opacity=".7"/>`,
   'Bold gradient':`<circle cx="1220" cy="360" r="670" fill="url(#glow)"/><path d="M1040 0H1280V720H710Z" fill="${accent}" opacity=".22"/><path d="M1210 0L940 720" stroke="${accent}" stroke-width="18" opacity=".40"/>`,
   'Retro VHS':`<circle cx="1030" cy="240" r="455" fill="url(#glow)"/><path d="M820 155H1230 M820 165H1230 M820 185H1230 M820 225H1230 M820 295H1230 M820 385H1230 M820 515H1230" stroke="${accent}" stroke-width="5" opacity=".34"/><rect x="980" y="570" width="200" height="12" fill="${accent}" opacity=".65"/>`,
   'Natural daylight':`<circle cx="1180" cy="35" r="600" fill="url(#glow)"/><path d="M640 720Q900 400 1280 520V720Z" fill="${accent}" opacity=".18"/><path d="M790 720Q1050 540 1280 650V720Z" fill="${accent}" opacity=".24"/>`
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">${defs}<rect width="1280" height="720" fill="url(#base)"/>${shapes[style]}</svg>`;
}
