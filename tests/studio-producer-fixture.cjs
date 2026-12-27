'use strict';
const assert=require('node:assert/strict');
// Test the real current host approval path. A guest's request checkbox alone
// is not authorization. No direct DOM state or role mutation.
async function grantProducerThroughCrew(hostPage,memberPage){
  const memberId=await memberPage.evaluate(()=>window.__gather.id);
  assert.match(memberId,/^[a-f0-9]{8}$/);
  assert.equal(await memberPage.evaluate(()=>window.__gather.state.roles?.[window.__gather.id]==='producer'),false);
  if(await hostPage.getAttribute('#deckToggle','aria-expanded')==='false')await hostPage.click('#deckToggle');
  await hostPage.locator('#deckTabPeople').click();
  await hostPage.locator('#peopleDeckLayer.on').waitFor({state:'visible'});
  const memberCard=hostPage.locator('#crewList .crew-card[data-id="'+memberId+'"]');
  await memberCard.waitFor({state:'visible'});
  await memberCard.hover();
  await memberCard.locator('.ct-producer').click();
  await memberPage.waitForFunction(()=>window.__gather.state.roles?.[window.__gather.id]==='producer');
}
module.exports={grantProducerThroughCrew};
