// Only default Gather studio host integration; retain legacy module and saved settings untouched.
function retireObs(source){const replace=(a,b)=>{if(source.split(a).length!==2)throw Error('OBS exact seam changed');source=source.replace(a,b)};replace("import { createObsIntegration } from './obs-deck.js?v=20261127c';\n",'');replace("['scenes', 'rundown', 'people', 'obs', ...(S.lobby?.length", "['scenes', 'rundown', 'people', ...(S.lobby?.length");const start=source.indexOf('// ---------------------------------------------------------------- OBS Studio Integration (extracted to public/obs-deck.js)'),end=source.indexOf('window.__gatherToolsApi = sharedToolsApi;',start);if(start<0||end<0)throw Error('OBS boot seam missing');const old=source.slice(start,end);if(!old.includes('return createObsIntegration({ $, store, toast, copy, replaceKids, togglePopover, sceneList });')||!old.includes('if (obsStudio) sharedToolsApi.obs = obsStudio;'))throw Error('OBS startup seam changed');replace(old,'// The optional OBS bridge is retired from default Gather studio. Native streaming and existing saved settings remain untouched.\n');
replace("  if (panel !== 'layouts' && editor.on) setEditing(false);\n}","  if (panel !== 'layouts' && editor.on) setEditing(false);\n  syncCompactDeckForPanel(rail);\n}");
replace("  evaluateSceneSuggestion();\n}\nconst ELABEL", "  evaluateSceneSuggestion();\n  syncCompactDeckForPanel(S.tab);\n}\nconst ELABEL");
replace("function deckKey() { return matchMedia('(max-width: 900px)').matches ? 'deckClosedPhone' : 'deckClosed'; }",`let compactDeckPrior = null;
let compactDeckManual = false;
const compactDeckPhone = matchMedia('(max-width: 900px)');
function syncCompactDeckForPanel(rail) {
  const focus = !!S.studio && compactDeckPhone.matches && !editor.on && (rail === 'look' || rail === 'controller');
  if (focus && compactDeckPrior === null) {
    compactDeckPrior = document.body.classList.contains('deck-closed');
    compactDeckManual = false;
    cancelDeckPeek(false);
    setDeckClosed(true, { persist: false });
  } else if (!focus && compactDeckPrior !== null) {
    if (!compactDeckManual) setDeckClosed(compactDeckPrior, { persist: false });
    compactDeckPrior = null;
    compactDeckManual = false;
  }
}
$('#deck')?.addEventListener('click', e => {
  if (compactDeckPrior !== null && e.target.closest('#deckToggle, .deck-tabs button')) compactDeckManual = true;
}, true);
compactDeckPhone.addEventListener('change', () => syncCompactDeckForPanel(S.tab));
function deckKey() { return matchMedia('(max-width: 900px)').matches ? 'deckClosedPhone' : 'deckClosed'; }`);
return source;}
module.exports={retireObs};
