// Orders: the seller's durable order ledger in the Shop panel.
//
// "Sales this show" (sales.js) is this show's takings. This is the seller's permanent record: it is keyed by seller
// rather than by studio code and it never expires, so it still holds last month's orders the show they were sold in
// has long since gone. Filter by status, mark one shipped with a tracking number, export the lot.
//
// Every state move is decided by the server (lib/ledger.js via lib/watch.js hostOrders). This file sends an intent
// -- "mark this one shipped" -- and renders what comes back, including a refusal.

const $ = (s, r = document) => r.querySelector(s);
const money = (c) => '$' + ((c || 0) / 100).toFixed((c || 0) % 100 ? 2 : 0);

const FILTERS = [['', 'All'], ['pending', 'Pending'], ['paid', 'Paid'], ['shipped', 'Shipped'], ['delivered', 'Delivered'], ['refunded', 'Refunded'], ['disputed', 'Disputed'], ['cancelled', 'Cancelled']];
// Tints ride the existing .pill custom properties (ui.css) rather than adding a component.
const TINT = {
  pending: 'var(--ink-3)', paid: 'var(--accent, #2f6bf0)', shipped: '#7c3aed', delivered: '#16a34a',
  refunded: '#f59e0b', disputed: 'var(--live, #e11d48)', cancelled: 'var(--ink-3)',
};
const WHEN = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');

let api = null, orders = [], filter = '', problem = '', lastAsk = 0, openShip = '';

export function buildOrders(a) {
  api = a;
  const d = document.createElement('details');
  d.className = 'psec'; d.dataset.sec = 'shop-orders';
  d.innerHTML = `<summary><b>Orders</b><span class="hint">every sale you have ever made, kept for good</span></summary>
    <div class="psec-body form">
      <div class="seg block sm" id="ordFilter" role="tablist" aria-label="Order status"></div>
      <p class="hint" id="ordProblem" hidden></p>
      <ol class="le-bids" id="ordList"></ol>
      <p class="hint" id="ordEmpty">No orders yet. A sale, a bag checkout or an auction win lands here and stays.</p>
      <div class="row"><button type="button" class="btn sm" id="ordCsv">Download CSV</button><button type="button" class="btn sm ghost" id="ordRefresh">Refresh</button></div>
    </div>`;
  const seg = $('#ordFilter', d);
  for (const [value, label] of FILTERS) {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.status = value; b.textContent = label;
    if (value === filter) { b.className = 'on'; b.setAttribute('aria-selected', 'true'); }
    b.onclick = () => { filter = value; openShip = ''; paintFilter(d); ask(true); };
    seg.append(b);
  }
  $('#ordRefresh', d).onclick = () => ask(true);
  $('#ordCsv', d).onclick = () => api.send({ type: 'orders', act: 'csv' });
  d.addEventListener('toggle', () => { if (d.open) ask(true); });
  render(d);
  return d;
}

function paintFilter(root = document) {
  for (const b of root.querySelectorAll('#ordFilter [data-status]')) {
    const on = (b.dataset.status || '') === filter;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  }
}

/** Ask the server for the list. Only while the Shop panel is open, and at most every few seconds. */
export function ask(now = false) {
  if (!api?.isHost() || !api.inStudio()) return;
  const open = !$('.panel[data-panel="shop"]')?.hidden;
  const t = Date.now();
  if (!now && (!open || t - lastAsk < 8000)) return;
  lastAsk = t;
  api.send({ type: 'orders', act: 'list', status: filter });
}

export function onOrders(m) {
  if (m.act === 'csv' && m.csv) return downloadCsv(m.csv);
  if (Array.isArray(m.orders)) orders = m.orders;
  problem = m.error || '';
  if (!problem) openShip = '';
  render();
}

function downloadCsv(csv) {
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `gather-orders-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function pill(status) {
  const p = document.createElement('span');
  p.className = 'pill caps';
  p.style.setProperty('--pill-bg', `color-mix(in srgb, ${TINT[status] || 'var(--ink-3)'} 20%, transparent)`);
  p.style.setProperty('--pill-ink', TINT[status] || 'var(--ink-2)');
  p.textContent = status;
  return p;
}

function shipForm(o) {
  const box = document.createElement('div');
  box.className = 'row2';
  const carrier = Object.assign(document.createElement('input'), { id: 'ordCarrier', placeholder: 'Carrier (USPS…)', maxLength: 40 });
  const num = Object.assign(document.createElement('input'), { id: 'ordTracking', placeholder: 'Tracking number', maxLength: 64 });
  const go = Object.assign(document.createElement('button'), { type: 'button', className: 'btn sm primary', id: 'ordShipGo', textContent: 'Mark shipped' });
  go.onclick = () => api.send({ type: 'orders', act: 'ship', orderId: o.id, carrier: carrier.value.trim(), number: num.value.trim(), status: filter });
  const cancel = Object.assign(document.createElement('button'), { type: 'button', className: 'btn sm ghost', textContent: 'Cancel' });
  cancel.onclick = () => { openShip = ''; render(); };
  box.append(carrier, num, go, cancel);
  return box;
}

function row(o) {
  const li = document.createElement('li');
  li.dataset.order = o.id;
  const head = document.createElement('div');
  head.className = 'row';
  const who = document.createElement('span');
  who.textContent = `${o.buyerName || 'Someone'} · ${o.title || 'Item'} · ${money(o.cents)}`;
  head.append(who, pill(o.status));
  const when = document.createElement('small');
  when.className = 'hint';
  const bits = [WHEN(o.createdAt) && `placed ${WHEN(o.createdAt)}`, o.shippedAt && `shipped ${WHEN(o.shippedAt)}`, o.tracking?.number && `${o.tracking.carrier || 'Tracking'} ${o.tracking.number}`].filter(Boolean);
  when.textContent = bits.join(' · ');
  li.append(head, when);

  const acts = document.createElement('div');
  acts.className = 'row';
  if (o.status === 'paid') {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn sm', textContent: 'Mark shipped…' });
    b.onclick = () => { openShip = o.id; render(); };
    acts.append(b);
  }
  if (o.status === 'shipped') {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn sm', textContent: 'Mark delivered' });
    b.onclick = () => api.send({ type: 'orders', act: 'mark', orderId: o.id, to: 'delivered', status: filter });
    acts.append(b);
  }
  if (acts.children.length) li.append(acts);
  if (openShip === o.id) li.append(shipForm(o));
  return li;
}

function render(root = document) {
  const list = $('#ordList', root); if (!list) return;
  list.replaceChildren(...orders.map(row));
  $('#ordEmpty', root).hidden = orders.length > 0;
  $('#ordCsv', root).disabled = orders.length === 0;
  const p = $('#ordProblem', root);
  p.hidden = !problem;
  p.textContent = problem;
  paintFilter(root);
}
