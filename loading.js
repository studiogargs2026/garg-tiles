// Morbi loading (2026-12-11). Each showroom's Sales Executives keep the list of tiles ordered from the
// factories: who it is for, where it stands (to order, ordered, not ready, ready, pending for loading,
// loaded, received), the truck it went on and its weight. A company's order list is made without
// client names. Rows live in loading_items / loading_trucks (supabase/loading.sql); a person sees only
// the showroom they picked, admins can see every showroom.
views.push('ld-view', 'ld-add-view', 'ld-order-view', 'ld-trucks-view', 'ld-truck-view', 'ld-item-view');

// the Loading screens have their own brighter colours (body.ld-mode in style.css)
const LD_VIEWS = new Set(['ld-view', 'ld-add-view', 'ld-order-view', 'ld-trucks-view', 'ld-truck-view', 'ld-item-view']);
const ldPlainShow = show;
show = function (view, remember) {
  ldPlainShow(view, remember);
  document.body.classList.toggle('ld-mode', LD_VIEWS.has(view));
};

const LD_STATUS = [
  { id: 'to_order', label: 'To order', long: 'To order (not sent to factory yet)', color: '#7c5cbf' },
  { id: 'ordered', label: 'Order placed', long: 'Order placed in factory', color: '#3b78b5' },
  { id: 'not_ready', label: 'Not ready', long: 'Material not ready at factory', color: '#d9443a' },
  { id: 'ready', label: 'Ready', long: 'Material ready at factory', color: '#2e9e5b' },
  { id: 'pending', label: 'Pending for loading', long: 'Pending for loading', color: '#d98a00' },
  { id: 'loaded', label: 'Loaded', long: 'Material loaded in truck', color: '#0d8a8a' },
  { id: 'received', label: 'Received', long: 'Received at our godown', color: '#64748b' },
  // from the Dispatch app (2026-12-16): the client's tile was already in our stock, or was handed over
  { id: 'in_stock', label: 'In our stock', long: 'Already in our stock', color: '#0b5cab' },
  { id: 'delivered', label: 'Delivered', long: 'Delivered to the client', color: '#475569' },
];
// done as far as the factory goes: nothing more to order, load or receive
const LD_CLOSED = new Set(['received', 'in_stock', 'delivered']);
const LD_ST = Object.fromEntries(LD_STATUS.map((s) => [s.id, s]));
const LD_ACTIVE = LD_STATUS.filter((s) => !LD_CLOSED.has(s.id)).map((s) => s.id);
const LD_UNIT = { box: 'box', pcs: 'pcs', sqft: 'sq ft' };
const LD_EXTRA_BRANDS = ['Boffo', 'Exotica', 'Gryphon', 'Omex', 'Techno', 'Velbon', 'Subway', 'Somany', 'Kajaria'];

let ldItems = [];
let ldTrucks = [];
let ldRoomShown = null;           // 'gs' / 'kp' / 'gsn', or 'all' for an admin
let ldFilter = 'active';          // a status id, 'active' or 'all'
let ldChecked = new Set();
let ldSheetIds = [];
let ldSheetPick = null;
let ldDraft = [];
let ldPicked = null;              // { tile, offers, offer } while adding a tile from the app
let ldTruckId = null;
let ldItemId = null;

// ---------- numbers ----------

function ldNum(n, d = 2) { return Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: d }); }

// boxes in an item (sq ft and pieces are turned into boxes when the box is known)
function ldBoxes(it) {
  const q = Number(it.qty) || 0;
  if (it.unit === 'box') return q;
  if (it.unit === 'sqft' && Number(it.box_sqft) > 0) return q / Number(it.box_sqft);
  if (it.unit === 'pcs' && Number(it.pcs_per_box) > 0) return q / Number(it.pcs_per_box);
  return null;
}
function ldKg(it) {
  const b = ldBoxes(it);
  return b != null && Number(it.kg_per_box) > 0 ? b * Number(it.kg_per_box) : null;
}
function ldQtyText(it) { return `${ldNum(it.qty)} ${LD_UNIT[it.unit] || it.unit}`; }
// order 100 box, client needs 10: "client 10, stock 90"
function ldSplitText(it) {
  const cq = Number(it.client_qty);
  if (it.client_qty == null || it.client_qty === '' || !(cq < Number(it.qty))) return '';
  return cq ? `client ${ldNum(cq)}, stock ${ldNum(Number(it.qty) - cq)}` : 'all stock';
}
function ldWeightText(kg) { return kg >= 1000 ? `${ldNum(kg / 1000, 2)} ton` : `${ldNum(kg, 0)} kg`; }

// "540 box + 2 pcs · 15.2 ton" for a group of items
function ldTotals(items) {
  let box = 0; const other = {}; let kg = 0; let noKg = 0;
  for (const it of items) {
    if (it.unit === 'box') box += Number(it.qty) || 0;
    else other[it.unit] = (other[it.unit] || 0) + (Number(it.qty) || 0);
    const w = ldKg(it);
    if (w == null) noKg++; else kg += w;
  }
  const parts = [box ? `${ldNum(box)} box` : '', ...Object.entries(other).map(([u, q]) => `${ldNum(q)} ${LD_UNIT[u]}`)].filter(Boolean);
  return { text: parts.join(' + ') || '0 box', kg, noKg, weight: kg ? `about ${ldWeightText(kg)}${noKg ? ` (${noKg} without weight)` : ''}` : '' };
}

// weight of one box: from the catalog, else size x thickness x 2.35 kg (tile is about 2.35 kg per sq m per mm)
function ldBoxKg(o, size, pcs) {
  if (Number(o?.weight_kg) > 0) return { kg: Number(o.weight_kg), est: false };
  const fromPacking = /([\d.]+)\s*kg/i.exec(o?.packing || '');
  if (fromPacking) return { kg: Number(fromPacking[1]), est: false };
  let m2 = Number(o?.box_sqft) > 0 ? Number(o.box_sqft) * 0.0929 : 0;
  const dims = /([\d.]+)x([\d.]+)/.exec(size || '');
  if (!m2 && dims && pcs > 0) m2 = (Number(dims[1]) * Number(dims[2]) / 10000) * pcs;
  if (!m2) return { kg: null, est: false };
  const thk = Number(o?.thickness_mm) > 0 ? Number(o.thickness_mm) : 9;
  return { kg: Math.round(m2 * thk * 2.35 * 10) / 10, est: true };
}

function ldPcsFromPacking(packing) { return Number((/(\d+)\s*pcs?\b/i.exec(packing || '') || [])[1]) || null; }
function ldUsualPcs(cm) {
  const m = /([\d.]+)x([\d.]+)/.exec(cm || '');
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y);
  return USUAL_PCS[`${Math.round(a)}x${Math.round(b)}`] || null;
}

// sizes as the showroom says them (4X2, 2X2) and, for the factory, in mm
function ldSize(it) {
  if (/^\s*[\d.]+x[\d.]+ cm\s*$/.test(it.size || '')) return printedSize(it.size);
  return it.size || '';
}
// 4x2 (feet, up to 10), 12x12 (inches), 600x1200 (mm) and "60x120 cm" all become "600x1200 mm", small side first
function ldSizeMm(it) {
  const s = (it.size || '').toLowerCase();
  const m = /([\d.]+)\s*[x*×]\s*([\d.]+)/.exec(s);
  if (!m) return it.size || '';
  let [a, b] = [Number(m[1]), Number(m[2])];
  const big = Math.max(a, b);
  const k = /cm/.test(s) ? 10 : /mm/.test(s) || big >= 100 ? 1 : big <= 10 && !/"|inch/.test(s) ? 300 : 25;
  [a, b] = [a * k, b * k].map((v) => Math.round(v)).sort((x, y) => x - y);
  return `${a}x${b} mm`;
}
function ldDate(d) { return d ? new Date(d + (d.length === 10 ? 'T00:00' : '')).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''; }
function ldToday() { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10); }

// ---------- loading the rows ----------

function ldRooms() { return ldRoomShown === 'all' ? Object.keys(SHOWROOMS) : [ldRoomShown]; }
function ldRoomForNew() { return ldRoomShown === 'all' ? showroom : ldRoomShown; }

async function ldLoad() {
  $('ld-status').textContent = 'Loading…';
  const since = new Date(Date.now() - 45 * 864e5).toISOString();
  const [{ data: items, error }, { data: trucks }] = await Promise.all([
    db.from('loading_items').select('*').in('showroom', ldRooms()).or(`status.not.in.(received,in_stock,delivered),updated_at.gt.${since}`).order('created_at').limit(3000),
    db.from('loading_trucks').select('*').in('showroom', ldRooms()).order('created_at', { ascending: false }).limit(200),
  ]);
  if (error) { $('ld-status').textContent = 'Could not load. Check your internet and try again.'; return false; }
  ldItems = items || [];
  ldTrucks = trucks || [];
  ldFillLists();
  return true;
}

function ldTruck(id) { return ldTrucks.find((t) => t.id === id); }

function ldFillLists() {
  const brands = [...new Set(ldItems.map((i) => i.brand))].sort();
  const cur = $('ld-brand').value;
  $('ld-brand').innerHTML = '<option value="">All companies</option>' + brands.map((b) => `<option>${esc(b)}</option>`).join('');
  $('ld-brand').value = brands.includes(cur) ? cur : '';
  const clients = [...new Set(ldItems.map((i) => i.client).filter(Boolean))].sort();
  $('ld-clients').innerHTML = clients.map((c) => `<option value="${esc(c)}">`).join('');
}

// ---------- the main list ----------

async function openLoading() {
  if (!ldRoomShown || (!isAdmin && ldRoomShown !== showroom)) ldRoomShown = showroom;
  $('ld-room').hidden = !isAdmin;
  $('ld-room').innerHTML = Object.entries(SHOWROOMS).map(([id, r]) => `<option value="${id}">${esc(r.name)}</option>`).join('')
    + '<option value="all">All showrooms</option>';
  $('ld-room').value = ldRoomShown;
  $('ld-room-name').textContent = isAdmin ? '' : `${SHOWROOMS[showroom].name} only`;
  if (current !== 'ld-view') show('ld-view');
  ldRender();
  await db.rpc('set_my_showroom', { p_showroom: showroom });     // the list follows the showroom picked on this phone
  if (await ldLoad()) ldRender();
}

function ldShownItems() {
  const brand = $('ld-brand').value;
  const words = $('ld-q').value.toLowerCase().split(/\s+/).filter(Boolean);
  return ldItems.filter((it) => {
    if (ldFilter === 'active' ? LD_CLOSED.has(it.status) : ldFilter !== 'all' && it.status !== ldFilter) return false;
    if (brand && it.brand !== brand) return false;
    if (!words.length) return true;
    const t = ldTruck(it.truck_id);
    const hay = [it.name, it.brand, it.client, it.size, ldSize(it), it.finish, it.order_no, t?.truck_no, t?.transporter].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

function ldChips() {
  const count = (pred) => ldItems.filter(pred);
  const chip = (id, label, items, color) => `<button type="button" class="ld-chip${ldFilter === id ? ' on' : ''}" data-ld-filter="${id}" style="--c:${color}">
    <b>${items.length}</b> ${esc(label)}<small>${esc(ldTotals(items).text)}</small></button>`;
  $('ld-chips').innerHTML = chip('active', 'All open', count((i) => !LD_CLOSED.has(i.status)), '#f05a28')
    + LD_STATUS.map((s) => chip(s.id, s.label, count((i) => i.status === s.id), s.color)).join('');
}

function ldItemRow(it, opts = {}) {
  const st = LD_ST[it.status];
  const t = ldTruck(it.truck_id);
  const extra = [
    it.order_no ? `Order ${esc(it.order_no)}` : '',
    it.status === 'not_ready' && it.ready_by ? `Ready by ${ldDate(it.ready_by)}` : '',
    t ? `Truck ${esc(t.truck_no)}${t.eta && !t.arrived ? `, arrives ${ldDate(t.eta)}` : ''}` : '',
    ldKg(it) != null ? `${it.kg_estimated ? 'about ' : ''}${ldWeightText(ldKg(it))}` : '',
  ].filter(Boolean).join(' · ');
  return `<li class="ld-item${ldChecked.has(it.id) ? ' on' : ''}" data-ld-item="${it.id}">
    ${opts.noCheck ? '' : `<label class="ld-check"><input type="checkbox" data-ld-check="${it.id}"${ldChecked.has(it.id) ? ' checked' : ''}></label>`}
    <button type="button" class="ld-item-main" data-ld-open="${it.id}">
      <span class="ld-name"><b>${esc(it.name)}</b> <span class="muted">${esc([ldSize(it), it.finish].filter(Boolean).join(' · '))}</span></span>
      <span class="ld-line"><b class="ld-qty">${esc(ldQtyText(it))}</b>${ldSplitText(it) ? `<span class="ld-split">${esc(ldSplitText(it))}</span>` : ''}
        ${opts.group === 'client' ? `<span>${esc(it.brand)}</span>` : opts.hideClient ? '' : `<span>${esc(it.client || 'No client name')}</span>`}
        ${ldRoomShown === 'all' ? `<span class="muted">${esc(SHOWROOMS[it.showroom]?.code || '')}</span>` : ''}</span>
      <span class="ld-line"><span class="ld-pill" style="--c:${st.color}">${esc(st.label)}</span> <span class="muted">${extra}</span></span>
    </button></li>`;
}

function ldGroups(items, key) {
  const g = new Map();
  for (const it of items) {
    const k = key === 'client' ? it.client || 'No client name' : it.brand;
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(it);
  }
  const order = LD_STATUS.map((s) => s.id);
  for (const list of g.values()) list.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.name.localeCompare(b.name));
  return [...g.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function ldRender() {
  ldChips();
  const items = ldShownItems();
  const by = $('ld-group').value;
  const tot = ldTotals(items);
  $('ld-status').textContent = ldItems.length
    ? `${items.length} item${items.length === 1 ? '' : 's'} · ${tot.text}${tot.weight ? ' · ' + tot.weight : ''}`
    : 'No items yet. Tap "+ Add items" to start.';
  $('ld-list').innerHTML = ldGroups(items, by).map(([k, list]) => {
    const t = ldTotals(list);
    return `<div class="ld-group card"><div class="ld-group-head"><b>${esc(k)}</b><span>${esc(t.text)}${t.kg ? ' · ' + esc(ldWeightText(t.kg)) : ''}</span></div>
      <ul class="ld-items">${list.map((it) => ldItemRow(it, { group: by })).join('')}</ul></div>`;
  }).join('');
  ldSelBar();
}

function ldSelBar() {
  for (const id of [...ldChecked]) if (!ldItems.some((i) => i.id === id)) ldChecked.delete(id);
  $('ld-selbar').hidden = !ldChecked.size || current !== 'ld-view';
  $('ld-selcount').textContent = `${ldChecked.size} selected`;
  $('ld-selnone2').hidden = !ldChecked.size;
  $('ld-selall').hidden = !ldShownItems().length;
}

// the Loading tab was replaced by DispatchDesk (Kirti 2026-12-16): the bottom bar button opens dispatch/.
// The helpers here (weights, sizes) are still used by dispatch-send.js.
// the bottom-bar button opens "Orders sent to Dispatch" (dispatch-send.js); DispatchDesk is for the dispatch team
$('ld-room').addEventListener('change', async () => { ldRoomShown = $('ld-room').value; ldChecked.clear(); if (await ldLoad()) ldRender(); });
$('ld-brand').addEventListener('change', ldRender);
$('ld-group').addEventListener('change', ldRender);
$('ld-q').addEventListener('input', ldRender);
$('ld-chips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ld-filter]');
  if (!b) return;
  ldFilter = ldFilter === b.dataset.ldFilter ? 'active' : b.dataset.ldFilter;
  ldRender();
});
$('ld-list').addEventListener('change', (e) => {
  const id = Number(e.target.dataset.ldCheck);
  if (!id) return;
  if (e.target.checked) ldChecked.add(id); else ldChecked.delete(id);
  e.target.closest('.ld-item').classList.toggle('on', e.target.checked);
  ldSelBar();
});
$('ld-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ld-open]');
  if (b) ldOpenItem(Number(b.dataset.ldOpen));
});
$('ld-selnone').addEventListener('click', () => { ldChecked.clear(); ldRender(); });
$('ld-selnone2').addEventListener('click', () => { ldChecked.clear(); ldRender(); });
$('ld-selall').addEventListener('click', () => { ldShownItems().forEach((i) => ldChecked.add(i.id)); ldRender(); });
$('ld-selchange').addEventListener('click', () => ldOpenSheet([...ldChecked]));
$('ld-seldel').addEventListener('click', async () => {
  const items = ldItems.filter((i) => ldChecked.has(i.id));
  if (!items.length) return;
  const names = items.slice(0, 5).map((i) => `${i.name} (${ldQtyText(i)})`).join('\n') + (items.length > 5 ? `\n… and ${items.length - 5} more` : '');
  if (!confirm(`Delete ${items.length} item${items.length === 1 ? '' : 's'}? This cannot be undone.\n\n${names}`)) return;
  const { error } = await db.from('loading_items').delete().in('id', items.map((i) => i.id));
  if (error) return ($('ld-status').textContent = 'Could not delete. Check your internet and try again.');
  ldChecked.clear();
  await ldLoad();
  ldRender();
});
document.querySelector('.ld-tabs').addEventListener('click', (e) => {
  const go = e.target.closest('[data-ld-go]')?.dataset.ldGo;
  if (go === 'add') ldOpenAdd();
  if (go === 'order') ldOpenOrder();
  if (go === 'trucks') ldOpenTrucks();
});
// the bar of ticked items shows only on the list screen
window.addEventListener('popstate', () => setTimeout(() => {
  ldSelBar();
  if (current === 'ld-view') ldRender();
  if (current === 'ld-trucks-view') ldRenderTrucks();
  if (current === 'ld-truck-view' && ldTruckId) ldRenderTruck();
}, 0));

// ---------- change status of one or many items ----------

function ldTruckOptions(selected) {
  const open = ldTrucks.filter((t) => !t.arrived || t.id === selected);
  return '<option value="">Choose the truck</option>' + open.map((t) => `<option value="${t.id}"${t.id === selected ? ' selected' : ''}>${esc(t.truck_no)}${t.transporter ? ' · ' + esc(t.transporter) : ''}${t.loaded_on ? ' · ' + ldDate(t.loaded_on) : ''}</option>`).join('')
    + '<option value="new">+ New truck</option>';
}

function ldTruckFields(t = {}, prefix = 'ld-tf') {
  return `<label>Truck number <input id="${prefix}-no" value="${esc(t.truck_no || '')}" autocomplete="off" placeholder="e.g. RJ19GF9940" style="text-transform: uppercase"></label>
    <label>Transporter name <input id="${prefix}-tr" value="${esc(t.transporter || '')}" autocomplete="off" placeholder="e.g. Manoj Cargo"></label>
    <label>Driver phone <input id="${prefix}-ph" type="tel" value="${esc(t.driver_phone || '')}" autocomplete="off"></label>
    <div class="qty-row">
      <label>Loaded on <input id="${prefix}-on" type="date" value="${esc(t.loaded_on || ldToday())}"></label>
      <label>Expected arrival <input id="${prefix}-eta" type="date" value="${esc(t.eta || '')}"></label>
    </div>
    <label>Note <input id="${prefix}-note" value="${esc(t.note || '')}" autocomplete="off" placeholder="e.g. LR 3712, bill numbers"></label>`;
}
function ldReadTruck(prefix = 'ld-tf') {
  const v = (s) => $(`${prefix}-${s}`).value.trim();
  return { truck_no: v('no').toUpperCase(), transporter: v('tr') || null, driver_phone: v('ph') || null,
    loaded_on: v('on') || null, eta: v('eta') || null, note: v('note') || null };
}

function ldOpenSheet(ids) {
  if (!ids.length) return;
  ldSheetIds = ids;
  ldSheetPick = null;
  const one = ids.length === 1 ? ldItems.find((i) => i.id === ids[0]) : null;
  $('ld-sheet-title').textContent = one ? `${one.name}: where is it now?` : `${ids.length} items: where are they now?`;
  $('ld-sheet-status').innerHTML = LD_STATUS.map((s) => `<button type="button" data-ld-st="${s.id}" style="--c:${s.color}">${esc(s.long)}</button>`).join('');
  $('ld-sheet-extra').innerHTML = '';
  $('ld-sheet-apply').disabled = true;
  $('ld-sheet-msg').textContent = '';
  $('ld-sheet').hidden = false;
}

function ldSheetExtra(st) {
  const one = ldSheetIds.length === 1 ? ldItems.find((i) => i.id === ldSheetIds[0]) : null;
  if (st === 'ordered') return `<label>Factory order number <input id="ld-s-order" value="${esc(one?.order_no || '')}" autocomplete="off" placeholder="e.g. SOP29788"></label>`;
  if (st === 'not_ready') return `<label>When will the factory have it ready? <input id="ld-s-date" type="date" value="${esc(one?.ready_by || '')}"></label>`;
  if (st === 'loaded') return `<label>Which truck? <select id="ld-s-truck">${ldTruckOptions(one?.truck_id)}</select></label>
    <div id="ld-s-newtruck" hidden>${ldTruckFields({}, 'ld-st')}</div>
    ${one ? `<label>How much went on the truck? (${esc(LD_UNIT[one.unit])}) <input id="ld-s-part" type="number" inputmode="decimal" value="${esc(one.qty)}"></label>
    <p class="muted">If less went than ordered, the rest stays in the list as a separate line.</p>` : ''}`;
  return '';
}

$('ld-sheet-status').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ld-st]');
  if (!b) return;
  ldSheetPick = b.dataset.ldSt;
  $('ld-sheet-status').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  $('ld-sheet-extra').innerHTML = ldSheetExtra(ldSheetPick);
  $('ld-sheet-apply').disabled = false;
});
$('ld-sheet-extra').addEventListener('change', (e) => {
  if (e.target.id === 'ld-s-truck') $('ld-s-newtruck').hidden = e.target.value !== 'new';
});
$('ld-sheet-close').addEventListener('click', () => ($('ld-sheet').hidden = true));
$('ld-sheet').addEventListener('click', (e) => { if (e.target.id === 'ld-sheet') $('ld-sheet').hidden = true; });

async function ldNewTruck(t, room) {
  const { data, error } = await db.from('loading_trucks').insert({ ...t, showroom: room }).select().single();
  if (error) throw error;
  ldTrucks.unshift(data);
  return data;
}

$('ld-sheet-apply').addEventListener('click', async () => {
  const st = ldSheetPick;
  if (!st) return;
  const patch = { status: st };
  const msg = (t) => ($('ld-sheet-msg').textContent = t);
  if (st === 'ordered' && $('ld-s-order').value.trim()) patch.order_no = $('ld-s-order').value.trim();
  if (st === 'not_ready') patch.ready_by = $('ld-s-date').value || null;
  if (st === 'ready' || st === 'pending') patch.ready_by = null;
  const items = ldSheetIds.map((id) => ldItems.find((i) => i.id === id)).filter(Boolean);
  $('ld-sheet-apply').disabled = true;
  msg('Saving…');
  try {
    if (st === 'loaded') {
      let truck = $('ld-s-truck').value;
      if (!truck) { $('ld-sheet-apply').disabled = false; return msg('Choose the truck first.'); }
      if (truck === 'new') {
        const t = ldReadTruck('ld-st');
        if (!t.truck_no) { $('ld-sheet-apply').disabled = false; return msg('Type the truck number.'); }
        truck = (await ldNewTruck(t, items[0].showroom)).id;
      }
      patch.truck_id = Number(truck);
      patch.ready_by = null;
      // part of one item loaded: the rest stays as a new line with the old status
      const one = items.length === 1 ? items[0] : null;
      const part = one ? Number($('ld-s-part').value) : 0;
      if (one && part > 0 && part < Number(one.qty)) {
        const { id, created_at, updated_at, updated_name, log, created_by, ...copy } = one;
        // the client's boxes go first on the truck; whatever is left of them stays with the rest
        const cq = one.client_qty == null ? null : Number(one.client_qty);
        const { error } = await db.from('loading_items').insert({ ...copy, qty: Math.round((one.qty - part) * 100) / 100, truck_id: null,
          client_qty: cq == null ? null : Math.max(0, Math.round((cq - Math.min(cq, part)) * 100) / 100) });
        if (error) throw error;
        patch.qty = part;
        if (cq != null) patch.client_qty = Math.min(cq, part);
      }
    }
    if (st !== 'loaded' && st !== 'received') patch.truck_id = null;
    const { error } = await db.from('loading_items').update(patch).in('id', items.map((i) => i.id));
    if (error) throw error;
    $('ld-sheet').hidden = true;
    ldChecked.clear();
    await ldLoad();
    if (current === 'ld-item-view') ldOpenItem(ldItemId, false);
    else if (current === 'ld-truck-view') ldRenderTruck();
    else ldRender();
  } catch {
    $('ld-sheet-apply').disabled = false;
    msg('Could not save. Check your internet and try again.');
  }
});

// ---------- one item ----------

function ldOpenItem(id, go = true) {
  const it = ldItems.find((i) => i.id === id);
  if (!it) return;
  ldItemId = id;
  const st = LD_ST[it.status];
  $('ld-item-title').textContent = it.name;
  $('ld-item-sub').textContent = `${it.brand} · ${ldQtyText(it)} · ${it.client || 'No client name'}`;
  $('ld-item-form').innerHTML = `
    <p><span class="ld-pill" style="--c:${st.color}">${esc(st.long)}</span></p>
    <button type="button" class="primary small ld-item-status" id="ld-item-status">Change where it is</button>
    <label>Client name <input id="ld-i-client" list="ld-clients" value="${esc(it.client || '')}" autocomplete="off"></label>
    <label>Company <input id="ld-i-brand" list="ld-brands" value="${esc(it.brand)}" autocomplete="off"></label>
    <label>Tile name <input id="ld-i-name" value="${esc(it.name)}" autocomplete="off"></label>
    <div class="qty-row">
      <label>Size <input id="ld-i-size" value="${esc(ldSize(it))}" autocomplete="off"></label>
      <label>Finish <input id="ld-i-finish" list="ld-finishes" value="${esc(it.finish || '')}" autocomplete="off"></label>
    </div>
    <div class="qty-row">
      <label>Order quantity <input id="ld-i-qty" type="number" inputmode="decimal" value="${esc(it.qty)}"></label>
      <label>In <select id="ld-i-unit">${Object.entries({ box: 'Boxes', pcs: 'Pieces', sqft: 'Sq ft' }).map(([v, l]) => `<option value="${v}"${v === it.unit ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <label>Client needs only <input id="ld-i-cq" type="number" inputmode="decimal" value="${esc(it.client_qty ?? '')}" placeholder="empty = the client needs all"></label>
    ${ldSplitText(it) ? `<p class="muted">${esc(ldSplitText(it))}</p>` : ''}
    <div class="qty-row">
      <label>Weight of 1 box (kg) <input id="ld-i-kg" type="number" inputmode="decimal" value="${esc(it.kg_per_box ?? '')}"></label>
      <label>Factory order no. <input id="ld-i-order" value="${esc(it.order_no || '')}" autocomplete="off"></label>
    </div>
    ${it.kg_estimated ? '<p class="muted">The weight is worked out from the size. Change it if the factory paper shows the real weight.</p>' : ''}
    <label>Ready at factory by <input id="ld-i-ready" type="date" value="${esc(it.ready_by || '')}"></label>
    <label>Truck <select id="ld-i-truck">${ldTruckOptions(it.truck_id).replace('<option value="new">+ New truck</option>', '').replace('Choose the truck', 'No truck')}</select></label>
    <label>Note <input id="ld-i-note" value="${esc(it.note || '')}" autocomplete="off"></label>
    <p class="muted">${it.updated_name ? `Last change by ${esc(it.updated_name)}, ` : 'Last change '}${new Date(it.updated_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}${ldRoomShown === 'all' ? ' · ' + esc(SHOWROOMS[it.showroom].name) : ''}</p>`;
  $('ld-item-log').innerHTML = (it.log || []).slice().reverse().map((l) => `<li><b>${esc(LD_ST[l.status]?.label || l.status)}</b> · ${esc(ldNum(l.qty))} ${esc(LD_UNIT[it.unit])}${l.truck && ldTruck(l.truck) ? ' · truck ' + esc(ldTruck(l.truck).truck_no) : ''}
    <span class="muted">${new Date(l.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}${l.by ? ' · ' + esc(l.by) : ''}</span></li>`).join('');
  $('ld-item-msg').textContent = '';
  if (go) show('ld-item-view');
}

$('ld-item-form').addEventListener('click', (e) => { if (e.target.id === 'ld-item-status') ldOpenSheet([ldItemId]); });

$('ld-item-save').addEventListener('click', async () => {
  const it = ldItems.find((i) => i.id === ldItemId);
  const v = (id) => $(id).value.trim();
  const qty = Number(v('ld-i-qty'));
  if (!v('ld-i-name') || !v('ld-i-brand') || !(qty > 0)) return ($('ld-item-msg').textContent = 'Tile name, company and quantity are needed.');
  const size = v('ld-i-size');
  const patch = {
    client: v('ld-i-client') || null, brand: v('ld-i-brand'), name: v('ld-i-name'),
    size: size === ldSize(it) ? it.size : size || null, finish: v('ld-i-finish') || null,
    qty, unit: $('ld-i-unit').value, order_no: v('ld-i-order') || null, ready_by: v('ld-i-ready') || null,
    truck_id: Number(v('ld-i-truck')) || null, note: v('ld-i-note') || null,
    client_qty: v('ld-i-cq') === '' ? null : Number(v('ld-i-cq')),
  };
  if (patch.client_qty != null && !(patch.client_qty >= 0 && patch.client_qty <= qty)) return ($('ld-item-msg').textContent = 'The client\'s quantity must be between 0 and the order quantity.');
  const kg = Number(v('ld-i-kg'));
  if (kg > 0 && kg !== Number(it.kg_per_box)) { patch.kg_per_box = kg; patch.kg_estimated = false; }
  if (!kg) { patch.kg_per_box = null; patch.kg_estimated = false; }
  $('ld-item-msg').textContent = 'Saving…';
  const { error } = await db.from('loading_items').update(patch).eq('id', it.id);
  if (error) return ($('ld-item-msg').textContent = 'Could not save. Check your internet and try again.');
  await ldLoad();
  ldOpenItem(it.id, false);
  $('ld-item-msg').textContent = 'Saved.';
});

$('ld-item-delete2').addEventListener('click', () => $('ld-item-delete').click());
$('ld-item-delete').addEventListener('click', async () => {
  const it = ldItems.find((i) => i.id === ldItemId);
  if (!it || !confirm(`Delete ${it.name} (${ldQtyText(it)}) for ${it.client || 'no client'}?`)) return;
  const { error } = await db.from('loading_items').delete().eq('id', it.id);
  if (error) return ($('ld-item-msg').textContent = 'Could not delete. Check your internet and try again.');
  ldItems = ldItems.filter((i) => i.id !== it.id);
  goBack();
});

// ---------- adding items ----------

function ldOpenAdd() {
  $('ld-add-room').textContent = `For ${SHOWROOMS[ldRoomForNew()].name}`;
  $('ld-add-status').innerHTML = LD_STATUS.filter((s) => !['loaded', 'received', 'delivered'].includes(s.id))
    .map((s) => `<option value="${s.id}">${esc(s.long)}</option>`).join('');
  $('ld-save-msg').textContent = '';
  ldFillBrands();
  ldRenderDraft();
  show('ld-add-view');
  loadQuick();
}

async function ldFillBrands() {
  if ($('ld-brands').options.length) return;
  const { data } = await db.rpc('tile_filters');
  const all = [...new Set([...(data?.brands || []), ...LD_EXTRA_BRANDS, ...ldItems.map((i) => i.brand)])].sort();
  $('ld-brands').innerHTML = all.map((b) => `<option value="${esc(b)}">`).join('');
}

let ldSuggestTurn = 0;
$('ld-add-q').addEventListener('input', async () => {
  const q = $('ld-add-q').value.trim();
  const turn = ++ldSuggestTurn;
  if (!q) return ($('ld-add-suggest').hidden = true);
  let tiles = findQuick(q, { fits: false })?.tiles;
  if (!tiles?.length) {
    const { data } = await db.rpc('suggest_tiles', { q, p_brand: null, p_size: null });
    if (turn !== ldSuggestTurn) return;
    tiles = data || [];
  }
  if (!tiles.length) { $('ld-add-suggest').innerHTML = '<li class="muted" style="padding:10px">Not found. Try fewer letters, or type it yourself below.</li>'; $('ld-add-suggest').hidden = false; return; }
  $('ld-add-suggest').innerHTML = tiles.map((t) => `<li><button type="button" data-ld-tile="${t.id}" data-brand="${esc(t.brand)}" data-name="${esc(t.name)}">
    ${thumbSpot(t.thumb_path)}<span><b>${esc(t.name)}</b> <span class="muted">${esc(t.brand)}</span></span></button></li>`).join('');
  $('ld-add-suggest').hidden = false;
  fillThumbs($('ld-add-suggest'), () => turn === ldSuggestTurn);
});
document.addEventListener('click', (e) => { if (!e.target.closest('#ld-add-view .suggest-wrap')) $('ld-add-suggest').hidden = true; });

$('ld-add-suggest').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ld-tile]');
  if (!b) return;
  $('ld-add-suggest').hidden = true;
  $('ld-add-typed-form').hidden = true;
  const tile = { id: Number(b.dataset.ldTile), brand: b.dataset.brand, name: b.dataset.name };
  $('ld-add-q').value = tile.name;
  $('ld-add-pick').innerHTML = '<p class="muted">Loading sizes…</p>';
  const { data } = await db.from('offers').select('id, size, finish, packing, box_sqft, weight_kg, thickness_mm').eq('tile_id', tile.id);
  const offers = sortOffers(data || []);
  ldPicked = { tile, offers, offer: offers.length === 1 ? offers[0] : null };
  ldShowPick();
});

function ldShowPick() {
  const { tile, offers, offer } = ldPicked;
  $('ld-add-pick').innerHTML = `<p><b>${esc(tile.name)}</b> <span class="muted">${esc(tile.brand)}</span></p>
    ${offers.length ? '<p class="muted">Choose the size and finish:</p>' : '<p class="muted">No sizes in the app for this tile. Type the size in the box below.</p>'}
    <div class="ld-offers">${offers.map((o) => `<button type="button" class="${offer?.id === o.id ? 'on' : ''}" data-ld-offer="${o.id}">
      ${esc(printedSize(o.size) || o.size || '')}${o.finish ? ' · ' + esc(o.finish) : ''}<small>${esc(o.size || '')}${o.packing ? ' · ' + esc(o.packing.split(',')[0]) : ''}</small></button>`).join('')}</div>
    ${offers.length ? '' : '<label>Size <input id="ld-p-size" placeholder="e.g. 600x1200 or 4x2"></label><label>Finish <input id="ld-p-finish" list="ld-finishes"></label>'}`;
  $('ld-add-qty').hidden = !(offer || !offers.length);
  if (!$('ld-add-qty').hidden) $('ld-add-n').focus();
}

$('ld-add-pick').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ld-offer]');
  if (!b) return;
  ldPicked.offer = ldPicked.offers.find((o) => o.id === Number(b.dataset.ldOffer));
  ldShowPick();
});

$('ld-add-typed').addEventListener('click', () => {
  const open = $('ld-add-typed-form').hidden;
  $('ld-add-typed-form').hidden = !open;
  ldPicked = null;
  $('ld-add-pick').innerHTML = '';
  $('ld-add-qty').hidden = !open;
  if (open) { $('ld-add-q').value = ''; $('ld-t-brand').focus(); }
});

$('ld-add-one').addEventListener('click', () => {
  const qty = Number($('ld-add-n').value);
  const unit = $('ld-add-unit').value;
  const msg = (t) => ($('ld-add-msg').textContent = t);
  if (!(qty > 0)) return msg('Type the quantity.');
  const cqText = $('ld-add-cq').value.trim();
  const cq = cqText === '' ? null : Number(cqText);
  if (cq != null && !(cq >= 0 && cq <= qty)) return msg('"Client needs only" must be less than the order quantity.');
  let row;
  if (ldPicked) {
    const o = ldPicked.offer || {};
    const size = o.size || $('ld-p-size')?.value.trim() || null;
    const cm = o.size || handSizeCm(size || '');
    const pcs = ldPcsFromPacking(o.packing) || ldUsualPcs(cm);
    const box = Number(o.box_sqft) || (cm && pcs ? chargedBoxSqft({ size: cm, packing: `${pcs} pcs` }) : null);
    const w = ldBoxKg(o, cm, pcs);
    row = { brand: ldPicked.tile.brand, tile_id: ldPicked.tile.id, offer_id: o.id || null, name: ldPicked.tile.name,
      size, finish: o.finish || $('ld-p-finish')?.value.trim() || null, pcs_per_box: pcs, box_sqft: box, kg_per_box: w.kg, kg_estimated: w.est };
  } else {
    const v = (id) => $(id).value.trim();
    if (!v('ld-t-brand') || !v('ld-t-name')) return msg('Type the company and the tile name.');
    const cm = handSizeCm(v('ld-t-size'));
    const pcs = Number(v('ld-t-pcs')) || ldUsualPcs(cm);
    const box = cm && pcs ? chargedBoxSqft({ size: cm, packing: `${pcs} pcs` }) : null;
    const typedKg = Number(v('ld-t-kg'));
    const w = typedKg > 0 ? { kg: typedKg, est: false } : ldBoxKg({ thickness_mm: null }, cm, pcs);
    row = { brand: v('ld-t-brand'), tile_id: null, offer_id: null, name: v('ld-t-name'), size: v('ld-t-size') || null,
      finish: v('ld-t-finish') || null, pcs_per_box: pcs || null, box_sqft: box, kg_per_box: w.kg, kg_estimated: w.est };
    ['ld-t-name', 'ld-t-size', 'ld-t-finish', 'ld-t-pcs', 'ld-t-kg'].forEach((id) => ($(id).value = ''));
  }
  ldDraft.push({ ...row, qty, unit, client_qty: cq != null && cq < qty ? cq : null, client: $('ld-add-client').value.trim() || null });
  $('ld-add-cq').value = '';
  msg(`Added ${row.name}. Add the next tile, or save below.`);
  $('ld-add-q').value = '';
  ldPicked = null;
  $('ld-add-pick').innerHTML = '';
  $('ld-add-qty').hidden = $('ld-add-typed-form').hidden;
  $('ld-add-n').value = '';
  ldRenderDraft();
});

function ldRenderDraft() {
  $('ld-draft-count').textContent = ldDraft.length ? `(${ldDraft.length})` : '';
  $('ld-draft').innerHTML = ldDraft.length
    ? ldDraft.map((d, i) => `<li class="ld-draft-row"><span><b>${esc(d.name)}</b> <span class="muted">${esc(d.brand)} · ${esc([ldSize(d), d.finish].filter(Boolean).join(' · '))}</span><br>
      <b>${esc(ldQtyText(d))}</b>${ldSplitText(d) ? ` (${esc(ldSplitText(d))})` : ''} · ${esc(d.client || 'No client name')}${ldKg(d) ? ` · <span class="muted">${d.kg_estimated ? 'about ' : ''}${ldWeightText(ldKg(d))}</span>` : ''}</span>
      <button type="button" class="link" data-ld-undraft="${i}">Remove</button></li>`).join('')
    : '<li class="muted">Nothing added yet.</li>';
  $('ld-add-save').disabled = !ldDraft.length;
}

$('ld-draft').addEventListener('click', (e) => {
  const i = e.target.dataset.ldUndraft;
  if (i === undefined) return;
  ldDraft.splice(Number(i), 1);
  ldRenderDraft();
});
$('ld-add-status').addEventListener('change', () => ($('ld-add-order-wrap').hidden = $('ld-add-status').value === 'to_order'));

$('ld-add-save').addEventListener('click', async () => {
  if (!ldDraft.length) return;
  const status = $('ld-add-status').value;
  const order = $('ld-add-order').value.trim() || null;
  const room = ldRoomForNew();
  $('ld-save-msg').textContent = 'Saving…';
  $('ld-add-save').disabled = true;
  const { error } = await db.from('loading_items').insert(ldDraft.map((d) => ({ ...d, showroom: room, status, order_no: status === 'to_order' ? null : order })));
  $('ld-add-save').disabled = false;
  if (error) return ($('ld-save-msg').textContent = 'Could not save. Check your internet and try again.');
  const n = ldDraft.length;
  ldDraft = [];
  $('ld-add-order').value = '';
  ldRenderDraft();
  await ldLoad();
  $('ld-save-msg').textContent = `${n} item${n === 1 ? '' : 's'} saved. Add more, or go Back to the list.`;
});

// ---------- the order list for one company (no client names) ----------

let ldOrderTicked = new Set();

function ldOpenOrder() {
  const brands = [...new Set(ldItems.filter((i) => !LD_CLOSED.has(i.status)).map((i) => i.brand))];
  const toOrder = (b) => ldItems.filter((i) => i.brand === b && i.status === 'to_order').length;
  brands.sort((a, b) => toOrder(b) - toOrder(a) || a.localeCompare(b));
  $('ld-o-brand').innerHTML = brands.length
    ? brands.map((b) => `<option value="${esc(b)}">${esc(b)}${toOrder(b) ? ` (${toOrder(b)} to order)` : ''}</option>`).join('')
    : '<option value="">No items yet</option>';
  const pre = $('ld-brand').value;
  if (pre && brands.includes(pre)) $('ld-o-brand').value = pre;
  $('ld-o-msg').textContent = '';
  ldOrderItems(true);
  show('ld-order-view');
}

function ldOrderCandidates() {
  const b = $('ld-o-brand').value;
  const ok = $('ld-o-all').checked ? ['to_order', 'ordered', 'not_ready', 'ready', 'pending'] : ['to_order'];
  return ldItems.filter((i) => i.brand === b && ok.includes(i.status));
}

function ldOrderItems(reset) {
  const items = ldOrderCandidates();
  if (reset) ldOrderTicked = new Set(items.filter((i) => i.status === 'to_order').map((i) => i.id));
  $('ld-o-items').innerHTML = items.length
    ? items.map((it) => `<li><label class="choice ld-o-line"><input type="checkbox" data-ld-o="${it.id}"${ldOrderTicked.has(it.id) ? ' checked' : ''}>
      <span><b>${esc(it.name)}</b> ${esc([ldSize(it), it.finish].filter(Boolean).join(' · '))} · <b>${esc(ldQtyText(it))}</b><br>
      <span class="muted">${esc(it.client || 'No client name')}${ldSplitText(it) ? ' (' + esc(ldSplitText(it)) + ')' : ''} · ${esc(LD_ST[it.status].label)}</span></span></label></li>`).join('')
    : '<li class="muted">No items "To order" for this company. Tick "Also show items already ordered" to see the others.</li>';
  ldOrderPreview();
}

// same tile, size and finish for many clients: one line, quantities added
function ldMerged(items) {
  const m = new Map();
  for (const it of items) {
    const k = [it.name.toLowerCase().trim(), ldSizeMm(it), (it.finish || '').toLowerCase(), it.unit].join('|');
    const row = m.get(k);
    if (row) { row.qty += Number(it.qty); row.items.push(it); } else m.set(k, { ...it, qty: Number(it.qty), items: [it] });
  }
  return [...m.values()];
}

function ldOrderRows() {
  return ldMerged(ldItems.filter((i) => ldOrderTicked.has(i.id)));
}

function ldOrderPreview() {
  const rows = ldOrderRows();
  const t = ldTotals(rows);
  $('ld-o-preview').innerHTML = rows.length
    ? `<h3>${esc($('ld-o-brand').value)}: ${rows.length} tile${rows.length === 1 ? '' : 's'}, ${esc(t.text)}</h3>
      <table class="by-person"><tr><th>Tile</th><th>Size</th><th>Finish</th><th>Qty</th></tr>
      ${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(ldSizeMm(r))}</td><td>${esc(r.finish || '')}</td><td><b>${esc(ldQtyText(r))}</b></td></tr>`).join('')}</table>
      ${t.weight ? `<p class="muted">Weight ${esc(t.weight)}</p>` : ''}`
    : '<p class="muted">Tick the items to put on the list.</p>';
  $('ld-o-mark').disabled = !rows.length;
}

$('ld-o-brand').addEventListener('change', () => ldOrderItems(true));
$('ld-o-selall').addEventListener('click', () => { ldOrderCandidates().forEach((i) => ldOrderTicked.add(i.id)); ldOrderItems(false); });
$('ld-o-selnone').addEventListener('click', () => { ldOrderTicked.clear(); ldOrderItems(false); });
$('ld-o-all').addEventListener('change', () => ldOrderItems(false));
$('ld-o-items').addEventListener('change', (e) => {
  const id = Number(e.target.dataset.ldO);
  if (!id) return;
  if (e.target.checked) ldOrderTicked.add(id); else ldOrderTicked.delete(id);
  ldOrderPreview();
});

function ldOrderTitle() { return `Order from ${SHOWROOMS[ldRoomForNew()].name} to ${$('ld-o-brand').value}`; }

$('ld-o-pic').addEventListener('click', () => {
  const rows = ldOrderRows();
  if (!rows.length) return;
  const t = ldTotals(rows);
  ldPicture({
    title: ldOrderTitle(),
    sub: `${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} · ${rows.length} tiles · ${t.text}${t.kg ? ' · about ' + ldWeightText(t.kg) : ''}`,
    cols: [['No.', 0.07], ['Tile', 0.43], ['Size', 0.18], ['Finish', 0.16], ['Qty', 0.16]],
    groups: [{ rows: rows.map((r, i) => [String(i + 1), r.name, ldSizeMm(r), r.finish || '', ldQtyText(r)]) }],
    foot: $('ld-o-note').value.trim(),
  }, `${$('ld-o-brand').value} order.png`);
});

$('ld-o-wa').addEventListener('click', () => {
  const rows = ldOrderRows();
  if (!rows.length) return;
  const t = ldTotals(rows);
  const text = [`*${ldOrderTitle()}*`, new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }), '',
    ...rows.map((r, i) => `${i + 1}. ${r.name} - ${ldSizeMm(r)}${r.finish ? ' - ' + r.finish : ''} - *${ldQtyText(r)}*`),
    '', `Total: ${t.text}`, $('ld-o-note').value.trim()].filter((l, i, a) => l || a[i - 1]).join('\n');
  ldWhatsApp(text);
});

$('ld-o-mark').addEventListener('click', async () => {
  const ids = [...ldOrderTicked].filter((id) => ldItems.find((i) => i.id === id)?.status === 'to_order');
  if (!ids.length) return ($('ld-o-msg').textContent = 'These are already marked as ordered.');
  const patch = { status: 'ordered' };
  if ($('ld-o-no').value.trim()) patch.order_no = $('ld-o-no').value.trim();
  $('ld-o-msg').textContent = 'Saving…';
  const { error } = await db.from('loading_items').update(patch).in('id', ids);
  if (error) return ($('ld-o-msg').textContent = 'Could not save. Check your internet and try again.');
  await ldLoad();
  $('ld-o-no').value = '';
  ldOrderItems(true);
  $('ld-o-msg').textContent = `${ids.length} item${ids.length === 1 ? '' : 's'} marked "Order placed".`;
});

// ---------- trucks ----------

function ldOpenTrucks() {
  $('ld-truck-form-new').innerHTML = ldTruckFields({}, 'ld-nt');
  $('ld-new-truck').open = false;
  $('ld-trucks-msg').textContent = '';
  ldRenderTrucks();
  show('ld-trucks-view');
}

function ldTruckItems(id) { return ldItems.filter((i) => i.truck_id === id); }

function ldRenderTrucks() {
  $('ld-trucks').innerHTML = ldTrucks.length ? ldTrucks.map((t) => {
    const tot = ldTotals(ldTruckItems(t.id));
    const brands = [...new Set(ldTruckItems(t.id).map((i) => i.brand))].join(', ');
    return `<button type="button" class="card pad ld-truck${t.arrived ? ' done' : ''}" data-ld-truck="${t.id}">
      <b>${esc(t.truck_no)}</b> ${t.arrived ? '<span class="ld-pill" style="--c:#64748b">Arrived</span>' : t.eta ? `<span class="ld-pill" style="--c:#0d8a8a">Arrives ${ldDate(t.eta)}</span>` : ''}
      <span class="muted">${esc([t.transporter, t.loaded_on ? 'loaded ' + ldDate(t.loaded_on) : '', t.driver_phone ? 'driver ' + t.driver_phone : ''].filter(Boolean).join(' · '))}</span>
      <span>${esc(tot.text)}${tot.kg ? ' · ' + esc(ldWeightText(tot.kg)) : ''}${brands ? ' · ' + esc(brands) : ''}</span></button>`;
  }).join('') : '<p class="muted">No trucks yet.</p>';
}

$('ld-trucks').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ld-truck]');
  if (b) ldOpenTruck(Number(b.dataset.ldTruck));
});

$('ld-truck-create').addEventListener('click', async () => {
  const t = ldReadTruck('ld-nt');
  if (!t.truck_no) return ($('ld-trucks-msg').textContent = 'Type the truck number.');
  try {
    await ldNewTruck(t, ldRoomForNew());
    $('ld-truck-form-new').innerHTML = ldTruckFields({}, 'ld-nt');
    $('ld-new-truck').open = false;
    $('ld-trucks-msg').textContent = 'Truck saved. To put items on it: on the list, tick the items, tap "Change status", choose "Loaded" and this truck.';
    ldRenderTrucks();
  } catch {
    $('ld-trucks-msg').textContent = 'Could not save. Check your internet and try again.';
  }
});

function ldOpenTruck(id) {
  ldTruckId = id;
  $('ld-truck-edit').open = false;
  ldRenderTruck();
  show('ld-truck-view');
}

function ldRenderTruck() {
  const t = ldTruck(ldTruckId);
  if (!t) return;
  $('ld-truck-title').textContent = `Truck ${t.truck_no}`;
  $('ld-truck-form').innerHTML = ldTruckFields(t, 'ld-et');
  $('ld-truck-info').innerHTML = [t.transporter ? esc(t.transporter) : '', t.loaded_on ? 'Loaded ' + ldDate(t.loaded_on) : '',
    t.arrived ? '<b>Arrived</b>' : t.eta ? `<b>Arrives ${ldDate(t.eta)}</b>` : 'Arrival date not known yet', t.note ? esc(t.note) : ''].filter(Boolean).join(' · ')
    + (t.driver_phone ? `<br><a class="link" href="tel:${esc(t.driver_phone.replace(/[^\d+]/g, ''))}">📞 Call the driver ${esc(t.driver_phone)}</a>` : '');
  const items = ldTruckItems(t.id);
  const tot = ldTotals(items);
  $('ld-truck-sum').textContent = `${items.length} items · ${tot.text}${tot.weight ? ' · ' + tot.weight : ''}`;
  $('ld-truck-items').innerHTML = ldGroups(items, 'brand').map(([k, list]) => {
    const g = ldTotals(list);
    return `<div class="ld-group card"><div class="ld-group-head"><b>${esc(k)}</b><span>${esc(g.text)}${g.kg ? ' · ' + esc(ldWeightText(g.kg)) : ''}</span></div>
      <ul class="ld-items">${list.map((it) => ldItemRow(it, { noCheck: true })).join('')}</ul></div>`;
  }).join('') || '<p class="muted">No items on this truck yet. On the list, tick items, tap "Change status", choose "Loaded" and this truck.</p>';
  $('ld-truck-arrived').hidden = t.arrived;
  $('ld-truck-msg').textContent = '';
}

$('ld-truck-items').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ld-open]');
  if (b) ldOpenItem(Number(b.dataset.ldOpen));
});

$('ld-truck-save').addEventListener('click', async () => {
  const patch = ldReadTruck('ld-et');
  if (!patch.truck_no) return ($('ld-truck-msg').textContent = 'Type the truck number.');
  const { data, error } = await db.from('loading_trucks').update(patch).eq('id', ldTruckId).select().single();
  if (error) return ($('ld-truck-msg').textContent = 'Could not save. Check your internet and try again.');
  ldTrucks = ldTrucks.map((t) => (t.id === data.id ? data : t));
  ldRenderTruck();
  $('ld-truck-edit').open = false;
  $('ld-truck-msg').textContent = 'Saved.';
});

$('ld-truck-arrived').addEventListener('click', async () => {
  const t = ldTruck(ldTruckId);
  if (!confirm(`Has truck ${t.truck_no} arrived? All its items will be marked "Received".`)) return;
  const ids = ldTruckItems(t.id).map((i) => i.id);
  const [{ error: e1 }, { error: e2 }] = await Promise.all([
    db.from('loading_trucks').update({ arrived: true }).eq('id', t.id),
    ids.length ? db.from('loading_items').update({ status: 'received' }).in('id', ids) : { error: null },
  ]);
  if (e1 || e2) return ($('ld-truck-msg').textContent = 'Could not save. Check your internet and try again.');
  await ldLoad();
  ldRenderTruck();
  $('ld-truck-msg').textContent = 'Marked as arrived.';
});

$('ld-truck-delete').addEventListener('click', async () => {
  const t = ldTruck(ldTruckId);
  const n = ldTruckItems(t.id).length;
  if (!confirm(`Delete truck ${t.truck_no}?${n ? ` Its ${n} items stay in the list, without a truck.` : ''}`)) return;
  const { error } = await db.from('loading_trucks').delete().eq('id', t.id);
  if (error) return ($('ld-truck-msg').textContent = 'Could not delete. Check your internet and try again.');
  await ldLoad();
  goBack();
});

function ldTruckHead(t) {
  return [t.transporter, t.driver_phone ? 'Driver ' + t.driver_phone : '', t.loaded_on ? 'Loaded ' + ldDate(t.loaded_on) : '', t.eta ? 'Arrives ' + ldDate(t.eta) : ''].filter(Boolean).join(' · ');
}

document.querySelector('#ld-truck-view .ld-share-row').addEventListener('click', (e) => {
  const how = e.target.closest('[data-ld-tshare]')?.dataset.ldTshare;
  if (!how) return;
  const t = ldTruck(ldTruckId);
  const items = ldTruckItems(t.id);
  if (!items.length) return;
  const hide = $('ld-t-hide-client').checked;
  const tot = ldTotals(items);
  const title = `Truck ${t.truck_no}`;
  const sub = `${ldTruckHead(t)}${ldTruckHead(t) ? ' · ' : ''}${tot.text}${tot.kg ? ' · about ' + ldWeightText(tot.kg) : ''}`;
  ldShareList(how, title, sub, items, hide, 'brand');
});

// ---------- sharing a list: picture or WhatsApp text ----------

document.querySelector('#ld-view .ld-share-row').addEventListener('click', (e) => {
  const how = e.target.closest('[data-ld-share]')?.dataset.ldShare;
  if (!how) return;
  const items = ldShownItems();
  if (!items.length) return;
  const f = ldFilter === 'active' ? 'Open items' : ldFilter === 'all' ? 'All items' : LD_ST[ldFilter].long;
  const room = ldRoomShown === 'all' ? 'All showrooms' : SHOWROOMS[ldRoomShown].name;
  const tot = ldTotals(items);
  ldShareList(how, `Morbi loading: ${f}`, `${room} · ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} · ${items.length} items · ${tot.text}${tot.kg ? ' · about ' + ldWeightText(tot.kg) : ''}`,
    items, $('ld-hide-client').checked, $('ld-group').value);
});

function ldShareList(how, title, sub, items, hideClient, by) {
  const groups = ldGroups(items, hideClient && by === 'client' ? 'brand' : by);
  const statusOf = (it) => {
    const t = ldTruck(it.truck_id);
    return LD_ST[it.status].label + (it.status === 'not_ready' && it.ready_by ? ' (by ' + ldDate(it.ready_by) + ')' : '') + (t && it.status === 'loaded' ? ' ' + t.truck_no : '');
  };
  const rowOf = (it) => {
    const second = by === 'client' && !hideClient ? it.brand : hideClient ? '' : it.client || '';
    return [it.name, ldSize(it), it.finish || '', ldQtyText(it) + (!hideClient && ldSplitText(it) ? ` (${ldSplitText(it)})` : ''), ...(hideClient && by !== 'client' ? [] : [second]), statusOf(it)];
  };
  if (how === 'wa') {
    const lines = [`*${title}*`, sub, ''];
    for (const [k, list] of groups) {
      lines.push(`*${hideClient && by === 'client' ? k : k}* (${ldTotals(list).text})`);
      list.forEach((it) => lines.push(`- ${it.name} ${ldSize(it)}${it.finish ? ' ' + it.finish : ''}: *${ldQtyText(it)}*${!hideClient && ldSplitText(it) ? ` (${ldSplitText(it)})` : ''}${hideClient ? '' : ` (${by === 'client' ? it.brand : it.client || 'no client'})`}, ${statusOf(it)}`));
      lines.push('');
    }
    return ldWhatsApp(lines.join('\n'));
  }
  const second = by === 'client' && !hideClient ? 'Company' : 'Client';
  const cols = hideClient && by !== 'client'
    ? [['Tile', 0.34], ['Size', 0.12], ['Finish', 0.14], ['Qty', 0.14], ['Status', 0.26]]
    : [['Tile', 0.28], ['Size', 0.1], ['Finish', 0.12], ['Qty', 0.12], [second, 0.18], ['Status', 0.2]];
  ldPicture({ title, sub, cols, groups: groups.map(([k, list]) => ({ head: k, right: ldTotals(list).text, rows: list.map(rowOf) })) },
    `${title.replace(/[^\w ]+/g, ' ').trim()}.png`);
}

function ldWhatsApp(text) {
  window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
}

// A tidy picture of a table (opens on every phone, unlike PDFs that some phones show as "bin")
function ldPicture({ title, sub, cols, groups, foot }, filename) {
  const W = 1100, P = 36, scale = 2;
  const c = document.createElement('canvas');
  const x = c.getContext('2d');
  const font = (w, s) => `${w} ${s}px Poppins, Arial, sans-serif`;
  const wrap = (text, width, f) => {
    x.font = f;
    const words = String(text ?? '').split(/\s+/);
    const lines = [];
    let line = '';
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (x.measureText(t).width > width && line) { lines.push(line); line = w; } else line = t;
    }
    lines.push(line);
    return lines;
  };
  const inner = W - 2 * P;
  const colX = []; let acc = P;
  for (const [, w] of cols) { colX.push(acc); acc += w * inner; }
  const cellW = (i) => cols[i][1] * inner - 12;
  // measure, then draw
  const plan = (draw) => {
    let y = P;
    const text = (t, px, py, f, color) => { if (draw) { x.font = f; x.fillStyle = color; x.fillText(t, px, py); } };
    for (const l of wrap(title, inner, font(700, 34))) { y += 40; text(l, P, y, font(700, 34), '#b3401f'); }
    for (const l of wrap(sub, inner, font(400, 21))) { y += 30; text(l, P, y, font(400, 21), '#555'); }
    y += 18;
    for (const g of groups) {
      if (g.head) {
        if (draw) { x.fillStyle = '#f6a25f'; x.fillRect(P, y, inner, 42); }
        text(g.head, P + 12, y + 29, font(700, 22), '#fff');
        if (draw && g.right) { x.font = font(700, 20); x.fillStyle = '#fff'; x.textAlign = 'right'; x.fillText(g.right, W - P - 12, y + 29); x.textAlign = 'left'; }
        y += 42;
      }
      if (draw) { x.fillStyle = '#fff4ec'; x.fillRect(P, y, inner, 34); }
      cols.forEach(([h], i) => text(h, colX[i] + 6, y + 24, font(600, 18), '#7a4a30'));
      y += 34;
      g.rows.forEach((r, ri) => {
        const cells = r.map((v, i) => wrap(v, cellW(i), font(i === 0 || cols[i][0] === 'Qty' ? 600 : 400, 20)));
        const h = Math.max(...cells.map((l) => l.length)) * 26 + 14;
        if (draw && ri % 2) { x.fillStyle = '#fffaf6'; x.fillRect(P, y, inner, h); }
        if (draw) { x.fillStyle = '#f0e0d6'; x.fillRect(P, y, inner, 1); }
        cells.forEach((lines, i) => lines.forEach((l, li) => text(l, colX[i] + 6, y + 30 + li * 26, font(i === 0 || cols[i][0] === 'Qty' ? 600 : 400, 20), '#222')));
        y += h;
      });
      y += 16;
    }
    if (foot) for (const l of wrap(foot, inner, font(400, 20))) { y += 28; text(l, P, y, font(400, 20), '#444'); }
    return y + P;
  };
  x.font = font(400, 20);
  const H = plan(false);
  c.width = W * scale; c.height = H * scale;
  x.scale(scale, scale);
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  plan(true);
  c.toBlob(async (blob) => {
    const file = new File([blob], filename.replace(/[\\/:*?"<>|]+/g, '-'), { type: 'image/png' });
    const phone = matchMedia('(pointer: coarse)').matches;
    if (phone && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: file.name }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }, 'image/png');
}
