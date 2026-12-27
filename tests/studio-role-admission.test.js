'use strict';
// Isolated synthetic studio membership: no actual credentials, remote transports or media.
const assert = require('node:assert/strict');
const test = require('node:test');
Object.assign(process.env, {NO_STORE_PERSIST:'1', ALLOW_ANON_STUDIOS:'1', GATHER_RELAY:'off'});
global.fetch = async () => { throw new Error('Unexpected outbound transport'); };
const {handle, verifyStudioAuth} = require('../lib/studio');
const studio = 'gather-role-fixture';
const scope = (member) => ({studio, id:member.id, tok:member.tok});
test('new member remains guest; host may explicitly grant and revoke human collaboration', async () => {
  const host = await handle('join', {studio, name:'Fixture Host', intent:'create', dev:'a'.repeat(24)});
  assert.equal((await verifyStudioAuth(scope(host))).role, 'host');
  const visitor = await handle('join', {studio, name:'Fixture Visitor', intent:'join', dev:'b'.repeat(24)});
  assert.equal((await verifyStudioAuth(scope(visitor))).role, 'guest');
  assert.equal(visitor.producer, undefined);
  const collaborator = await handle('join', {studio, name:'Fixture Collaborator', intent:'join', dev:'c'.repeat(24), producer:true});
  assert.equal((await verifyStudioAuth(scope(collaborator))).role, 'guest');
  assert.equal(collaborator.producer, undefined);
  assert.equal(collaborator.state.roles?.[collaborator.id], undefined);
  await handle('send', {...scope(host), ops:[{type:'state', state:{roles:{[collaborator.id]:'producer'}}}]});
  assert.equal((await verifyStudioAuth(scope(collaborator))).role, 'producer');
  assert.equal((await verifyStudioAuth(scope(visitor))).role, 'guest');
  await handle('send', {...scope(host), ops:[{type:'state', state:{roles:{}}}]});
  assert.equal((await verifyStudioAuth(scope(collaborator))).role, 'guest');
  assert.equal((await verifyStudioAuth(scope(host))).role, 'host');
});
