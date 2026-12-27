const fs=require('node:fs'),assert=require('node:assert/strict');
function derive(app,html){
 const edits=[
 ["  S.gamerPanelDone = true;\n  setTab('show:gaming');","  S.gamerPanelDone = true;\n  // Keep Chat as the home surface; the Gaming widget and rail are manual navigation."],
 ["import { createSamChat } from './sam-chat.js';","import { createSamChat } from './sam-chat.js';\nimport { initChatTools } from './chat-tools.js';"],
 ["// ---------------------------------------------------------------- upgraded audio workstation & studio tools","const syncChatTools = initChatTools({ navigate: (tab) => { S.tabChosen = true; setTab(tab); }, canProduce: () => S.phase === 'online' && !!S.studio && !!S.id && !!S.tok && S.host === S.id, getState: () => S.state });\nif (syncChatTools) stateSyncSubs.push(syncChatTools);\n\n// ---------------------------------------------------------------- upgraded audio workstation & studio tools"],
 ];
 for(const [a,b] of edits){assert.equal(app.split(a).length,2,'missing or ambiguous app seam');app=app.replace(a,b)}
 const gaming='<link rel="stylesheet" href="/gaming-panel.css?v=20261227b">'; const from=html.includes(gaming)?gaming:'<link rel="stylesheet" href="/panels.css?v=20261224a">'; assert.equal(html.split(from).length,2,'missing or ambiguous CSS seam');
 html=html.replace(from,from+'\n<link rel="stylesheet" href="/chat-tools.css?v=1">');
 return {app,html};
}
module.exports={derive};
if(require.main===module){const app=fs.readFileSync('public/app.js','utf8'),html=fs.readFileSync('public/index.html','utf8');const result=derive(app,html);fs.writeFileSync('public/app.js',result.app);fs.writeFileSync('public/index.html',result.html);}

