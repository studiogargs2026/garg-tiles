// DispatchDesk by Garg (2026-12-16). A separate app, linked to SalesDesk, for following every client's
// tiles from the approved quotation to delivery. Data: dispatch_orders (one per approved quotation)
// and loading_items (one per tile; the same rows as SalesDesk's Loading tab), see supabase/dispatch.sql.
// Screens: a dashboard (all showrooms for admins, or one showroom), the client list, one client's
// tiles with their status, and the brand-wise list of material ready to load with its weight.
const { supabaseUrl, supabaseKey } = window.GARG_CONFIG;
const db = supabase.createClient(supabaseUrl, supabaseKey);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const ROOMS = {
  gs: { name: "Garg's Studio", short: "Garg's Studio", logo: '../icons/gs-logo.jpg', color: '#f05a28' },
  kp: { name: 'KP Enterprises', short: 'KP Enterprises', logo: '../icons/kp-logo.jpg', color: '#21688a' },
  gsn: { name: 'Garg & Sons', short: 'Garg & Sons', logo: '../icons/gsn-logo.jpg', color: '#b8902f' },
};
const ROOM_KEY = 'garg-showroom';

// every place a tile can be, in order; "client" is how it is said to the client in the status PDF
const STATUS = [
  { id: 'to_order', label: 'To order', color: '#5a1ba9', client: 'Being ordered' },
  { id: 'ordered', label: 'Order placed', color: '#0176d3', client: 'Ordered from factory' },
  { id: 'not_ready', label: 'Not ready at factory', color: '#ba0517', client: 'Being made at factory' },
  { id: 'ready', label: 'Ready at factory', color: '#2e844a', client: 'Ready at factory' },
  { id: 'pending', label: 'Pending for loading', color: '#a96404', client: 'Ready, loading soon' },
  { id: 'loaded', label: 'Dispatched (on truck)', color: '#0b827c', client: 'On the way' },
  { id: 'received', label: 'Received in godown', color: '#3e3e3c', client: 'Ready in our godown' },
  { id: 'in_stock', label: 'In our stock', color: '#014486', client: 'Ready in our godown' },
  { id: 'delivered', label: 'Delivered', color: '#8a8a8a', client: 'Delivered' },
];
const ST = Object.fromEntries(STATUS.map((s) => [s.id, s]));
// the steps shown across the top of a client's page
const STAGES = [
  { label: 'To order', ids: ['to_order'] },
  { label: 'At factory', ids: ['ordered', 'not_ready'] },
  { label: 'Ready', ids: ['ready', 'pending'] },
  { label: 'On the way', ids: ['loaded'] },
  { label: 'In godown', ids: ['received', 'in_stock'] },
  { label: 'Delivered', ids: ['delivered'] },
];
const IN_HAND = new Set(['received', 'in_stock', 'delivered']);   // nothing left to get from the factory
const UNIT = { box: 'box', pcs: 'pcs', sqft: 'sq ft' };

let isAdmin = false;
let viewOnly = false;        // Sales Executive: own showroom, can look but not change (Kirti 2026-12-18)
let isCoord = false;          // dispatch coordinator: all showrooms, not an admin (Kirti 2026-12-18)
let myRoom = null;            // the showroom picked on this phone
let roomShown = 'all';        // an admin can look at all showrooms or one
let orders = [];
let items = [];
let pending = [];              // tiles waiting for an admin's approval (not in any other list)
let trucks = [];
let loadedAt = 0;
let checked = new Set();
let clientFilter = 'open';
let clientQuery = '';

// ---------- numbers and words ----------

const num = (n, d = 2) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: d });
function boxesOf(it) {
  const q = Number(it.qty) || 0;
  if (it.unit === 'box') return q;
  if (it.unit === 'sqft' && Number(it.box_sqft) > 0) return q / Number(it.box_sqft);
  if (it.unit === 'pcs' && Number(it.pcs_per_box) > 0) return q / Number(it.pcs_per_box);
  return null;
}
function kgOf(it) { const b = boxesOf(it); return b != null && Number(it.kg_per_box) > 0 ? b * Number(it.kg_per_box) : null; }
function weightText(kg) { return kg >= 1000 ? `${num(kg / 1000, 2)} ton` : `${num(kg, 0)} kg`; }
function qtyText(q, unit) { return `${num(q)} ${UNIT[unit] || unit || ''}`.trim(); }
function clientQty(it) { return it.client_qty == null ? Number(it.qty) || 0 : Number(it.client_qty) || 0; }
// "60x120 cm" -> "4X2", the way the showroom says it
function sizeText(s) {
  const m = /^\s*([\d.]+)x([\d.]+)\s*cm\s*$/.exec(s || '');
  if (!m) return s || '';
  const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => y - x);
  const feet = (v) => Math.abs(v / 30 - Math.round(v / 30)) < 0.03 && v >= 30;
  if (feet(a) && feet(b)) return `${Math.round(a / 30)}X${Math.round(b / 30)}`;
  return `${Math.round(a * 10)}x${Math.round(b * 10)} mm`;
}
function totals(list) {
  let box = 0; const other = {}; let kg = 0; let noKg = 0;
  for (const it of list) {
    if (it.unit === 'box') box += Number(it.qty) || 0;
    else other[it.unit] = (other[it.unit] || 0) + (Number(it.qty) || 0);
    const w = kgOf(it);
    if (w == null) noKg++; else kg += w;
  }
  const parts = [box ? `${num(box)} box` : '', ...Object.entries(other).map(([u, q]) => qtyText(q, u))].filter(Boolean);
  return { text: parts.join(' + ') || '0 box', box, kg, noKg };
}
function day(d) { return d ? new Date(d.length === 10 ? d + 'T00:00' : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''; }
function ago(d) {
  const m = Math.round((Date.now() - new Date(d)) / 60000);
  if (m < 60) return m <= 1 ? 'just now' : `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return day(d);
}
function pill(id, outline) { const s = ST[id] || { label: id, color: '#777' }; return `<span class="pill${outline ? ' out' : ''}" style="--c:${s.color}">${esc(s.label)}</span>`; }
function roomBadge(r) { return ROOMS[r] ? `<span class="badge" style="--c:${ROOMS[r].color}">${esc(ROOMS[r].short)}</span>` : ''; }
function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2400); }
// a truck is expected 10 days after it is loaded (Kirti 2026-12-21)
const ETA_DAYS = 10;
function etaFrom(d) { const x = new Date(`${(d || new Date().toISOString()).slice(0, 10)}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + ETA_DAYS); return x.toISOString().slice(0, 10); }
// typing a new "Loaded on" date moves the expected date too, unless someone changed that by hand
document.addEventListener('input', (e) => {
  const pair = { 's-tlo': 's-teta', 't-lo': 't-eta' }[e.target.id];
  if (pair) { const eta = $(pair); if (eta && !eta.dataset.hand) eta.value = etaFrom(e.target.value); }
  if (e.target.id === 's-teta' || e.target.id === 't-eta') e.target.dataset.hand = '1';
});
function truckOf(id) { return trucks.find((t) => t.id === id); }
function itemNote(it) {
  const t = truckOf(it.truck_id);
  return [it.order_no && `Order ${esc(it.order_no)}`, it.status === 'not_ready' && it.ready_by && `Ready by ${day(it.ready_by)}`,
    it.status === 'loaded' && t && truckText(t, true), billTo(it) !== firmOf(it.showroom) && `Billed to ${esc(FIRMS[billTo(it)])}`].filter(Boolean).join(' · ');
}
// truck no. · transporter · driver phone (a tap to call on the phone)
function truckText(t, links) {
  return [`Truck ${esc(t.truck_no)}`, t.transporter && esc(t.transporter),
    t.driver_phone && (links ? `driver <a href="tel:${esc(t.driver_phone)}">${esc(t.driver_phone)}</a>` : `driver ${esc(t.driver_phone)}`),
    t.eta && !t.arrived && `arrives ${day(t.eta)}`].filter(Boolean).join(' · ');
}
// the firm the factory bills. Only two firms buy: KP Enterprises and Garg & Sons; Garg's Studio's
// orders are billed under Garg & Sons (Kirti 2026-12-16). Set on the tile, else from its showroom.
const FIRMS = { kp: 'KP Enterprises', gsn: 'Garg & Sons' };
function firmOf(room) { return room === 'kp' ? 'kp' : 'gsn'; }
function billTo(it) { return FIRMS[it.bill_to] ? it.bill_to : firmOf(it.showroom); }

// ---------- clients: one per approved quotation; older Loading items are grouped by client name ----------

function clientKey(it) {
  if (it.dispatch_id) return `d${it.dispatch_id}`;
  if ((it.client || '').trim()) return `n${it.showroom}|${it.client.trim().toLowerCase()}`;
  return null;
}
function clients() {
  const map = new Map();
  for (const o of orders) map.set(`d${o.id}`, { key: `d${o.id}`, order: o, name: o.client, room: o.showroom, items: [], updated: o.updated_at });
  for (const it of items) {
    const k = clientKey(it);
    if (!k) continue;
    if (!map.has(k)) {
      if (k[0] === 'd') continue;     // its order is in another showroom
      map.set(k, { key: k, order: null, name: it.client.trim(), room: it.showroom, items: [], updated: it.updated_at });
    }
    const c = map.get(k);
    c.items.push(it);
    if (it.updated_at > c.updated) c.updated = it.updated_at;
  }
  for (const c of map.values()) {
    c.done = c.items.filter((i) => IN_HAND.has(i.status)).length;
    c.delivered = c.items.filter((i) => i.status === 'delivered').length;
    c.closed = c.order?.status === 'done' || (c.items.length > 0 && c.delivered === c.items.length);
    c.stage = c.items.length ? STATUS.find((s) => c.items.some((i) => i.status === s.id))?.id : 'to_order';
  }
  return [...map.values()].filter((c) => roomShown === 'all' || c.room === roomShown);
}
function shownItems() { return items.filter((i) => roomShown === 'all' || i.showroom === roomShown); }

// ---------- loading ----------

function roomsShown() { return roomShown === 'all' ? Object.keys(ROOMS) : [roomShown]; }

// "NEXONA", "Nexona " and "nexona" are one brand (hand-added products have the brand typed in):
// every item gets one spelling, the one used most (catalog spelling wins a tie over ALL CAPS)
function sameBrands(list) {
  const key = (b) => (b || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const names = new Map();
  for (const it of list) {
    const k = key(it.brand);
    if (!k) continue;
    const b = it.brand.trim().replace(/\s+/g, ' ');
    const m = names.get(k) || names.set(k, new Map()).get(k);
    m.set(b, (m.get(b) || 0) + 1);
  }
  const pick = new Map([...names].map(([k, m]) => [k, [...m].sort((x, y) => y[1] - x[1] || (x[0] === x[0].toUpperCase()) - (y[0] === y[0].toUpperCase()))[0][0]]));
  for (const it of list) if (key(it.brand)) it.brand = pick.get(key(it.brand));
}

async function load(force) {
  if (!force && Date.now() - loadedAt < 15000) return true;
  $('loading').hidden = false;
  const since = new Date(Date.now() - 120 * 864e5).toISOString();
  const rooms = isAdmin || isCoord ? Object.keys(ROOMS) : [myRoom];
  const [o, i, t] = await Promise.all([
    db.from('dispatch_orders').select('*').in('showroom', rooms).or(`status.eq.open,updated_at.gt.${since}`).order('approved_at', { ascending: false }).limit(1000),
    db.from('loading_items').select('*').in('showroom', rooms).or(`status.neq.delivered,updated_at.gt.${since}`).order('created_at').limit(5000),
    db.from('loading_trucks').select('id, showroom, truck_no, transporter, driver_phone, eta, arrived, loaded_on, note, created_at').in('showroom', rooms).order('created_at', { ascending: false }).limit(300),
  ]);
  $('loading').hidden = true;
  if (o.error || i.error) { toast('Could not load. Check your internet.'); return false; }
  orders = o.data || []; trucks = t.data || [];
  const all = i.data || [];
  sameBrands(all);
  pending = all.filter((x) => x.approved === false);
  items = all.filter((x) => x.approved !== false);
  const n = $('appr-n'); if (n) { n.textContent = pending.length || ''; n.hidden = !pending.length; }
  loadedAt = Date.now();
  return true;
}

// ---------- screens ----------

const VIEWS = ['v-login', 'v-room', 'v-dashboard', 'v-clients', 'v-client', 'v-orders', 'v-items', 'v-ready', 'v-trucks', 'v-approve'];
function showView(id) {
  VIEWS.forEach((v) => ($(v).hidden = v !== id));
  const inside = id !== 'v-login' && id !== 'v-room';
  $('tabs').hidden = !inside;
  $('rooms').hidden = !inside || !(isAdmin || isCoord);
  $('back').hidden = id !== 'v-client';
  document.querySelectorAll('#tabs [data-tab]').forEach((a) => a.classList.toggle('on', `v-${a.dataset.tab}` === id || (id === 'v-client' && a.dataset.tab === 'clients')));
}

function renderRooms() {
  if (viewOnly) { $('rooms').hidden = true; return; }
  const opts = [['all', 'All showrooms', '#032d60'], ...Object.entries(ROOMS).map(([k, r]) => [k, r.name, r.color])];
  $('rooms').innerHTML = opts.map(([k, n, c]) => `<button type="button" data-room="${k}" class="${roomShown === k ? 'on' : ''}"><span class="dot" style="background:${c}"></span>${esc(n)}</button>`).join('');
}
$('rooms').addEventListener('click', (e) => {
  const b = e.target.closest('[data-room]');
  if (!b) return;
  roomShown = b.dataset.room;
  checked.clear();
  renderRooms();
  route();
});

async function route() {
  const h = location.hash.slice(2) || 'dashboard';
  const [page, arg] = h.split('/');
  window.scrollTo(0, 0);
  if (page === 'client') { showView('v-client'); await load(); return renderClient(decodeURIComponent(arg || '')); }
  if (page === 'clients') { showView('v-clients'); if (arg) clientFilter = arg; await load(); return renderClients(); }
  if (page === 'ready') { showView('v-ready'); await load(); return renderReady(); }
  if (page === 'approve') { showView('v-approve'); await load(); return renderApprovals(); }
  if (page === 'trucks') { showView('v-trucks'); await load(); return renderTrucks(); }
  if (page === 'items') { showView('v-items'); await load(); return renderItems(); }
  if (page === 'orders') { showView('v-orders'); if (arg) orderMode = arg; await load(); return renderOrders(); }
  showView('v-dashboard'); await load(); renderDashboard();
}
window.addEventListener('hashchange', () => { checked.clear(); closeSheet(); route(); });
$('back').addEventListener('click', () => (history.length > 1 ? history.back() : (location.hash = '#/clients')));

// ---------- dashboard ----------

function renderDashboard() {
  const list = shownItems();
  const cl = people();
  const open = cl.filter((c) => !c.closed);
  const by = (ids) => list.filter((i) => ids.includes(i.status));
  const kpi = (label, its, color, href, sub) => {
    const t = totals(its);
    return `<a class="kpi" href="${href}" style="--c:${color}"><small>${label}</small><b>${num(t.box, 0)}</b><span>${sub ?? `box · ${its.length} line${its.length === 1 ? '' : 's'}`}</span></a>`;
  };
  const readyIts = by(['ready', 'pending']);
  const rt = totals(readyIts);
  const title = roomShown === 'all' ? 'All showrooms' : ROOMS[roomShown].name;
  const late = list.filter((i) => i.status === 'not_ready' && i.ready_by && i.ready_by < new Date().toISOString().slice(0, 10));
  const attention = open.filter((c) => c.items.some((i) => i.status === 'to_order') || c.items.some((i) => late.includes(i)))
    .sort((a, b) => (a.updated > b.updated ? 1 : -1)).slice(0, 8);
  const brands = groupBy(readyIts, (i) => i.brand || 'No brand');
  readyBrands = new Map(brands); for (const b of [...readyTick]) if (!readyBrands.has(b)) readyTick.delete(b);

  $('v-dashboard').innerHTML = `
    <div class="card"><div class="page-h"><div class="icon-sq" style="background:#0176d3">&#9638;</div>
      <div class="grow"><div class="eyebrow">Dashboard</div><h1>${esc(title)}</h1></div>
      <div class="btn-row"><button class="btn small brand" type="button" data-act="new-order">+ New order</button><button class="btn small" type="button" data-act="paste">&#10227; Update from WhatsApp</button><button class="btn small" type="button" data-act="refresh">&#8635; Refresh</button></div></div></div>
    ${pending.filter((i) => roomShown === 'all' || i.showroom === roomShown).length ? `<a class="appr-banner" href="#/approve"><b>${pending.filter((i) => roomShown === 'all' || i.showroom === roomShown).length} tile${pending.length > 1 ? 's' : ''} waiting for admin approval</b><span>${isAdmin ? 'Tap to approve' : 'They join DispatchDesk once an admin approves them'}</span></a>` : ''}
    <div class="kpis">
      <a class="kpi" href="#/items" style="--c:#181818"><small>All items</small><b>${list.filter((i) => !isGone(i)).length}</b><span>${esc(totals(list.filter((i) => !isGone(i))).text)} · still to dispatch</span></a>
      <a class="kpi" href="#/clients/open" style="--c:#032d60"><small>Open clients</small><b>${open.length}</b><span>${cl.filter((c) => c.closed).length} done</span></a>
      ${kpi('To order', by(['to_order']), ST.to_order.color, '#/orders/order')}
      ${kpi('Under production', by(['ordered', 'not_ready']), ST.ordered.color, '#/orders/check', `box · ${by(['not_ready']).length} not ready${late.length ? `, ${late.length} late` : ''}`)}
      ${kpi('Ready to load', readyIts, ST.ready.color, '#/ready', `box · ${rt.kg ? weightText(rt.kg) : 'no weight'}`)}
      ${kpi('Dispatched', by(['loaded']), ST.loaded.color, '#/trucks', `box · ${trucks.filter((t) => !t.arrived).length} truck${trucks.filter((t) => !t.arrived).length === 1 ? '' : 's'} on the way`)}
      ${kpi('In our godown', by(['received', 'in_stock']), ST.in_stock.color, '#/clients/deliver', 'box waiting for delivery')}
    </div>
    <div class="grid2">
      <div class="card"><div class="card-h"><div class="grow"><h2>${roomShown === 'all' ? 'Boxes by showroom' : 'Where the boxes are'}</h2></div></div>
        <div class="card-b">${roomShown === 'all' ? Object.keys(ROOMS).map((r) => roomRow(r)).join('') : statusBar(list) + legend()}${roomShown === 'all' ? legend() : ''}</div></div>
      <div class="card"><div class="card-h"><div class="grow"><h2>Ready at factory, by brand</h2><span class="sub">Tick brands to add up their weight</span></div>${brands.length ? '<button class="btn small" type="button" data-act="rb-all"></button>' : ''}<a class="btn small" href="#/ready">Open</a></div>
        ${brands.length ? `<table class="tbl"><tbody>${brands.map(([b, its]) => { const t = totals(its); return `<tr class="click" data-go="#/ready"><td class="chk"><input type="checkbox" data-rbt="${esc(b)}"${readyTick.has(b) ? ' checked' : ''} aria-label="Tick ${esc(b)}"></td><td><b>${esc(b)}</b><span class="sub">${its.length} line${its.length === 1 ? '' : 's'}</span></td><td class="r">${esc(t.text)}</td><td class="r weight">${t.kg ? weightText(t.kg) : '–'}</td></tr>`; }).join('')}</tbody><tfoot id="rb-sum"></tfoot></table>`
          : '<p class="empty">Nothing ready at the factories yet.</p>'}</div>
    </div>
    <div class="card" style="margin-top:12px"><div class="card-h"><div class="grow"><h2>Needs attention</h2><span class="sub">Clients with tiles still to order, or late at the factory</span></div></div>
      ${attention.length ? clientTable(attention) : '<p class="empty">All clear. Nothing waiting to be ordered.</p>'}</div>
    <div class="card"><div class="card-h"><div class="grow"><h2>Latest clients</h2></div><a class="btn small" href="#/clients/all">All clients</a></div>
      ${cl.length ? clientTable(cl.sort((a, b) => (a.updated < b.updated ? 1 : -1)).slice(0, 8)) : '<p class="empty">No clients yet. In SalesDesk, open a quotation and tap "Client approved: send to Dispatch".</p>'}</div>`;
  renderReadySum();
}

// dashboard "Ready at factory, by brand": tick brands to see their combined weight (Kirti 2026-12-18)
let readyBrands = new Map();
const readyTick = new Set();
function renderReadySum() {
  const f = $('rb-sum'); if (!f) return;
  const all = readyBrands.size && [...readyBrands.keys()].every((b) => readyTick.has(b));
  const btn = document.querySelector('[data-act="rb-all"]'); if (btn) btn.textContent = all ? 'Untick all' : 'Tick all';
  document.querySelectorAll('[data-rbt]').forEach((c) => { c.checked = readyTick.has(c.dataset.rbt); c.closest('tr').classList.toggle('on', c.checked); });
  if (!readyTick.size) { f.innerHTML = ''; return; }
  const its = [...readyTick].flatMap((b) => readyBrands.get(b) || []); const t = totals(its);
  f.innerHTML = `<tr class="rb-total"><td></td><td><b>Ticked total</b><span class="sub">${readyTick.size} brand${readyTick.size === 1 ? '' : 's'} · ${its.length} line${its.length === 1 ? '' : 's'}</span></td><td class="r"><b>${esc(t.text)}</b></td><td class="r weight"><b>${t.kg ? weightText(t.kg) : '–'}</b></td></tr>`;
}
document.addEventListener('change', (e) => {
  const c = e.target.closest('[data-rbt]'); if (!c) return;
  if (c.checked) readyTick.add(c.dataset.rbt); else readyTick.delete(c.dataset.rbt);
  renderReadySum();
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-act="rb-all"]')) return;
  const all = [...readyBrands.keys()].every((b) => readyTick.has(b));
  if (all) readyTick.clear(); else readyBrands.forEach((_, b) => readyTick.add(b));
  renderReadySum();
});

function groupBy(list, keyFn) {
  const m = new Map();
  for (const it of list) { const k = keyFn(it); if (!m.has(k)) m.set(k, []); m.get(k).push(it); }
  return [...m.entries()].sort((a, b) => totals(b[1]).box - totals(a[1]).box);
}
function statusBar(list) {
  const all = list.filter((i) => i.status !== 'delivered');
  const sum = totals(all).box || 1;
  return `<div class="sbar">${STATUS.filter((s) => s.id !== 'delivered').map((s) => {
    const b = totals(all.filter((i) => i.status === s.id)).box;
    return b ? `<i style="width:${(b / sum) * 100}%;background:${s.color}" title="${esc(s.label)}: ${num(b)} box"></i>` : '';
  }).join('')}</div>`;
}
function roomRow(r) {
  const its = items.filter((i) => i.showroom === r && i.status !== 'delivered');
  return `<div class="room-row"><div>${roomBadge(r)}</div><div>${statusBar(its)}</div><div class="num">${num(totals(its).box, 0)} box</div></div>`;
}
function legend() {
  return `<div class="legend">${STATUS.filter((s) => s.id !== 'delivered').map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}</div>`;
}

function clientTable(list) {
  return `<table class="tbl stack nochk"><thead><tr><th>Client</th><th>Tiles</th><th>Progress</th><th>Next step</th><th class="r">Updated</th></tr></thead><tbody>
    ${list.map((c) => {
      const pct = c.items.length ? Math.round((c.done / c.items.length) * 100) : 0;
      return `<tr class="click" data-go="#/client/${encodeURIComponent(c.key)}">
        <td><b>${esc(c.name)}</b><span class="sub">${roomBadge(c.room)} ${c.members ? `${c.members.length} orders` : c.order?.quote_no ? `Quote ${esc(c.order.quote_no)}` : c.order ? '' : 'From the Loading list'}</span></td>
        <td data-l="Tiles">${c.items.length} · ${esc(totals(c.items.map((i) => ({ ...i, qty: clientQty(i) }))).text)}</td>
        <td><div class="prog"><i style="width:${pct}%"></i></div><span class="sub">${c.done} of ${c.items.length} in hand</span></td>
        <td>${c.closed ? pill('delivered', true) : c.stage ? pill(c.stage) : ''}</td>
        <td class="r" data-l="Updated">${ago(c.updated)}</td></tr>`;
    }).join('')}</tbody></table>`;
}

// ---------- clients list ----------

const CLIENT_FILTERS = [
  ['open', 'Open', (c) => !c.closed],
  ['toorder', 'To order', (c) => !c.closed && c.items.some((i) => i.status === 'to_order')],
  ['factory', 'At factory', (c) => !c.closed && c.items.some((i) => ['ordered', 'not_ready', 'ready', 'pending'].includes(i.status))],
  ['way', 'On the way', (c) => !c.closed && c.items.some((i) => i.status === 'loaded')],
  ['deliver', 'Ready to deliver', (c) => !c.closed && c.items.some((i) => ['received', 'in_stock'].includes(i.status))],
  ['done', 'Done', (c) => c.closed],
  ['all', 'All', () => true],
];

function renderClients() {
  const f = CLIENT_FILTERS.find(([k]) => k === clientFilter) || CLIENT_FILTERS[0];
  const words = clientQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const list = people().filter(f[2]).filter((c) => {
    const hay = [c.name, c.order?.quote_no, c.order?.phone, ...c.items.map((i) => `${i.name} ${i.brand}`)].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  }).sort((a, b) => (a.updated < b.updated ? 1 : -1));
  $('v-clients').innerHTML = `
    <div class="card"><div class="page-h"><div class="icon-sq" style="background:#5a1ba9">&#9783;</div>
      <div class="grow"><div class="eyebrow">Clients · ${esc(roomShown === 'all' ? 'All showrooms' : ROOMS[roomShown].name)}</div><h1>${esc(f[1])} <span class="muted" style="font-weight:500">(${list.length})</span></h1></div>
      <div class="btn-row"><button class="btn brand" type="button" data-act="new-order">+ New order</button></div></div>
      <div class="toolbar"><input id="c-q" type="search" placeholder="Search client, quote no., phone or tile" value="${esc(clientQuery)}" autocomplete="off">
        <div class="seg">${CLIENT_FILTERS.map(([k, l]) => `<button type="button" data-cf="${k}" class="${k === f[0] ? 'on' : ''}">${esc(l)}</button>`).join('')}</div></div>
      ${list.length ? clientTable(list) : '<p class="empty">No clients here.</p>'}</div>`;
  const q = $('c-q');
  q.addEventListener('input', () => { clientQuery = q.value; const pos = q.selectionStart; renderClients(); $('c-q').focus(); $('c-q').setSelectionRange(pos, pos); });
}

// ---------- one client ----------

const STOCK_NOTE = 'Stock order';
function isStockOrder(o) { return !!o && !o.selection_id && (o.note || '').startsWith(STOCK_NOTE); }
// all orders of the same client (same name and showroom), this one included
// same client = same showroom + same name, ignoring capitals, dots and spaces ("S PRADHAN" = "S. Pradhan")
function normName(n) { return (n || '').toLowerCase().replace(/[.\s]+/g, ' ').trim(); }
function personKey(c) { return `p${c.room}|${normName(c.name)}`; }
function sameClient(c) { const n = normName(c.name); return clients().filter((x) => x.room === c.room && normName(x.name) === n && !isStockOrder(x.order)); }
// one client with several orders is shown as one (Kirti 2026-12-21): a combined client under a "p" key
function combine(group) {
  const byDate = [...group].sort((a, b) => (b.order?.approved_at || b.updated || '').localeCompare(a.order?.approved_at || a.updated || ''));
  const its = group.flatMap((g) => g.items);
  const c = { key: personKey(group[0]), name: byDate.find((g) => g.order)?.name || group[0].name, room: group[0].room, order: byDate.find((g) => g.order)?.order || null,
    members: byDate, keys: new Set(group.map((g) => g.key)), items: its, updated: group.map((g) => g.updated).sort().pop() };
  c.done = its.filter((i) => IN_HAND.has(i.status)).length;
  c.delivered = its.filter((i) => i.status === 'delivered').length;
  c.closed = group.every((g) => g.closed);
  c.stage = its.length ? STATUS.find((st) => its.some((i) => i.status === st.id))?.id : 'to_order';
  return c;
}
// the clients list: every order of the same client on one row
function people() {
  const m = new Map();
  for (const c of clients()) { const k = isStockOrder(c.order) ? c.key : personKey(c); if (!m.has(k)) m.set(k, []); m.get(k).push(c); }
  return [...m.values()].map((g) => (g.length > 1 ? combine(g) : g[0]));
}
function findClient(key) {
  if (key[0] === 'p') { const g = clients().filter((c) => !isStockOrder(c.order) && personKey(c) === key); return g.length ? (g.length > 1 ? combine(g) : g[0]) : null; }
  return clients().find((c) => c.key === key) || null;
}

function renderClient(key) {
  const c = findClient(key);
  if (!c) { $('v-client').innerHTML = '<div class="card"><p class="empty">This client is not in this showroom\'s list, or was removed.</p></div>'; return; }
  const o = c.order;
  const counts = STAGES.map((s) => c.items.filter((i) => s.ids.includes(i.status)).length);
  const all = c.items.length;
  const kg = totals(c.items.map((i) => ({ ...i, qty: clientQty(i) }))).kg;
  $('v-client').innerHTML = `
    <div class="card">
      <div class="page-h"><div class="icon-sq" style="background:${ROOMS[c.room]?.color || '#777'}">&#9787;</div>
        <div class="grow"><div class="eyebrow">Client</div><h1>${esc(c.name)}</h1></div>
        <div class="btn-row">
          <button class="btn brand" type="button" data-act="status-doc">&#8681; Status for client</button>
          ${isStockOrder(o) ? '' : '<button class="btn" type="button" data-act="another-order">+ Another order</button>'}
          ${!viewOnly && !isStockOrder(o) ? '<button class="btn" type="button" data-act="merge-client">Merge with another name</button>' : ''}
          ${o ? `<button class="btn" type="button" data-act="close-client">${o.status === 'done' ? 'Open again' : 'Mark client done'}</button>` : ''}
        </div></div>
      <div class="facts">
        <div><small>Showroom</small>${roomBadge(c.room)}</div>
        ${o?.quote_no ? `<div><small>${o.selection_id ? 'Quote no.' : 'Ref no.'}</small><b>${esc(o.quote_no)}</b></div>` : ''}
        ${o?.phone ? `<div><small>Phone</small><b><a href="tel:${esc(o.phone)}">${esc(o.phone)}</a></b></div>` : ''}
        ${o ? `<div><small>${o.selection_id ? 'Approved' : isStockOrder(o) ? 'Stock order made' : 'Order made'}</small><b>${day(o.approved_at)}</b></div>` : '<div><small>Source</small><b>Loading list</b></div>'}
        <div><small>Tiles</small><b>${all}</b></div>
        <div><small>Weight</small><b>${kg ? weightText(kg) : '–'}</b></div>
        <div><small>In hand</small><b>${c.done} of ${all}</b></div>
      </div>
      ${c.members ? `<div class="sib">${c.members.length} orders shown together: ${c.members.map((x, k) => `<a href="#/client/${encodeURIComponent(x.key)}">${x.order?.quote_no ? esc(x.order.quote_no) : `Order ${c.members.length - k}`} · ${day(x.order?.approved_at || x.updated)} · ${x.items.length} tile${x.items.length === 1 ? '' : 's'}</a>`).join(' · ')}</div>` : ''}
      ${(() => { if (c.members) return ''; const sib = sameClient(c).filter((x) => x.key !== c.key); return sib.length ? `<div class="sib">This client has ${sib.length + 1} orders: ${[c, ...sib].sort((a, b) => (a.order?.approved_at || '').localeCompare(b.order?.approved_at || '')).map((x, k) => x.key === c.key ? `<b>Order ${k + 1} (this one)</b>` : `<a href="#/client/${x.key}">Order ${k + 1}${x.order?.quote_no ? ` · ${esc(x.order.quote_no)}` : ''} · ${day(x.order?.approved_at || x.updated)} · ${x.items.length} tile${x.items.length === 1 ? '' : 's'}</a>`).join(' · ')}</div>` : ''; })()}
      ${(() => { const w = pending.filter((i) => (c.keys ? c.keys.has(clientKey(i)) : clientKey(i) === c.key)); return w.length ? `<a class="appr-banner" href="#/approve"><b>${w.length} more tile${w.length > 1 ? 's' : ''} waiting for admin approval</b><span>${esc(w.map((i) => i.name).join(', '))}</span></a>` : ''; })()}
      <div class="path">${STAGES.map((s, k) => `<div class="${counts[k] ? (k >= 4 ? 'done' : 'has') : ''}"><b>${counts[k]}</b>${esc(s.label)}</div>`).join('')}</div>
    </div>
    <div class="card">
      <div class="card-h"><div class="grow"><h2>Tiles</h2><span class="sub">${viewOnly ? "Where each tile is now. View only." : "Tick tiles to change many at once. Tap a tile to change its status or factory order."}</span></div>
        <button class="btn small" type="button" data-act="add-tile">+ Add tile</button></div>
      ${all ? `<table class="tbl stack"><thead><tr><th class="chk"><input type="checkbox" data-act="check-all" aria-label="Select all"></th><th>Tile</th><th class="r">Client needs</th><th class="r">Factory order</th><th>Status</th><th class="r">Weight</th></tr></thead><tbody>
        ${c.items.map((it) => {
          const cq = clientQty(it); const extra = Number(it.qty) - cq; const w = kgOf(it);
          return `<tr class="click${checked.has(it.id) ? ' on' : ''}" data-item="${it.id}">
            <td class="chk"><input type="checkbox" data-check="${it.id}"${checked.has(it.id) ? ' checked' : ''} aria-label="Select"></td>
            <td><b>${esc(it.name)}</b>${isAdmin ? ` <button class="linkbtn edit-tile" type="button" data-act="edit-tile" data-i="${it.id}">&#9998; Edit</button>` : ''}<span class="sub">${esc([it.brand, sizeText(it.size), it.finish].filter(Boolean).join(' · '))}</span></td>
            <td class="r" data-l="Client needs">${qtyText(cq, it.unit)}</td>
            <td class="r" data-l="Factory order">${it.status === 'in_stock' ? '<span class="muted">From our stock</span>' : `${qtyText(it.qty, it.unit)}${extra > 0 ? `<span class="sub">+${num(extra)} for our stock</span>` : ''}`}</td>
            <td>${pill(it.status)}${itemNote(it) ? `<span class="sub">${itemNote(it)}</span>` : ''}</td>
            <td class="r" data-l="Weight">${w != null ? `${it.kg_estimated ? '~' : ''}${weightText(w)}` : '–'}</td></tr>`;
        }).join('')}</tbody></table>` : '<p class="empty">No tiles for this client.</p>'}
    </div>
    <div id="bulk" class="bulk" hidden></div>`;
  $('v-client').dataset.key = key;
  renderBulk();
}

function renderBulk() {
  const b = $('bulk');
  if (!b) return;
  b.hidden = !checked.size;
  document.body.classList.toggle('has-bulk', checked.size > 0);
  const del = document.querySelector('[data-act="items-delete"]');
  if (del) del.textContent = checked.size ? `Delete ${checked.size} ticked` : `Delete these ${del.dataset.n}`;
  const top = $('bulk-top');
  if (top) top.innerHTML = checked.size ? `<button class="btn small brand" type="button" data-act="bulk-more">Change status of ${checked.size} ticked</button>` : '';
  b.innerHTML = `<b>${checked.size} selected</b>
    ${['in_stock', 'to_order', 'ordered', 'ready', 'delivered'].map((s) => `<button class="btn small" type="button" data-bulk="${s}">${esc(ST[s].label)}</button>`).join('')}
    <button class="btn small" type="button" data-act="bulk-load">On a truck…</button>
    <button class="btn small" type="button" data-act="bulk-more">More…</button>
    <button class="btn small brand" type="button" data-act="bulk-msg">&#9993; Order messages</button>
    ${isAdmin ? '<button class="btn small danger" type="button" data-act="bulk-delete">Delete</button>' : ''}
    <button class="btn small" type="button" data-act="uncheck">Clear</button>`;
}

async function setStatus(ids, status, extra = {}) {
  const patch = { status, ...extra };
  if (!['loaded', 'received', 'delivered'].includes(status)) patch.truck_id = null;
  if (status !== 'not_ready' && !('ready_by' in extra)) patch.ready_by = null;
  const { error } = await db.from('loading_items').update(patch).in('id', ids);
  if (error) { toast('Could not save. Check your internet.'); return false; }
  // "In our stock": nothing goes to the factory, so the order is just what the client needs
  if (status === 'in_stock') {
    const fix = items.filter((i) => ids.includes(i.id) && i.client_qty != null && Number(i.qty) > Number(i.client_qty));
    for (const i of fix) await db.from('loading_items').update({ qty: i.client_qty }).eq('id', i.id);
  }
  await load(true);
  toast(`${ids.length} tile${ids.length > 1 ? 's' : ''} marked "${ST[status].label}"`);
  return true;
}

// ---------- sheet: one tile, or many ----------

function openSheet(html) { $('sheet').innerHTML = html; $('sheet').hidden = false; $('sheet-bg').hidden = false; }
function closeSheet() { $('sheet').hidden = true; $('sheet-bg').hidden = true; }
$('sheet-bg').addEventListener('click', closeSheet);
$('sheet').addEventListener('change', (e) => { if (e.target.id === 's-tsel') $('s-tnew').hidden = e.target.value !== 'new'; });

let sheetIds = [];
let sheetStatus = null;
// truck picker shown when the status is "Dispatched (on truck)"
function truckFields(cur) {
  const open = trucks.filter((t) => !t.arrived);
  return `<div id="s-truck" class="sec"${sheetStatus === 'loaded' ? '' : ' hidden'}><h3>Truck</h3>
    <label>Which truck<select id="s-tsel">${open.map((t) => `<option value="${t.id}"${t.id === cur ? ' selected' : ''}>${esc(t.truck_no)}${t.transporter ? ` · ${esc(t.transporter)}` : ''}${t.loaded_on ? ` · ${day(t.loaded_on)}` : ''}</option>`).join('')}
      <option value="new"${open.length && cur !== 'new' ? '' : ' selected'}>+ New truck</option></select></label>
    <div id="s-tnew"${open.length ? ' hidden' : ''}>
      <div class="two"><label>Truck number<input id="s-tno" placeholder="e.g. RJ19GF9940" style="text-transform:uppercase" autocomplete="off"></label>
        <label>Transporter name<input id="s-ttr" placeholder="e.g. Manoj Cargo" autocomplete="off"></label></div>
      <div class="two"><label>Driver's mobile number<input id="s-tph" type="tel" inputmode="tel" autocomplete="off"></label>
        <label>Loaded on<input id="s-tlo" type="date" value="${new Date().toISOString().slice(0, 10)}"></label></div>
      <label>Expected to reach us (10 days)<input id="s-teta" type="date" value="${etaFrom()}"></label>
    </div></div>`;
}
// the truck chosen or typed in the sheet; a new one is saved first. null = not loaded, false = something missing
async function sheetTruck(room) {
  if (sheetStatus !== 'loaded') return null;
  const pick = $('s-tsel').value;
  if (pick !== 'new') return Number(pick);
  const no = $('s-tno').value.trim().toUpperCase();
  if (!no) { toast('Type the truck number'); return false; }
  if (!$('s-tph').value.trim()) { toast("Type the driver's mobile number"); return false; }
  const { data, error } = await db.from('loading_trucks').insert({ showroom: room, truck_no: no, transporter: $('s-ttr').value.trim() || null,
    driver_phone: $('s-tph').value.trim() || null, loaded_on: $('s-tlo').value || null, eta: $('s-teta').value || etaFrom($('s-tlo').value) }).select('id').single();
  if (error) { toast('Could not save the truck. Check your internet.'); return false; }
  return data.id;
}
function statusPicker(cur) {
  return `<div class="st-pick">${STATUS.map((s) => `<button type="button" data-pick="${s.id}" style="--c:${s.color}" class="${s.id === cur ? 'on' : ''}"><i></i>${esc(s.label)}</button>`).join('')}</div>`;
}

function openItem(id) {
  const it = items.find((i) => i.id === id) || pending.find((i) => i.id === id);
  if (!it) return;
  sheetIds = [id]; sheetStatus = it.status;
  const hist = (it.log || []).slice(-6).reverse();
  openSheet(`<h2>${esc(it.name)}</h2><p class="muted" style="margin:0">${esc([it.brand, sizeText(it.size), it.finish].filter(Boolean).join(' · '))}</p>
    <div class="sec"><h3>Status</h3>${statusPicker(it.status)}</div>
    ${truckFields(it.truck_id)}
    <div class="sec">
      ${isAdmin ? `<label>Tile name<input id="s-name" value="${esc(it.name || '')}"></label>
      <div class="two"><label>Size<input id="s-size" value="${esc(it.size || '')}"></label>
        <label>Finish<input id="s-fin" value="${esc(it.finish || '')}" placeholder="e.g. Glossy, Matt"></label></div>` : ''}
      <div class="two"><label>Client needs (${UNIT[it.unit]})<input id="s-cq" type="number" inputmode="decimal" value="${clientQty(it)}"></label>
        <label>Factory order (${UNIT[it.unit]})<input id="s-qty" type="number" inputmode="decimal" value="${num(it.qty).replace(/,/g, '')}"></label></div>
      <p class="muted" style="margin:-4px 0 10px;font-size:.8rem">Order more than the client needs to keep the rest in our stock. Example: client 10, factory order 30.</p>
      <div class="two"><label>Factory order no.<input id="s-ono" value="${esc(it.order_no || '')}" placeholder="e.g. SO/1296"></label>
        <label id="s-rb-wrap"${it.status === 'not_ready' ? '' : ' hidden'}>Ready by<input id="s-rb" type="date" value="${esc(it.ready_by || '')}"></label></div>
      <label>Order under (the firm the factory bills)<select id="s-bill">${Object.entries(FIRMS).map(([k, n]) => `<option value="${k}"${k === billTo(it) ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
      <div class="two"><label>Brand<input id="s-brand" value="${esc(it.brand || '')}"></label>
        <label>Weight of 1 box, kg<input id="s-kg" type="number" inputmode="decimal" value="${it.kg_per_box ?? ''}"></label></div>
      <label>Note<textarea id="s-note" rows="2">${esc(it.note || '')}</textarea></label>
    </div>
    <div class="btn-row">${isAdmin && it.approved === false ? '<button class="btn brand" type="button" data-act="save-item" data-approve="1" style="flex:1">&#10003; Save and approve</button><button class="btn" type="button" data-act="save-item">Save</button>' : '<button class="btn brand" type="button" data-act="save-item" style="flex:1">Save</button>'}<button class="btn" type="button" data-act="close">Cancel</button></div>
    ${it.client && it.approved !== false ? `<div class="sec"><button class="btn small danger" type="button" data-act="remove-item">Client does not want this tile any more</button>
      <p class="muted" style="font-size:.8rem">Not ordered yet: it is removed. Already ordered: it stays as our stock.</p></div>` : ''}
    ${hist.length ? `<div class="sec"><h3>History</h3><ul class="hist">${hist.map((h) => `<li>${day(h.at)} · ${esc(ST[h.status]?.label || h.status)}${h.by ? ` · ${esc(h.by)}` : ''}</li>`).join('')}</ul></div>` : ''}`);
}

function openMany() {
  sheetIds = [...checked]; sheetStatus = null;
  openSheet(`<h2>Change ${sheetIds.length} tile${sheetIds.length > 1 ? 's' : ''}</h2>
    <div class="sec"><h3>New status</h3>${statusPicker(null)}</div>
    ${truckFields(null)}
    <div class="sec"><div class="two"><label>Factory order no. (optional)<input id="s-ono"></label>
      <label id="s-rb-wrap" hidden>Ready by<input id="s-rb" type="date"></label></div></div>
    <div class="btn-row"><button class="btn brand" type="button" data-act="save-many" style="flex:1">Save</button><button class="btn" type="button" data-act="close">Cancel</button></div>`);
}

$('sheet').addEventListener('click', async (e) => {
  const p = e.target.closest('[data-pick]');
  if (p) {
    sheetStatus = p.dataset.pick;
    document.querySelectorAll('#sheet [data-pick]').forEach((b) => b.classList.toggle('on', b === p));
    $('s-rb-wrap').hidden = sheetStatus !== 'not_ready';
    if ($('s-truck')) $('s-truck').hidden = sheetStatus !== 'loaded';
    return;
  }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'close') return closeSheet();
  if (act === 'save-item') {
    const it = items.find((i) => i.id === sheetIds[0]) || pending.find((i) => i.id === sheetIds[0]);
    if ($('s-name') && !$('s-name').value.trim()) return toast('Type the tile name');
    const qty = Number($('s-qty').value), cq = Number($('s-cq').value);
    if (!(qty > 0)) return toast('Type the factory order quantity');
    const patch = { status: sheetStatus, qty, client_qty: cq >= 0 ? Math.min(cq, qty) : null, order_no: $('s-ono').value.trim() || null,
      ready_by: sheetStatus === 'not_ready' ? $('s-rb').value || null : null, note: $('s-note').value.trim() || null,
      ...($('s-name') ? { name: $('s-name').value.trim(), size: $('s-size').value.trim() || null, finish: $('s-fin').value.trim() || null } : {}),
      brand: $('s-brand').value.trim() || it.brand, kg_per_box: Number($('s-kg').value) > 0 ? Number($('s-kg').value) : it.kg_per_box };
    if (Number($('s-kg').value) > 0 && Number($('s-kg').value) !== Number(it.kg_per_box)) patch.kg_estimated = false;
    if (cq > qty) return toast('The factory order cannot be less than what the client needs');
    patch.bill_to = $('s-bill').value === firmOf(it.showroom) ? null : $('s-bill').value;
    if (!['loaded', 'received', 'delivered'].includes(sheetStatus)) patch.truck_id = null;
    const truck = await sheetTruck(it.showroom);
    if (truck === false) return;
    if (truck) patch.truck_id = truck;
    const andApprove = !!e.target.closest('[data-approve]');
    if (andApprove) patch.approved = true;
    e.target.disabled = true;
    const { error } = await db.from('loading_items').update(patch).eq('id', it.id);
    if (andApprove) apprChecked.delete(it.id);
    e.target.disabled = false;
    if (error) return toast('Could not save. Check your internet.');
    closeSheet(); await load(true); toast('Saved'); route();
  }
  if (act === 'save-new') {
    const c = findClient($('v-client').dataset.key);
    const v = (id) => $(id).value.trim();
    const stock = isStockOrder(c.order);
    const cq = Number(v('n-cq')), q = Number(v('n-qty')) || cq;
    if (!v('n-name') || !v('n-brand') || !((stock ? q : cq) > 0) || !(Number(v('n-kg')) > 0)) return toast('Fill the name, brand, boxes and weight of 1 box');
    if (q < cq) return toast('The factory order cannot be less than what the client needs');
    e.target.disabled = true;
    const { error } = await db.from('loading_items').insert({ showroom: c.room, client: stock ? null : c.name, dispatch_id: c.order?.id || null, brand: v('n-brand'), name: v('n-name'),
      size: v('n-size') || null, finish: v('n-fin') || null, qty: q, client_qty: stock ? 0 : cq, unit: 'box', kg_per_box: Number(v('n-kg')), status: $('n-st').value,
      bill_to: $('n-bill').value === firmOf(c.room) ? null : $('n-bill').value, note: c.order && !c.order.selection_id ? null : 'Added after the quotation', approved: isAdmin });
    e.target.disabled = false;
    if (error) return toast('Could not save. Check your internet.');
    await load(true); toast(isAdmin ? `${v('n-name')} added` : `${v('n-name')} added, waiting for admin approval`);
    if (e.target.dataset.more) { ['n-name', 'n-size', 'n-fin', 'n-kg', 'n-cq', 'n-qty'].forEach((id) => { if ($(id).type !== 'hidden') $(id).value = ''; }); $('n-name').focus(); renderClient(c.key); return; }
    closeSheet(); route();
    return;
  }
  if (act === 'merge-go') {
    const c = findClient($('v-client').dataset.key);
    const o = $('m-other').value && findClient($('m-other').value);
    if (!c || !o) return toast('Pick the other name');
    const parts = o.members || [o];
    const orderIds = parts.filter((x) => x.order).map((x) => x.order.id);
    const itemIds = [...items, ...pending].filter((i) => parts.some((x) => x.key === clientKey(i))).map((i) => i.id);
    if (!confirm(`Move ${itemIds.length} tile${itemIds.length === 1 ? '' : 's'} of "${o.name}" under "${c.name}"?`)) return;
    e.target.disabled = true;
    const res = await Promise.all([
      orderIds.length ? db.from('dispatch_orders').update({ client: c.name }).in('id', orderIds) : { error: null },
      itemIds.length ? db.from('loading_items').update({ client: c.name }).in('id', itemIds) : { error: null },
    ]);
    e.target.disabled = false;
    if (res.some((r) => r.error)) return toast('Could not merge. Check your internet.');
    closeSheet(); await load(true);
    const key = personKey(c); location.hash = `#/client/${encodeURIComponent(key)}`; renderClient(key);
    toast(`Merged into ${c.name}`);
    return;
  }
  if (act === 'save-order') {
    const v = (id) => $(id).value.trim();
    const stock = $('o-kind').value === 'stock';
    if (!stock && !v('o-client')) return toast("Type the client's name");
    e.target.disabled = true;
    const { data, error } = await db.from('dispatch_orders').insert({ showroom: $('o-room').value, client: stock ? `Stock order ${day(new Date().toISOString())}` : v('o-client'),
      phone: v('o-phone') || null, quote_no: v('o-ref') || null, note: [stock ? STOCK_NOTE : '', v('o-note')].filter(Boolean).join(' · ') || null }).select('id').single();
    e.target.disabled = false;
    if (error) return toast('Could not save. Check your internet.');
    closeSheet(); await load(true);
    location.hash = `#/client/d${data.id}`;
    setTimeout(() => document.querySelector('[data-act="add-tile"]')?.click(), 300);
    return;
  }
  if (act === 'items-delete-go') {
    if ($('del-word').value.trim().toUpperCase() !== 'DELETE') return toast('Type DELETE to confirm');
    const ids = delIds;
    e.target.disabled = true;
    for (let k = 0; k < ids.length; k += 200) {
      const { error } = await db.from('loading_items').delete().in('id', ids.slice(k, k + 200));
      if (error) { e.target.disabled = false; return toast('Could not delete. Check your internet.'); }
    }
    // clients and trucks with nothing left
    const left = items.filter((i) => !ids.includes(i.id));
    const emptyOrders = orders.filter((o) => !left.some((i) => i.dispatch_id === o.id)).map((o) => o.id);
    const emptyTrucks = trucks.filter((t) => !left.some((i) => i.truck_id === t.id)).map((t) => t.id);
    if (emptyOrders.length) await db.from('dispatch_orders').delete().in('id', emptyOrders);
    if (emptyTrucks.length) await db.from('loading_trucks').delete().in('id', emptyTrucks);
    ids.forEach((id) => checked.delete(id));
    closeSheet(); await load(true); toast(`${ids.length} item${ids.length > 1 ? 's' : ''} deleted`); route();
    return;
  }
  const mb = msgBlocks[e.target.closest('[data-mb]')?.dataset.mb];
  if (act === 'msg-share' && mb) return shareText(blockText(mb, 'order'));
  if (act === 'msg-pic' && mb) return blockPicture(mb, 'order');
  if (act === 'msg-placed' && mb) return openPlacedBlock(mb);
  if (act === 'msg-all') return shareText(msgBlocks.map((b) => blockText(b, 'order')).join('\n\n────────\n\n'));
  if (act === 'doc-save') return saveDoc(e.target);
  if (act === 'truck-save') {
    const tid = Number(e.target.dataset.t) || null;
    e.target.disabled = true;
    const id = await saveTruckForm(tid, roomShown === 'all' ? myRoom : roomShown);
    e.target.disabled = false;
    if (id) { closeSheet(); await load(true); toast('Truck saved'); route(); }
    return;
  }
  if (act === 'read-paste') return readPaste();
  if (act === 'apply-paste') return applyPaste(e.target);
  if (act === 'save-placed') {
    const extra = $('s-ono').value.trim() ? { order_no: $('s-ono').value.trim().toUpperCase() } : {};
    e.target.disabled = true;
    if (await setStatus(sheetIds, 'ordered', extra)) { closeSheet(); route(); }
    return;
  }
  if (act === 'remove-item') {
    const it = items.find((i) => i.id === sheetIds[0]);
    const extra = Number(it.qty) - clientQty(it);
    const when = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    const res = it.status === 'to_order' && extra <= 0 ? await db.from('loading_items').delete().eq('id', it.id)
      : await db.from('loading_items').update({ client_qty: 0, note: [it.note, `Client took this off on ${when}; now our stock`].filter(Boolean).join(' · ') }).eq('id', it.id);
    if (res.error) return toast('Could not save. Check your internet.');
    closeSheet(); await load(true); toast(it.status === 'to_order' && extra <= 0 ? 'Removed' : 'Kept as our stock'); route();
  }
  if (act === 'save-many') {
    if (!sheetStatus) return toast('Pick a status');
    const extra = {};
    if ($('s-ono').value.trim()) extra.order_no = $('s-ono').value.trim();
    if (sheetStatus === 'not_ready') extra.ready_by = $('s-rb').value || null;
    const first = items.find((i) => i.id === sheetIds[0]);
    const truck = await sheetTruck(first?.showroom || myRoom);
    if (truck === false) return;
    if (truck) extra.truck_id = truck;
    e.target.disabled = true;
    const ok = await setStatus(sheetIds, sheetStatus, extra);
    e.target.disabled = false;
    if (ok) { checked.clear(); closeSheet(); route(); }
  }
});

// ---------- clicks on the pages ----------

document.addEventListener('click', async (e) => {
  if (e.target.closest('#sheet')) return;
  const achk = e.target.closest('[data-achk], [data-agchk]');
  if (achk) {
    const ids = achk.dataset.achk ? [Number(achk.dataset.achk)] : pending.filter((i) => (clientKey(i) || `x${i.id}`) === achk.dataset.agchk).map((i) => i.id);
    ids.forEach((id) => (achk.checked ? apprChecked.add(id) : apprChecked.delete(id)));
    return renderApprovals();
  }
  const lchk = e.target.closest('[data-lchk]');
  if (lchk) { lchk.dataset.lchk.split(',').map(Number).forEach((id) => (lchk.checked ? checked.add(id) : checked.delete(id))); return renderOrders(); }
  const bchk = e.target.closest('[data-bchk], [data-btick]');
  if (bchk) {
    const b = orderBlocks()[bchk.dataset.bchk ?? bchk.dataset.btick];
    const on = bchk.dataset.bchk != null ? bchk.checked : !b.items.every((i) => checked.has(i.id));
    b.items.forEach((i) => (on ? checked.add(i.id) : checked.delete(i.id)));
    return renderOrders();
  }
  const gchk = e.target.closest('[data-gchk]');
  if (gchk) {
    filteredItems().filter((i) => (i.brand || 'No brand') === gchk.dataset.gchk).forEach((i) => (gchk.checked ? checked.add(i.id) : checked.delete(i.id)));
    return renderItems();
  }
  const chk = e.target.closest('[data-check]');
  if (chk) {
    const id = Number(chk.dataset.check);
    if (chk.checked) checked.add(id); else checked.delete(id);
    chk.closest('tr').classList.toggle('on', chk.checked);
    return renderBulk();
  }
  const go = e.target.closest('[data-go]');
  if (go && !e.target.closest('a, button, input')) { location.hash = go.dataset.go; return; }
  const row = e.target.closest('tr[data-item]');
  if (row && !e.target.closest('td.chk, [data-act]')) return openItem(Number(row.dataset.item));
  const bulk = e.target.closest('[data-bulk]');
  if (bulk) { bulk.disabled = true; if (await setStatus([...checked], bulk.dataset.bulk)) { checked.clear(); route(); } return; }
  if (e.target.closest('[data-act="bulk-load"]')) { openMany(); sheetStatus = 'loaded'; document.querySelector('#sheet [data-pick="loaded"]')?.classList.add('on'); $('s-truck').hidden = false; return; }
  const tf = e.target.closest('[data-tf]');
  if (tf) { truckFilter = tf.dataset.tf; return renderTrucks(); }
  const is = e.target.closest('[data-is]');
  if (is) { itemStatus = is.dataset.is; return renderItems(); }
  const om = e.target.closest('[data-om]');
  if (om) { checked.clear(); orderMode = om.dataset.om; history.replaceState(null, '', `#/orders/${orderMode}`); return renderOrders(); }
  const cf = e.target.closest('[data-cf]');
  if (cf) { clientFilter = cf.dataset.cf; history.replaceState(null, '', `#/clients/${clientFilter}`); return renderClients(); }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'refresh') { await load(true); route(); }
  const onItems = !$('v-items').hidden;
  if (act === 'tick-all') {
    const list = filteredItems();
    const all = list.every((i) => checked.has(i.id));
    list.forEach((i) => (all ? checked.delete(i.id) : checked.add(i.id)));
    return renderItems();
  }
  if (act === 'check-all') {
    if (onItems) {
      const list = filteredItems();
      if (e.target.checked) list.forEach((i) => checked.add(i.id)); else list.forEach((i) => checked.delete(i.id));
      return renderItems();
    }
    const c = findClient($('v-client').dataset.key);
    if (e.target.checked) c.items.forEach((i) => checked.add(i.id)); else checked.clear();
    renderClient(c.key);
  }
  if (act === 'uncheck') { checked.clear(); if (onItems) renderItems(); else if (!$('v-orders').hidden) renderOrders(); else renderClient($('v-client').dataset.key); }
  if (act === 'bulk-msg') { openMessages(items.filter((i) => checked.has(i.id))); return; }
  const gm = e.target.closest('[data-gmsg]')?.dataset.gmsg;
  if (act === 'group-msg') { openMessages(filteredItems().filter((i) => (i.brand || 'No brand') === gm && i.status === 'to_order')); return; }
  if (act === 'bulk-delete') { openDelete(items.filter((i) => checked.has(i.id)).map((i) => i.id), 'ticked'); return; }
  if (act === 'bulk-more') openMany();
  if (act === 'close-client') {
    const c = findClient($('v-client').dataset.key);
    const ids = c.members ? c.members.filter((x) => x.order).map((x) => x.order.id) : [c.order.id];
    const { error } = await db.from('dispatch_orders').update({ status: c.order.status === 'done' ? 'open' : 'done' }).in('id', ids);
    if (error) return toast('Could not save. Check your internet.');
    await load(true); renderClient(c.key); toast(c.order.status === 'done' ? 'Opened again' : 'Client marked done');
  }
  if (act === 'merge-client') {
    const c = findClient($('v-client').dataset.key);
    const others = people().filter((x) => x.room === c.room && !isStockOrder(x.order) && normName(x.name) !== normName(c.name)).sort((a, b) => a.name.localeCompare(b.name));
    if (!others.length) return toast('No other client in this showroom to merge with');
    openSheet(`<h2>Merge into ${esc(c.name)}</h2><p class="muted">If the same client's order was made under another name, pick that name. All its orders and tiles move under <b>${esc(c.name)}</b>, and the two are shown as one client.</p>
      <label>The other name<select id="m-other"><option value="">Pick a client…</option>${others.map((x) => `<option value="${esc(x.key)}">${esc(x.name)} · ${x.items.length} tile${x.items.length === 1 ? '' : 's'}${x.order?.quote_no ? ` · ${esc(x.order.quote_no)}` : ''}</option>`).join('')}</select></label>
      <div class="btn-row"><button class="btn brand" type="button" data-act="merge-go" style="flex:1">Merge</button><button class="btn" type="button" data-act="close">Cancel</button></div>`);
    return;
  }
  if (act === 'status-doc') openStatusDoc();
  if (act === 'appr-ticked') return approve([...apprChecked]);
  if (act === 'appr-clear') { apprChecked.clear(); return renderApprovals(); }
  if (act === 'rej-ticked') {
    const ids = [...apprChecked];
    if (!ids.length || !confirm(`Reject ${ids.length} tile${ids.length > 1 ? 's' : ''}? They will be removed from DispatchDesk.`)) return;
    const { error } = await db.from('loading_items').delete().in('id', ids);
    if (error) return toast('Could not save. Check your internet.');
    apprChecked.clear(); await load(true); toast(`${ids.length} rejected`); route(); return;
  }
  if (act === 'appr-all') return approve(pending.filter((i) => roomShown === 'all' || i.showroom === roomShown).map((i) => i.id));
  if (act === 'appr-group') { const g = e.target.closest('[data-g]').dataset.g; return approve(pending.filter((i) => (clientKey(i) || `x${i.id}`) === g).map((i) => i.id)); }
  if (act === 'edit-tile') { openItem(Number(e.target.closest('[data-i]').dataset.i)); setTimeout(() => $('s-name')?.focus(), 50); return; }
  if (act === 'appr-edit') return openItem(Number(e.target.closest('[data-i]').dataset.i));
  if (act === 'appr-one') return approve([Number(e.target.closest('[data-i]').dataset.i)]);
  if (act === 'appr-no') {
    const it = pending.find((i) => i.id === Number(e.target.closest('[data-i]').dataset.i));
    if (!it || !confirm(`Reject ${it.name} (${qtyText(it.qty, it.unit)})? It will be removed from DispatchDesk.`)) return;
    const { error } = await db.from('loading_items').delete().eq('id', it.id);
    if (error) return toast('Could not save. Check your internet.');
    await load(true); toast('Rejected'); route(); return;
  }
  if (act === 'new-order' || act === 'another-order') {
    const c0 = act === 'another-order' ? findClient($('v-client').dataset.key) : null;
    const room = c0 ? c0.room : roomShown === 'all' ? myRoom : roomShown;
    const names = [...new Set(people().filter((x) => !isStockOrder(x.order)).map((x) => x.name.trim()))].sort();
    openSheet(`<h2>${c0 ? `Another order for ${esc(c0.name)}` : 'New order'}</h2><p class="muted">${c0 ? 'A new order for the same client. It stays separate, and each order page links to the others.' : 'For a stock order, an extra order, or a client whose quotation was not made in SalesDesk. Pick an existing client name to link it to their other orders.'} Next you add the tiles.</p>
      <label>What is it?<select id="o-kind"><option value="client">Order for a client</option><option value="stock">Stock order (for our godown)</option></select></label>
      <div id="o-cl"><div class="two"><label>Client name<input id="o-client" list="o-names" autocomplete="off" value="${esc(c0?.name || '')}" placeholder="type or pick an existing client"></label><label>Phone (optional)<input id="o-phone" type="tel" inputmode="tel" autocomplete="off" value="${esc(c0?.order?.phone || '')}"></label></div>
        <datalist id="o-names">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist></div>
      <div class="two"><label>Showroom<select id="o-room">${Object.entries(ROOMS).map(([k, r]) => `<option value="${k}"${k === room ? ' selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>
        <label>Bill / ref no. (optional)<input id="o-ref" autocomplete="off"></label></div>
      <label>Note (optional)<input id="o-note" autocomplete="off"></label>
      <div class="btn-row"><button class="btn brand" type="button" data-act="save-order" style="flex:1">Next: add tiles</button><button class="btn" type="button" data-act="close">Cancel</button></div>`);
    $('o-kind').addEventListener('change', (ev) => { $('o-cl').hidden = ev.target.value === 'stock'; });
  }
  if (act === 'add-tile') {
    const c = findClient($('v-client').dataset.key);
    const stock = isStockOrder(c.order);
    openSheet(`<h2>Add a tile for ${esc(c.name)}</h2><p class="muted">${c.order && !c.order.selection_id ? 'Add each tile of this order. Tap "Add and next" to keep adding.'
      : 'For a tile the client added after the quotation. You can also change the quotation in SalesDesk and tap "Send changes to DispatchDesk".'}</p>
      <label>Tile name<input id="n-name" autocomplete="off"></label>
      <div class="two"><label>Brand<input id="n-brand" autocomplete="off"></label><label>Size<input id="n-size" placeholder="e.g. 600x1200 mm" autocomplete="off"></label></div>
      <div class="two"><label>Finish<input id="n-fin" placeholder="e.g. Glossy" autocomplete="off"></label><label>Weight of 1 box, kg<input id="n-kg" type="number" inputmode="decimal"></label></div>
      ${stock ? '<label>Boxes to order<input id="n-qty" type="number" inputmode="decimal"></label><input id="n-cq" type="hidden" value="0">'
        : '<div class="two"><label>Client needs (box)<input id="n-cq" type="number" inputmode="decimal"></label><label>Factory order (box)<input id="n-qty" type="number" inputmode="decimal" placeholder="same"></label></div>'}
      <div class="two"><label>Order under<select id="n-bill">${Object.entries(FIRMS).map(([k, n]) => `<option value="${k}"${k === firmOf(c.room) ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <label>Status<select id="n-st"><option value="to_order">To order</option><option value="ordered">Order placed</option><option value="ready">Ready at factory</option>${stock ? '' : '<option value="in_stock">In our stock</option>'}</select></label></div>
      <div class="btn-row"><button class="btn brand" type="button" data-act="save-new" style="flex:1">Add</button>${c.order && !c.order.selection_id ? '<button class="btn" type="button" data-act="save-new" data-more="1" style="flex:1">Add and next</button>' : ''}<button class="btn" type="button" data-act="close">Cancel</button></div>`);
  }
  if (act === 'paste') openPaste();
  if (act === 'doc-read') openDocRead();
  const tid = Number(e.target.closest('[data-t]')?.dataset.t);
  const tr = trucks.find((x) => x.id === tid);
  if (act === 'truck-new') openSheet(`<h2>New truck</h2>${truckForm({})}<div class="btn-row"><button class="btn brand" type="button" data-act="truck-save" style="flex:1">Save</button><button class="btn" type="button" data-act="close">Cancel</button></div>`);
  if (act === 'truck-edit' && tr) { openSheet(`<h2>Truck ${esc(tr.truck_no)}</h2>${truckForm(tr)}<div class="btn-row"><button class="btn brand" type="button" data-act="truck-save" data-t="${tr.id}" style="flex:1">Save</button><button class="btn" type="button" data-act="close">Cancel</button></div>`); }
  if (act === 'truck-share' && tr) shareText(truckTextMsg(tr));
  if (act === 'truck-pic' && tr) truckPicture(tr);
  if (act === 'truck-reached' && tr) truckReached(tr.id);
  if (act === 'items-delete') { if (checked.size) openDelete(items.filter((i) => checked.has(i.id)).map((i) => i.id), 'ticked'); else openDelete(filteredItems().map((i) => i.id), 'shown in the list'); return; }
  if (act === 'items-doc') makeItemsDoc(e.target.closest('[data-act]').dataset.kind);
  if (act === 'share-all') shareText(orderBlocks().map(blockText).join('\n\n────────\n\n'));
  const bi = e.target.closest('[data-b]')?.dataset.b;
  if (act === 'share-block') shareText(blockText(orderBlocks()[bi]));
  if (act === 'pic-block') blockPicture(orderBlocks()[bi]);
  if (act === 'placed-block') openPlaced(bi);
  if (act === 'truck-block') { checked.clear(); orderBlocks()[bi].items.forEach((i) => checked.add(i.id)); openMany(); sheetStatus = 'loaded'; document.querySelector('#sheet [data-pick="loaded"]')?.classList.add('on'); $('s-truck').hidden = false; }
  if (act === 'ready-block') { const b = orderBlocks()[bi]; if (await setStatus(b.items.map((i) => i.id), 'ready')) route(); }
  if (act === 'ready-doc') makeReadyDoc(e.target.closest('[data-act]').dataset.kind);
  if (act === 'make-status') makeStatusDoc(e.target.closest('[data-act]').dataset.kind);
});

// delete items for good (admins only): the ones shown in the list, or the ticked ones
let delIds = [];
function openDelete(ids, which) {
  if (!ids.length) return;
  delIds = ids;
  const n = ids.length, s = n > 1 ? 's' : '';
  openSheet(`<h2>Delete ${n} item${s}?</h2>
    <p class="note-box">This removes the ${n} item${s} ${which}, for good. Clients left with no tiles and trucks left empty are removed too. Quotations in SalesDesk are not touched.</p>
    <label>Type DELETE to confirm<input id="del-word" autocomplete="off" autocapitalize="characters"></label>
    <div class="btn-row"><button class="btn danger" type="button" data-act="items-delete-go" style="flex:1">Delete</button><button class="btn" type="button" data-act="close">Cancel</button></div>`);
}

// ---------- admin approval (Kirti 2026-12-18): new tiles wait here until an admin approves them ----------
const apprChecked = new Set();
function renderApprovals() {
  for (const id of [...apprChecked]) if (!pending.some((i) => i.id === id)) apprChecked.delete(id);
  const list = pending.filter((i) => roomShown === 'all' || i.showroom === roomShown);
  const groups = new Map();
  for (const it of list) {
    const k = clientKey(it) || `x${it.id}`;
    const o = orders.find((x) => `d${x.id}` === k);
    if (!groups.has(k)) groups.set(k, { key: k, name: o?.client || it.client || 'Our stock', o, items: [] });
    groups.get(k).items.push(it);
  }
  $('v-approve').innerHTML = `
    <div class="card"><div class="page-h"><div class="icon-sq" style="background:#b54708">&#10003;</div>
      <div class="grow"><div class="eyebrow">Approvals · ${esc(roomShown === 'all' ? 'All showrooms' : ROOMS[roomShown].name)}</div><h1>Waiting for admin approval</h1></div>
      ${isAdmin && list.length ? `<div class="btn-row"><button class="btn brand" type="button" data-act="appr-all">&#10003; Approve all ${list.length}</button></div>` : ''}</div>
      <p class="muted" style="margin:10px 16px">Tiles sent from SalesDesk or added here come to this page first. They join the dispatch lists only after an admin approves them.${isAdmin ? '' : ' Only an admin can approve.'}</p></div>
    ${groups.size ? [...groups.values()].map((g) => `<div class="card">
      <div class="card-h"><div class="grow"><b>${esc(g.name)}</b> ${roomBadge(g.items[0].showroom)}<span class="sub">${[g.o?.quote_no && `${g.o.selection_id ? 'Quote' : 'Ref'} ${esc(g.o.quote_no)}`, g.o && (g.o.selection_id ? 'from SalesDesk' : 'made in DispatchDesk'), `${g.items.length} tile${g.items.length > 1 ? 's' : ''}`, esc(totals(g.items).text)].filter(Boolean).join(' · ')}</span></div>
        ${isAdmin ? `<button class="btn small brand" type="button" data-act="appr-group" data-g="${esc(g.key)}">&#10003; Approve all</button>` : ''}</div>
      <table class="tbl stack${isAdmin ? '' : ' nochk'}"><thead><tr>${isAdmin ? `<th class="chk"><input type="checkbox" data-agchk="${esc(g.key)}"${g.items.every((i) => apprChecked.has(i.id)) ? ' checked' : ''} aria-label="Tick all"></th>` : ''}<th>Tile</th><th>Firm</th><th class="r">Qty</th><th>Will be</th>${isAdmin ? '<th></th>' : ''}</tr></thead><tbody>
      ${g.items.map((it) => `<tr class="${apprChecked.has(it.id) ? 'on' : ''}">${isAdmin ? `<td class="chk"><input type="checkbox" data-achk="${it.id}"${apprChecked.has(it.id) ? ' checked' : ''} aria-label="Select"></td>` : ''}<td><b>${esc(it.name)}</b><span class="sub">${esc([it.brand, sizeText(it.size), it.finish].filter(Boolean).join(' · '))}</span></td>
        <td data-l="Firm">${esc(FIRMS[billTo(it)])}</td><td class="r" data-l="Qty">${qtyText(it.qty, it.unit)}${it.client && Number(it.qty) > clientQty(it) ? `<span class="sub">client ${num(clientQty(it))}</span>` : ''}</td>
        <td>${pill(it.status)}${it.note ? `<span class="sub">${esc(it.note)}</span>` : ''}</td>
        ${isAdmin ? `<td class="r"><button class="btn small brand" type="button" data-act="appr-one" data-i="${it.id}">Approve</button> <button class="btn small" type="button" data-act="appr-edit" data-i="${it.id}">Edit</button> <button class="btn small danger" type="button" data-act="appr-no" data-i="${it.id}">Reject</button></td>` : ''}</tr>`).join('')}
      </tbody></table></div>`).join('') : '<div class="card"><p class="empty">Nothing is waiting for approval.</p></div>'}
    ${isAdmin && apprChecked.size ? `<div class="bulk"><b>${apprChecked.size} selected</b>
      <button class="btn small brand" type="button" data-act="appr-ticked">&#10003; Approve</button>
      <button class="btn small danger" type="button" data-act="rej-ticked">Reject</button>
      <button class="btn small" type="button" data-act="appr-clear">Clear</button></div>` : ''}`;
}
async function approve(ids) {
  if (!ids.length) return;
  const { error } = await db.from('loading_items').update({ approved: true }).in('id', ids);
  if (error) return toast('Could not save. Check your internet.');
  ids.forEach((id) => apprChecked.delete(id));
  await load(true); toast(`${ids.length} tile${ids.length > 1 ? 's' : ''} approved`); route();
}

// ---------- orders: brand-wise lists per billing firm, to order and to check ----------

let orderMode = 'order';          // 'order' = still to order, 'check' = ordered, ask the factory
// Kirti 2026-12-16: tabs To order -> Order placed (under production) -> Ready to load
const ORDER_MODES = { order: { ids: ['to_order'], label: 'To order' }, check: { ids: ['ordered', 'not_ready'], label: 'Order placed (under production)' },
  ready: { ids: ['ready', 'pending'], label: 'Ready to load' } };

// sizes as the factory writes them: small side first, in mm
function sizeMm(s) {
  const t = (s || '').toLowerCase();
  const m = /([\d.]+)\s*[x*×]\s*([\d.]+)/.exec(t);
  if (!m) return s || '';
  let [a, b] = [Number(m[1]), Number(m[2])];
  const big = Math.max(a, b);
  const k = /cm/.test(t) ? 10 : /mm/.test(t) || big >= 100 ? 1 : big <= 10 && !/"|inch/.test(t) ? 300 : 25;
  [a, b] = [a * k, b * k].map((v) => Math.round(v)).sort((x, y) => x - y);
  return `${a}x${b} mm`;
}
// one line per tile for the factory: same tile, size and finish added up, no client names
function factoryLines(its) {
  const m = new Map();
  for (const it of its) {
    const k = [it.name.trim().toLowerCase(), sizeMm(it.size), (it.finish || '').toLowerCase(), it.unit].join('|');
    if (!m.has(k)) m.set(k, { name: it.name.trim(), size: sizeMm(it.size), finish: it.finish || '', unit: it.unit, qty: 0, kg: 0, orders: new Set(), items: [] });
    const l = m.get(k);
    l.qty += Number(it.qty) || 0; l.kg += kgOf(it) || 0; l.items.push(it);
    if (it.order_no) l.orders.add(it.order_no);
  }
  return [...m.values()];
}
function orderBlocks() { return blocksOf(shownItems().filter((i) => ORDER_MODES[orderMode].ids.includes(i.status))); }
// one block per billing firm and brand: one message for each factory
function blocksOf(its) {
  const blocks = [];
  for (const firm of Object.keys(FIRMS)) {
    for (const [brand, list] of groupBy(its.filter((i) => billTo(i) === firm), (i) => i.brand || 'No brand')) blocks.push({ firm, brand, items: list, lines: factoryLines(list) });
  }
  return blocks;
}
function blockText(b, mode = orderMode) {
  const orderMode = mode;
  const t = totals(b.items);
  const head = orderMode === 'order' ? `*ORDER: ${b.brand}*` : orderMode === 'ready' ? `*READY TO LOAD: ${b.brand}*` : `*PLEASE CHECK STATUS: ${b.brand}*`;
  return [head, `Bill to: *${FIRMS[b.firm]}*`, `Date: ${today()}`, '',
    ...b.lines.map((l, i) => `${i + 1}. ${l.name}  ${[l.size, l.finish].filter(Boolean).join(' ')}  -  ${qtyText(l.qty, l.unit)}${orderMode === 'check' && l.orders.size ? `  (order ${[...l.orders].join(', ')})` : ''}`),
    '', `Total: ${t.text}${t.kg ? ` (about ${weightText(t.kg)})` : ''}`,
    orderMode === 'check' ? 'Please reply for each tile: ready, or not ready with the date.' : ''].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n').trim();
}
function shareText(text) {
  if (navigator.share && /Android|iPhone|iPad/i.test(navigator.userAgent)) return navigator.share({ text }).catch(() => {});
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
}

function renderOrders() {
  const blocks = orderBlocks();
  const all = totals(blocks.flatMap((b) => b.items));
  $('v-orders').innerHTML = `
    <div class="card"><div class="page-h"><div class="icon-sq" style="background:#5a1ba9">&#9998;</div>
      <div class="grow"><div class="eyebrow">Orders · ${esc(roomShown === 'all' ? 'All showrooms' : ROOMS[roomShown].name)}</div><h1>${esc(ORDER_MODES[orderMode].label)}</h1></div>
      <div class="btn-row"><button class="btn brand" type="button" data-act="paste">&#10227; Update from WhatsApp</button></div></div>
      <div class="toolbar"><div class="seg">${Object.entries(ORDER_MODES).map(([k, m]) => `<button type="button" data-om="${k}" class="${k === orderMode ? 'on' : ''}">${esc(m.label)} (${new Set(shownItems().filter((i) => m.ids.includes(i.status)).map((i) => `${billTo(i)}|${i.brand}`)).size})</button>`).join('')}</div>
        ${blocks.length ? `<button class="btn small" type="button" data-act="share-all">Send all to WhatsApp group</button>` : ''}</div>
      <p class="muted" style="margin:10px 16px">${orderMode === 'order' ? 'One list for each brand and billing firm, with no client names. Send it to your team group or the factory, then tap "Order placed".'
        : orderMode === 'ready' ? 'Tiles ready at the factory, brand-wise. When they are loaded, tick them (or tap "On a truck…") and add the truck.'
        : 'Order placed, still under production. Send the list to ask the factory, then paste the reply, or tick the tiles that are ready.'}</p></div>
    ${blocks.length ? `<div class="total-bar"><span>Total</span><b>${esc(all.text)}</b><span class="weight">${all.kg ? `about ${weightText(all.kg)}` : ''}</span><span class="muted">${blocks.length} list${blocks.length > 1 ? 's' : ''}</span></div>` : ''}
    ${blocks.length ? blocks.map((b, bi) => { const t = totals(b.items); return `<div class="card bgroup">
      <div class="card-h"><div class="grow"><b>${esc(b.brand)}</b><span class="sub">Bill to <b>${esc(FIRMS[b.firm])}</b> · ${b.lines.length} tile${b.lines.length > 1 ? 's' : ''} · <button class="linkbtn" type="button" data-btick="${bi}">${b.items.every((i) => checked.has(i.id)) ? 'Untick all' : 'Tick all'}</button></span></div><span>${esc(t.text)}</span><span class="weight">${t.kg ? weightText(t.kg) : ''}</span></div>
      <table class="tbl stack"><thead><tr><th class="chk"><input type="checkbox" data-bchk="${bi}"${b.items.every((i) => checked.has(i.id)) ? ' checked' : ''} aria-label="Tick all ${esc(b.brand)}"></th><th>Tile</th><th>For</th><th class="r">Qty</th>${orderMode !== 'order' ? '<th>Status</th>' : ''}</tr></thead><tbody>
      ${b.lines.map((l) => { const on = l.items.every((i) => checked.has(i.id)); return `<tr class="${l.items.length === 1 ? 'click' : ''}${on ? ' on' : ''}"${l.items.length === 1 ? ` data-item="${l.items[0].id}"` : ''}><td class="chk"><input type="checkbox" data-lchk="${l.items.map((i) => i.id).join(',')}"${on ? ' checked' : ''} aria-label="Select"></td><td><b>${esc(l.name)}</b><span class="sub">${esc([l.size, l.finish].filter(Boolean).join(' · '))}</span></td>
        <td data-l="For">${esc([...new Set(l.items.map((i) => i.client || 'Our stock'))].join(', '))}</td><td class="r" data-l="Qty">${qtyText(l.qty, l.unit)}</td>
        ${orderMode !== 'order' ? `<td>${[...new Set(l.items.map((i) => i.status))].map((st) => pill(st)).join(' ')}${l.orders.size ? `<span class="sub">Order ${esc([...l.orders].join(', '))}</span>` : ''}</td>` : ''}</tr>`; }).join('')}
      </tbody></table>
      <div class="card-b btn-row"><button class="btn small brand" type="button" data-act="share-block" data-b="${bi}">WhatsApp</button>
        <button class="btn small" type="button" data-act="pic-block" data-b="${bi}">Picture</button>
        ${orderMode === 'order' ? `<button class="btn small" type="button" data-act="placed-block" data-b="${bi}">&#10003; Order placed</button>`
          : orderMode === 'ready' ? `<button class="btn small" type="button" data-act="truck-block" data-b="${bi}">&#9951; On a truck…</button>`
          : `<button class="btn small" type="button" data-act="ready-block" data-b="${bi}">&#10003; All ready</button>`}</div></div>`; }).join('')
      : `<div class="card"><p class="empty">${orderMode === 'order' ? 'Nothing left to order.' : orderMode === 'ready' ? 'Nothing ready to load.' : 'Nothing waiting at the factories.'}</p></div>`}
    <div id="bulk" class="bulk" hidden></div>`;
  renderBulk();
}

async function blockPicture(b, mode = orderMode) {
  const orderMode = mode;
  toast('Making it…');
  const t = totals(b.items);
  const pages = await drawPages({
    room: b.firm, title: `${orderMode === 'order' ? 'Order' : orderMode === 'ready' ? 'Ready to load' : 'Status check'}: ${b.brand}`,
    lines: [{ text: `Bill to: ${FIRMS[b.firm]}`, bold: true, size: 28 }, { text: `${today()}   ·   Total ${t.text}${t.kg ? `   ·   about ${weightText(t.kg)}` : ''}`, color: '#5c5c5c' }],
    cols: [{ h: 'No.', w: 70 }, { h: 'Tile', w: 560 }, { h: 'Size', w: 260 }, { h: 'Qty', w: 210, align: 'r' }],
    rows: b.lines.map((l, i) => ({ cells: [String(i + 1), [l.name, l.finish], l.size, qtyText(l.qty, l.unit)] })),
    foot: `${FIRMS[b.firm]} · ${today()}`,
  });
  await deliver(pages, fileName(`${b.brand}-${FIRMS[b.firm]}-${orderMode}-${today()}`), 'png');
}

function openPlaced(bi) { openPlacedBlock(orderBlocks()[bi]); }
function openPlacedBlock(b) {
  sheetIds = b.items.map((i) => i.id);
  openSheet(`<h2>Order placed: ${esc(b.brand)}</h2><p class="muted">${b.lines.length} tile${b.lines.length > 1 ? 's' : ''}, bill to ${esc(FIRMS[b.firm])}.</p>
    <label>Factory order no. (optional)<input id="s-ono" placeholder="e.g. SOP05151"></label>
    <div class="btn-row"><button class="btn brand" type="button" data-act="save-placed" style="flex:1">Mark order placed</button><button class="btn" type="button" data-act="close">Cancel</button></div>`);
}

// factory order messages for chosen items (All items): one message per brand and billing firm
let msgBlocks = [];
function openMessages(its) {
  msgBlocks = blocksOf(its);
  if (!msgBlocks.length) return toast('Tick some tiles first');
  const other = its.filter((i) => i.status !== 'to_order').length;
  openSheet(`<h2>Factory order messages</h2>
    <p class="muted">${msgBlocks.length} message${msgBlocks.length > 1 ? 's' : ''}, one for each brand${Object.keys(FIRMS).length > 1 ? ' and billing firm' : ''}. No client names. Send each one, then tap "Order placed".</p>
    ${other ? `<p class="note-box">${other} of the ticked tile${other > 1 ? 's are' : ' is'} not "To order" (already ordered, ready or in stock). ${other > 1 ? 'They are' : 'It is'} in the messages too.</p>` : ''}
    ${msgBlocks.map((b, i) => { const t = totals(b.items); return `<div class="sec msg-b"><h3>${esc(b.brand)} <span class="muted">· bill to ${esc(FIRMS[b.firm])} · ${b.lines.length} tile${b.lines.length > 1 ? 's' : ''} · ${esc(t.text)}</span></h3>
      <pre class="msg-text">${esc(blockText(b, 'order'))}</pre>
      <div class="btn-row"><button class="btn small brand" type="button" data-act="msg-share" data-mb="${i}">Send on WhatsApp</button>
        <button class="btn small" type="button" data-act="msg-pic" data-mb="${i}">Picture</button>
        <button class="btn small" type="button" data-act="msg-placed" data-mb="${i}">&#10003; Order placed</button></div></div>`; }).join('')}
    <div class="btn-row">${msgBlocks.length > 1 ? '<button class="btn" type="button" data-act="msg-all" style="flex:1">Send all in one WhatsApp message</button>' : ''}<button class="btn" type="button" data-act="close">Close</button></div>`);
}

// ---------- reading the team's WhatsApp message ----------

const WORD_FIX = { gloss: 'glossy', matt: 'matt', mat: 'matt' };
function words(s) { return (s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 1 || /\d/.test(w)).map((w) => WORD_FIX[w] || w); }
// status said on a line ("ready", "not ready by 20 Dec", "loaded", "order placed SOP123")
function lineStatus(text) {
  const t = text.toLowerCase();
  if (/not\s*ready|n\.?\s*r\b|under\s*production|in\s*production|pending|not\s*available|na\b|nahi|nhi|baki/.test(t)) return 'not_ready';
  if (/loaded|dispatch|lod(e|ed)|gaadi|truck/.test(t)) return 'loaded';
  if (/ready|rdy|done|available|taiyar|tayar|✅|ok\b/.test(t)) return 'ready';
  if (/order\s*(placed|done|booked)|ordered|booked|placed/.test(t)) return 'ordered';
  return null;
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function lineDate(text) {
  const t = text.toLowerCase();
  let m = /(\d{1,2})\s*(?:st|nd|rd|th)?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.exec(t);
  let d, mo;
  if (m) { d = Number(m[1]); mo = MONTHS.indexOf(m[2]); }
  else if ((m = /\b(\d{1,2})[./-](\d{1,2})(?:[./-]\d{2,4})?\b/.exec(t))) { d = Number(m[1]); mo = Number(m[2]) - 1; }
  if (d == null || mo < 0 || mo > 11 || d < 1 || d > 31) return null;
  const now = new Date(); let y = now.getFullYear();
  if (mo < now.getMonth() - 6) y++;
  return `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
function lineQty(text, name) {
  const nameNums = new Set(name.match(/\d+/g) || []);
  const t = text.toLowerCase()
    .replace(/\d+(?:\.\d+)?\s*[x*×]\s*\d+(?:\.\d+)?\s*(mm|cm)?/g, ' ')                       // sizes
    .replace(/\b\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?\b/g, ' ')                                   // dates 20/12
    .replace(/\d{1,2}\s*(st|nd|rd|th)?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*/g, ' ')
    .replace(/\b(so|sop|do)[\s/-]*\d[\w/-]*/g, ' ')                                             // order numbers
    .replace(/\d+\s*mm\b/g, ' ');
  const all = [...t.matchAll(/(\d+(?:\.\d+)?)\s*(box(?:es)?|bx|ctn|cartons?)?/g)].filter((x) => !nameNums.has(x[1]));
  const pick = all.find((x) => x[2]) || all[all.length - 1];
  return pick && Number(pick[1]) > 0 ? Number(pick[1]) : null;
}
// the open tiles a line most likely means; brand from the line or from a heading line above it
function matchLine(text, brandHint, pool, firmHint) {
  const w = new Set(words(text));
  let best = [];
  for (const it of pool) {
    const nw = words(it.name);
    if (!nw.length) continue;
    const hit = nw.filter((x) => w.has(x) || [...w].some((y) => y.length > 3 && (y.startsWith(x) || x.startsWith(y)))).length;
    if (!hit) continue;
    let score = hit / nw.length;
    const bw = words(it.brand);
    if (bw.some((x) => w.has(x))) score += 0.3; else if (brandHint && bw.includes(brandHint)) score += 0.15;
    if (sizeMm(it.size) && words(sizeMm(it.size).replace(' mm', '')).some((x) => w.has(x))) score += 0.1;
    if (firmHint && billTo(it) === firmHint) score += 0.2;              // the DO is billed to this firm
    if (['ordered', 'not_ready'].includes(it.status)) score += 0.05;   // already with the factory
    best.push({ it, score });
  }
  return best.filter((b) => b.score >= 0.5).sort((a, b) => b.score - a.score).slice(0, 6);
}

let pasteRows = [];
function openPaste() {
  fromPicture = false;
  openSheet(`<h2>Update tiles from WhatsApp</h2>
    <p class="muted">Choose a picture of the order status (from the factory or your team), or copy a WhatsApp message and paste it below. The app finds each tile and shows what will change.</p>
    <label class="btn wide p-pic">&#128247; Update from a picture<input id="p-img" type="file" accept="image/*" multiple hidden></label>
    <p id="p-ocr" class="muted p-note"></p>
    <textarea id="p-text" rows="8" placeholder="e.g.&#10;Itaca ready: Calacatta Gold 30 box, Statuario Venato 40 box&#10;Inlay 5068 not ready, by 20 Dec"></textarea>
    <div class="btn-row" style="margin-top:8px"><button class="btn brand" type="button" data-act="read-paste" style="flex:1">Read the message</button><button class="btn" type="button" data-act="close">Cancel</button></div>
    <div id="p-out"></div>`);
}
// ---------- reading a DO / ready-list picture on the phone (Tesseract, free; same reader as SalesDesk) ----------

let ocrWorker = null;
async function ocr(canvas, onPart) {
  if (!ocrWorker) {
    if (!window.Tesseract) {
      await new Promise((ok, fail) => {
        const sc = document.createElement('script');
        sc.src = '../vendor/tesseract/tesseract.min.js';
        sc.onload = ok;
        sc.onerror = () => fail(new Error('load'));
        document.head.appendChild(sc);
      });
    }
    const here = (p) => new URL(p, location.href).href;
    ocrWorker = await Tesseract.createWorker('eng', 1, {
      workerPath: here('../vendor/tesseract/worker.min.js'), corePath: here('../vendor/tesseract/'), langPath: here('../vendor/tesseract'),
      gzip: true, logger: (m) => { if (m.status === 'recognizing text' && onPart) onPart(m.progress); },
    });
    await ocrWorker.setParameters({ tessedit_pageseg_mode: '4' });     // keeps each table row on one line
  }
  const { data } = await ocrWorker.recognize(canvas);
  return data.text || '';
}
// a photo made big enough and grey, which the reader handles best
async function photoCanvas(file) {
  const url = URL.createObjectURL(file);
  const im = await img(url);
  URL.revokeObjectURL(url);
  if (!im) throw new Error('picture');
  const k = Math.min(3, 2400 / Math.max(im.width, im.height));
  const c = document.createElement('canvas');
  c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.filter = 'grayscale(1)';
  g.drawImage(im, 0, 0, c.width, c.height);
  g.filter = 'none';
  // factory reports are tables: their ruled lines confuse the reader, so long straight dark lines are rubbed out
  const d = g.getImageData(0, 0, c.width, c.height), px = d.data, W = c.width, H = c.height;
  const dark = (x, y) => px[(y * W + x) * 4] < 140;
  const kill = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) { let run = 0; for (let x = 0; x <= W; x++) { if (x < W && dark(x, y)) run++; else { if (run > W * 0.12) for (let i = x - run; i < x; i++) kill[y * W + i] = 1; run = 0; } } }
  for (let x = 0; x < W; x++) { let run = 0; for (let y = 0; y <= H; y++) { if (y < H && dark(x, y)) run++; else { if (run > Math.max(40, H * 0.05)) for (let i = y - run; i < y; i++) kill[i * W + x] = 1; run = 0; } } }
  for (let i = 0; i < W * H; i++) if (kill[i]) px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = 255;
  g.putImageData(d, 0, 0);
  return c;
}
let fromPicture = false;      // lines read from a DO with no status word count as ready
async function readPictures(files) {
  const out = $('p-ocr');
  let text = '';
  try {
    for (const [i, f] of [...files].entries()) {
      out.textContent = `Reading picture ${i + 1} of ${files.length}… (first time takes up to a minute)`;
      text += '\n' + await ocr(await photoCanvas(f), (p) => (out.textContent = `Reading picture ${i + 1} of ${files.length}… ${Math.round(p * 100)}%`));
    }
  } catch {
    out.textContent = 'Could not read the picture. Check your internet and try again.';
    return;
  }
  $('p-text').value = ($('p-text').value + '\n' + text).trim();
  fromPicture = true;
  out.textContent = 'Picture read. Lines without "not ready" are taken as ready. Check the list below.';
  readPaste();
}
$('sheet').addEventListener('change', (e) => { if (e.target.id === 'p-img' && e.target.files.length) readPictures(e.target.files); });

function readPaste() {
  const pool = shownItems().filter((i) => !['delivered', 'received', 'in_stock'].includes(i.status));
  const brands = [...new Set(pool.map((i) => words(i.brand)[0]).filter(Boolean))];
  let brandHint = null, statusHint = null;
  const all = $('p-text').value.toLowerCase();
  const firmHint = /k\.?\s*p\.?\s*enter/.test(all) ? 'kp' : /garg\s*(&|and|n)\s*sons?/.test(all) ? 'gsn' : null;
  // the factory's order no. in the heading ("Order No: SO/2627/21480"; the reader often sees S0 for SO)
  const orderHint = ((/order\s*no\.?\s*[:.]?\s*([a-z0-9][\w/-]{3,})/i.exec($('p-text').value) || [])[1] || '').replace(/^s0o?/i, 'SO').toUpperCase() || null;
  let table = false;          // a report with Ready / Not ready columns: the last two numbers of a row say it
  pasteRows = [];
  for (const raw of $('p-text').value.split(/\n+/)) {
    const line = raw.replace(/^\[[^\]]*\]\s*[^:]*:\s*/, '').trim();     // drop "[10:32, 16/12] Name:" when copied with the header
    if (!line) continue;
    if (/\bready\b/i.test(line) && /not\s*ready/i.test(line) && /item|size|order|qty/i.test(line)) { table = true; continue; }
    if (/^\s*total/i.test(line)) continue;
    const w = words(line);
    const b = brands.find((x) => w.includes(x));
    const st = lineStatus(line);
    const found = matchLine(line, b || brandHint, pool, firmHint);
    if (!found.length) { if (b) brandHint = b; if (st) statusHint = st; continue; }   // a heading such as "ITACA READY LIST"
    const top = found[0].it;
    let status = st || statusHint || (fromPicture ? 'ready' : null);
    let qty = lineQty(line, top.name);
    if (table) {
      const nums = line.replace(/\d+(?:\.\d+)?\s*[x*×%]\s*\d+(?:\.\d+)?/gi, ' ').replace(/^\D*\d+\s*[\]|)]?\s+(?=[a-z])/i, '')
        .match(/\d+(?:\.\d+)?/g)?.map(Number).filter((n) => !(top.name.match(/\d+/g) || []).includes(String(n))) || [];
      if (nums.length >= 2) {
        const [ready, notReady] = nums.slice(-2);
        status = ready > 0 ? 'ready' : 'not_ready';
        qty = ready > 0 ? ready : null;
      }
    }
    if (!status) continue;
    pasteRows.push({ line, status, cands: found.map((f) => f.it), pick: top.id, qty, date: status === 'not_ready' ? lineDate(line) : null,
      order: (/\b(so|sop|do)[\s/-]*\d[\w/-]*/i.exec(line) || [])[0] || orderHint, on: true });
  }
  $('p-out').innerHTML = pasteRows.length ? `<div class="sec"><h3>${pasteRows.length} tile${pasteRows.length > 1 ? 's' : ''} found. Check and tap Update.</h3>
    ${pasteRows.map((r, i) => `<div class="p-row" data-pr="${i}"><label class="p-on"><input type="checkbox" data-pf="on" checked> <span class="muted">"${esc(r.line)}"</span></label>
      <div class="two"><select data-pf="pick">${r.cands.map((c) => `<option value="${c.id}"${c.id === r.pick ? ' selected' : ''}>${esc(c.name)} · ${esc(c.brand)} · ${esc(sizeText(c.size))} · ${esc(c.client || 'stock')} (${qtyText(c.qty, c.unit)})</option>`).join('')}</select>
        <select data-pf="status">${STATUS.map((s) => `<option value="${s.id}"${s.id === r.status ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}</select></div>
      ${r.qty ? `<p class="muted p-note">Quantity in the message: ${num(r.qty)}. If it is less than the order, only that much is marked and the rest stays as it was.</p>` : ''}
      ${r.date ? `<p class="muted p-note">Ready by ${day(r.date)}</p>` : ''}${r.status === 'loaded' ? '<p class="muted p-note">Add the truck later on the client page.</p>' : ''}</div>`).join('')}
    <button class="btn brand wide" type="button" data-act="apply-paste">Update ${pasteRows.length} tile${pasteRows.length > 1 ? 's' : ''}</button></div>`
    : '<p class="note-box" style="margin-top:12px">No tile names found. Check that the message has the tile names and words like "ready" or "not ready".</p>';
}
$('sheet').addEventListener('change', (e) => {
  const row = e.target.closest('[data-pr]');
  if (!row) return;
  const r = pasteRows[row.dataset.pr];
  const f = e.target.dataset.pf;
  if (f === 'on') r.on = e.target.checked; else if (f === 'pick') r.pick = Number(e.target.value); else if (f === 'status') r.status = e.target.value;
});
async function applyPaste(btn) {
  const rows = pasteRows.filter((r) => r.on);
  if (!rows.length) return toast('Nothing ticked');
  btn.disabled = true;
  let done = 0;
  for (const r of rows) {
    const it = items.find((i) => i.id === r.pick);
    if (!it) continue;
    const patch = { status: r.status };
    if (r.status === 'not_ready') patch.ready_by = r.date || it.ready_by || null; else patch.ready_by = null;
    if (r.order && !it.order_no) patch.order_no = r.order.toUpperCase();
    // part ready: mark only that much, the rest stays as it was on its own line
    if (r.qty && it.unit === 'box' && r.qty < Number(it.qty)) {
      const cq = it.client_qty == null ? null : Number(it.client_qty);
      const { id, created_at, updated_at, updated_name, log, created_by, ...copy } = it;
      const rest = Math.round((Number(it.qty) - r.qty) * 100) / 100;
      const { error } = await db.from('loading_items').insert({ ...copy, qty: rest, client_qty: cq == null ? null : Math.max(0, cq - Math.min(cq, r.qty)) });
      if (error) continue;
      patch.qty = r.qty;
      if (cq != null) patch.client_qty = Math.min(cq, r.qty);
    }
    const { error } = await db.from('loading_items').update(patch).eq('id', it.id);
    if (!error) done++;
  }
  closeSheet(); await load(true); toast(`${done} tile${done === 1 ? '' : 's'} updated`); route();
}


// ---------- all items: every tile whatever its status ----------

let itemQuery = '';
let itemStatus = 'open';          // 'open' (all still to dispatch) or a status id
// once a tile is on a truck it leaves All items and lives under Material Dispatched;
// a search still finds it, in "Dispatch history" (Kirti 2026-12-21)
const GONE = ['loaded', 'received', 'delivered'];
const isGone = (i) => GONE.includes(i.status);
function itemHay(i) { const t = truckOf(i.truck_id); return [i.name, i.brand, i.client, sizeText(i.size), sizeMm(i.size), i.finish, i.order_no, t?.truck_no, t?.transporter].join(' ').toLowerCase(); }
function loadedOn(i) { const t = truckOf(i.truck_id); return t?.loaded_on || [...(i.log || [])].reverse().find((h) => h.status === 'loaded')?.at || null; }
function historyItems() {
  const w = itemQuery.toLowerCase().split(/\s+/).filter(Boolean);
  if (!w.length) return [];
  return items.filter((i) => isGone(i) && (roomShown === 'all' || i.showroom === roomShown) && (!itemBrand || (i.brand || '') === itemBrand) && (!itemFirm || billTo(i) === itemFirm) && w.every((x) => itemHay(i).includes(x)))
    .sort((a, b) => (loadedOn(b) || b.updated_at || '').localeCompare(loadedOn(a) || a.updated_at || ''));
}
function historyCard() {
  const h = historyItems();
  if (!itemQuery.trim()) return '';
  return `<div class="card"><div class="card-h"><div class="grow"><h2>Dispatch history</h2><span class="sub">${h.length ? `Tiles matching "${esc(itemQuery.trim())}" already sent on a truck` : `No tile matching "${esc(itemQuery.trim())}" has been sent on a truck yet`}</span></div></div>
    ${h.length ? `<table class="tbl stack nochk"><thead><tr><th>Tile</th><th>Client</th><th class="r">Qty</th><th>Ordered</th><th>Loaded</th><th>Truck</th><th>Now</th></tr></thead><tbody>
    ${h.map((it) => { const t = truckOf(it.truck_id); return `<tr><td><b>${esc(it.name)}</b><span class="sub">${esc([it.brand, sizeText(it.size), it.finish].filter(Boolean).join(' · '))}</span></td>
      <td data-l="Client">${esc(it.client || 'Our stock')} ${roomShown === 'all' ? roomBadge(it.showroom) : ''}<span class="sub">${esc(FIRMS[billTo(it)])}</span></td>
      <td class="r" data-l="Qty">${qtyText(it.qty, it.unit)}${kgOf(it) != null ? `<span class="sub">${weightText(kgOf(it))}</span>` : ''}</td>
      <td data-l="Ordered">${day(it.created_at)}${it.order_no ? `<span class="sub">${esc(it.order_no)}</span>` : ''}</td>
      <td data-l="Loaded">${loadedOn(it) ? day(loadedOn(it)) : '–'}</td>
      <td data-l="Truck">${t ? `<b>${esc(t.truck_no)}</b>${t.transporter || t.driver_phone ? `<span class="sub">${esc([t.transporter, t.driver_phone].filter(Boolean).join(' · '))}</span>` : ''}` : '–'}</td>
      <td>${pill(it.status)}</td></tr>`; }).join('')}</tbody></table>` : ''}</div>`;
}
let itemBrand = '';
let itemFirm = '';

function filteredItems() {
  const w = itemQuery.toLowerCase().split(/\s+/).filter(Boolean);
  return shownItems().filter((i) => {
    if (isGone(i) || (itemStatus !== 'open' && i.status !== itemStatus)) return false;
    if (itemBrand && (i.brand || '') !== itemBrand) return false;
    if (itemFirm && billTo(i) !== itemFirm) return false;
    const hay = itemHay(i);
    return w.every((x) => hay.includes(x));
  }).sort((a, b) => (a.brand || '~').localeCompare(b.brand || '~') || STATUS.findIndex((s) => s.id === a.status) - STATUS.findIndex((s) => s.id === b.status) || a.name.localeCompare(b.name));
}

function renderItems(keepFocus) {
  if (GONE.includes(itemStatus) || itemStatus === 'all') itemStatus = 'open';
  const base = shownItems().filter((i) => !isGone(i));
  const list = filteredItems();
  const t = totals(list);
  const brands = [...new Set(base.map((i) => i.brand).filter(Boolean))].sort();
  const count = (id) => base.filter((i) => id === 'open' || i.status === id).length;
  $('v-items').innerHTML = `
    <div class="card"><div class="page-h"><div class="icon-sq" style="background:#181818">&#9776;</div>
      <div class="grow"><div class="eyebrow">All items · ${esc(roomShown === 'all' ? 'All showrooms' : ROOMS[roomShown].name)}</div><h1>${list.length} item${list.length === 1 ? '' : 's'}</h1></div>
      <div class="btn-row"><button class="btn brand" type="button" data-act="items-doc" data-kind="pdf">&#8681; PDF</button><button class="btn" type="button" data-act="items-doc" data-kind="png">Picture</button>
        ${isAdmin && list.length ? `<button class="btn danger" type="button" data-act="items-delete" data-n="${list.length}">${checked.size ? `Delete ${checked.size} ticked` : `Delete these ${list.length}`}</button>` : ''}</div></div>
      <div class="toolbar"><input id="i-q" type="search" placeholder="Search tile, client, brand, order no. or truck (also finds dispatched tiles)" value="${esc(itemQuery)}" autocomplete="off">
        <select id="i-brand" style="width:auto"><option value="">All brands</option>${brands.map((b) => `<option${b === itemBrand ? ' selected' : ''}>${esc(b)}</option>`).join('')}</select>
        <select id="i-firm" style="width:auto"><option value="">Both firms</option>${Object.entries(FIRMS).map(([k, n]) => `<option value="${k}"${k === itemFirm ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></div>
      <div class="toolbar chips">${[['open', 'All to dispatch', '#032d60'], ...STATUS.filter((s) => !GONE.includes(s.id)).map((s) => [s.id, s.label, s.color])].map(([id, l, c]) =>
        `<button type="button" class="chip${itemStatus === id ? ' on' : ''}" data-is="${id}" style="--c:${c}">${esc(l)} <b>${count(id)}</b></button>`).join('')}</div>
      <div class="total-bar" style="margin:0;border-radius:0"><span>Total</span><b>${esc(t.text)}</b><span class="weight">${t.kg ? `about ${weightText(t.kg)}` : ''}</span>
        ${list.length ? `<span id="bulk-top" style="margin-left:auto"></span><button class="btn small" type="button" data-act="tick-all">${list.every((i) => checked.has(i.id)) ? 'Untick all' : `Tick all ${list.length}`}</button>` : ''}</div>
      ${list.length ? `<table class="tbl stack"><thead><tr><th class="chk"><input type="checkbox" data-act="check-all"${list.every((i) => checked.has(i.id)) ? ' checked' : ''} aria-label="Select all"></th><th>Tile</th><th>Client</th><th>Firm</th><th class="r">Qty</th><th>Status</th><th class="r">Weight</th><th class="r">Updated</th></tr></thead><tbody>
        ${list.map((it, k) => `${k === 0 || (list[k - 1].brand || 'No brand') !== (it.brand || 'No brand') ? brandRow(list, it.brand || 'No brand') : ''}<tr class="click${checked.has(it.id) ? ' on' : ''}" data-item="${it.id}"><td class="chk"><input type="checkbox" data-check="${it.id}"${checked.has(it.id) ? ' checked' : ''} aria-label="Select"></td><td><b>${esc(it.name)}</b><span class="sub">${esc([it.brand, sizeText(it.size), it.finish].filter(Boolean).join(' · '))}</span></td>
          <td data-l="Client">${esc(it.client || 'Our stock')} ${roomShown === 'all' ? roomBadge(it.showroom) : ''}</td>
          <td data-l="Firm">${esc(FIRMS[billTo(it)])}</td>
          <td class="r" data-l="Qty">${qtyText(it.qty, it.unit)}${Number(it.qty) > clientQty(it) && it.client ? `<span class="sub">client ${num(clientQty(it))}</span>` : ''}</td>
          <td>${pill(it.status)}${itemNote(it) ? `<span class="sub">${itemNote(it)}</span>` : ''}</td>
          <td class="r" data-l="Weight">${kgOf(it) != null ? `${it.kg_estimated ? '~' : ''}${weightText(kgOf(it))}` : '–'}</td>
          <td class="r" data-l="Updated">${ago(it.updated_at)}</td></tr>`).join('')}</tbody></table>` : `<p class="empty">${itemQuery.trim() ? 'Nothing waiting to dispatch matches.' : 'No items match.'}</p>`}
      <p class="muted" style="margin:10px 16px;font-size:.85rem">Tiles already on a truck are under <a href="#/trucks">Material Dispatched</a>. Search a tile name to see its dispatch history.</p>
    </div>
    ${historyCard()}
    <div id="bulk" class="bulk" hidden></div>`;
  renderBulk();
  const q = $('i-q');
  q.addEventListener('input', () => { itemQuery = q.value; const pos = q.selectionStart; renderItems(); $('i-q').focus(); $('i-q').setSelectionRange(pos, pos); });
  $('i-brand').addEventListener('change', (e) => { itemBrand = e.target.value; renderItems(); });
  $('i-firm').addEventListener('change', (e) => { itemFirm = e.target.value; renderItems(); });
}

// heading row for one brand in All items: totals, tick the brand, and its order message
function brandRow(list, brand) {
  const its = list.filter((i) => (i.brand || 'No brand') === brand);
  const t = totals(its);
  const toOrder = its.filter((i) => i.status === 'to_order').length;
  const allOn = its.every((i) => checked.has(i.id));
  return `<tr class="grp"><td class="chk"><input type="checkbox" data-gchk="${esc(brand)}"${allOn ? ' checked' : ''} aria-label="Tick all ${esc(brand)}"></td>
    <td colspan="7"><div class="grp-in"><b>${esc(brand)}</b><span class="muted">${its.length} item${its.length > 1 ? 's' : ''} · ${esc(t.text)}${t.kg ? ` · ${weightText(t.kg)}` : ''}</span>
    ${toOrder ? `<button class="btn small brand" type="button" data-act="group-msg" data-gmsg="${esc(brand)}">&#9993; Order message (${toOrder})</button>` : ''}</div></td></tr>`;
}

async function makeItemsDoc(kind) {
  const list = filteredItems();
  if (!list.length) return toast('No items to put in the list');
  toast('Making it…');
  const t = totals(list);
  const label = itemStatus === 'open' ? 'All to dispatch' : ST[itemStatus].label;
  const pages = await drawPages({
    room: roomShown, title: 'All items',
    lines: [{ text: [label, itemBrand, itemFirm && FIRMS[itemFirm], itemQuery && `"${itemQuery}"`, today()].filter(Boolean).join('   ·   '), color: '#5c5c5c' },
      { text: `${list.length} items   ·   ${t.text}${t.kg ? `   ·   about ${weightText(t.kg)}` : ''}`, bold: true, size: 28 }],
    cols: [{ h: 'Tile', w: 400 }, { h: 'Client', w: 240 }, { h: 'Qty', w: 140, align: 'r' }, { h: 'Status', w: 320, pill: true }],
    rows: list.map((it) => ({ cells: [[it.name, [it.brand, sizeText(it.size), it.finish].filter(Boolean).join(' · ')], [it.client || 'Our stock', FIRMS[billTo(it)]], qtyText(it.qty, it.unit),
      [ST[it.status].label, itemNote(it).replace(/<[^>]+>/g, '')]], color: ST[it.status].color })),
    foot: `DispatchDesk by Garg · ${today()}`,
  });
  await deliver(pages, `All-items-${fileName(today())}`, kind);
}

// ---------- Material Dispatched: every truck and what is on it, and reading invoices / dispatch papers ----------

let truckFilter = 'way';          // 'way' = not reached yet, 'reached', 'all'
const STATE_CODES = new Set('AN AP AR AS BR CG CH DD DL DN GA GJ HP HR JH JK KA KL LA LD MH ML MN MP MZ NL OD OR PB PY RJ SK TN TR TS UK UP WB'.split(' '));

function truckItems(t) { return items.filter((i) => i.truck_id === t.id); }
function trucksShown() {
  return trucks.filter((t) => (roomShown === 'all' || t.showroom === roomShown || truckItems(t).some((i) => i.showroom === roomShown))
    && (truckFilter === 'all' || (truckFilter === 'way' ? !t.arrived : t.arrived)))
    .sort((a, b) => (b.loaded_on || b.created_at || '').localeCompare(a.loaded_on || a.created_at || ''));
}

function renderTrucks() {
  const list = trucksShown();
  const all = totals(list.flatMap(truckItems));
  $('v-trucks').innerHTML = `
    <div class="card"><div class="page-h"><div class="icon-sq" style="background:#0b827c">&#9951;</div>
      <div class="grow"><div class="eyebrow">Material Dispatched · ${esc(roomShown === 'all' ? 'All showrooms' : ROOMS[roomShown].name)}</div><h1>Trucks</h1></div>
      <div class="btn-row"><button class="btn brand" type="button" data-act="doc-read">&#128196; Add invoice / dispatch paper</button>
        <button class="btn" type="button" data-act="truck-new">+ Truck by hand</button></div></div>
      <div class="toolbar"><div class="seg">${[['way', 'On the way'], ['reached', 'Reached godown'], ['all', 'All']].map(([k, l]) =>
        `<button type="button" data-tf="${k}" class="${k === truckFilter ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <p class="muted" style="margin:10px 16px">Add the factory's invoice or dispatch paper (a picture or a PDF). The app reads the vehicle number and the tiles, asks for the driver's number, and puts the tiles on that truck.</p></div>
    ${list.length ? `<div class="total-bar"><span>${list.length} truck${list.length > 1 ? 's' : ''}</span><b>${esc(all.text)}</b><span class="weight">${all.kg ? `about ${weightText(all.kg)}` : ''}</span></div>` : ''}
    ${list.length ? list.map((t) => truckCard(t)).join('') : '<div class="card"><p class="empty">No trucks here yet.</p></div>'}`;
}

function truckCard(t) {
  const its = truckItems(t);
  const tt = totals(its);
  const groups = groupBy(its, (i) => `${i.brand || 'No brand'}|${billTo(i)}`);
  return `<div class="card truck${t.arrived ? ' arrived' : ''}">
    <div class="card-h"><div class="icon-sq" style="background:${t.arrived ? '#8a8a8a' : '#0b827c'}">&#9951;</div>
      <div class="grow"><b class="truck-no">${esc(t.truck_no)}</b>
        <span class="sub">${[t.transporter && esc(t.transporter), t.loaded_on && `loaded ${day(t.loaded_on)}`, t.arrived ? 'reached our godown' : t.eta && `arrives ${day(t.eta)}`].filter(Boolean).join(' · ')}</span>
        <span class="sub">${t.driver_phone ? `Driver <a href="tel:${esc(t.driver_phone)}">${esc(t.driver_phone)}</a>` : '<span class="err">Driver number not added</span>'}${t.note ? ` · ${esc(t.note)}` : ''}</span></div>
      <div class="r"><b>${esc(tt.text)}</b><span class="sub weight">${tt.kg ? weightText(tt.kg) : ''}</span><span class="sub">${groups.length} factor${groups.length === 1 ? 'y' : 'ies'}</span></div></div>
    ${groups.map(([k, list]) => { const [brand, firm] = k.split('|'); const g = totals(list); return `<div class="tgroup"><div class="tgroup-h"><b>${esc(brand)}</b> <span class="muted">· ${esc(FIRMS[firm])}</span><span class="r">${esc(g.text)}${g.kg ? ` · ${weightText(g.kg)}` : ''}</span></div>
      <table class="tbl stack nochk"><tbody>${list.map((it) => `<tr class="click" data-item="${it.id}"><td><b>${esc(it.name)}</b><span class="sub">${esc([sizeText(it.size), it.finish].filter(Boolean).join(' · '))}</span></td>
        <td data-l="For">${esc(it.client || 'Our stock')} ${roomShown === 'all' ? roomBadge(it.showroom) : ''}</td><td class="r" data-l="Qty">${qtyText(it.qty, it.unit)}</td><td>${pill(it.status)}</td></tr>`).join('')}</tbody></table></div>`; }).join('')
      || '<p class="empty">No tiles on this truck yet.</p>'}
    <div class="card-b btn-row">
      <button class="btn small" type="button" data-act="truck-edit" data-t="${t.id}">Edit truck / driver</button>
      <button class="btn small" type="button" data-act="truck-share" data-t="${t.id}">WhatsApp</button>
      <button class="btn small" type="button" data-act="truck-pic" data-t="${t.id}">Picture</button>
      ${t.arrived ? '' : `<button class="btn small brand" type="button" data-act="truck-reached" data-t="${t.id}">&#10003; Reached our godown</button>`}
    </div></div>`;
}

function truckTextMsg(t) {
  const its = truckItems(t);
  const tt = totals(its);
  const lines = [`*TRUCK ${t.truck_no}*`, [t.transporter, t.driver_phone && `Driver ${t.driver_phone}`, t.loaded_on && `Loaded ${day(t.loaded_on)}`, t.eta && `Arrives ${day(t.eta)}`].filter(Boolean).join(' · '), ''];
  for (const [k, list] of groupBy(its, (i) => `${i.brand || 'No brand'}|${billTo(i)}`)) {
    const [brand, firm] = k.split('|');
    lines.push(`*${brand}* (${FIRMS[firm]})`);
    list.forEach((it) => lines.push(`- ${it.name} ${sizeMm(it.size)} - ${qtyText(it.qty, it.unit)}${it.client ? ` (${it.client})` : ''}`));
    lines.push('');
  }
  lines.push(`Total: ${tt.text}${tt.kg ? ` (about ${weightText(tt.kg)})` : ''}`);
  return lines.join('\n');
}

async function truckPicture(t) {
  toast('Making it…');
  const its = truckItems(t);
  const tt = totals(its);
  const rows = [];
  for (const [k, list] of groupBy(its, (i) => `${i.brand || 'No brand'}|${billTo(i)}`)) {
    const [brand, firm] = k.split('|'); const g = totals(list);
    rows.push({ group: `${brand} · ${FIRMS[firm]}`, sub: `${g.text}${g.kg ? `  ·  ${weightText(g.kg)}` : ''}` });
    list.forEach((it) => rows.push({ cells: [[it.name, [sizeText(it.size), it.finish].filter(Boolean).join(' · ')], it.client || 'Our stock', qtyText(it.qty, it.unit), kgOf(it) != null ? weightText(kgOf(it)) : '–'] }));
  }
  const pages = await drawPages({
    room: t.showroom, title: `Truck ${t.truck_no}`,
    lines: [{ text: [t.transporter, t.driver_phone && `Driver ${t.driver_phone}`, t.loaded_on && `Loaded ${day(t.loaded_on)}`].filter(Boolean).join('   ·   ') || ' ', color: '#5c5c5c' },
      { text: `Total ${tt.text}${tt.kg ? `   ·   about ${weightText(tt.kg)}` : ''}`, bold: true, size: 28 }],
    cols: [{ h: 'Tile', w: 500 }, { h: 'For', w: 300 }, { h: 'Qty', w: 150, align: 'r' }, { h: 'Weight', w: 150, align: 'r' }],
    rows, foot: `DispatchDesk by Garg · ${today()}`,
  });
  await deliver(pages, `Truck-${fileName(t.truck_no)}`, 'png');
}

function truckForm(t = {}) {
  return `<div class="two"><label>Vehicle number<input id="t-no" value="${esc(t.truck_no || '')}" placeholder="e.g. RJ19GF9940" style="text-transform:uppercase" autocomplete="off"></label>
      <label>Driver's mobile number<input id="t-ph" type="tel" inputmode="tel" value="${esc(t.driver_phone || '')}" autocomplete="off"></label></div>
    <div class="two"><label>Transporter name<input id="t-tr" value="${esc(t.transporter || '')}" autocomplete="off"></label>
      <label>Loaded on<input id="t-lo" type="date" value="${esc(t.loaded_on || new Date().toISOString().slice(0, 10))}"></label></div>
    <div class="two"><label>Expected to reach us (10 days)<input id="t-eta" type="date" value="${esc(t.eta || etaFrom(t.loaded_on))}"${t.eta ? ' data-hand="1"' : ''}></label>
      <label>Invoice / note<input id="t-note" value="${esc(t.note || '')}" autocomplete="off"></label></div>`;
}
function truckFormValues() {
  const v = (id) => $(id).value.trim();
  return { truck_no: v('t-no').toUpperCase().replace(/\s+/g, ''), driver_phone: v('t-ph') || null, transporter: v('t-tr') || null,
    loaded_on: v('t-lo') || null, eta: v('t-eta') || etaFrom(v('t-lo')), note: v('t-note') || null };
}

// ---------- reading an invoice / dispatch paper ----------

// all the text of a picture or a PDF (a PDF's own text when it has one, else read like a picture)
async function docText(file, say) {
  if (/pdf$/i.test(file.type) || /\.pdf$/i.test(file.name)) {
    const lib = await import(new URL('../vendor/pdfjs/pdf.min.mjs', location.href).href);
    lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', location.href).href;
    const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
    let text = '';
    for (let p = 1; p <= Math.min(pdf.numPages, 6); p++) {
      const page = await pdf.getPage(p);
      const { items: parts } = await page.getTextContent();
      const rows = [];
      for (const it of parts) {
        if (!it.str.trim()) continue;
        const y = Math.round(it.transform[5]);
        let row = rows.find((r) => Math.abs(r.y - y) <= 3);
        if (!row) rows.push((row = { y, cells: [] }));
        row.cells.push({ x: it.transform[4], s: it.str.trim() });
      }
      const pageText = rows.sort((a, b) => b.y - a.y).map((r) => r.cells.sort((a, b) => a.x - b.x).map((c) => c.s).join('  ')).join('\n');
      if (pageText.replace(/\s/g, '').length > 40) { text += pageText + '\n'; continue; }
      // a scanned page: draw it and read it like a picture
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: 2200 / Math.max(base.width, base.height) });
      const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
      text += await ocr(await photoCanvas(blob), (x) => say(`Reading page ${p}… ${Math.round(x * 100)}%`)) + '\n';
    }
    return text;
  }
  return ocr(await photoCanvas(file), (x) => say(`Reading… ${Math.round(x * 100)}%`));
}

// vehicle numbers such as RJ19GF9940 / GJ 12 AZ 7217 (the reader may see O for 0 or I for 1)
function vehicleNumbers(text) {
  const found = [];
  const up = text.toUpperCase();
  const re = /\b([A-Z]{2})[\s.\-]{0,2}([0-9OIL]{1,2})[\s.\-]{0,2}([A-Z]{0,3})[\s.\-]{0,2}([0-9OIL]{4})\b/g;
  let m;
  while ((m = re.exec(up))) {
    if (!STATE_CODES.has(m[1])) continue;
    const dig = (s) => s.replace(/O/g, '0').replace(/[IL]/g, '1');
    const no = `${m[1]}${dig(m[2]).padStart(2, '0')}${m[3]}${dig(m[4])}`;
    const near = /vehicle|veh\.?|truck|lorry|motor|transport|gaadi/i.test(up.slice(Math.max(0, m.index - 40), m.index));
    if (!found.some((f) => f.no === no)) found.push({ no, near });
  }
  return found.sort((a, b) => b.near - a.near).map((f) => f.no);
}

let docRows = [];
function openDocRead() {
  docRows = [];
  openSheet(`<h2>Add invoice / dispatch paper</h2>
    <p class="muted">Choose a picture or a PDF of the factory's invoice, DO or dispatch paper. You can choose several, for example one from each factory on the same truck.</p>
    <label class="btn wide p-pic">&#128196; Choose pictures or PDFs<input id="d-files" type="file" accept="image/*,application/pdf,.pdf" multiple hidden></label>
    <p id="d-say" class="muted p-note"></p>
    <div id="d-out"></div>`);
}

async function readDocs(files) {
  const say = (t) => ($('d-say').textContent = t);
  let text = '';
  try {
    for (const [i, f] of [...files].entries()) {
      say(`Reading ${i + 1} of ${files.length}… (the first picture can take up to a minute)`);
      text += '\n' + await docText(f, (t) => say(`${files.length > 1 ? `${i + 1} of ${files.length}: ` : ''}${t}`));
    }
  } catch (err) {
    console.warn('read paper', err);
    say('Could not read it. Check your internet and try again, or use a clearer picture.');
    return;
  }
  say('');
  const vehicles = vehicleNumbers(text);
  const known = vehicles.map((v) => trucks.find((t) => t.truck_no.replace(/\s+/g, '').toUpperCase() === v)).find(Boolean);
  const lower = text.toLowerCase();
  const firmHint = /k\.?\s*p\.?\s*enter/.test(lower) ? 'kp' : /garg\s*(&|and|n)\s*sons?/.test(lower) ? 'gsn' : null;
  const transporter = ((/transport(?:er)?(?:\s*name)?\s*[:\-]\s*([a-z0-9 &.,]{3,40})/i.exec(text) || [])[1] || '')
    .split(/\s+(?:vehicle|veh|truck|lorry|driver|mob|ph|gst|lr|date|no\b)/i)[0].trim();
  const invoice = ((/(?:invoice|inv|bill|do|dispatch|challan)\s*(?:no|number|#)\.?\s*[:\-]?\s*([a-z0-9][\w/\-]{2,})/i.exec(text) || [])[1] || '').toUpperCase();
  const phone = ((/(?:driver|mob(?:ile)?|ph(?:one)?)[^\d]{0,20}(\d{10})\b/i.exec(text) || [])[1] || '');
  // the tiles on the paper: anything not yet dispatched
  const pool = shownItems().filter((i) => ['to_order', 'ordered', 'not_ready', 'ready', 'pending'].includes(i.status));
  const brands = [...new Set(pool.map((i) => words(i.brand)[0]).filter(Boolean))];
  let brandHint = brands.find((b) => words(text.slice(0, 400)).includes(b)) || null;
  docRows = [];
  const used = new Set();
  for (const raw of text.split(/\n+/)) {
    const line = raw.trim();
    if (line.length < 4 || /^\s*(total|grand|sub\s*total|cgst|sgst|igst|tax)/i.test(line)) continue;
    const w = words(line);
    const b = brands.find((x) => w.includes(x));
    const found = matchLine(line, b || brandHint, pool, firmHint).filter((f) => !used.has(f.it.id));
    if (!found.length) { if (b) brandHint = b; continue; }
    const top = found[0].it;
    used.add(top.id);
    const nums = (line.replace(/\d+(?:\.\d+)?\s*[x*×]\s*\d+(?:\.\d+)?/gi, ' ').match(/\d+(?:\.\d+)?/g) || []).map(Number);
    const unitQty = (/(\d+(?:\.\d+)?)\s*(?:box(?:es)?|bx|ctn|cartons?)\b/i.exec(line) || [])[1];
    const qty = unitQty ? Number(unitQty) : nums.includes(Number(top.qty)) ? Number(top.qty) : null;
    docRows.push({ line, cands: found.map((f) => f.it), pick: top.id, qty: qty && qty <= Number(top.qty) ? qty : null, on: true });
  }
  const t = known || {};
  $('d-out').innerHTML = `<div class="sec"><h3>Truck</h3>
      ${vehicles.length ? `<p class="muted p-note">Vehicle number found: <b>${esc(vehicles.join(', '))}</b>${known ? ' (this truck is already in the app; the tiles will be added to it)' : ''}</p>`
        : '<p class="note-box">No vehicle number found on the paper. Please type it.</p>'}
      ${truckForm({ truck_no: vehicles[0] || '', driver_phone: t.driver_phone || phone, transporter: t.transporter || transporter, loaded_on: t.loaded_on, eta: t.eta, note: [t.note, invoice && `Invoice ${invoice}`].filter(Boolean).join(' · ') })}</div>
    <div class="sec"><h3>${docRows.length ? `${docRows.length} tile${docRows.length > 1 ? 's' : ''} found on the paper` : 'No tiles found'}</h3>
      ${docRows.length ? docRows.map((r, i) => `<div class="p-row" data-dr="${i}"><label class="p-on"><input type="checkbox" data-df="on" checked> <span class="muted">"${esc(r.line.slice(0, 120))}"</span></label>
        <div class="two"><select data-df="pick">${r.cands.map((c) => `<option value="${c.id}"${c.id === r.pick ? ' selected' : ''}>${esc(c.name)} · ${esc(c.brand)} · ${esc(sizeText(c.size))} · ${esc(c.client || 'stock')} (${qtyText(c.qty, c.unit)}, ${esc(ST[c.status].label)})</option>`).join('')}</select>
          <label style="margin:0">Quantity on this truck<input data-df="qty" type="number" inputmode="decimal" value="${r.qty ?? ''}" placeholder="all"></label></div></div>`).join('')
        : '<p class="note-box">The tile names on the paper did not match any open tile. You can still save the truck, then tick tiles on a client\'s page and choose "On a truck…".</p>'}
    </div>
    <button class="btn brand wide" type="button" data-act="doc-save">Save truck${docRows.length ? ` and put ${docRows.length} tile${docRows.length > 1 ? 's' : ''} on it` : ''}</button>`;
}
$('sheet').addEventListener('change', (e) => {
  if (e.target.id === 'd-files' && e.target.files.length) return readDocs(e.target.files);
  const row = e.target.closest('[data-dr]');
  if (!row) return;
  const r = docRows[row.dataset.dr];
  const f = e.target.dataset.df;
  if (f === 'on') r.on = e.target.checked; else if (f === 'pick') r.pick = Number(e.target.value); else if (f === 'qty') r.qty = Number(e.target.value) > 0 ? Number(e.target.value) : null;
});

// the truck typed in the form: the same vehicle not yet reached is used again, else a new one
async function saveTruckForm(existingId, roomFor) {
  const v = truckFormValues();
  if (!v.truck_no) { toast('Type the vehicle number'); return null; }
  if (!v.driver_phone) { toast("Type the driver's mobile number"); return null; }
  const same = existingId ? trucks.find((t) => t.id === existingId) : trucks.find((t) => !t.arrived && t.truck_no.replace(/\s+/g, '').toUpperCase() === v.truck_no);
  if (same) {
    const { error } = await db.from('loading_trucks').update(v).eq('id', same.id);
    if (error) { toast('Could not save the truck. Check your internet.'); return null; }
    return same.id;
  }
  const { data, error } = await db.from('loading_trucks').insert({ ...v, showroom: roomFor }).select('id').single();
  if (error) { toast('Could not save the truck. Check your internet.'); return null; }
  return data.id;
}

async function saveDoc(btn) {
  const rows = docRows.filter((r) => r.on);
  const first = items.find((i) => i.id === rows[0]?.pick);
  btn.disabled = true;
  const truckId = await saveTruckForm(null, first?.showroom || (roomShown === 'all' ? myRoom : roomShown));
  if (!truckId) { btn.disabled = false; return; }
  let done = 0;
  for (const r of rows) {
    const it = items.find((i) => i.id === r.pick);
    if (!it) continue;
    const patch = { status: 'loaded', truck_id: truckId, ready_by: null };
    if (r.qty && r.qty < Number(it.qty)) {         // part of it on this truck; the rest stays as it was
      const cq = it.client_qty == null ? null : Number(it.client_qty);
      const { id, created_at, updated_at, updated_name, log, created_by, ...copy } = it;
      const { error } = await db.from('loading_items').insert({ ...copy, qty: Math.round((Number(it.qty) - r.qty) * 100) / 100,
        client_qty: cq == null ? null : Math.max(0, cq - Math.min(cq, r.qty)) });
      if (error) continue;
      patch.qty = r.qty;
      if (cq != null) patch.client_qty = Math.min(cq, r.qty);
    }
    const { error } = await db.from('loading_items').update(patch).eq('id', it.id);
    if (!error) done++;
  }
  closeSheet(); await load(true);
  toast(done ? `${done} tile${done > 1 ? 's' : ''} put on the truck` : 'Truck saved');
  truckFilter = 'way';
  if (location.hash.startsWith('#/trucks')) route(); else location.hash = '#/trucks';
}

async function truckReached(id) {
  const ids = items.filter((i) => i.truck_id === id && i.status === 'loaded').map((i) => i.id);
  const [{ error }, res] = await Promise.all([db.from('loading_trucks').update({ arrived: true }).eq('id', id),
    ids.length ? db.from('loading_items').update({ status: 'received' }).in('id', ids) : { error: null }]);
  if (error || res.error) return toast('Could not save. Check your internet.');
  await load(true); toast(`Truck reached. ${ids.length} tile${ids.length === 1 ? '' : 's'} now in our godown`); route();
}

// ---------- ready to load, brand-wise ----------

function readyItems() { return shownItems().filter((i) => i.status === 'ready' || i.status === 'pending'); }

function renderReady() {
  const list = readyItems();
  const groups = groupBy(list, (i) => i.brand || 'No brand');
  const all = totals(list);
  $('v-ready').innerHTML = `
    <div class="card"><div class="page-h"><div class="icon-sq" style="background:#2e844a">&#9951;</div>
      <div class="grow"><div class="eyebrow">Ready to load · ${esc(roomShown === 'all' ? 'All showrooms' : ROOMS[roomShown].name)}</div><h1>Material ready at the factories</h1></div>
      <div class="btn-row"><button class="btn brand" type="button" data-act="ready-doc" data-kind="pdf">&#8681; PDF</button><button class="btn" type="button" data-act="ready-doc" data-kind="png">Picture</button></div></div></div>
    <div class="total-bar"><span>Total</span><b>${esc(all.text)}</b><span class="weight">${all.kg ? `about ${weightText(all.kg)}` : ''}</span>
      <span class="muted">${groups.length} brand${groups.length === 1 ? '' : 's'}${all.noKg ? ` · ${all.noKg} without weight` : ''}</span></div>
    ${groups.length ? groups.map(([b, its]) => { const t = totals(its); return `<div class="card bgroup">
      <div class="card-h"><div class="grow"><b>${esc(b)}</b><span class="sub">${its.length} line${its.length === 1 ? '' : 's'}</span></div><span>${esc(t.text)}</span><span class="weight">${t.kg ? weightText(t.kg) : ''}</span></div>
      <table class="tbl stack nochk"><thead><tr><th>Tile</th><th>For</th><th class="r">Qty</th><th>Status</th><th class="r">Weight</th></tr></thead><tbody>
      ${its.map((it) => `<tr data-item="${it.id}" class="click"><td><b>${esc(it.name)}</b><span class="sub">${esc([sizeText(it.size), it.finish].filter(Boolean).join(' · '))}</span></td>
        <td data-l="For">${esc(it.client || 'Our stock')} ${roomShown === 'all' ? roomBadge(it.showroom) : ''}</td>
        <td class="r" data-l="Qty">${qtyText(it.qty, it.unit)}</td><td>${pill(it.status)}</td>
        <td class="r" data-l="Weight">${kgOf(it) != null ? `${it.kg_estimated ? '~' : ''}${weightText(kgOf(it))}` : '–'}</td></tr>`).join('')}</tbody></table></div>`; }).join('')
      : '<div class="card"><p class="empty">Nothing is marked ready at the factories. Mark tiles "Ready at factory" on a client\'s page.</p></div>'}
    <p class="muted">To put ready tiles on a truck, use the Loading tab in SalesDesk.</p>`;
}

// ---------- pictures and PDFs (drawn on a page-sized canvas; the PDF holds the page pictures) ----------

const PW = 1240, PH = 1754, M = 70;
const img = (src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; });

// cols: [{ h, w, align }]; rows: { group, sub } | { cells: [text | [bold, small]], color? }
async function drawPages({ room, title, lines, cols, rows, foot }) {
  await document.fonts?.ready;
  const logo = ROOMS[room] ? await img(ROOMS[room].logo) : null;
  const pages = [];
  let c, x, y;
  const F = (w, s) => `${w} ${s}px Inter, Arial, sans-serif`;
  const fit = (t, w) => { t = String(t ?? ''); if (x.measureText(t).width <= w) return t; while (t && x.measureText(t + '…').width > w) t = t.slice(0, -1); return t + '…'; };
  const head = () => {
    c = document.createElement('canvas'); c.width = PW; c.height = PH; x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, PW, PH);
    x.fillStyle = '#032d60'; x.fillRect(0, 0, PW, 12);
    let lx = M;
    if (logo) { const h = 90, w = h * logo.width / logo.height; x.drawImage(logo, M, 44, w, h); lx = M + w + 24; }
    x.fillStyle = '#181818'; x.font = F(700, 40); x.fillText(title, lx, 92);
    x.font = F(400, 22); x.fillStyle = '#5c5c5c'; x.fillText(ROOMS[room]?.name || 'All showrooms', lx, 126);
    y = 170;
    if (!pages.length) for (const l of lines) { x.font = F(l.bold ? 600 : 400, l.size || 24); x.fillStyle = l.color || '#181818'; x.fillText(l.text, M, y); y += (l.size || 24) + 14; }
    y += 6;
    x.fillStyle = '#f3f6fa'; x.fillRect(M, y, PW - 2 * M, 44);
    x.font = F(600, 18); x.fillStyle = '#5c5c5c';
    let cx = M + 12;
    for (const col of cols) { x.textAlign = col.align === 'r' ? 'right' : 'left'; x.fillText(col.h.toUpperCase(), col.align === 'r' ? cx + col.w - 24 : cx, y + 29); cx += col.w; }
    x.textAlign = 'left';
    y += 44;
    pages.push(c);
  };
  head();
  for (const r of rows) {
    const h = r.group ? 56 : 66;
    if (y + h > PH - 90) head();
    if (r.group) {
      x.fillStyle = '#eef4ff'; x.fillRect(M, y + 8, PW - 2 * M, 44);
      x.font = F(700, 22); x.fillStyle = '#032d60'; x.fillText(r.group, M + 12, y + 38);
      if (r.sub) { x.font = F(600, 20); x.textAlign = 'right'; x.fillText(r.sub, PW - M - 12, y + 38); x.textAlign = 'left'; }
      y += h; continue;
    }
    let cx = M + 12;
    r.cells.forEach((cell, k) => {
      const col = cols[k]; const [a, b] = Array.isArray(cell) ? cell : [cell, ''];
      const right = col.align === 'r'; const tx = right ? cx + col.w - 24 : cx;
      x.textAlign = right ? 'right' : 'left';
      if (col.pill && a) {
        x.font = F(600, 18); const w = Math.min(x.measureText(a).width + 26, col.w - 16);
        x.fillStyle = r.color || '#0176d3'; roundRect(x, cx, y + 14, w, 32, 16); x.fill();
        x.fillStyle = '#fff'; x.fillText(fit(a, w - 24), cx + 13, y + 37);
        if (b) { x.font = F(400, 16); x.fillStyle = '#5c5c5c'; x.fillText(fit(b, col.w - 16), cx, y + 62); }
      } else {
        x.font = F(b ? 600 : 400, 21); x.fillStyle = '#181818'; x.fillText(fit(a, col.w - 20), tx, y + (b ? 32 : 40));
        if (b) { x.font = F(400, 17); x.fillStyle = '#5c5c5c'; x.fillText(fit(b, col.w - 20), tx, y + 56); }
      }
      x.textAlign = 'left';
      cx += col.w;
    });
    x.strokeStyle = '#e5e5e5'; x.lineWidth = 1; x.beginPath(); x.moveTo(M, y + h + 6); x.lineTo(PW - M, y + h + 6); x.stroke();
    y += h + 8;
  }
  c.usedH = y;
  pages.forEach((p, i) => {
    const g = p.getContext('2d');
    g.font = F(400, 17); g.fillStyle = '#8a8a8a';
    g.fillText(foot, M, PH - 40);
    g.textAlign = 'right'; g.fillText(`Page ${i + 1} of ${pages.length}`, PW - M, PH - 40); g.textAlign = 'left';
  });
  return pages;
}
function roundRect(x, l, t, w, h, r) { x.beginPath(); x.moveTo(l + r, t); x.arcTo(l + w, t, l + w, t + h, r); x.arcTo(l + w, t + h, l, t + h, r); x.arcTo(l, t + h, l, t, r); x.arcTo(l, t, l + w, t, r); x.closePath(); }

async function deliver(pages, name, kind) {
  const files = [];
  if (kind === 'pdf') {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    pages.forEach((p, i) => { if (i) doc.addPage(); doc.addImage(p.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, 595.28, 841.89); });
    files.push(new File([doc.output('blob')], `${name}.pdf`, { type: 'application/pdf' }));
  } else {
    for (let [i, p] of pages.entries()) {
      // a short last page is cut to its content, so the WhatsApp picture has no empty half
      if (p.usedH && p.usedH < PH - 260) {
        const h = Math.round(p.usedH + 110), cut = document.createElement('canvas');
        cut.width = PW; cut.height = h;
        const g = cut.getContext('2d');
        g.drawImage(p, 0, 0, PW, p.usedH + 30, 0, 0, PW, p.usedH + 30);
        g.fillStyle = '#fff'; g.fillRect(0, p.usedH + 30, PW, h);
        g.drawImage(p, 0, PH - 80, PW, 80, 0, h - 80, PW, 80);
        p = cut;
      }
      const blob = await new Promise((ok) => p.toBlob(ok, 'image/jpeg', 0.92));
      files.push(new File([blob], `${name}${pages.length > 1 ? `-page-${i + 1}` : ''}.jpg`, { type: 'image/jpeg' }));
    }
  }
  const phone = /Android|iPhone|iPad/i.test(navigator.userAgent);
  if (phone && navigator.canShare?.({ files })) {
    try { await navigator.share({ files, title: name }); return; } catch (err) { if (err?.name === 'AbortError') return; }
  }
  for (const f of files) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
}
const today = () => new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const fileName = (s) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-');

function openStatusDoc() {
  openSheet(`<h2>Status for the client</h2><p class="muted">Shows each tile, the boxes the client ordered and where it is now. Factory orders for our own stock are not shown.</p>
    <div class="sec"><label style="display:flex;gap:10px;align-items:center;color:var(--ink);font-size:.95rem"><input id="d-brand" type="checkbox" style="width:20px;height:20px"> Show brand names</label></div>
    <div class="btn-row"><button class="btn brand" type="button" data-act="make-status" data-kind="pdf" style="flex:1">PDF</button>
      <button class="btn" type="button" data-act="make-status" data-kind="png" style="flex:1">Picture (for WhatsApp)</button></div>`);
}
$('sheet').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act="make-status"]');
  if (b) makeStatusDoc(b.dataset.kind);
});

async function makeStatusDoc(kind) {
  const c = findClient($('v-client').dataset.key);
  if (!c) return;
  const brand = $('d-brand')?.checked;
  closeSheet(); toast('Making it…');
  const ready = c.items.filter((i) => IN_HAND.has(i.status)).length;
  const pages = await drawPages({
    room: c.room, title: 'Order status',
    lines: [{ text: c.name, bold: true, size: 30 }, { text: [c.order?.quote_no && `Quotation ${c.order.quote_no}`, `Status on ${today()}`].filter(Boolean).join('   ·   '), color: '#5c5c5c' },
      { text: `${ready} of ${c.items.length} tiles ready with us or delivered`, color: '#2e844a', bold: true }],
    cols: [{ h: 'No.', w: 70 }, { h: 'Tile', w: 470 }, { h: 'Quantity', w: 180, align: 'r' }, { h: 'Status', w: 380, pill: true }],
    rows: c.items.map((it, i) => {
      const t = truckOf(it.truck_id);
      const when = it.status === 'not_ready' && it.ready_by ? `Expected ready by ${day(it.ready_by)}` : it.status === 'loaded' && t ? [`Truck ${t.truck_no}`, t.driver_phone && `driver ${t.driver_phone}`, t.eta && `here by ${day(t.eta)}`].filter(Boolean).join(' · ') : '';
      return { cells: [String(i + 1), [it.name, [brand && it.brand, sizeText(it.size), it.finish].filter(Boolean).join(' · ')], qtyText(clientQty(it), it.unit), [ST[it.status].client, when]], color: ST[it.status].color };
    }),
    foot: `${ROOMS[c.room]?.name || ''} · ${today()}`,
  });
  await deliver(pages, `${fileName(c.name)}-tile-status`, kind);
}

async function makeReadyDoc(kind) {
  const list = readyItems();
  if (!list.length) return toast('Nothing ready to put in the list');
  toast('Making it…');
  const groups = groupBy(list, (i) => i.brand || 'No brand');
  const all = totals(list);
  const rows = [];
  for (const [b, its] of groups) {
    const t = totals(its);
    rows.push({ group: b, sub: `${t.text}${t.kg ? `  ·  ${weightText(t.kg)}` : ''}` });
    for (const it of its) rows.push({ cells: [[it.name, [sizeText(it.size), it.finish].filter(Boolean).join(' · ')], it.client || 'Our stock', qtyText(it.qty, it.unit), kgOf(it) != null ? `${it.kg_estimated ? '~' : ''}${weightText(kgOf(it))}` : '–'] });
  }
  const pages = await drawPages({
    room: roomShown, title: 'Ready to load',
    lines: [{ text: `${today()}   ·   ${groups.length} brands`, color: '#5c5c5c' }, { text: `Total ${all.text}${all.kg ? `   ·   about ${weightText(all.kg)}` : ''}`, bold: true, size: 28 }],
    cols: [{ h: 'Tile', w: 500 }, { h: 'For', w: 300 }, { h: 'Qty', w: 150, align: 'r' }, { h: 'Weight', w: 150, align: 'r' }],
    rows, foot: `DispatchDesk by Garg · ${today()}`,
  });
  await deliver(pages, `Ready-to-load-${fileName(today())}`, kind);
}

// ---------- signing in and the showroom ----------

function showLogin() { $('who').textContent = ''; $('logout').hidden = true; showView('v-login'); }

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').hidden = true;
  const { error } = await db.auth.signInWithPassword({ email: e.target.email.value.trim().toLowerCase(), password: e.target.password.value });
  if (error) { $('login-error').textContent = 'Wrong email or password.'; $('login-error').hidden = false; return; }
  start();
});
$('logout').addEventListener('click', async () => { await db.auth.signOut(); showLogin(); });

function pickRoom() {
  showView('v-room');
  $('room-pick').innerHTML = Object.entries(ROOMS).map(([k, r]) => `<button type="button" data-myroom="${k}"><img src="${r.logo}" alt="">${esc(r.name)}</button>`).join('');
}
$('room-pick').addEventListener('click', (e) => {
  const b = e.target.closest('[data-myroom]');
  if (!b) return;
  try { localStorage.setItem(ROOM_KEY, b.dataset.myroom); } catch { /* private mode */ }
  start();
});

// view only: these buttons only show or share, everything else changes something
const VIEW_ACTS = new Set(['rb-all', 'status-doc', 'ready-doc', 'items-doc', 'refresh', 'close', 'truck-share', 'truck-pic']);
function blockedForViewer(e) {
  if (!viewOnly || e.target.closest('#sheet')) return false;
  const b = e.target.closest('[data-act]');
  if (b) return !VIEW_ACTS.has(b.dataset.act);
  if (e.target.closest('[data-rbt]')) return false;
  return !!e.target.closest('tr[data-item], input[type="checkbox"], [data-achk], [data-agchk], [data-gmsg]');
}
['click', 'change'].forEach((t) => document.addEventListener(t, (e) => {
  if (!blockedForViewer(e)) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (t === 'click') toast('View only. The dispatch coordinator or an admin can make changes.');
}, true));

async function start() {
  const { data: { session } } = await db.auth.getSession();
  if (!session) return showLogin();
  $('who').textContent = session.user.email;
  $('logout').hidden = false;
  try { myRoom = localStorage.getItem(ROOM_KEY); } catch { myRoom = null; }
  const { data: coord } = await db.rpc('is_dispatch');
  isCoord = coord === true;
  if (!ROOMS[myRoom]) { if (!isCoord) return pickRoom(); myRoom = 'gsn'; }
  const [{ data: admin }] = await Promise.all([db.rpc('is_admin'), db.rpc('set_my_showroom', { p_showroom: myRoom })]);
  isAdmin = admin === true;
  // Only admins and the dispatch coordinator make changes. Sales Executives see their own showroom's orders, view only (Kirti 2026-12-18)
  viewOnly = !isAdmin && !isCoord;
  document.body.classList.toggle('view-only', viewOnly);
  roomShown = isAdmin || isCoord ? 'all' : myRoom;
  if (isCoord && !isAdmin) $('who').textContent = `Dispatch coordinator · ${session.user.email}`;
  else if (!isAdmin) $('who').textContent = `${ROOMS[myRoom].name} · view only · ${session.user.email}`;
  renderRooms();
  // SalesDesk opens dispatch/?client=12 after sending a quotation
  const sent = new URLSearchParams(location.search).get('client');
  if (sent) { history.replaceState(null, '', `./#/client/d${Number(sent)}`); }
  route();
}
start();
