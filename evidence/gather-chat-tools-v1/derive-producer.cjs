const fs=require('fs'),assert=require('assert/strict');
const edits={
 'public/assistant.js':[
 ["    $('#chatFilterAi').textContent = S.aiName;","    $('#chatFilterAi').textContent = 'Producer';"],
 ["    $('#samBtn')?.setAttribute('aria-label', 'Ask ' + S.aiName); $('#samBtn')?.setAttribute('data-tip', 'Ask ' + S.aiName);","    $('#samBtn')?.setAttribute('aria-label', 'Open Producer tools — Dojo not connected'); $('#samBtn')?.setAttribute('data-tip', 'Producer · Dojo not connected');"],
 ["  $('#aiSetupDone').onclick = () => { setTab('chat'); const t = $('#chatInput'); t.value = '@' + (S.aiName || 'Sam') + ' '; t.focus(); };","  $('#aiSetupDone').onclick = () => { setTab('chat'); $('#chatInput').focus(); };"],
 ["if (notesSw) { notesSw.checked = store.get('samNotes', true); notesSw.onchange", "if (notesSw) { notesSw.checked = store.get('samNotes', true); notesSw.disabled = true; notesSw.onchange"],
 ],
 'public/sam-chat.js':[
 [`    row.replaceChildren(...STARTERS.map(([label, q, prefix]) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'sam-chip';
      b.textContent = label;
      b.onclick = () => { row.hidden = true; q ? askProducer(q) : draft(prefix); };
      return b;
    }));`, "    row.replaceChildren(); // Dojo is disconnected; do not advertise unavailable suggestions."],
 [`  $('#samBtn')?.addEventListener('click', () => {
    const row = $('#samStarters');
    if (row) row.hidden = !row.hidden;
    if (!row || !row.hidden) draft();
  });`, "  // The real Producer sphere navigation is owned by initChatTools. No unsupported draft injection."],
 ],
 'public/producer.js':[
 ["    $('#cmdInput').placeholder = `Ask ${S.aiName}…`;","    $('#cmdInput').placeholder = 'Dojo unavailable — keep your draft';"],
 ["    $('#aiInput').placeholder = `Message ${S.aiName}…`;","    $('#aiInput').placeholder = 'Dojo unavailable — keep your draft';"],
 ["    for (const id of ['#cmdName', '#aiTitle', '#aiDockName']) $(id).textContent = S.aiName;","    for (const id of ['#cmdName', '#aiTitle', '#aiDockName']) $(id).textContent = 'Producer';"],
 ],
 'public/index.html':[
 ['id="samStarters" role="group" aria-label="Ask Sam"','id="samStarters" role="group" aria-label="Producer suggestions unavailable"'],
 ['id="samBtn" aria-label="Ask Sam" data-tip="Ask Sam"><i class="orb" aria-hidden="true"></i>','id="samBtn" aria-label="Open Producer tools — Dojo not connected" data-tip="Producer · Dojo not connected" data-status="unavailable" hidden><i class="orb" aria-hidden="true"></i><span class="producer-sphere-label">Producer</span>'],
 ['placeholder="Message Sam…" aria-label="Ask your AI"','placeholder="Dojo unavailable — keep your draft" aria-label="Producer draft"'],
 ['data-tip="Speak to Sam"','data-tip="Dojo voice unavailable"'],
 ['aria-label="Ask Sam to inspect live stage"','aria-label="Inspect stage — Dojo unavailable"'],
 ['Answers land in the chat with Google Search sources, ready for stage','Dojo is not connected. Manual studio chat remains available.'],
 ['id="aiTitle">Sam</h2>','id="aiTitle">Producer</h2>'],
 ['Sam assistant &amp; voice','Producer settings &amp; voice'],
 ['<span>Assistant name</span><input id="aiName" maxlength="20" placeholder="Sam">','<span>Legacy request alias</span><input id="aiName" maxlength="20" placeholder="Producer">'],
 ['Sends 1 FPS stage frames so Sam can see your show','Dojo stage vision is not connected.'],
 ['Sam flags viewer questions and suggests a next step as the show goes.','Dojo automated chat notes are unavailable.'],
 ['Say “Hey Sam, …” and it acts. Chrome or Edge.','Dojo wake word unavailable.'],
 ['id="cmdName">Sam</b><span id="cmdState">Ready','id="cmdName">Producer</b><span id="cmdState">Dojo unavailable'],
 ['id="aiDockName">Sam</span>','id="aiDockName">Producer</span>'],
 ['Upload show notes, briefs, or PDFs so Sam cites exact facts on air.','Dojo document analysis is unavailable.'],
 ]
};
function apply(name,source){for(const [a,b] of edits[name]||[]){assert.equal(source.split(a).length,2,'missing or ambiguous '+name+' seam '+a.slice(0,60));source=source.replace(a,b)}return source}
module.exports={apply,edits};if(require.main===module)for(const name of Object.keys(edits)){const s=fs.readFileSync(name,'utf8');fs.writeFileSync(name,apply(name,s))}

