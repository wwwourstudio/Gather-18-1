// Old external provider dispatch has been removed. Dojo is the sole unavailable runtime.
const assert = require('node:assert/strict');
process.env.NO_STORE_PERSIST='1';
Object.assign(process.env,{HOUSE_AI_PROVIDER:'claude',HOUSE_AI_KEY:'fixture-key',GEMINI_API_KEY:'fixture-key'});
const ai=require('../lib/ai');
(async()=>{
  assert.equal(ai.status().provider,'dojo');assert.equal(ai.status().available,false);
  assert.equal(ai.houseInfo(),null);assert.equal(ai.houseVoice(),null);assert.equal(ai.houseImages(),null);
  let calls=0; const original=global.fetch; global.fetch=async()=>{ calls++; throw new Error('unexpected transport'); };
  try{
    await assert.rejects(ai.agentStream({},()=>{}),{status:503});
    await assert.rejects(ai.viewerAnswer({question:'fixture'}),{status:503});
    assert.equal(calls,0);
    const reply=ai.parseJsonReply('{"reply":"Switching now.","actions":[{"type":"scene","name":"Solo"},{"type":"open","url":"http://example.com"},{"type":"countdown","minutes":0}]}');
    assert.deepEqual(reply,{reply:'Switching now.',actions:[{type:'scene',name:'Solo'}]});
    console.log('ok Dojo unavailable even with legacy configuration; zero outbound requests; pure parser preserved');
  } finally{global.fetch=original;}
})().catch(e=>{console.error(e);process.exitCode=1;});
