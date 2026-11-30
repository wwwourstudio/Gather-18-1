// The durable order ledger (lib/ledger.js): legal and illegal state moves, survival across a process restart,
// and the CSV export. Node-level, no browser: the point is the data, not the page.

// Persistence in the in-memory store is off when ALLOW_ANON_STUDIOS is set and is keyed by PORT, so pin both
// BEFORE lib/store.js is required for the first time.
process.env.PORT = '8771';
delete process.env.ALLOW_ANON_STUDIOS;
delete process.env.NO_STORE_PERSIST;
delete process.env.VERCEL;
for (const k of ['REDIS_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_URL']) delete process.env[k];

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const DUMP = path.join(os.tmpdir(), `gather-dev-store-${process.env.PORT}.json`);
try { fs.unlinkSync(DUMP); } catch {} // a clean slate, so "it survived" cannot be an older run's leftovers

let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
/** Runs fn and returns the HttpError it throws, or null if it did not throw. */
const refused = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

const freshStore = () => {
  for (const k of Object.keys(require.cache)) if (/lib[/\\]store\.js$/.test(k)) delete require.cache[k];
  return require('../lib/store').store;
};

(async () => {
  const store = freshStore();
  const ledger = require('../lib/ledger')(store, { HttpError });
  const SELLER = 'acct_test_seller';

  check('the store under test is the in-memory one', store.kind === 'memory', store.kind);

  // ---------------------------------------------------------------- recording
  const T0 = Date.now() - 300_000;
  const o = await ledger.put(SELLER, { id: 'ord-1', studio: 'show-abc', name: 'Jordan', vid: 'v1', title: 'Signed vinyl', price: '$25', itemId: 'it1', ts: T0 });
  check('a new order starts pending', o.status === 'pending', o.status);
  check('the amount is kept in cents', o.cents === 2500, String(o.cents));
  check('recording an order writes an opening event', (await ledger.events(SELLER, 'ord-1')).length === 1);

  // put() must never move the state: a replayed write from the old per-studio path must not walk an order back.
  await ledger.transition(SELLER, 'ord-1', 'paid', { by: 'stripe' });
  await ledger.put(SELLER, { id: 'ord-1', status: 'pending', title: 'Signed vinyl' });
  check('re-recording an order cannot move it back', (await ledger.get(SELLER, 'ord-1')).status === 'paid');

  // ---------------------------------------------------------------- legal moves
  const shipped = await ledger.transition(SELLER, 'ord-1', 'shipped', { by: 'seller', tracking: { carrier: 'USPS', number: '9400111899', url: 'https://tools.usps.com/go/x' } });
  check('paid → shipped is allowed', shipped.status === 'shipped');
  check('shipping stores the tracking number', shipped.tracking?.number === '9400111899', JSON.stringify(shipped.tracking));
  check('shipping stamps shippedAt', typeof shipped.shippedAt === 'number' && shipped.shippedAt > 0);
  const delivered = await ledger.transition(SELLER, 'ord-1', 'delivered', { by: 'seller' });
  check('shipped → delivered is allowed', delivered.status === 'delivered');
  check('every move is appended to the log', (await ledger.events(SELLER, 'ord-1')).length === 4, String((await ledger.events(SELLER, 'ord-1')).length));
  const log = await ledger.events(SELLER, 'ord-1');
  check('the log records from → to', log[1].from === 'pending' && log[1].to === 'paid', JSON.stringify(log[1]));

  // ---------------------------------------------------------------- illegal moves
  await ledger.put(SELLER, { id: 'ord-2', studio: 'show-abc', name: 'Casey', title: 'Tote bag', price: '$15', ts: T0 + 1000 });
  const skip = await refused(() => ledger.transition(SELLER, 'ord-2', 'shipped'));
  check('pending → shipped is refused', !!skip && skip.status === 409, skip ? skip.message : 'it was allowed');
  check('…and the order is untouched', (await ledger.get(SELLER, 'ord-2')).status === 'pending');

  await ledger.transition(SELLER, 'ord-2', 'paid');
  const same = await refused(() => ledger.transition(SELLER, 'ord-2', 'paid'));
  check('paid → paid is refused', !!same && same.status === 409);

  await ledger.transition(SELLER, 'ord-2', 'refunded', { by: 'seller' });
  const reopen = await refused(() => ledger.transition(SELLER, 'ord-2', 'shipped'));
  check('a refunded order is final', !!reopen && /final/.test(reopen.message), reopen ? reopen.message : 'it was allowed');

  const bogus = await refused(() => ledger.transition(SELLER, 'ord-1', 'teleported'));
  check('an unknown state is refused', !!bogus && bogus.status === 400);
  const missing = await refused(() => ledger.transition(SELLER, 'nope', 'paid'));
  check('an unknown order is refused', !!missing && missing.status === 404);

  // disputes
  await ledger.put(SELLER, { id: 'ord-3', studio: 'show-abc', name: 'Sam', title: 'Poster', price: '$8', ts: T0 + 2000 });
  await ledger.transition(SELLER, 'ord-3', 'paid');
  await ledger.transition(SELLER, 'ord-3', 'disputed', { by: 'stripe', note: 'charge.dispute.created' });
  check('paid → disputed is allowed', (await ledger.get(SELLER, 'ord-3')).status === 'disputed');
  await ledger.transition(SELLER, 'ord-3', 'refunded', { by: 'seller' });
  check('a dispute can end in a refund', (await ledger.get(SELLER, 'ord-3')).status === 'refunded');

  // ---------------------------------------------------------------- listing and migration
  check('orders list newest first', (await ledger.list(SELLER)).map((x) => x.id).join(',') === 'ord-3,ord-2,ord-1');
  check('listing filters by status', (await ledger.list(SELLER, { status: 'refunded' })).length === 2);

  const mig = await ledger.migrate(SELLER, 'show-xyz', { id: 'au-1', kind: 'auction', name: 'Alex', title: 'Rare print', price: '$120', status: 'paid', ts: Date.now() - 60_000 });
  check('a legacy paid order migrates straight to paid', mig.status === 'paid', mig.status);
  const migWon = await ledger.migrate(SELLER, 'show-xyz', { id: 'au-2', kind: 'auction', name: 'Alex', title: 'Test pressing', price: '$40', status: 'won' });
  check('a legacy auction win migrates as pending', migWon.status === 'pending', migWon.status);

  // ---------------------------------------------------------------- CSV
  const csv = ledger.toCsv(await ledger.list(SELLER));
  const lines = csv.trim().split('\r\n');
  check('the CSV has a header and one row per order', lines.length === 6, String(lines.length));
  check('the CSV header names the columns', /^"Order","Placed","Status","Buyer","Item","Amount"/.test(lines[0]), lines[0]);
  check('the CSV carries the tracking number', /"USPS","9400111899"/.test(csv));
  check('the CSV quotes an amount as decimal', /"25\.00"/.test(csv) && /"120\.00"/.test(csv));
  const inj = ledger.toCsv([{ id: 'x', status: 'paid', buyerName: '=HYPERLINK("http://evil","click")', title: 'a "quoted" thing', cents: 100, createdAt: Date.now() }]);
  check('a formula in a name cannot run in a spreadsheet', /"'=HYPERLINK/.test(inj), inj.split('\r\n')[1]);
  check('a quote in a title is escaped', /a ""quoted"" thing/.test(inj));

  // ---------------------------------------------------------------- durability
  check('the ledger wrote its dump file', fs.existsSync(DUMP), DUMP);
  const dump = JSON.parse(fs.readFileSync(DUMP, 'utf8'));
  check('orders are in the dump under ord:', Object.keys(dump).some((k) => k.startsWith('ord:a:')), Object.keys(dump).slice(0, 6).join(' '));
  check('no order key carries an expiry', Object.entries(dump).filter(([k]) => k.startsWith('ord:')).every(([, e]) => !e.exp));

  // A restart: drop the store module and build it again, so it reloads from disk exactly as a new process would.
  const store2 = freshStore();
  const ledger2 = require('../lib/ledger')(store2, { HttpError });
  const after = await ledger2.get(SELLER, 'ord-1');
  check('an order survives a restart', !!after && after.status === 'delivered', after ? after.status : 'gone');
  check('its tracking number survives', after?.tracking?.number === '9400111899');
  check('the event log survives', (await ledger2.events(SELLER, 'ord-1')).length === 4);
  check('every order survives', (await ledger2.list(SELLER)).length === 5, String((await ledger2.list(SELLER)).length));
  const afterMove = await ledger2.transition(SELLER, 'au-2', 'paid', { by: 'seller' });
  check('a reloaded order can still be moved on', afterMove.status === 'paid');

  try { fs.unlinkSync(DUMP); } catch {}
  console.log(ok ? '\nledger: all checks passed' : '\nFAIL ledger');
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.log('FAIL ledger threw —', e && e.message); process.exit(1); });
