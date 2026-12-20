// Security regressions found in the V4 audit:
// - A signed-in account must not get host rights on a studio it does not own (remoteCmd / remoteSnap).
// - The account that owns a studio still drives it from the phone remote.
// - Studio documents (/api/docs) are only listed for that studio's members, never for another studio's credentials.
// - The country gate ignores country headers a browser can send itself.
const BASE = process.env.GATHER_URL || 'http://localhost:8090';
let failed = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed++;
}
async function post(path, body, headers = {}) {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  let json = {};
  try { json = await r.json(); } catch {}
  return { status: r.status, json };
}
const rnd = () => Math.random().toString(36).slice(2, 10);

(async () => {
  // A host opens a studio anonymously; an unrelated person signs up.
  const victim = `sec-${rnd()}`;
  const host = await post('/api/studio?action=join', { studio: victim, name: 'Host', dev: 'a'.repeat(24), intent: 'create' });
  check('host opens a studio', host.status === 200 && !!host.json.id, JSON.stringify(host.json).slice(0, 120));
  const mallory = await post('/api/account?action=signup', { email: `m-${rnd()}@example.com`, password: 'Sup3r-secret-pw!', name: 'Mallory', agree: true });
  check('attacker can sign up', !!mallory.json.token, JSON.stringify(mallory.json).slice(0, 120));

  const cmd = await post('/api/studio?action=remoteCmd', { studio: victim, acct: mallory.json.token, action: 'live', payload: {} });
  check('an unrelated account cannot send remote commands to another studio', cmd.status === 401, `status ${cmd.status}`);
  const snap = await post('/api/studio?action=remoteSnap', { studio: victim, acct: mallory.json.token });
  check('an unrelated account cannot read another studio\'s controller snapshot', snap.status === 401, `status ${snap.status}`);

  // The real host still can, with their studio credentials.
  const own = await post('/api/studio?action=remoteSnap', { studio: victim, id: host.json.id, tok: host.json.tok });
  check('the host still reads their own controller snapshot', own.status === 200 && own.json.ok, `status ${own.status}`);

  // A signed-in owner drives their own studio with just their account.
  const owner = await post('/api/account?action=signup', { email: `o-${rnd()}@example.com`, password: 'Sup3r-secret-pw!', name: 'Owner', agree: true });
  const mine = `sec-${rnd()}`;
  const ownerJoin = await post('/api/studio?action=join', { studio: mine, name: 'Owner', dev: 'b'.repeat(24), intent: 'create', acct: owner.json.token });
  check('signed-in owner opens a studio', ownerJoin.status === 200, JSON.stringify(ownerJoin.json).slice(0, 120));
  const ownSnap = await post('/api/studio?action=remoteSnap', { studio: mine, acct: owner.json.token });
  check('the owning account still uses the phone remote', ownSnap.status === 200 && ownSnap.json.ok, `status ${ownSnap.status} ${JSON.stringify(ownSnap.json).slice(0, 100)}`);
  const crossSnap = await post('/api/studio?action=remoteSnap', { studio: victim, acct: owner.json.token });
  check('…but not on a studio it does not own', crossSnap.status === 401, `status ${crossSnap.status}`);

  // Studio documents: another studio's credentials do not open this studio's list.
  const other = `sec-${rnd()}`;
  const otherHost = await post('/api/studio?action=join', { studio: other, name: 'Other', dev: 'c'.repeat(24), intent: 'create' });
  const q = (studio, c) => `/api/docs?studio=${studio}&id=${c.id}&tok=${c.tok}`;
  const cross = await fetch(BASE + q(victim, otherHost.json));
  check('another studio\'s member cannot list this studio\'s documents', cross.status === 401 || cross.status === 403, `status ${cross.status}`);
  const anon = await fetch(`${BASE}/api/docs?studio=${victim}`);
  check('no credentials, no document list', anon.status === 401, `status ${anon.status}`);
  const mineDocs = await fetch(BASE + q(victim, host.json));
  check('the studio\'s own host lists its documents', mineDocs.status === 200, `status ${mineDocs.status}`);

  // Country gate: a browser-sent header must not block or unblock anyone on a host with no trusted country header.
  for (const h of ['cf-ipcountry', 'x-vercel-ip-country', 'x-country-code']) {
    const r = await fetch(`${BASE}/privacy`, { headers: { [h]: 'FR' } });
    check(`country gate ignores a client-sent ${h}`, r.status === 200, `status ${r.status}`);
  }

  console.log(failed ? `\n${failed} check(s) failed` : '\nall security checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed: ' + e.message); process.exit(1); });
