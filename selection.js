// Client selections and quotations: client details, areas, and the tiles chosen for each area
// (wall, floor, highlighter...). A selection makes the selection PDF (one slide per area with the
// tile pictures); a quotation makes the quotation PDF. Either can be copied into the other. Tile names can be shown as they are, shortened, or
// replaced by a code, so the client does not get the exact name.
views.push('selections-view', 'selection-view');

const ROLES = ['Wall', 'Floor', 'Highlighter', 'Slab', 'Other'];
const ROLE_TAG = { Wall: 'WALL', Floor: 'FLOOR', Highlighter: 'HL', Slab: 'SLAB', Other: '' };
const AREA_NAMES = ['Master Washroom', 'Powder Washroom', 'Common Washroom', 'Other Washroom', 'Kitchen Wall & Slab',
  'Living Room', 'Bedroom', 'Guest Room', 'Balcony', 'Staircase', 'All Floor'];
// a product not in the app can also be a bathroom fitting; it then goes with the other fittings
// brands offered when a bathroom fitting is typed in by hand (any other name can be typed too)
const FIT_BRAND_LIST = ['Kohler', 'Jaquar', 'Toto', 'Hindware', 'Grohe', 'Cera', 'Parryware', 'Oyster', 'Astral'];
// names that mean a bathroom fitting, so a hand-typed shower joins the Kohler/Jaquar items
const FIT_WORDS = /kohler|jaquar|\btoto\b|hindware|grohe|\bcera\b|parryware|\bseat\b|toilet|\bpan\b|shower|faucet|\btap\b|mixer|basin|\bwc\b|closet|commode|spout|diverter|valve|cistern|flush|urinal|\bsink\b|bath ?tub|geyser|water heater|towel|soap|bidet|\bjet\b|drain|bottle trap|angle cock|pillar cock|sink cock|bib cock|concealed|in.?wall tank|seat cover|hand ?shower|rain ?shower|overhead/i;
const UNITS = ['Bag', 'Pcs', 'Box', 'Sqft', 'Set', 'Rft'];

let sel = null;              // the selection or quotation being edited
let listKind = 'selection';  // which list is open

function blankSelection(kind) {
  const s = { id: null, quote_no: '', client: '', showroom, data: { address: '', phone: '', nameStyle: 'real', pictures: true, labour: '', notes: '', gst: 'in', gstRate: 18, areas: [], salesman: '', ref: {}, charges: [] } };
  if (kind) s.data.kind = kind;
  return s;
}

// 'selection' or 'quotation'; ones made before the two were apart count as quotations once numbered
function kindOf(s) {
  return (s?.data?.kind || s?.kind) || (s?.quote_no ? 'quotation' : 'selection');
}
const WORD = { selection: 'selection', quotation: 'quotation' };

// ---------- names and sizes as printed ----------

// 120x240 cm -> 8X4 (feet); 80x240 cm -> 96"X32" (inches), the way the showroom writes sizes
function printedSize(size) {
  const m = /([\d.]+)x([\d.]+)/.exec(size || '');
  if (!m) return '';
  const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => y - x);
  const feet = (v) => Math.abs(v / 30 - Math.round(v / 30)) < 0.03 && v >= 30;
  if (feet(a) && feet(b)) return `${Math.round(a / 30)}X${Math.round(b / 30)}`;
  const inch = (v) => Math.round(v / 2.5 * 2) / 2;
  return `${inch(a)}"X${inch(b)}"`;
}

function shortName(name) {
  // "Aldoran Taupe Endless" -> "A.T.E."
  return name.split(/\s+/).filter(Boolean).map((w) => (/^\d/.test(w) ? w : w[0].toUpperCase() + '.')).join('');
}

// the showroom a selection belongs to; selections made before there were two are Garg's Studio
function roomOf(s) {
  return SHOWROOMS[s?.showroom] ? s.showroom : 'gs';
}

function newCode() {
  return SHOWROOMS[roomOf(sel)].code + '-' + String(Math.floor(1000 + Math.random() * 9000));
}

function applyNameStyle(style) {
  sel.data.nameStyle = style;
  for (const area of sel.data.areas) for (const it of area.items) {
    if (it.kind !== 'tile') continue;
    it.pdfName = style === 'short' ? shortName(it.name) : style === 'code' ? (it.code ||= newCode()) : it.name;
  }
}

function offerOf(it) {
  return it.offers[it.pick] || {};
}

function finishTag(finish) {
  return finish && finish.length <= 16 && !/:/.test(finish) ? finish.toUpperCase() : '';
}

function lineText(it) {
  const o = offerOf(it);
  const tags = [finishTag(o.finish), ROLE_TAG[it.role]].filter(Boolean).map((t) => `(${t})`).join(' ');
  return [printedSize(o.size), (it.pdfName || it.name).toUpperCase(), tags].filter(Boolean).join(' ');
}

// ---------- quantities ----------

// Pieces in a box for sizes where every brand in the price lists packs the same.
// Used only when the price list gives no packing for a tile; the person can change it.
const USUAL_PCS = { '120x240': 1, '80x240': 1, '80x300': 1, '120x180': 2, '80x160': 2, '60x120': 2, '60x60': 4 };

function packingKnown(it) {
  return !!chargedBoxSqft(offerOf(it));
}

function pcsOf(it) {
  if (it.pcs !== undefined && it.pcs !== '') return Number(it.pcs) || 0;
  const m = /([\d.]+)x([\d.]+)/.exec(offerOf(it).size || '');
  return m ? USUAL_PCS[`${Math.round(m[1])}x${Math.round(m[2])}`] || 0 : 0;
}

// charged sq ft in one box: from the price list, else from the pieces typed on the item
function boxSqftOf(it) {
  const o = offerOf(it);
  return chargedBoxSqft(o) || (pcsOf(it) ? chargedBoxSqft({ size: o.size, packing: `${pcsOf(it)} pcs` }) : null);
}

function setSqft(it, sqft) {
  const box = boxSqftOf(it) || 0;
  if (box && sqft > 0) {
    it.boxes = Math.ceil(sqft / box - 1e-9);
    it.sqft = Math.round(it.boxes * box * 100) / 100;
  } else {
    it.boxes = '';
    it.sqft = sqft || '';
  }
}

function setBoxes(it, boxes) {
  const box = boxSqftOf(it) || 0;
  it.boxes = boxes || '';
  if (box && boxes > 0) it.sqft = Math.round(boxes * box * 100) / 100;
}

// ---------- box packing for products not in the app ----------

// The size typed by hand turned into cm ("600x600 mm", "60x60", "2x4 ft", "24x48 inch"), or null.
function handSizeCm(text) {
  const t = (text || '').toLowerCase();
  const m = /([\d.]+)\s*[x*×]\s*([\d.]+)/.exec(t);
  if (!m) return null;
  let a = Number(m[1]), b = Number(m[2]);
  if (!a || !b) return null;
  if (/mm/.test(t)) { a /= 10; b /= 10; }
  else if (/cm/.test(t)) { /* already cm */ }
  else if (/ft|feet|'/.test(t)) { a *= 30; b *= 30; }        // 1 ft is charged as 12 inch = 30 cm
  else if (/in|"/.test(t)) { a *= 2.5; b *= 2.5; }
  else if (Math.min(a, b) > 160 || Math.max(a, b) > 330) { a /= 10; b /= 10; }   // no unit: big numbers are mm
  return `${a}x${b}`;
}

// charged sq ft in one box: typed on the product, else worked out from its size and pieces
function otherBoxSqft(it) {
  if (Number(it.boxSqft) > 0) return Number(it.boxSqft);
  const size = handSizeCm(it.size);
  return size && Number(it.pcs) > 0 ? chargedBoxSqft({ size, packing: `${Number(it.pcs)} pcs` }) : null;
}

// how much of the unit one box holds: sq ft for Sqft, pieces for Pcs
function otherPerBox(it) {
  if (it.unit === 'Sqft') return otherBoxSqft(it) || 0;
  if (it.unit === 'Pcs') return Number(it.pcs) || 0;
  return 0;
}

// boxes worked out from the quantity (rounded up to full boxes, like tiles), or the other way round
function syncOtherBoxes(it, from) {
  const per = otherPerBox(it);
  if (!per) return;
  if (from === 'boxes' || (from !== 'qty' && Number(it.boxes) > 0)) {
    if (Number(it.boxes) > 0) it.qty = Math.round(Number(it.boxes) * per * 100) / 100;
  } else if (Number(it.qty) > 0) {
    it.boxes = Math.ceil(Number(it.qty) / per - 1e-9);
    it.qty = Math.round(it.boxes * per * 100) / 100;
  } else it.boxes = '';
}

// boxes printed for a product: tiles always, products not in the app when their box is known
function shownBoxes(it) {
  if (it.kind === 'tile') return it.boxes;
  return it.kind === 'other' && otherPerBox(it) ? it.boxes : '';
}

const clampPct = (v) => Math.min(100, Math.max(0, Number(v) || 0));

// the extra discount given on top of the item's own discount, in % (Kirti 2026-12-16):
// 100 with 5% -> 95, then 5% extra -> 90.25
function disc2Of(it) {
  return clampPct(it.disc2);
}

// the whole discount in %, 0 to 100: the item's own discount and the extra discount on top of it
function discOf(it) {
  return 100 - (100 - clampPct(it.disc)) * (1 - disc2Of(it) / 100);
}

// the net rate after discount (per sq ft for tiles, per piece or unit for the rest), as shown in the box
function netShown(it) {
  const rate = Number(it.rate) || 0;
  return rate ? Math.round(rate * (1 - discOf(it) / 100) * 100) / 100 : '';
}

// a net rate typed by hand: the discount is worked out from it (on NRP for a Jaquar fitting priced on NRP)
function setNet(it, v) {
  const rate = Number(it.rate) || 0, n = Number(v);
  if (!rate || v === '' || !(n >= 0)) return setDisc(it, '');
  const on = (it.kind === 'fit' && it.base === 'nrp' ? (Number(it.nrp) || rate) : rate) * (1 - disc2Of(it) / 100);
  const d = on ? Math.min(100, Math.max(0, (1 - n / on) * 100)) : 0;
  setDisc(it, d > 0.000001 ? d : '');
}

// a discount for its box: 12.7000001 -> 12.7
const discField = (v) => (v === '' || v == null ? '' : Math.round(Number(v) * 100) / 100);

// the extra discount box, beside the item's own discount
function disc2Html(it) {
  return `<label class="disc">Extra disc. %<input data-f="disc2" type="number" inputmode="decimal" value="${esc(discField(it.disc2))}" placeholder="0"></label>`;
}

function netHtml(it, label) {
  return `<label class="net">${label}<input data-f="net" type="number" inputmode="decimal" value="${esc(netShown(it))}" placeholder="—"></label>`;
}

function amountOf(it) {
  const qty = it.kind === 'tile' ? Number(it.sqft) : Number(it.qty);
  return Math.round((qty || 0) * (Number(it.rate) || 0) * (1 - discOf(it) / 100));
}

// ---------- bathroom fittings ----------

// Fittings are priced per piece at MRP. Kohler's CLP and HVR are each product's own discount on
// MRP. Jaquar can instead be discounted on NRP: the quotation still shows only MRP and the
// discount on MRP that gives the same net rate (MRP 100, NRP 90, 10% on NRP -> net 81 -> 19%).
function fitItem(f) {
  const it = { kind: 'fit', fid: f.id, brand: f.brand, code: f.code, name: f.name, pdfName: f.name, role: 'Fitting',
    category: f.category, thumb_path: f.thumb_path, image_path: f.image_path, qty: 1, unit: 'Pcs', rate: Number(f.mrp) || '',
    nrp: f.nrp == null ? null : Number(f.nrp), clp: f.clp_pct == null ? null : Number(f.clp_pct),
    hvr: f.hvr_pct == null ? null : Number(f.hvr_pct), base: 'mrp', disc: '', nrpDisc: '', disc2: sel.data.disc2All || '' };
  setDisc(it, sel.data.discAll || '');
  return it;
}

// the discount typed for an item: on NRP for a Jaquar fitting priced on NRP, otherwise on the rate
function setDisc(it, v) {
  if (it.kind === 'fit' && it.base === 'nrp') { it.nrpDisc = v; it.disc = nrpDisc(it); } else it.disc = v;
}

function nrpDisc(it) {
  const mrp = Number(it.rate) || 0, nrp = Number(it.nrp) || mrp;
  if (!mrp) return '';
  const net = nrp * (1 - Math.min(100, Math.max(0, Number(it.nrpDisc) || 0)) / 100);
  const d = (1 - net / mrp) * 100;
  return d > 0.005 ? d : '';
}

// 19.0000001 -> "19%", 25.456 -> "25.46%"
function pct(d) {
  return `${Math.round(Number(d) * 100) / 100}%`;
}

function fitNote(it) {
  const net = Math.round((Number(it.rate) || 0) * (1 - discOf(it) / 100) * 100) / 100;
  if (it.base === 'nrp') return `Quotation shows MRP ₹${money(it.rate)}, discount ${pct(discOf(it))}, net ₹${money(net)} each`;
  return discOf(it) ? `Net ₹${money(net)} each` : '';
}

const isFit = (it) => it.kind === 'fit';
// goes in the quotation's Bathroom fittings table: fittings from the app, and products typed in as one
const inFitTable = (it) => isFit(it) || (it.kind === 'other' && it.role === 'Fitting');

// a product typed in by hand whose name says it is a fitting (shower, mixer, WC...) becomes one,
// once; after that "Used as" is the person's own choice
function guessFitting(it) {
  if (it.kind !== 'other' || it.roleSet || (it.role && it.role !== 'Other')) return false;
  if (!FIT_WORDS.test(it.desc || '')) return false;
  it.role = 'Fitting';
  return true;
}

// the serial number each product gets in the quotation PDF: tiles first, then fittings, area by area
function serialNumbers() {
  const no = new Map();
  let n = 0;
  for (const pick of [(it) => !inFitTable(it), inFitTable])
    for (const a of sel.data.areas) for (const it of a.items) if (pick(it)) no.set(it, ++n);
  return no;
}

function money(n) {
  return Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
}

// ---------- list of selections ----------

async function openSelections(kind = listKind) {
  if (kind !== listKind) $('sel-search').value = '';
  listKind = kind;
  if (current === 'selection-view') leftSelection();
  show('selections-view');
  const draft = readDraft();
  const unsaved = draft?.sel && !draft.sel.id && (draft.sel.client || draft.sel.data?.areas?.length);
  $('sel-unsaved').hidden = !unsaved;
  if (unsaved) $('sel-unsaved').textContent = `Continue unfinished ${WORD[kindOf(draft.sel)]}`;
  $('sel-list').innerHTML = '<li class="muted">Loading…</li>';
  $('sel-title').textContent = `${isAdmin ? 'All' : 'My'} ${kind}s`;
  $('sel-new').textContent = `+ New ${kind}`;
  $('sel-admin').hidden = !isAdmin;
  // the database only gives each person their own; admins get everyone's
  const [{ data, error }, people, shares] = await Promise.all([
    db.from('selections').select('id, client, quote_no, created_at, updated_at, showroom, created_by, total, kind:data->>kind, phone:data->>phone, address:data->>address, salesman:data->>salesman, status:data->>status, follow:data->>follow, refname:data->ref->>name, reftype:data->ref->>type').order('updated_at', { ascending: false }).limit(1000),
    isAdmin ? staffNames() : {},
    loadShares(),
  ]);
  if (error) return ($('sel-list').innerHTML = '<li class="error">Could not load. Check your internet.</li>');
  allSelections = data;
  staff = people;
  sharedTo = shares;
  if (isAdmin) { fillPersonFilter(); fillNameFilters(); }
  showSelectionList();
}

let allSelections = [];
let staff = {};
let sharedTo = {};      // selection id -> emails it was shared with (admins see all, others only their own)
let staffEmails = null; // admins: everyone registered in the app, for the "Give access" list

async function loadShares() {
  const { data } = await db.from('selection_shares').select('selection_id, email');
  const by = {};
  for (const r of data || []) (by[r.selection_id] ||= []).push(r.email);
  return by;
}

async function registeredPeople() {
  if (!staffEmails) {
    const { data, error } = await db.from('allowed_emails').select('email, full_name, role').order('full_name');
    if (error) return [];
    staffEmails = data || [];
  }
  return staffEmails;
}

const personName = (email) => {
  const p = (staffEmails || []).find((x) => x.email === email);
  return p?.full_name ? `${p.full_name} (${email})` : email;
};

async function staffNames() {
  const { data } = await db.from('profiles').select('id, full_name, email');
  return Object.fromEntries((data || []).map((p) => [p.id, p.full_name || p.email || 'Unnamed']));
}

function fillPersonFilter() {
  const keep = $('sel-f-person').value;
  const ids = [...new Set(allSelections.map((s) => s.created_by))].sort((a, b) => (staff[a] || '').localeCompare(staff[b] || ''));
  $('sel-f-person').innerHTML = '<option value="">All logins</option>' + ids.map((id) => `<option value="${esc(id)}">${esc(staff[id] || 'Unknown')}</option>`).join('');
  $('sel-f-person').value = ids.includes(keep) ? keep : '';
}

function showSelectionList() {
  const room = isAdmin ? $('sel-f-room').value : '';
  const person = isAdmin ? $('sel-f-person').value : '';
  const sales = isAdmin ? $('sel-f-sales').value : '';
  const ref = isAdmin ? $('sel-f-ref').value : '';
  const mine = allSelections.filter((s) => (!room || roomOf(s) === room) && (!person || s.created_by === person)
    && (!sales || salesKey(s) === sales) && (!ref || refKey(s) === ref));
  const words = $('sel-search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (s) => { const text = [s.client, s.quote_no, s.phone].join(' ').toLowerCase(); return words.every((w) => text.includes(w)); };
  const rows = mine.filter((s) => kindOf(s) === listKind && found(s) && statusMatch(s) && inMonth(s));
  if (isAdmin) summary(mine.filter(inMonth));
  listExtras(mine);
  const tag = (s) => `<span class="room-tag ${roomOf(s)}">${SHOWROOMS[roomOf(s)].code}</span>`;
  showCount(rows.length, sales, ref);
  $('sel-list').innerHTML = rows.length ? rows.map((s) => `<li class="card sel-row"><button data-sel="${s.id}">
      <span><b>${esc(s.client)}</b>${listKind === 'quotation' ? statusChip(s) : ''}${isAdmin ? tag(s) : ''}${s.salesman ? `<span class="who">${esc(s.salesman)}</span>` : isAdmin ? `<span class="who">by ${esc(staff[s.created_by] || 'Unknown')}</span>` : ''}${sharedNote(s)}</span>
      <span class="muted">${s.quote_no ? 'Quote ' + esc(s.quote_no) + ' · ' : ''}${s.total && listKind === 'quotation' ? '₹' + money(s.total) + ' · ' : ''}${new Date(s.created_at || s.updated_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}<span class="edited">Last edited ${editedAt(s.updated_at)}</span></span>
    </button></li>`).join('') : `<li class="muted">${allSelections.some((s) => kindOf(s) === listKind) ? (words.length ? 'No client matches this search.' : 'Nothing matches these filters.') : `No ${listKind}s yet. Tap "New ${listKind}" to start one.`}</li>`;
}

// "12/12/2026, 3:45 PM" in India time, for the Last edited line on the lists
function editedAt(t) {
  return new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\b(am|pm)\b/, (m) => m.toUpperCase());
}

// admins see who else was given access; a Sales Executive sees which ones were shared with them
function sharedNote(s) {
  const to = sharedTo[s.id] || [];
  if (isAdmin) return to.length ? `<span class="shared">Shared with ${esc(to.map((e) => personName(e)).join(', '))}</span>` : '';
  return to.length && s.created_by !== userId ? '<span class="shared">Shared with you</span>' : '';
}

// the admin's table of quotes per Sales Executive is in tracking.js (summary)

$('sel-search').addEventListener('input', showSelectionList);
['sel-f-room', 'sel-f-person', 'sel-f-month', 'sel-f-sales', 'sel-f-ref'].forEach((id) => $(id).addEventListener('change', showSelectionList));

$('nav-sel').addEventListener('click', () => openSelections('selection'));
$('nav-quote').addEventListener('click', () => openSelections('quotation'));
$('sel-new').addEventListener('click', () => {
  if (!$('sel-unsaved').hidden && !confirm(`You have an unfinished ${WORD[kindOf(readDraft()?.sel)]} that is not saved online. Start a new one anyway?`)) return;
  sel = blankSelection(listKind);
  renderSelection();
  draftNote('');
  show('selection-view');
});
$('sel-unsaved').addEventListener('click', () => {
  const d = readDraft();
  sel = { ...blankSelection(), ...d.sel, data: { ...blankSelection().data, ...d.sel.data } };
  renderSelection();
  draftNote('');
  show('selection-view');
});
$('sel-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-sel]');
  if (!b) return;
  const { data, error } = await db.from('selections').select('*').eq('id', b.dataset.sel).single();
  if (error) return alert('Could not open this selection.');
  sel = { ...data, data: { ...blankSelection().data, ...data.data } };
  renderSelection();
  draftNote('');
  show('selection-view');
  fillFitPictures(sel);
});

// Fittings added before the app had their picture get it now, from the fittings list.
async function fillFitPictures(s) {
  const need = s.data.areas.flatMap((a) => a.items).filter((it) => isFit(it) && it.fid && !it.thumb_path);
  if (!need.length) return;
  const { data } = await db.from('fittings').select('id, thumb_path, image_path').in('id', [...new Set(need.map((it) => it.fid))]);
  const pics = new Map((data || []).filter((f) => f.thumb_path).map((f) => [f.id, f]));
  let got = 0;
  for (const it of need) {
    const f = pics.get(it.fid);
    if (f) { it.thumb_path = f.thumb_path; it.image_path = f.image_path; got++; }
  }
  if (got && sel === s) renderSelection();
}

// ---------- editing ----------

function renderSelection() {
  const d = sel.data;
  const quote = kindOf(sel) === 'quotation';
  $('selection-view').querySelector('h1').textContent = `${quote ? 'Quotation' : 'Client selection'} · ${SHOWROOMS[roomOf(sel)].name}`;
  // a selection is about the tiles; rates, labour, GST and terms belong to the quotation
  $('selection-view').classList.toggle('is-selection', !quote);
  ['sel-q-row', 'sel-total', 'q-card', 'sel-quote'].forEach((id) => ($(id).hidden = !quote));
  $('sel-pdf').hidden = quote;
  $('sel-dispatch').hidden = !quote;
  $('sel-convert').textContent = quote ? 'Make a selection' : 'Make a quotation';
  $('sel-delete').textContent = `Delete this whole ${WORD[kindOf(sel)]}`;
  $('sel-code-eg').textContent = `${SHOWROOMS[roomOf(sel)].code}-4821`;
  $('sel-client').value = sel.client;
  $('sel-address').value = d.address || '';
  $('sel-phone').value = d.phone || '';
  $('sel-quote-no').value = sel.quote_no || '';
  // admins work for every showroom, so they can see and change whose letterhead this one gets
  $('sel-room-row').hidden = !isAdmin;
  renderShares();
  if (isAdmin) $('sel-room').innerHTML = Object.entries(SHOWROOMS)
    .map(([id, r]) => `<option value="${id}"${id === roomOf(sel) ? ' selected' : ''}>${esc(r.name)}</option>`).join('');
  renderTracking();
  $('sel-disc-all').value = d.discAll || '';
  $('sel-disc2-all').value = d.disc2All || '';
  $('sel-notes').value = d.notes || '';
  $('sel-gst').value = d.gst || 'in';
  $('sel-gst-rate').value = d.gstRate || 18;
  $('sel-gst-rate-wrap').hidden = (d.gst || 'in') === 'in';
  readyQuote().then(renderQuoteSettings).catch(() => {});
  document.querySelectorAll('[name=sel-names]').forEach((r) => (r.checked = r.value === (d.nameStyle || 'real')));
  showTarget();
  d.areas.forEach((a) => a.items.forEach(guessFitting));
  const nos = quote ? serialNumbers() : new Map();
  const count = d.areas.reduce((sum, a) => sum + a.items.length, 0);
  $('sel-order').hidden = count < 2;
  $('sel-areas').innerHTML = d.areas.map((a, ai) => `
    <div class="area card${ai === target ? ' target' : ''}" data-area="${ai}">
      <div class="area-head">
        <input class="area-name" list="area-names" value="${esc(a.name)}" placeholder="Area, e.g. Master Washroom" data-f="area-name">
        <button type="button" class="link danger" data-act="del-area">Remove</button>
      </div>
      <label class="choice add-here"><input type="radio" name="add-here" data-act="target"${ai === target ? ' checked' : ''}> Add products here</label>
      ${a.items.map((it, ii) => itemHtml(it, ii, nos.get(it))).join('') || '<p class="muted">No products yet.</p>'}
      <div class="area-actions">
        <button type="button" class="primary small" data-act="add-tile">+ Add product</button>
        <button type="button" class="ghost small" data-act="add-other">+ Product not in the app</button>
      </div>
    </div>`).join('') || '<p class="muted">Add the first area, like "Master Washroom".</p>';
  const fits = d.areas.flatMap((a) => a.items).filter(isFit);
  $('fit-prices').hidden = !fits.length;
  $('fit-kohler').hidden = !fits.some((it) => it.clp != null || it.hvr != null);
  $('fit-jaquar').hidden = !fits.some((it) => it.nrp);
  refreshThumbs();
  updateTotal();
  keepLocal(true);
}

function itemHtml(it, ii, no) {
  const html = itemCard(it, ii);
  return no ? html.replace('<div class="item-top">', `<div class="item-top"><span class="sr-no" title="Number in the quotation">${no}</span>`) : html;
}

// The picture box of a tile or fitting line. Tapping it lets anyone put their own photo instead
// (or where the app has none); that photo is kept inside the quotation and used in its PDF.
function thumbSlot(it) {
  const input = '<input type="file" accept="image/*" data-f="photo" hidden>';
  if (it.photo) return `<label class="sel-thumb own-photo"><img src="${it.photo}" alt="">${input}</label>`;
  if (it.thumb_path) return `<label class="sel-thumb own-photo"><img data-thumb="${esc(it.thumb_path)}" alt="">${input}</label>`;
  return `<label class="sel-thumb own-photo"><span>+ Photo</span>${input}</label>`;
}

function photoNote(it) {
  if (it.photo) return `<div class="muted small-note">Your photo · <button type="button" class="link" data-act="del-photo">${it.thumb_path ? 'Use the app picture' : 'Remove photo'}</button></div>`;
  return it.thumb_path ? '' : '<div class="muted small-note">No picture in the app. Tap "+ Photo" to add one</div>';
}

function itemCard(it, ii) {
  if (isFit(it)) {
    const onNrp = it.base === 'nrp';
    return `<div class="item fit" data-item="${ii}">
      <div class="item-top">
        ${thumbSlot(it)}
        <div class="grow"><b>${esc(it.name)}</b><div class="muted">${esc(it.brand)} · ${esc(it.code)}</div>${photoNote(it)}</div>
        <button type="button" class="link danger" data-act="del-item">Remove</button>
      </div>
      <label>Name in PDF<input data-f="pdfName" value="${esc(it.pdfName)}"></label>
      <div class="qty-row">
        <label>Qty<input data-f="qty" type="number" inputmode="decimal" value="${esc(it.qty)}"></label>
        <label>Unit<select data-f="unit">${UNITS.map((u) => `<option${u === it.unit ? ' selected' : ''}>${u}</option>`).join('')}</select></label>
        <label class="q-only">MRP ₹<input data-f="rate" type="number" inputmode="decimal" value="${esc(it.rate)}"></label>
      </div>
      <div class="qty-row q-only">
        ${it.nrp ? `<label>Discount on<select data-f="base"><option value="mrp"${onNrp ? '' : ' selected'}>MRP</option><option value="nrp"${onNrp ? ' selected' : ''}>NRP ₹${money(it.nrp)}</option></select></label>` : ''}
        <label class="disc">Discount %<input data-f="${onNrp ? 'nrpDisc' : 'disc'}" type="number" inputmode="decimal" value="${esc(discField(onNrp ? it.nrpDisc : it.disc))}" placeholder="0"></label>
        ${disc2Html(it)}
        ${netHtml(it, 'Net ₹ each')}
      </div>
      ${it.clp != null || it.hvr != null ? `<div class="fit-btns q-only">${it.clp != null ? `<button type="button" class="ghost small" data-act="fit-clp">CLP ${pct(it.clp)}</button>` : ''}${it.hvr != null ? `<button type="button" class="ghost small" data-act="fit-hvr">HVR ${pct(it.hvr)}</button>` : ''}</div>` : ''}
      <p class="muted fit-note q-only">${fitNote(it)}</p>
      <div class="muted amount"><span class="q-only">Amount: ₹${money(amountOf(it))}</span></div>
      <button type="button" class="ghost small del-end" data-act="del-item">Delete this product</button>
    </div>`;
  }
  if (it.kind === 'other') {
    return `<div class="item other" data-item="${ii}">
      <div class="item-top">
        <label class="sel-thumb own-photo">${it.photo ? `<img src="${it.photo}" alt="">` : '<span>+ Photo</span>'}<input type="file" accept="image/*" data-f="photo" hidden></label>
        <div class="grow"><b>Product not in the app</b><div class="muted">${it.photo ? 'Tap the picture to change it' : 'Tap "+ Photo" to add a picture'}</div></div>
        <button type="button" class="link danger" data-act="del-item">Remove</button>
      </div>
      <div class="other-kind"><span class="muted">Put it under</span>
        <button type="button" class="kind-btn${it.role === 'Fitting' ? '' : ' on'}" data-act="other-kind" data-kind="tile">Tiles / other</button>
        <button type="button" class="kind-btn${it.role === 'Fitting' ? ' on' : ''}" data-act="other-kind" data-kind="fit">Bathroom fittings</button></div>
      <label>Name<input data-f="desc" value="${esc(it.desc)}" placeholder="${it.role === 'Fitting' ? 'e.g. Apt Square seat 32407IN-0' : 'e.g. Dimond Star (50kg) or Wash basin'}"></label>
      <div class="qty-row">
        ${it.role === 'Fitting'
          ? `<label>Brand<input data-f="brand" list="fit-brand-list" value="${esc(it.brand || '')}" placeholder="e.g. Kohler"></label>
             <datalist id="fit-brand-list">${FIT_BRAND_LIST.map((b) => `<option value="${b}">`).join('')}</datalist>`
          : `<label>Used as<select data-f="role">${ROLES.map((r) => `<option value="${r}"${r === (it.role || 'Other') ? ' selected' : ''}>${r}</option>`).join('')}</select></label>`}
        <label class="wide">Size (optional)<input data-f="size" value="${esc(it.size || '')}" placeholder="e.g. 600x600 mm"></label>
      </div>
      <div class="qty-row">
        <label>Qty<input data-f="qty" type="number" inputmode="decimal" value="${esc(it.qty)}"></label>
        <label>Unit<select data-f="unit">${UNITS.map((u) => `<option${u === it.unit ? ' selected' : ''}>${u}</option>`).join('')}</select></label>
        <label class="q-only">Rate ₹<input data-f="rate" type="number" inputmode="decimal" value="${esc(it.rate)}"></label>
      </div>
      ${otherBoxHtml(it)}
      ${it.role === 'Fitting' ? '' : `<div class="qty-row">
        <label>Brand (needed for dispatch)<input data-f="brand" value="${esc(it.brand || '')}" placeholder="e.g. Itaca"></label>
        <label>Weight of 1 box, kg<input data-f="kgBox" type="number" inputmode="decimal" value="${esc(it.kgBox ?? '')}" placeholder="e.g. 32"></label>
      </div>`}
      <div class="qty-row q-only"><label class="disc">Discount %<input data-f="disc" type="number" inputmode="decimal" value="${esc(discField(it.disc))}" placeholder="0"></label>${disc2Html(it)}${netHtml(it, 'Net rate ₹')}</div>
      <div class="muted amount"><span class="q-only">Amount: ₹${money(amountOf(it))}</span></div>
      <button type="button" class="ghost small del-end" data-act="del-item">Delete this product</button>
    </div>`;
  }
  return `<div class="item" data-item="${ii}">
    <div class="item-top">
      ${thumbSlot(it)}
      <div class="grow"><b>${esc(it.name)}</b><div class="muted">${esc(it.brand)}</div>${photoNote(it)}</div>
      <button type="button" class="link danger" data-act="del-item">Remove</button>
    </div>
    <div class="qty-row">
      <label>Used as<select data-f="role">${ROLES.map((r) => `<option${r === it.role ? ' selected' : ''}>${r}</option>`).join('')}</select></label>
      <label class="wide">Size<select data-f="pick">${it.offers.map((x, k) => [x, k]).sort(([x], [y]) => bySizeDesc(x.size, y.size)).map(([x, k]) => `<option value="${k}"${k === it.pick ? ' selected' : ''}>${esc(x.size || '')}${x.finish ? ' · ' + esc(x.finish) : ''}</option>`).join('')}</select></label>
    </div>
    <label>Name in PDF<input data-f="pdfName" value="${esc(it.pdfName)}"></label>
    <div class="qty-row">
      <label>Sq ft<input data-f="sqft" type="number" inputmode="decimal" value="${esc(it.sqft)}"></label>
      <label>Boxes<input data-f="boxes" type="number" inputmode="numeric" value="${esc(it.boxes)}"></label>
      <label class="q-only">Rate ₹/sq ft<input data-f="rate" type="number" inputmode="decimal" value="${esc(it.rate)}"></label>
    </div>
    <div class="qty-row q-only"><label class="disc">Discount %<input data-f="disc" type="number" inputmode="decimal" value="${esc(discField(it.disc))}" placeholder="0"></label>${disc2Html(it)}${netHtml(it, 'Net ₹/sq ft')}</div>
    ${packingKnown(it) ? '' : `<div class="qty-row"><label>Pieces in 1 box<input data-f="pcs" type="number" inputmode="numeric" value="${esc(pcsOf(it) || '')}"></label><span class="muted pcs-note">Not in the price list, please check with the box</span></div>`}
    <div class="muted amount">${boxSqftOf(it) ? `${boxSqftOf(it)} sq ft per box (charged)` : ''}<span class="q-only">${boxSqftOf(it) ? ' · ' : ''}Amount: ₹${money(amountOf(it))}</span></div>
    <button type="button" class="ghost small del-end" data-act="del-item">Delete this product</button>
  </div>`;
}

// the box fields of a product not in the app: shown when it is sold by Sqft or Pcs
function otherBoxHtml(it) {
  if ((it.unit !== 'Sqft' && it.unit !== 'Pcs') || it.role === 'Fitting') return '';   // fittings are counted in pieces, no boxes
  const sqft = it.unit === 'Sqft';
  const auto = otherBoxSqft(it);
  const per = otherPerBox(it);
  return `<div class="qty-row">
      <label>Pieces in 1 box<input data-f="pcs" type="number" inputmode="numeric" value="${esc(it.pcs ?? '')}" placeholder="e.g. 4"></label>
      ${sqft ? `<label>Sq ft in 1 box<input data-f="boxSqft" type="number" inputmode="decimal" value="${esc(it.boxSqft || auto || '')}" placeholder="e.g. 16"></label>` : ''}
      <label>Boxes<input data-f="boxes" type="number" inputmode="numeric" value="${esc(it.boxes ?? '')}"${per ? '' : ' disabled'}></label>
    </div>
    <p class="muted box-hint">${per ? `1 box = ${money(per)} ${sqft ? 'sq ft' : 'pieces'}. Type the boxes or the quantity, the other fills in.`
      : sqft ? 'Type the pieces in 1 box (with the size) or the sq ft in 1 box' : 'Type the pieces in 1 box'}</p>`;
}

async function refreshThumbs() {
  const imgs = [...document.querySelectorAll('img[data-thumb]')].filter((i) => i.dataset.thumb);
  const urls = await signedUrls(imgs.map((i) => i.dataset.thumb));
  imgs.forEach((i) => { if (urls[i.dataset.thumb]) i.src = urls[i.dataset.thumb]; });
}

function updateTotal() {
  const sub = sel.data.areas.flatMap((a) => a.items).reduce((s, it) => s + amountOf(it), 0);
  $('sel-total').textContent = `Total: ₹${money(sub + chargesTotal(sel.data))}`;
}

// the quotation's grand total (GST added on top when the quotation adds it), kept for the admin summary
function grandTotal() {
  const d = sel.data;
  const sub = d.areas.flatMap((a) => a.items).reduce((s, it) => s + amountOf(it), 0);
  const gst = d.gst === 'add' ? Math.round(sub * (Number(d.gstRate) || 18) / 100) : 0;
  return sub + gst + chargesTotal(d);
}

function where(e) {
  const area = e.target.closest('[data-area]');
  const item = e.target.closest('[data-item]');
  const a = area ? sel.data.areas[area.dataset.area] : null;
  return { a, ai: area && Number(area.dataset.area), it: a && item ? a.items[item.dataset.item] : null, itemEl: item };
}

$('sel-areas').addEventListener('input', (e) => {
  const f = e.target.dataset.f;
  const { a, it, itemEl } = where(e);
  if (!f || !a) return;
  const v = e.target.value;
  if (f === 'area-name') a.name = v;
  else if (it && f === 'pdfName') it.pdfName = v;
  else if (it && (f === 'desc' || f === 'size' || f === 'brand' || f === 'kgBox')) it[f] = v;
  else if (it && (f === 'rate' || f === 'qty' || f === 'disc' || f === 'disc2')) { it[f] = v; if (f === 'rate' && it.base === 'nrp') it.disc = nrpDisc(it); }
  else if (it && f === 'nrpDisc') setDisc(it, v);
  else if (it && f === 'net') setNet(it, v);
  else return;
  if (it && itemEl) {
    // keep the discount and net boxes showing the same price
    const net = itemEl.querySelector('[data-f="net"]'), disc = itemEl.querySelector('[data-f="disc"], [data-f="nrpDisc"]');
    if (f === 'net' && disc) disc.value = discField(disc.dataset.f === 'nrpDisc' ? it.nrpDisc : it.disc);
    else if (f !== 'net' && net) net.value = netShown(it);
  }
  if (it && isFit(it)) itemEl.querySelector('.fit-note').textContent = fitNote(it);
  if (itemEl) itemEl.querySelector('.amount').innerHTML = itemEl.querySelector('.amount').innerHTML.replace(/Amount: ₹[\d,]*/, `Amount: ₹${money(amountOf(it))}`);
  updateTotal();
});

$('sel-areas').addEventListener('change', (e) => {
  const f = e.target.dataset.f;
  const { it } = where(e);
  if (!it || !f) return;
  const v = e.target.value;
  if (f === 'photo') return addPhoto(it, e.target.files[0]);
  if (f === 'net') { e.target.value = netShown(it); changed(true); return; }
  if (it.kind === 'other') {
    if (f === 'role') { it.role = v; it.roleSet = true; renderSelection(); return; }
    if (f === 'desc') { if (guessFitting(it)) renderSelection(); return; }
    if (f === 'unit' || f === 'pcs' || f === 'boxes' || f === 'boxSqft') it[f] = v;
    else if (f !== 'qty' && f !== 'size') return;
    // the sq ft in 1 box goes back to being worked out when the pieces or size change
    if (f === 'pcs' || f === 'size') delete it.boxSqft;
    syncOtherBoxes(it, f);
    renderSelection();
    changed(true);
    return;
  }
  if (f === 'role' || f === 'unit') it[f] = v;
  else if (f === 'base') {
    const typed = it.base === 'nrp' ? it.nrpDisc : it.disc;     // the number typed carries over
    it.base = v;
    setDisc(it, typed);
  } else if (f === 'pick') {
    it.pick = Number(v);
    delete it.pcs;            // a new size has its own packing
    it.rate = Math.round(Number(offerOf(it).selling_price) || 0) || it.rate;
    if (it.sqft) setSqft(it, Number(it.sqft));
  } else if (f === 'sqft') setSqft(it, Number(v));
  else if (f === 'boxes') setBoxes(it, Number(v));
  else if (f === 'pcs') {
    it.pcs = v;
    if (it.boxes) setBoxes(it, Number(it.boxes));
    else if (it.sqft) setSqft(it, Number(it.sqft));
  } else return;
  renderSelection();
});

$('sel-areas').addEventListener('click', (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  const { a, ai, itemEl } = where(e);
  if (act === 'target') { target = ai; return renderSelection(); }
  if (act === 'del-area' && confirm(`Remove "${a.name || 'this area'}" and its products?`)) {
    sel.data.areas.splice(ai, 1);
    if (target >= ai) target = Math.max(0, target - 1);
  } else if (act === 'del-item') a.items.splice(Number(itemEl.dataset.item), 1);
  else if (act === 'add-other') { target = ai; a.items.push({ kind: 'other', desc: '', role: 'Other', size: '', qty: '', unit: 'Pcs', rate: '', photo: null, disc: sel.data.discAll || '', disc2: sel.data.disc2All || '' }); }
  else if (act === 'add-tile') { target = ai; return startPicking(ai); }
  else if (act === 'other-kind') {
    // a product typed in by hand goes in the Tiles table or the Bathroom fittings table
    const it = a.items[Number(itemEl.dataset.item)];
    it.role = e.target.dataset.kind === 'fit' ? 'Fitting' : 'Other';
    it.roleSet = true;
    changed(true);
  }
  else if (act === 'del-photo') { a.items[Number(itemEl.dataset.item)].photo = null; changed(true); }
  else if (act === 'fit-clp' || act === 'fit-hvr') {
    const it = a.items[Number(itemEl.dataset.item)];
    it.base = 'mrp';
    it.disc = act === 'fit-clp' ? it.clp : it.hvr;
  }
  else return;
  renderSelection();
});

// ---------- changing the order (the serial numbers) ----------
// One row per product, laid out the way the quotation PDF prints them: tiles first, then bathroom
// fittings, area by area. Dragging the handle (finger or mouse) moves a product, also into another area
// of the same table; the arrows move it one place. Every move is saved straight away.
function orderGroups() {
  const quote = kindOf(sel) === 'quotation';
  const secs = quote ? [['TILES', (it) => !inFitTable(it)], ['BATHROOM FITTINGS', inFitTable]] : [['', () => true]];
  return secs.map(([title, pick]) => ({ title, pick, areas: sel.data.areas.map((a, ai) => ({ ai, items: a.items.filter(pick) })).filter((g) => g.items.length) }))
    .filter((sec) => sec.areas.length);
}

let orderItems = [];
function renderOrder() {
  const groups = orderGroups();
  orderItems = [];
  let n = 0;
  const label = (it) => (it.kind === 'other' ? it.desc || 'Product not in the app' : it.pdfName || it.name || '');
  const sub = (it) => (it.kind === 'other' ? [it.role === 'Fitting' && it.brand, it.size].filter(Boolean).join(' · ') : [it.brand, isFit(it) && it.code].filter(Boolean).join(' · '));
  $('order-list').innerHTML = groups.map((sec, si) => `<div class="order-group" data-sec="${si}">
      ${groups.length > 1 || sec.title === 'BATHROOM FITTINGS' ? `<div class="order-sec">${sec.title}</div>` : ''}
      ${sec.areas.map((g) => `<div class="order-area" data-ai="${g.ai}">${esc(sel.data.areas[g.ai].name || `Area ${g.ai + 1}`)}</div>
        ${g.items.map((it) => {
          const k = orderItems.push(it) - 1;
          return `<div class="order-row" data-k="${k}"><span class="order-grip" aria-label="Drag">&#9776;</span><span class="sr-no">${++n}</span>
            <span class="grow">${esc(label(it))}${sub(it) ? `<small>${esc(sub(it))}</small>` : ''}</span>
            <button type="button" class="mv" data-mv="-1" aria-label="Move up">&#9650;</button><button type="button" class="mv" data-mv="1" aria-label="Move down">&#9660;</button></div>`;
        }).join('')}`).join('')}
    </div>`).join('');
}

// read the new order off the screen and put it into the areas: each area keeps its tiles, then its fittings
function applyOrder() {
  const groups = orderGroups();
  const placed = new Map(sel.data.areas.map((a, ai) => [ai, groups.map(() => [])]));
  document.querySelectorAll('#order-list .order-group').forEach((gEl) => {
    const si = Number(gEl.dataset.sec);
    let ai = null;
    for (const el of gEl.children) {
      if (el.classList.contains('order-area')) ai = Number(el.dataset.ai);
      else if (el.classList.contains('order-row') && ai != null) placed.get(ai)[si].push(orderItems[Number(el.dataset.k)]);
    }
  });
  sel.data.areas.forEach((a, ai) => {
    const shown = new Set(orderItems);
    a.items = [...placed.get(ai).flat(), ...a.items.filter((it) => !shown.has(it))];
  });
  // the numbers on the rows follow the new order
  document.querySelectorAll('#order-list .order-row .sr-no').forEach((el, i) => (el.textContent = i + 1));
  keepLocal(true);
  changed(true);
}

// the rows and area headings a product can be dropped among: those of its own table
function moveRow(row, y) {
  const group = row.parentElement;
  const others = [...group.children].filter((el) => el !== row && (el.classList.contains('order-row') || el.classList.contains('order-area')));
  const before = others.find((el) => { const r = el.getBoundingClientRect(); return y < r.top + r.height / 2; });
  const firstArea = group.querySelector('.order-area');
  if (before === firstArea) firstArea.after(row);
  else if (before) before.before(row);
  else group.append(row);
}

let drag = null;
$('order-list').addEventListener('pointerdown', (e) => {
  const grip = e.target.closest('.order-grip');
  if (!grip) return;
  e.preventDefault();
  const row = grip.closest('.order-row');
  grip.setPointerCapture(e.pointerId);
  row.classList.add('dragging');
  drag = { row, grip, id: e.pointerId, y: e.clientY, offset: e.clientY - (row.getBoundingClientRect().top + row.offsetHeight / 2) };
  const list = $('order-list');
  // keep scrolling while the finger is held near the top or bottom of the list
  const tick = () => {
    if (!drag) return;
    const r = list.getBoundingClientRect();
    const step = drag.y < r.top + 50 ? -10 : drag.y > r.bottom - 50 ? 10 : 0;
    if (step) { list.scrollTop += step; follow(); }
    drag.raf = requestAnimationFrame(tick);
  };
  drag.raf = requestAnimationFrame(tick);
});
function follow() {
  const { row, y, offset } = drag;
  row.style.transform = '';
  moveRow(row, y - offset);
  const r = row.getBoundingClientRect();
  row.style.transform = `translateY(${y - offset - (r.top + r.height / 2)}px)`;
}
$('order-list').addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  e.preventDefault();
  drag.y = e.clientY;
  follow();
});
function endDrag(e) {
  if (!drag || e.pointerId !== drag.id) return;
  cancelAnimationFrame(drag.raf);
  drag.row.style.transform = '';
  drag.row.classList.remove('dragging');
  drag = null;
  applyOrder();
}
$('order-list').addEventListener('pointerup', endDrag);
$('order-list').addEventListener('pointercancel', endDrag);
$('order-list').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mv]');
  if (!b) return;
  const row = b.closest('.order-row'), up = b.dataset.mv === '-1';
  // one place up or down: just past the next row or area heading in that direction
  let sib = up ? row.previousElementSibling : row.nextElementSibling;
  if (!sib || sib.classList.contains('order-sec')) return;
  if (up) { if (sib.classList.contains('order-area') && sib === row.parentElement.querySelector('.order-area')) return; sib.before(row); }
  else sib.after(row);
  applyOrder();
  row.scrollIntoView({ block: 'nearest' });
});
$('sel-order').addEventListener('click', () => {
  renderOrder();
  $('order-sheet').hidden = false;
});
function closeOrder() {
  $('order-sheet').hidden = true;
  renderSelection();
}
$('order-done').addEventListener('click', closeOrder);
$('order-sheet').addEventListener('click', (e) => { if (e.target === $('order-sheet')) closeOrder(); });

$('sel-add-area').addEventListener('click', () => {
  sel.data.areas.push({ name: '', items: [] });
  target = sel.data.areas.length - 1;
  renderSelection();
  const names = document.querySelectorAll('.area-name');
  names[names.length - 1]?.focus();
});

[['sel-client', (v) => (sel.client = v)], ['sel-address', (v) => (sel.data.address = v)], ['sel-phone', (v) => (sel.data.phone = v)],
 ['sel-quote-no', (v) => (sel.quote_no = v)]]
  .forEach(([id, set]) => $(id).addEventListener('input', (e) => set(e.target.value)));
$('sel-notes').addEventListener('input', (e) => (sel.data.notes = e.target.value));

// an admin moves a quotation to another showroom: its letterhead, bank details and quote number
// follow (Kirti 2026-11-21, a Jayshree Developers quote made for KP came out on Garg's Studio paper)
let movedRoom = null;
$('sel-room').addEventListener('change', async (e) => {
  const id = e.target.value;
  if (!sel || !SHOWROOMS[id] || id === roomOf(sel)) return;
  sel.showroom = id;
  movedRoom = sel;
  if (sel.quote_no) sel.quote_no = await nextQuoteNo().catch(() => '');
  renderSelection();
  changed();
});
$('sel-disc-apply').addEventListener('click', () => {
  const v = $('sel-disc-all').value.trim();
  const d = Math.min(100, Math.max(0, Number(v) || 0));
  const items = sel.data.areas.flatMap((a) => a.items);
  if (!items.length) return alert('Add products first.');
  sel.data.discAll = v;
  items.forEach((it) => setDisc(it, d || ''));
  renderSelection();
  changed(true);
  flash(d ? `${d}% discount put on all ${items.length} items` : 'Discount taken off all items');
});
// the same extra discount on top of every item's own discount
$('sel-disc2-apply').addEventListener('click', () => {
  const v = $('sel-disc2-all').value.trim();
  const d = clampPct(v);
  const items = sel.data.areas.flatMap((a) => a.items);
  if (!items.length) return alert('Add products first.');
  sel.data.disc2All = v;
  items.forEach((it) => (it.disc2 = d || ''));
  renderSelection();
  changed(true);
  flash(d ? `${d}% extra discount put on all ${items.length} items` : 'Extra discount taken off all items');
});
// admins give one Sales Executive access to this quotation or selection, or take it away
async function renderShares() {
  $('share-card').hidden = !isAdmin;
  if (!isAdmin) return;
  const forSel = sel;
  if (!sel.id) {
    $('share-email').innerHTML = '';
    $('share-give').disabled = true;
    $('share-list').innerHTML = `<li class="muted">Type the client's name first. You can give access once it is saved.</li>`;
    return;
  }
  $('share-give').disabled = false;
  const [people, { data }] = await Promise.all([registeredPeople(), db.from('selection_shares').select('email').eq('selection_id', sel.id)]);
  if (forSel !== sel) return;
  const given = (data || []).map((r) => r.email);
  sharedTo[sel.id] = given;
  const choices = people.filter((p) => !given.includes(p.email));
  $('share-email').innerHTML = '<option value="">Choose a person</option>' + choices.map((p) =>
    `<option value="${esc(p.email)}">${esc(p.full_name || p.email)} · ${esc(p.email)}${p.role === 'admin' ? ' (Admin)' : ''}</option>`).join('');
  $('share-list').innerHTML = given.length ? given.map((e) => `<li><span>${esc(personName(e))}</span>
      <button type="button" class="link danger" data-unshare="${esc(e)}">Remove</button></li>`).join('')
    : '<li class="muted">Nobody else has access yet.</li>';
}

$('share-give').addEventListener('click', async () => {
  const email = $('share-email').value;
  if (!email) return alert('Choose a person first.');
  if (!sel.id) return;
  const { error } = await db.from('selection_shares').insert({ selection_id: sel.id, email });
  if (error && error.code !== '23505') return alert('Could not give access. Check your internet and try again.');
  flash(`Access given to ${personName(email)}`);
  renderShares();
});

$('share-list').addEventListener('click', async (e) => {
  const email = e.target.dataset?.unshare;
  if (!email || !sel?.id) return;
  if (!confirm(`Remove access for ${personName(email)}? They will no longer see this ${WORD[kindOf(sel)]}.`)) return;
  const { error } = await db.from('selection_shares').delete().eq('selection_id', sel.id).eq('email', email);
  if (error) return alert('Could not remove access. Check your internet and try again.');
  flash('Access removed');
  renderShares();
});

// one tap for all of a brand's fittings: Kohler's own CLP or HVR discount, or Jaquar on MRP or NRP
$('fit-prices').addEventListener('click', (e) => {
  const how = e.target.dataset.fit;
  if (!how) return;
  const items = sel.data.areas.flatMap((a) => a.items).filter((it) => isFit(it) && (it.clp != null || it.hvr != null));
  items.forEach((it) => { it.base = 'mrp'; it.disc = how === 'none' ? '' : (it[how] ?? it.clp ?? ''); });
  renderSelection();
  changed(true);
  const missing = how === 'hvr' ? items.filter((it) => it.hvr == null).length : 0;
  flash(how === 'none' ? 'Discount taken off the Kohler fittings'
    : `${how.toUpperCase()} discount put on ${items.length} Kohler fittings${missing ? ` (${missing} have no HVR, they got CLP)` : ''}`);
});
$('fit-jq-apply').addEventListener('click', () => {
  const base = $('fit-jq-base').value;
  const v = Math.min(100, Math.max(0, Number($('fit-jq-disc').value) || 0)) || '';
  const items = sel.data.areas.flatMap((a) => a.items).filter((it) => isFit(it) && it.nrp);
  items.forEach((it) => { it.base = base; setDisc(it, v); });
  renderSelection();
  changed(true);
  flash(`${v || 0}% on ${base.toUpperCase()} put on ${items.length} Jaquar fittings`);
});
$('sel-gst').addEventListener('change', (e) => { sel.data.gst = e.target.value; $('sel-gst-rate-wrap').hidden = e.target.value === 'in'; });
$('sel-gst-rate').addEventListener('input', (e) => (sel.data.gstRate = Number(e.target.value) || 18));
document.querySelectorAll('[name=sel-names]').forEach((r) => r.addEventListener('change', () => { applyNameStyle(r.value); renderSelection(); }));

// ---------- what the quotation shows ----------

// Each quotation keeps its own choices in data.q: heading, columns, parts of the page, the lines
// printed under the list (only ticked ones) and the terms. New quotations start from the
// showroom's usual ones, which admins can change from any quotation.
const Q_COLS = [['serial', 'Sr. no.'], ['pic', 'Tile picture'], ['size', 'Size'], ['finish', 'Finish'], ['role', 'Used as (wall, floor…)'],
  ['boxes', 'Boxes'], ['qty', 'Quantity (sq ft)'], ['rate', 'Rate per sq ft'], ['disc', 'Discount'], ['offer', 'Offer price (after discount)'], ['amount', 'Amount'],
  ['mrp', 'MRP (fittings)'], ['nrp', 'NRP (Jaquar fittings)'], ['code', 'Product code (fittings)'], ['brand', 'Brand name (tiles)']];
// NRP and the offer price are printed only on quotations where they are ticked (Kirti 2026-10-27);
// the rest start with them off
// the tile's brand is printed only when ticked (Kirti 2026-12-16)
const COL_DEFAULT = { nrp: false, offer: false, brand: false };
const Q_PARTS = [['dates', 'Date and valid until'], ['areas', 'Area-wise summary'], ['totals', 'Totals and grand total'], ['words', 'Amount in words'],
  ['terms', 'Terms & conditions'], ['bank', 'Bank details'], ['thanks', 'Thank-you line'], ['brands', 'Brand logos strip']];
const allOn = (list) => Object.fromEntries(list.map(([k]) => [k, true]));

function usualQuote(biz) {
  return {
    title: biz.quote_title || 'QUOTATION',
    validDays: biz.valid_days || 15,
    cols: { ...allOn(Q_COLS), ...COL_DEFAULT, ...biz.quote_cols },
    parts: { ...allOn(Q_PARTS), ...biz.quote_parts },
    lines: (biz.lines || [{ text: biz.footer_note || 'Cartage charges will be extra', on: true }, { text: 'All rates include GST', on: false }])
      .map((l) => ({ ...l })),
    terms: [...(biz.terms || [])],
  };
}

// fills data.q from the showroom's usual choices the first time a selection is opened
async function readyQuote() {
  const forSel = sel;
  if (forSel.data.q?.terms) return;
  const biz = await loadBusiness();
  if (sel !== forSel) return;
  const usual = usualQuote(biz);
  const had = sel.data.q || {};
  if (sel.data.pictures === false) usual.cols.pic = false;     // made before pictures became a column
  sel.data.q = { ...usual, ...had, cols: { ...usual.cols, ...had.cols }, parts: { ...usual.parts, ...had.parts } };
  keepLocal(current === 'selection-view' || pickArea !== null);
}

function renderQuoteSettings() {
  const q = sel?.data.q;
  if (!q) return;
  for (const k of Object.keys(allOn(Q_COLS))) q.cols[k] ??= COL_DEFAULT[k] ?? true;   // columns added since it was made
  const box = (group, [k, label]) => `<label class="choice"><input type="checkbox" data-${group}="${k}"${q[group === 'col' ? 'cols' : 'parts'][k] ? ' checked' : ''}> ${label}</label>`;
  $('q-title').value = q.title;
  $('q-valid').value = q.validDays;
  $('q-valid-wrap').hidden = !q.parts.dates;
  $('q-cols').innerHTML = Q_COLS.map((c) => box('col', c)).join('');
  $('q-parts').innerHTML = Q_PARTS.filter(([k]) => k !== 'brands' || SHOWROOMS[roomOf(sel)].brands).map((c) => box('part', c)).join('');
  $('q-lines').innerHTML = q.lines.map((l, i) => `<div class="q-line${l.on ? '' : ' off'}" data-line="${i}">
      <input type="checkbox" data-f="on"${l.on ? ' checked' : ''} aria-label="Print this line">
      <input type="text" data-f="text" value="${esc(l.text)}" placeholder="e.g. Loading and unloading extra">
      <button type="button" class="link danger" data-act="q-del-line">Remove</button>
    </div>`).join('') || '<p class="muted">No lines.</p>';
  $('q-terms').value = q.terms.join('\n');
  $('q-default').hidden = !isAdmin;
  $('q-default').textContent = `Make these the usual for every new ${SHOWROOMS[roomOf(sel)].name} quotation`;
}

$('q-card').addEventListener('input', (e) => {
  const q = sel?.data.q;
  if (!q) return;
  const t = e.target, line = t.closest('[data-line]');
  if (t.id === 'q-title') q.title = t.value;
  else if (t.id === 'q-valid') q.validDays = Number(t.value) || '';
  else if (t.id === 'q-terms') q.terms = t.value.split('\n');
  else if (line && t.dataset.f === 'text') q.lines[line.dataset.line].text = t.value;
});

$('q-card').addEventListener('change', (e) => {
  const q = sel?.data.q;
  if (!q) return;
  const t = e.target, line = t.closest('[data-line]');
  if (t.dataset.col) {
    q.cols[t.dataset.col] = t.checked;
    if (t.dataset.col === 'pic') sel.data.pictures = t.checked;
  } else if (t.dataset.part) {
    q.parts[t.dataset.part] = t.checked;
    $('q-valid-wrap').hidden = !q.parts.dates;
  } else if (line && t.dataset.f === 'on') {
    q.lines[line.dataset.line].on = t.checked;
    line.classList.toggle('off', !t.checked);
  }
});

$('q-card').addEventListener('click', async (e) => {
  const act = e.target.dataset.act;
  const q = sel?.data.q;
  if (!act || !q) return;
  if (act === 'q-add-line') {
    q.lines.push({ text: '', on: true });
    renderQuoteSettings();
    const boxes = document.querySelectorAll('.q-line input[type=text]');
    boxes[boxes.length - 1]?.focus();
  } else if (act === 'q-del-line') {
    q.lines.splice(Number(e.target.closest('[data-line]').dataset.line), 1);
    renderQuoteSettings();
  } else if (act === 'q-reset') {
    if (!confirm("Put back the showroom's usual terms and lines? Your changes to them in this quotation will go.")) return;
    const usual = usualQuote(await loadBusiness());
    q.terms = usual.terms;
    q.lines = usual.lines;
    renderQuoteSettings();
    changed();
  } else if (act === 'q-default') saveUsualQuote();
});

// admins: this quotation's choices become the showroom's usual ones for new quotations
async function saveUsualQuote() {
  const room = SHOWROOMS[roomOf(sel)];
  if (!confirm(`Every new ${room.name} quotation will start with these columns, terms and lines. Quotations already made stay as they are. Go ahead?`)) return;
  const q = sel.data.q;
  const { data, error: readError } = await db.from('app_settings').select('value').eq('key', room.settings).maybeSingle();
  if (readError) return alert('Could not save. Check your internet and try again.');
  const value = { ...(data?.value || businesses[room.settings] || {}), quote_title: q.title, valid_days: Number(q.validDays) || 15,
    quote_cols: q.cols, quote_parts: q.parts, lines: q.lines.filter((l) => l.text.trim()), terms: q.terms.map((t) => t.trim()).filter(Boolean) };
  const { error } = await db.from('app_settings').upsert({ key: room.settings, value });
  if (error) return alert('Could not save. Only an admin can change the usual terms.');
  businesses[room.settings] = value;
  flash(`Saved as the usual for ${room.name}`);
}

// ---------- adding products from the box at the top ----------

// The ticked area takes every product picked in the box at the top, one after another.
let target = 0;
let targetOf = null;         // the selection `target` belongs to; another one starts at its last area

function showTarget() {
  const areas = sel.data.areas;
  if (targetOf !== sel) { targetOf = sel; target = Math.max(0, areas.length - 1); }
  if (target >= areas.length) target = Math.max(0, areas.length - 1);
  $('qa-where').textContent = areas.length ? `Adding to: ${areas[target].name || `Area ${target + 1}`}` : 'Adding to: a new area';
}

let qaTimer = null;
let qaTurn = 0;
function hideQuick() { $('qa-list').hidden = true; qaTurn++; }

// Suggestions come from the phone's own copy of the lists (search.js), at each letter typed.
// The server answers only before that copy is ready, or to find a tile name typed with a mistake.
function showQuick(saved, data, turn) {
  qaSaved = saved;
  if (!data.length && !saved.length) { $('qa-list').innerHTML = '<li class="muted qa-none">Not found. Use "+ Product not in the app" in the area.</li>'; $('qa-list').hidden = false; return; }
  $('qa-list').innerHTML = saved.map((p, k) => `<li><button type="button" data-saved="${k}">
    ${savedPhotos.get(p.id) ? `<img src="${savedPhotos.get(p.id)}" alt="">` : `<span class="dot" data-photo="${p.id}"></span>`}
    <span><b>${esc(p.name)}</b> <span class="muted">${esc([p.brand, p.size, 'added by hand before'].filter(Boolean).join(' · '))}</span></span></button></li>`).join('')
    + data.map((t) => `<li><button type="button" data-${t.fit ? 'fit' : 'id'}="${t.id}">
    ${thumbSpot(t.thumb_path)}
    <span><b>${esc(t.name)}</b> <span class="muted">${esc(t.brand)}${t.fit ? ` · <span class="fit-code">${esc(t.code)} · MRP ₹${money(t.mrp)}</span>` : ''}</span></span></button></li>`).join('');
  $('qa-list').hidden = false;
  fillThumbs($('qa-list'), () => turn === qaTurn);
  fillSavedPhotos($('qa-list'), () => turn === qaTurn);
}

async function serverQuick(q, turn) {
  const [{ data: tiles }, { data: fits }] = await Promise.all([
    db.rpc('suggest_tiles', { q, p_brand: null, p_size: null }),
    db.rpc('suggest_fittings', { q: fitQuery(q) }),
  ]);
  if (turn !== qaTurn) return;
  showQuick(findSaved(q), [...(tiles || []), ...(fits || []).map((f) => ({ ...f, fit: true }))], turn);
}

$('qa-q').addEventListener('focus', loadSaved);
$('qa-q').addEventListener('input', () => {
  clearTimeout(qaTimer);
  const q = $('qa-q').value.trim();
  if (!q) return hideQuick();
  const turn = ++qaTurn;
  const found = findQuick(q);
  if (found) {
    showQuick(findSaved(q), [...found.tiles, ...found.fits.map((f) => ({ ...f, fit: true }))], turn);
    if (found.tiles.length || found.fits.length || !q.split(/\s+/).some((w) => w.length >= 4)) return;
  }
  qaTimer = setTimeout(() => serverQuick(q, turn), found ? 300 : 150);
});

$('qa-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-id], button[data-fit], button[data-saved]');
  if (!btn) return;
  hideQuick();
  $('qa-q').value = '';
  $('qa-q').focus();
  if (!sel.data.areas.length) { sel.data.areas.push({ name: '', items: [] }); target = 0; }
  const area = sel.data.areas[target];
  if (btn.dataset.saved) {
    const p = qaSaved[Number(btn.dataset.saved)];
    area.items.push(savedItem(p, await savedPhoto(p.id)));
    renderSelection();
    changed(true);
    $('qa-msg').textContent = `Added ${p.name} to ${area.name || `Area ${target + 1}`}`;
    return;
  }
  if (btn.dataset.fit) {
    const { data: f } = await db.from('fittings').select('*').eq('id', Number(btn.dataset.fit)).single();
    if (!f) return alert('Could not add it. Check your internet.');
    area.items.push(fitItem(f));
    renderSelection();
    changed(true);
    $('qa-msg').textContent = `Added ${f.brand} ${f.code} to ${area.name || `Area ${target + 1}`}`;
    return;
  }
  const id = Number(btn.dataset.id);
  const [{ data: t }, { data: offers }] = await Promise.all([
    db.from('tiles').select('id, brand, name, image_path, thumb_path').eq('id', id).single(),
    db.from('offers').select('size, finish, packing, box_sqft, selling_price, unit').eq('tile_id', id).order('size'),
  ]);
  if (!t) return alert('Could not add it. Check your internet.');
  area.items.push(tileItem(t, offers, 'Wall'));
  renderSelection();
  changed(true);
  $('qa-msg').textContent = `Added ${t.name} to ${area.name || `Area ${target + 1}`}`;
});

document.addEventListener('click', (e) => { if (!e.target.closest('.qa-wrap')) hideQuick(); });

// ---------- products added by hand, kept for next time ----------

// Every "+ Product not in the app" with a name is kept in saved_products when the selection saves,
// so anyone can find it again: in the box at the top of a selection and on the Search screen.
// Each product line keeps the row it made (it.sid), so a name typed letter by letter, or changed
// later, updates that one row instead of leaving a row for every half-typed name.
let qaSaved = [];
const keptProducts = new Map();       // key -> what was last sent

function productKey(name, size) {
  return `${name.trim().toLowerCase()}|${(size || '').trim().toLowerCase()}`;
}

// The list (without pictures) is kept on the phone and fetched again each time a search box is tapped;
// pictures come for the few shown.
let savedList = [];
const savedPhotos = new Map();        // id -> picture
// the extra columns (box packing pcs, box_sqft and the brand) are used once the database has them
let savedBoxCols = true;
let savedLoading = null;
let savedAt = 0;                      // when the list last came
function loadSaved() {
  if (savedLoading) return savedLoading;
  savedLoading = (async () => {
    const cols = 'id, name, size, role, unit, rate';
    let { data, error } = await db.from('saved_products').select(savedBoxCols ? `${cols}, pcs, box_sqft, brand` : cols).order('updated_at', { ascending: false });
    if (error && savedBoxCols) {
      savedBoxCols = false;
      ({ data } = await db.from('saved_products').select(cols).order('updated_at', { ascending: false }));
    }
    if (data) { savedList = data; savedAt = Date.now(); }
  })().finally(() => { savedLoading = null; });
  return savedLoading;
}

// names that hold every typed word (brand and size count too); the same name and size only once
function findSaved(q, n = 5) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const seen = new Set();
  const out = [];
  for (const p of savedList) {
    const text = `${p.name} ${p.size || ''} ${p.brand || ''}`.toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    const k = productKey(p.name, p.size);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
    if (out.length >= n) break;
  }
  return out;
}

async function savedPhoto(id) {
  if (!savedPhotos.has(id)) {
    const { data } = await db.from('saved_products').select('photo').eq('id', id).maybeSingle();
    if (!data) return null;
    savedPhotos.set(id, data.photo || '');
  }
  return savedPhotos.get(id);
}

// swaps the dots in a list of suggestions for the pictures of the hand-added products
async function fillSavedPhotos(list, stillShown) {
  const spots = [...list.querySelectorAll('[data-photo]')];
  const need = [...new Set(spots.map((s) => Number(s.dataset.photo)).filter((id) => !savedPhotos.has(id)))];
  if (need.length) {
    const { data } = await db.from('saved_products').select('id, photo').in('id', need);
    for (const r of data || []) savedPhotos.set(r.id, r.photo || '');
  }
  if (!stillShown()) return;
  for (const s of spots) {
    const photo = savedPhotos.get(Number(s.dataset.photo));
    if (!photo || !s.isConnected) continue;
    const img = document.createElement('img');
    img.src = photo; img.alt = '';
    s.replaceWith(img);
  }
}

// a product line made from a product added by hand before
function savedItem(p, photo) {
  return { kind: 'other', desc: p.name, role: p.role || 'Other', size: p.size || '', qty: '', unit: p.unit || 'Pcs', rate: p.rate ?? '',
    photo: photo || null, disc: sel.data.discAll || '', disc2: sel.data.disc2All || '', pcs: p.pcs ?? '', boxSqft: p.box_sqft ?? '', boxes: '', ...(p.brand ? { brand: p.brand } : {}) };
}

// the product lines typed by hand: "+ Product not in the app", and fittings put in a quote without a match
function handLines() {
  const out = [];
  for (const a of sel.data.areas) for (const it of a.items) {
    const hand = it.kind === 'other' || (it.kind === 'fit' && !it.fid);
    const name = String((it.kind === 'other' ? it.desc : it.name) || '').trim();
    if (!hand || !name) continue;
    const row = { name, size: (it.size || '').trim(), role: it.kind === 'fit' ? 'Fitting' : it.role || null, unit: it.unit || null,
      rate: it.rate === '' || it.rate == null ? null : Number(it.rate), photo: it.photo || null,
      pcs: Number(it.pcs) > 0 ? Number(it.pcs) : null, box_sqft: Number(it.boxSqft) > 0 ? Number(it.boxSqft) : null,
      brand: (it.brand || '').trim() || null };
    out.push({ it, row, key: productKey(row.name, row.size) });
  }
  return out;
}

function savedRow({ pcs, box_sqft, brand, ...r }, at) {
  return { ...r, ...(savedBoxCols ? { pcs, box_sqft, brand } : {}), updated_at: at };
}

// one at a time, so a line typed fast never makes two rows
let keeping = Promise.resolve();
function keepProducts() {
  keeping = keeping.then(keepNow, keepNow);
  return keeping;
}

async function keepNow() {
  const lines = handLines().filter(({ it, row, key }) => !(keptProducts.get(key) === JSON.stringify(row) && it.sidKey === key));
  if (!lines.length) return;
  if (Date.now() - savedAt > 60e3) await loadSaved();
  const at = new Date().toISOString();
  let any = false;
  const done = new Set();
  for (const { it, row, key } of lines) {
    const text = JSON.stringify(row);
    if (done.has(key)) continue;
    done.add(key);
    if (it.sidOf !== sel.id) { delete it.sid; delete it.sidOf; }   // a copied quotation's line does not own the row
    const taken = savedList.some((p) => p.id !== it.sid && productKey(p.name, p.size) === key);
    // the line's own row, renamed or changed: change that row, unless another row already has the new name
    if (it.sid && !taken) {
      const { data, error } = await db.from('saved_products').update(savedRow(row, at)).eq('id', it.sid).select('id');
      if (!error && data?.length) {
        it.sidKey = key; keptProducts.set(key, text); any = true;
        savedList = [{ ...row, id: it.sid }, ...savedList.filter((p) => p.id !== it.sid)];
        continue;
      }
    }
    // a name nobody saved before becomes this line's own row; a name already there is only brought up to date
    const own = !taken;
    const { data, error } = await db.from('saved_products').upsert(savedRow(row, at), { onConflict: 'key' }).select('id').single();
    if (error) continue;
    if (own) { it.sid = data.id; it.sidOf = sel.id; } else { delete it.sid; delete it.sidOf; }
    it.sidKey = key;
    keptProducts.set(key, text);
    savedList = [{ ...row, id: data.id }, ...savedList.filter((p) => p.id !== data.id)];
    any = true;
  }
  if (any) savedPhotos.clear();
}

// a product added by hand before, tapped on the Search screen while adding products to an area
window.pickSaved = async function (id) {
  if (pickArea === null || current !== 'search-view') return false;
  const p = savedList.find((r) => r.id === id);
  if (!p) return false;
  const area = sel.data.areas[pickArea];
  stopPicking();
  area.items.push(savedItem(p, await savedPhoto(id)));
  history.back();
  renderSelection();
  changed(true);
  return true;
};

// a picture of a product that is not in the app, kept small inside the selection itself
async function addPhoto(it, file) {
  if (!file) return;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 900 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    it.photo = c.toDataURL('image/jpeg', 0.8);
  } catch {
    return alert('Could not read this picture. Try another one.');
  }
  renderSelection();
  changed(true);
}

// ---------- choosing a tile from the search screen ----------

let pickArea = null;
function startPicking(ai) {
  pickArea = ai;
  const name = sel.data.areas[ai].name || 'this area';
  $('pick-banner').hidden = false;
  $('pick-text').textContent = `Tap a tile to add it to ${name}`;
  show('search-view');
  $('q').focus();
}

function stopPicking() {
  pickArea = null;
  $('pick-banner').hidden = true;
}

$('pick-cancel').addEventListener('click', () => { stopPicking(); history.back(); });

// app.js calls this when a tile is tapped; returns true when the tap was for a selection
window.pickTile = async function (id) {
  if (pickArea === null || current !== 'search-view') return false;
  const area = sel.data.areas[pickArea];
  stopPicking();
  const [{ data: t }, { data: offers }] = await Promise.all([
    db.from('tiles').select('id, brand, name, image_path, thumb_path').eq('id', id).single(),
    db.from('offers').select('size, finish, packing, box_sqft, selling_price, unit').eq('tile_id', id).order('size'),
  ]);
  area.items.push(tileItem(t, offers, 'Wall'));
  history.back();            // back to the selection (goBack stays put on the search screen)
  renderSelection();
  changed(true);
  return true;
};

// the same for a bathroom fitting tapped on the search screen
window.pickFit = async function (id) {
  if (pickArea === null || current !== 'search-view') return false;
  const area = sel.data.areas[pickArea];
  stopPicking();
  const { data: f } = await db.from('fittings').select('*').eq('id', id).single();
  if (f) area.items.push(fitItem(f));
  history.back();
  renderSelection();
  changed(true);
  return true;
};

function tileItem(t, offers, role) {
  const it = { kind: 'tile', ...t, offers: sortOffers(offers), pick: 0, role, sqft: '', boxes: '', code: null, disc: sel.data.discAll || '', disc2: sel.data.disc2All || '' };
  it.rate = Math.round(Number(offerOf(it).selling_price) || 0) || '';
  it.pdfName = sel.data.nameStyle === 'short' ? shortName(it.name) : sel.data.nameStyle === 'code' ? (it.code = newCode()) : it.name;
  return it;
}

// photo.js calls this: a new selection with one area holding the given tiles [{id, role}]
window.startSelectionWith = async function (picks, areaName) {
  const draft = readDraft();
  if (draft?.sel && !draft.sel.id && (draft.sel.client || draft.sel.data?.areas?.length)
    && !confirm('You have an unfinished selection that is not saved online. Start a new one anyway?')) return;
  const ids = picks.map((p) => p.id);
  const [{ data: tiles }, { data: offers }] = await Promise.all([
    db.from('tiles').select('id, brand, name, image_path, thumb_path').in('id', ids),
    db.from('offers').select('tile_id, size, finish, packing, box_sqft, selling_price, unit').in('tile_id', ids).order('size'),
  ]);
  sel = blankSelection('selection');
  const area = { name: areaName, items: [] };
  for (const p of picks) {
    const t = (tiles || []).find((x) => x.id === p.id);
    if (t) area.items.push(tileItem(t, (offers || []).filter((o) => o.tile_id === p.id).map(({ tile_id, ...o }) => o), p.role));
  }
  sel.data.areas.push(area);
  renderSelection();
  show('selection-view');
  changed(true);
  draftNote('Made from the photo. Change or remove any tile, then type the client\'s name.');
};

// ---------- saving and drafts ----------

// Every change is kept on the phone at once (so closing the browser loses nothing) and, once the
// client has a name, saved online a moment later. The draft reopens when the app is opened again.
const DRAFT_KEY = 'garg-selection-draft';
let saving = Promise.resolve(false);
let autoTimer = null;

// each person on a shared phone has their own draft
function draftKey() {
  return `${DRAFT_KEY}:${userId}`;
}

function readDraft() {
  try {
    const old = localStorage.getItem(DRAFT_KEY);      // drafts kept before there was one per person
    if (old) { localStorage.setItem(draftKey(), old); localStorage.removeItem(DRAFT_KEY); }
    return JSON.parse(localStorage.getItem(draftKey()));
  } catch { return null; }
}

function keepLocal(open = true) {
  if (!sel) return;
  try { localStorage.setItem(draftKey(), JSON.stringify({ sel, open, at: Date.now() })); } catch { /* private mode */ }
}

function draftNote(text) {
  $('sel-draft').textContent = text;
}

function changed(force) {
  if (!sel || (force !== true && current !== 'selection-view')) return;
  keepLocal(true);
  clearTimeout(autoTimer);
  if (!sel.client.trim()) return draftNote("Kept on this phone. Type the client's name to also save it online.");
  if (!(sel.data.salesman || '').trim()) return draftNote("Kept on this phone. Choose the Sales Executive to also save it online.");
  draftNote('Saving…');
  autoTimer = setTimeout(async () => {
    const ok = await saveSelection(true, true);
    draftNote(ok ? `Draft saved at ${new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`
      : 'Kept on this phone. It will save online when the internet is back.');
  }, 1500);
}

// one save at a time, so a new selection is never inserted twice
function saveSelection(quiet, auto) {
  const run = saving.then(() => saveNow(quiet, auto));
  saving = run.catch(() => false);
  return run;
}

async function saveNow(quiet, auto) {
  if (!sel.client.trim()) { if (!auto) alert("Please type the client's name first."); return false; }
  if (!(sel.data.salesman || '').trim()) {
    if (!auto) { alert("Please choose the Sales Executive first. It is needed on every quotation and selection."); $('sel-salesman').focus(); }
    return false;
  }
  const row = { client: sel.client.trim(), quote_no: sel.quote_no || null, data: sel.data, total: grandTotal(), updated_at: new Date().toISOString() };
  if (movedRoom === sel) row.showroom = roomOf(sel);
  const res = sel.id ? await db.from('selections').update(row).eq('id', sel.id).select('id').single()
    : await db.from('selections').insert({ ...row, showroom: roomOf(sel) }).select('id').single();
  if (res.error) { if (!auto) alert('Could not save. Check your internet and try again.'); return false; }
  sel.id = res.data.id;
  keepProducts().catch(() => {});
  keepLocal(current === 'selection-view' || pickArea !== null);
  if (!quiet) flash('Saved');
  return true;
}

function flash(text) {
  $('sel-msg').textContent = text;
  setTimeout(() => ($('sel-msg').textContent = ''), 2500);
}

// leaving the selection (not to pick a tile) closes the draft, so the app no longer reopens it
function leftSelection() {
  setTimeout(() => { if (sel && current !== 'selection-view' && pickArea === null) keepLocal(false); }, 0);
}
window.addEventListener('popstate', leftSelection);
$('nav-home').addEventListener('click', leftSelection);

// app.js calls this when the app opens
window.resumeDraft = async function () {
  const d = readDraft();
  if (!d?.sel || !d.open) return;
  sel = { ...blankSelection(), ...d.sel, data: { ...blankSelection().data, ...d.sel.data } };
  await openSelections(kindOf(sel));
  renderSelection();
  show('selection-view');
  draftNote('Your unfinished selection was opened again.');
};

$('selection-view').addEventListener('input', changed);
$('selection-view').addEventListener('change', changed);
$('selection-view').addEventListener('click', (e) => { if (e.target.closest('[data-act], #sel-add-area')) changed(); });

$('sel-save').addEventListener('click', () => saveSelection());

// a copy of this selection as a quotation, or of this quotation as a selection; the original stays
$('sel-convert').addEventListener('click', async () => {
  const to = kindOf(sel) === 'quotation' ? 'selection' : 'quotation';
  if (!sel.client.trim()) return alert("Please type the client's name first.");
  if (!(await saveSelection(true))) return;
  const from = kindOf(sel);
  const copy = JSON.parse(JSON.stringify(sel));
  sel = { ...copy, id: null, quote_no: '', data: { ...freshStatus(copy.data), kind: to } };
  if (!(await saveSelection(true))) return;
  listKind = to;
  renderSelection();
  window.scrollTo(0, 0);
  draftNote(`Made from the ${from}. The ${from} is still saved as it was.`);
});
const copiedNames = [];      // copies made since the list was last loaded

// a second copy under a new name, e.g. "Sharad Pandan (2)"; the original stays as it was
$('sel-dup').addEventListener('click', async () => {
  const base = sel.client.trim();
  if (!base) return alert("Please type the client's name first.");
  if (!(await saveSelection(true))) return;
  const root = base.replace(/\s*\(\d+\)$/, '');
  const taken = new Set([...allSelections.map((s) => s.client || ''), ...copiedNames].map((c) => c.trim().toLowerCase()));
  let n = 2;
  while (taken.has(`${root} (${n})`.toLowerCase())) n++;
  const name = prompt('Name for the copy:', `${root} (${n})`);
  if (name === null) return;
  if (!name.trim()) return alert('Please type a name for the copy.');
  const from = WORD[kindOf(sel)];
  const copy = JSON.parse(JSON.stringify(sel));
  sel = { ...copy, id: null, quote_no: '', client: name.trim(), data: freshStatus(copy.data) };
  if (!(await saveSelection(true))) return;
  copiedNames.push(sel.client);
  renderSelection();
  window.scrollTo(0, 0);
  draftNote(`This is the copy "${sel.client}". The first ${from} is still saved as it was.`);
});

// deletes the whole selection or quotation; one never saved online is only dropped from the phone
$('sel-delete').addEventListener('click', async () => {
  const what = WORD[kindOf(sel)];
  if (!confirm(`Delete this whole ${what}${sel.client.trim() ? ` for ${sel.client.trim()}` : ''}? This cannot be undone.`)) return;
  clearTimeout(autoTimer);
  await saving;              // a save still running would bring it back
  if (sel.id) {
    const { error } = await db.from('selections').delete().eq('id', sel.id);
    if (error) return alert('Only the person who made it, or an admin, can delete it.');
  }
  const d = readDraft();
  if (d?.sel && (!d.sel.id || d.sel.id === sel.id)) try { localStorage.removeItem(draftKey()); } catch { /* ignore */ }
  sel = null;
  goBack();
  openSelections();
});

// ---------- pictures, fonts and colours for the PDFs ----------

// Each showroom's colours, from its logo: main = the logo's background, accent = its lettering
const PALETTES = {
  gs: { main: [82, 1, 28], accent: [255, 183, 115], accentDark: [176, 108, 46], cream: [252, 245, 236],
    sand: [244, 232, 218], ink: [40, 24, 28], grey: [118, 102, 106], line: [230, 214, 200], white: [255, 255, 255] },
  kp: { main: [12, 45, 72], accent: [64, 185, 236], accentDark: [33, 104, 138], cream: [243, 248, 252],
    sand: [224, 238, 247], ink: [18, 32, 44], grey: [96, 110, 122], line: [208, 224, 236], white: [255, 255, 255] },
  // Garg & Sons: bands shade from gold to near-black, like the app's top bar (Kirti 2026-10-27)
  gsn: { main: [28, 28, 28], bandFrom: [184, 144, 47], bandTitle: [255, 246, 222], accent: [184, 144, 47], accentDark: [140, 105, 30],
    cream: [250, 247, 240], sand: [240, 233, 216], ink: [28, 28, 28], grey: [105, 100, 92], line: [226, 216, 194], white: [255, 255, 255] },
};
let C = PALETTES.gs;

// A picture cut to the same shape every time (aspect = width / height), so all boxes match.
async function pictureData(path, { maxSide = 1400, portrait = false, aspect = null } = {}) {
  if (!path) return null;
  const urls = path.startsWith('data:') ? { [path]: path } : await signedUrls([path]);
  if (!urls[path]) return null;
  try {
    const blob = await (await fetch(urls[path])).blob();
    const bmp = await createImageBitmap(blob);
    const turn = portrait && bmp.width > bmp.height * 1.3;     // long tiles stand upright, like on a wall
    const w = turn ? bmp.height : bmp.width, h = turn ? bmp.width : bmp.height;
    let cw = w, ch = h;
    if (aspect) { if (w / h > aspect) cw = h * aspect; else ch = w / aspect; }
    const k = Math.min(1, maxSide / Math.max(cw, ch));
    const c = document.createElement('canvas');
    c.width = Math.round(cw * k); c.height = Math.round(ch * k);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.scale(k, k);
    g.translate(-(w - cw) / 2, -(h - ch) / 2);
    if (turn) { g.translate(w, 0); g.rotate(Math.PI / 2); }
    g.drawImage(bmp, 0, 0);
    return { src: c.toDataURL('image/jpeg', 0.88), w: c.width, h: c.height };
  } catch {
    return null;
  }
}

async function staticData(url) {
  const blob = await (await fetch(url)).blob();
  return new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
}

let logos = {};
let logoData = null;
let LOGO_RATIO = 1;

// KP Enterprises' logo carries no full name, so its PDFs print the name beside the logo
function shownName(biz) {
  const room = SHOWROOMS[roomOf(sel)];
  return room.printName ? (biz.name || room.name).toUpperCase() : '';
}
let fontFiles = null;
const FONTS = [['Poppins-400.ttf', 'Poppins', 'normal'], ['Poppins-600.ttf', 'Poppins', 'bold'], ['Playfair-700.ttf', 'Playfair', 'bold']];

// Poppins prints the ₹ sign; Playfair (close to the logo's lettering) is for headings only
async function startPdf(options, roomId = roomOf(sel)) {
  const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4', ...options });
  fontFiles ||= await Promise.all(FONTS.map(async ([f]) => (await staticData('vendor/fonts/' + f)).split(',')[1]));
  FONTS.forEach(([f, name, style], i) => { doc.addFileToVFS(f, fontFiles[i]); doc.addFont(f, name, style); });
  const room = SHOWROOMS[roomId];
  C = PALETTES[roomId];
  logoData = logos[room.logo] ||= await staticData(room.logo);
  LOGO_RATIO = room.logoRatio;
  return doc;
}

// a coloured band: plain main colour, or a left-to-right shade when the showroom has one
function band(doc, x, y, w, h, rounded) {
  if (!C.bandFrom) {
    doc.setFillColor(...C.main);
    return rounded ? doc.roundedRect(x, y, w, h, rounded, rounded, 'F') : doc.rect(x, y, w, h, 'F');
  }
  const n = Math.max(24, Math.round(w / 6));
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    doc.setFillColor(...C.bandFrom.map((a, k) => Math.round(a + (C.main[k] - a) * t)));
    doc.rect(x + (w * i) / n, y, w / n + 0.6, h, 'F');
  }
}

// title colour on a band: gold on a plain band, light on a shaded one
function bandTitle() {
  return C.bandTitle || C.accent;
}

function pen(doc, family, style, size, color) {
  doc.setFont(family, style);
  doc.setFontSize(size);
  doc.setTextColor(...color);
}

function rs(n, decimals = 0) {
  return '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function sizeText(o) {
  const m = /([\d.]+)x([\d.]+)/.exec(o.size || '');
  if (!m) return '';
  const mm = `${Math.round(m[1] * 10)}x${Math.round(m[2] * 10)} mm`;
  const p = printedSize(o.size);
  return /"/.test(p) ? mm : `${mm} (${p.replace('X', ' x ')} ft)`;
}

function tileDetails(it) {
  if (it.kind === 'other') return [it.role === 'Fitting' && it.brand, it.size].filter(Boolean).join('  ·  ');
  if (isFit(it)) return [it.brand, sel.data.q?.cols?.code !== false && it.code].filter(Boolean).join('  ·  ');
  const o = offerOf(it);
  return [sizeText(o), finishTag(o.finish) && o.finish].filter(Boolean).join('  ·  ');
}

// page numbers from page `from`, leaving out the last page when it is a closing page
function pageNumbers(doc, label, from, skipLast) {
  const n = doc.getNumberOfPages();
  const { width: PW, height: PH } = doc.internal.pageSize;
  for (let i = from; i <= n - (skipLast ? 1 : 0); i++) {
    doc.setPage(i);
    doc.setDrawColor(...C.accent); doc.setLineWidth(0.6);
    doc.line(36, PH - 30, PW - 36, PH - 30);
    pen(doc, 'Poppins', 'normal', 7.5, C.grey);
    doc.text(label, 36, PH - 18);
    doc.text(`Page ${i} of ${n}`, PW - 36, PH - 18, { align: 'right' });
  }
}

function deliverName(text) {
  return text.replace(/[\\/:*?"<>|]+/g, '-');
}

async function deliver(doc, filename) {
  const blob = doc.output('blob');
  const file = new File([blob], deliverName(filename), { type: 'application/pdf' });
  // phones and tablets get the share window (WhatsApp, mail…); a computer saves the file in Downloads
  const phone = matchMedia('(pointer: coarse)').matches;
  if (phone && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function busy(on, text = 'Making the PDF…') {
  $('sel-msg').textContent = on ? text : '';
  ['sel-pdf', 'sel-quote'].forEach((id) => ($(id).disabled = on));
}

// what the selection PDF shows: tiles, and products not in the app once they have a name
function tileItems(area) {
  return area.items.filter((it) => it.kind === 'tile' || isFit(it) || (it.desc || '').trim());
}

function itemName(it) {
  return it.kind === 'tile' || isFit(it) ? it.pdfName || it.name : it.desc.trim();
}

function itemPicture(it) {
  return it.kind === 'tile' || isFit(it) ? it.photo || it.image_path || it.thumb_path : it.photo;
}

// ---------- selection PDF ----------

async function selectionPdf() {
  if (!sel.data.areas.some((a) => tileItems(a).length)) return alert('Add at least one product first.');
  if (!(await saveSelection(true))) return;
  busy(true);
  try {
    const biz = await loadBusiness();
    const doc = await startPdf({ orientation: 'landscape' });
    const PW = 842, PH = 595;
    const today = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
    const paint = (c) => { doc.setFillColor(...c); doc.rect(0, 0, PW, PH, 'F'); };
    const name = shownName(biz);
    const page = (title, sub) => {
      doc.addPage();
      paint(C.cream);
      band(doc, 0, 0, PW, 66);
      doc.addImage(logoData, 'JPEG', 30, 7, 52 * LOGO_RATIO, 52);
      if (name) { pen(doc, 'Poppins', 'bold', 9, C.cream); doc.text(name, 112, 22, { charSpace: 1.2 }); }
      pen(doc, 'Playfair', 'bold', 21, bandTitle());
      doc.text(title, 112, name ? 46 : 42, { maxWidth: 520 });
      if (sub) { pen(doc, 'Poppins', 'normal', 9, C.cream); doc.text(sub, PW - 36, 40, { align: 'right' }); }
    };
    const areas = sel.data.areas.filter((a) => tileItems(a).length);

    // cover
    band(doc, 0, 0, PW, PH);
    doc.addImage(logoData, 'JPEG', (PW - 240 * LOGO_RATIO) / 2, name ? 36 : 54, 240 * LOGO_RATIO, 240);
    if (name) { pen(doc, 'Playfair', 'bold', 22, C.cream); doc.text(name, PW / 2, 306, { align: 'center', charSpace: 1.5 }); }
    doc.setDrawColor(...bandTitle()); doc.setLineWidth(0.8); doc.line(PW / 2 - 50, 322, PW / 2 + 50, 322);
    pen(doc, 'Playfair', 'bold', 30, bandTitle());
    doc.text('Tile Selection', PW / 2, 365, { align: 'center' });
    pen(doc, 'Poppins', 'normal', 13, C.cream);
    doc.text(`Prepared for ${sel.client}`, PW / 2, 395, { align: 'center' });
    pen(doc, 'Poppins', 'normal', 9.5, C.sand);
    doc.text([sel.data.address, today].filter(Boolean).join('   ·   '), PW / 2, 416, { align: 'center', maxWidth: 600 });
    pen(doc, 'Poppins', 'normal', 8.5, bandTitle());
    const tagline = biz.tagline ?? (roomOf(sel) === 'gs' ? 'LUXURY TILES   ·   BATHWARE   ·   ITALIAN MARBLE   ·   WINDOWS' : '');
    if (tagline) doc.text(tagline, PW / 2, PH - 42, { align: 'center', charSpace: 1 });

    // summary: every area and its tiles on one page (more pages if needed)
    page('Your Selection', sel.client);
    const colW = 360, colX = [44, 44 + colW + 34], top = 100, bottom = PH - 50;
    let col = 0, y = top;
    const need = (h) => {
      if (y + h <= bottom) return;
      if (col === 0) { col = 1; y = top; return; }
      page('Your Selection', `${sel.client} (continued)`);
      col = 0; y = top;
    };
    areas.forEach((area) => {
      need(48);
      const x = colX[col];
      pen(doc, 'Playfair', 'bold', 13, C.main);
      doc.text(area.name || 'Selection', x, y);
      doc.setDrawColor(...C.accent); doc.setLineWidth(0.8); doc.line(x, y + 6, x + 40, y + 6);
      y += 24;
      tileItems(area).forEach((it) => {
        need(30);
        const x2 = colX[col];
        pen(doc, 'Poppins', 'bold', 6.8, C.accentDark);
        doc.text((it.role || 'Other').toUpperCase(), x2, y, { charSpace: 0.6 });
        pen(doc, 'Poppins', 'bold', 9.5, C.ink);
        doc.text(itemName(it), x2 + 66, y, { maxWidth: colW - 66 });
        pen(doc, 'Poppins', 'normal', 7.8, C.grey);
        doc.text(tileDetails(it), x2 + 66, y + 11, { maxWidth: colW - 66 });
        y += 28;
      });
      y += 10;
    });
    const notes = (sel.data.notes || '').trim();
    if (notes) {
      pen(doc, 'Poppins', 'normal', 9, C.ink);
      const lines = doc.splitTextToSize(notes, colW - 24);
      need(lines.length * 12 + 40);
      const x = colX[col];
      doc.setFillColor(...C.sand); doc.roundedRect(x, y - 4, colW, lines.length * 12 + 34, 6, 6, 'F');
      pen(doc, 'Poppins', 'bold', 7.5, C.accentDark);
      doc.text('NOTES', x + 12, y + 12, { charSpace: 0.8 });
      pen(doc, 'Poppins', 'normal', 9, C.ink);
      doc.text(lines, x + 12, y + 27);
    }

    // one or more pages per area, three tiles per page in boxes of the same size
    const cardW = 236, gap = 26, picTop = 92, picH = 352;
    let done = 0;
    const total = areas.reduce((s, a) => s + tileItems(a).length, 0);
    for (const [ai, area] of areas.entries()) {
      const tiles = tileItems(area);
      const pages = Math.ceil(tiles.length / 3);
      for (let start = 0; start < tiles.length; start += 3) {
        const sub = `Area ${ai + 1} of ${areas.length}` + (pages > 1 ? `  ·  ${start / 3 + 1}/${pages}` : '');
        page(area.name || 'Selection', sub);
        const group = tiles.slice(start, start + 3);
        const x0 = (PW - (group.length * cardW + (group.length - 1) * gap)) / 2;
        for (const [k, it] of group.entries()) {
          const x = x0 + k * (cardW + gap);
          busy(true, `Making the PDF… picture ${++done} of ${total}`);
          // the whole picture, never cut: fitted inside the box and centred on white
          const pic = await pictureData(itemPicture(it), { portrait: it.kind === 'tile' });
          doc.setFillColor(...C.white); doc.rect(x - 6, picTop - 6, cardW + 12, picH + 12, 'F');
          if (pic) {
            const k = Math.min(cardW / pic.w, picH / pic.h), pw = pic.w * k, ph = pic.h * k;
            doc.addImage(pic.src, 'JPEG', x + (cardW - pw) / 2, picTop + (picH - ph) / 2, pw, ph);
          }
          else {
            doc.setFillColor(...C.sand); doc.rect(x, picTop, cardW, picH, 'F');
            pen(doc, 'Poppins', 'normal', 9, C.grey); doc.text('Picture not available', x + cardW / 2, picTop + picH / 2, { align: 'center' });
          }
          doc.setDrawColor(...C.line); doc.setLineWidth(0.6); doc.rect(x - 6, picTop - 6, cardW + 12, picH + 12);
          const ty = picTop + picH + 26;
          pen(doc, 'Poppins', 'bold', 7.5, C.accentDark);
          doc.text((it.role || 'Other').toUpperCase(), x, ty, { charSpace: 1 });
          pen(doc, 'Playfair', 'bold', 13.5, C.main);
          doc.text(doc.splitTextToSize(itemName(it), cardW).slice(0, 2), x, ty + 18, { lineHeightFactor: 1.15 });
          pen(doc, 'Poppins', 'normal', 8, C.grey);
          doc.text(tileDetails(it), x, ty + (itemName(it).length > 30 ? 50 : 34), { maxWidth: cardW });
        }
      }
    }

    // closing page
    doc.addPage();
    band(doc, 0, 0, PW, PH);
    doc.addImage(logoData, 'JPEG', (PW - 170 * LOGO_RATIO) / 2, name ? 60 : 80, 170 * LOGO_RATIO, 170);
    if (name) { pen(doc, 'Playfair', 'bold', 18, C.cream); doc.text(name, PW / 2, 262, { align: 'center', charSpace: 1.5 }); }
    pen(doc, 'Playfair', 'bold', 30, bandTitle());
    doc.text('Thank You', PW / 2, 312, { align: 'center' });
    pen(doc, 'Poppins', 'normal', 10, C.cream);
    [...(biz.address || []), [biz.phone, biz.email].filter(Boolean).join('   ·   ')].filter(Boolean)
      .forEach((t, i) => doc.text(t, PW / 2, 350 + i * 17, { align: 'center' }));
    pen(doc, 'Poppins', 'normal', 8, C.sand);
    doc.text('Pictures show the tile design; the actual tile can vary slightly in shade from batch to batch.', PW / 2, PH - 42, { align: 'center' });

    const roomName = SHOWROOMS[roomOf(sel)].name;
    pageNumbers(doc, `${roomName}  ·  Selection for ${sel.client}`, 2, true);
    await deliver(doc, `${sel.client} - ${roomName} selection.pdf`);
  } finally {
    busy(false);
  }
}

// ---------- quotation PDF ----------

// letterhead, bank details and terms of the selection's showroom
const businesses = {};
async function loadBusiness() {
  const room = SHOWROOMS[roomOf(sel)];
  if (businesses[room.settings]) return businesses[room.settings];
  const { data } = await db.from('app_settings').select('value').eq('key', room.settings).maybeSingle();
  return (businesses[room.settings] = data?.value || { name: room.name.toUpperCase(), address: [], terms: [], bank: {} });
}

// 01/26-27, 02/26-27... per showroom and financial year; the database counts everyone's quotes
async function nextQuoteNo() {
  const { data, error } = await db.rpc('next_quote_no', { p_showroom: roomOf(sel) });
  if (error) throw error;
  return data;
}

// 1,25,430 -> "Rupees One Lakh Twenty Five Thousand Four Hundred Thirty Only"
function inWords(n) {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
    'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (x) => (x < 20 ? ones[x] : tens[Math.floor(x / 10)] + (x % 10 ? ' ' + ones[x % 10] : ''));
  const three = (x) => [x >= 100 ? ones[Math.floor(x / 100)] + ' Hundred' : '', x % 100 ? two(x % 100) : ''].filter(Boolean).join(' ');
  const words = (x) => {
    const parts = [];
    const crore = Math.floor(x / 1e7), lakh = Math.floor(x / 1e5) % 100, thousand = Math.floor(x / 1000) % 100;
    if (crore) parts.push(words(crore) + ' Crore');
    if (lakh) parts.push(two(lakh) + ' Lakh');
    if (thousand) parts.push(two(thousand) + ' Thousand');
    if (x % 1000) parts.push(three(x % 1000));
    return parts.join(' ');
  };
  n = Math.round(Number(n) || 0);
  return `Rupees ${n ? words(n) : 'Zero'} Only`;
}

async function quotationPdf() {
  const rows = sel.data.areas.filter((a) => a.items.length);
  if (!rows.length) return alert('Add at least one tile or item first.');
  await readyQuote();
  if (!sel.quote_no) { sel.quote_no = await nextQuoteNo(); $('sel-quote-no').value = sel.quote_no; }
  if (!(await saveSelection(true))) return;
  busy(true);
  try {
    const biz = await loadBusiness();
    const d = sel.data, q = d.q, show = q.cols, part = q.parts;
    // each picture is fetched once, even when the quotation is laid out twice
    const picCache = new Map();
    const picOf = (path) => { if (!picCache.has(path)) picCache.set(path, pictureData(path, { maxSide: 240 })); return picCache.get(path); };
    // tight = smaller rows and gaps; used when the normal layout spills onto one more page than needed
    const draw = async (tight) => {
      const doc = await startPdf({});
      const PW = 595, PH = 842, M = 32, R = PW - M, W = R - M, BOTTOM = PH - 48;
      // GST: 'in' = rates already include it, 'split' = show rates before GST and GST on its own line,
      // 'add' = add GST on top of the rates
      const gstMode = d.gst || 'in', gstRate = Number(d.gstRate) || 18;
      const shownRate = (r) => (gstMode === 'split' ? r / (1 + gstRate / 100) : r);
      const fmtDate = (t) => new Date(t).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

      // Tiles (and products not in the app) come first, then bathroom fittings in their own table,
      // each with the columns ticked for this quotation; the description takes the room the others leave
      const sections = [
        { title: 'TILES', pick: (a) => a.items.filter((it) => !inFitTable(it)),
          list: [['serial', 22, '#'], ['pic', 50, 'TILE'], ['desc', 0, 'DESCRIPTION'], ['size', 74, 'SIZE'], ['boxes', 42, 'BOXES'],
            ['qty', 64, 'QUANTITY'], ['rate', 64, gstMode === 'split' ? 'RATE (EX. GST)' : 'RATE'], ['disc', 40, 'DISC.'], ['offer', 64, 'OFFER PRICE'],
            ['amount', 74, 'AMOUNT']] },
        { title: 'BATHROOM FITTINGS', pick: (a) => a.items.filter(inFitTable),
          list: [['serial', 22, '#'], ['pic', 50, 'PRODUCT'], ['desc', 0, 'DESCRIPTION'], ['qty', 50, 'QTY'],
            ['mrp', 62, gstMode === 'split' ? 'MRP (EX. GST)' : 'MRP'], ['nrp', 62, gstMode === 'split' ? 'NRP (EX. GST)' : 'NRP'],
            ['disc', 44, 'DISC.'], ['offer', 64, 'OFFER PRICE'], ['amount', 74, 'AMOUNT']] },
      ].filter((sec) => rows.some((a) => sec.pick(a).length));
      let cols, col, pics, descW;
      const useCols = (sec) => {
        cols = sec.list.filter(([k]) => k === 'desc' || (show[k] ?? COL_DEFAULT[k] ?? true))
          .filter(([k]) => k !== 'nrp' || rows.some((a) => sec.pick(a).some((it) => it.nrp)))
          .filter(([k]) => k !== 'disc' || rows.some((a) => sec.pick(a).some((it) => discOf(it)))).map(([k, w, head]) => ({ k, w, head }));
        // with many columns ticked the others give up some width so the description keeps room
        const fixed = cols.filter((c) => !['desc', 'serial', 'pic'].includes(c.k)), extra = cols.reduce((sum, c) => sum + c.w, 0) - (W - 110);
        if (extra > 0) { const k = 1 - extra / fixed.reduce((sum, c) => sum + c.w, 0); for (const c of fixed) c.w = Math.floor(c.w * k); }
        cols.find((c) => c.k === 'desc').w = W - cols.reduce((sum, c) => sum + c.w, 0);
        let cx = M;
        for (const c of cols) { c.x = cx; cx += c.w; c.right = cx; }
        col = Object.fromEntries(cols.map((c) => [c.k, c]));
        pics = !!col.pic;
        descW = col.desc.w - 12;
      };
      let y = 0;

      // letterhead
      const head = [...(biz.address || []), biz.phone && `Phone: ${biz.phone}`, biz.email, biz.gstin && `GSTIN: ${biz.gstin}`].filter(Boolean);
      const logoH = tight ? 84 : 102, lineH = tight ? 10 : 11, top = tight ? 56 : 64;
      const bandH = Math.max(logoH + 20, top + head.length * lineH);
      band(doc, 0, 0, PW, bandH);
      doc.addImage(logoData, 'JPEG', M - 8, 10, logoH * LOGO_RATIO, logoH);
      const name = shownName(biz);
      if (name) { pen(doc, 'Playfair', 'bold', 17, C.cream); doc.text(name, M + logoH * LOGO_RATIO, logoH / 2, { charSpace: 1 }); }
      pen(doc, 'Playfair', 'bold', 26, bandTitle());
      doc.text((q.title || '').trim() || 'QUOTATION', R, top - 18, { align: 'right', charSpace: 1, maxWidth: W - (logoH + 8) * LOGO_RATIO });
      pen(doc, 'Poppins', 'normal', 8, C.cream);
      head.forEach((t, i) => doc.text(t, R, top + i * lineH, { align: 'right' }));

      // client and quote details
      y = bandH + (tight ? 20 : 24);
      pen(doc, 'Poppins', 'bold', 7.5, C.accentDark);
      doc.text('QUOTATION FOR', M, y, { charSpace: 1 });
      pen(doc, 'Poppins', 'bold', 13, C.ink);
      doc.text(sel.client, M, y + 18, { maxWidth: 300 });
      pen(doc, 'Poppins', 'normal', 8.8, C.grey);
      let cy = y + 32;
      if (d.address) { const a = doc.splitTextToSize(d.address, 300).slice(0, 3); doc.text(a, M, cy); cy += a.length * 11; }
      if (d.phone) { doc.text(`Phone: ${d.phone}`, M, cy); cy += 11; }
      const bx = R - 196;
      const facts = [['Quote No.', sel.quote_no], ...(part.dates ? [['Date', fmtDate(Date.now())],
        ...(Number(q.validDays) > 0 ? [['Valid until', fmtDate(Date.now() + Number(q.validDays) * 864e5)]] : [])] : [])];
      doc.setFillColor(...C.cream); doc.roundedRect(bx, y - 14, 196, facts.length * 16 + 16, 6, 6, 'F');
      facts.forEach(([k, v], i) => {
        pen(doc, 'Poppins', 'normal', 8.5, C.grey); doc.text(k, bx + 12, y + 3 + i * 16);
        pen(doc, 'Poppins', 'bold', 8.5, C.ink); doc.text(v, R - 12, y + 3 + i * 16, { align: 'right' });
      });
      y = Math.max(cy, y + facts.length * 16 + 8) + 16;

      const tableHead = () => {
        band(doc, M, y, W, 22);
        pen(doc, 'Poppins', 'bold', 7.5, C.cream);
        for (const c of cols) {
          const h = c.k === 'pic' && !pics ? '' : c.head;
          if (['boxes', 'qty', 'rate', 'mrp', 'nrp', 'offer', 'amount'].includes(c.k)) doc.text(h, c.right - 6, y + 14.5, { align: 'right' });
          else doc.text(h, c.x + 6, y + 14.5);
        }
        y += 22;
      };
      const room = (h) => {
        if (y + h <= BOTTOM) return false;
        doc.addPage();
        y = 40;
        return true;
      };

      let serial = 0, subtotal = 0, withGst = 0, n = 0;
      const count = rows.reduce((sum, a) => sum + a.items.length, 0);
      const areaSums = rows.map((a) => [a.name || 'Selection', 0]);
      for (const sec of sections) {
        useCols(sec);
        if (sections.length > 1) {
          if (!room(30 + 22 + 24 + 34) && sec !== sections[0]) y += 14;
          pen(doc, 'Poppins', 'bold', 9, C.accentDark);
          doc.text(sec.title, M, y + 14, { charSpace: 1.5 });
          y += 22;
        }
        tableHead();
        for (const [ai, area] of rows.entries()) {
          const items = sec.pick(area);
          if (!items.length) continue;
          const before = subtotal;
          const ah = tight ? 20 : 24;
          if (room(ah + 34)) tableHead();
          doc.setFillColor(...C.sand); doc.rect(M, y, W, ah, 'F');
          pen(doc, 'Playfair', 'bold', 11, C.main);
          doc.text(area.name || 'Selection', M + 8, y + ah / 2 + 4);
          y += ah;
          for (const it of items) {
            busy(true, `Making the quotation… ${++n} of ${count}`);
            const tile = it.kind === 'tile', fit = isFit(it);
            const o = tile ? offerOf(it) : {};
            const rate = Number(it.rate) || 0;
            const qty = tile ? Number(it.sqft) || 0 : Number(it.qty) || 0;
            // with the discount or offer price column the rate is before discount; without them, the rate
            // already has it taken off. The offer price is the rate after discount.
            const d = discOf(it);
            const net = Math.round(shownRate(rate) * (1 - d / 100) * 100) / 100;
            const shown = col.disc || col.offer ? Math.round(shownRate(rate) * 100) / 100 : net;
            const amt = Math.round(qty * net);
            subtotal += amt;
            withGst += amountOf(it);
            pen(doc, 'Poppins', 'bold', 9, C.ink);
            const name = doc.splitTextToSize(tile || fit ? it.pdfName || it.name : it.desc || '', descW).slice(0, 2);
            const detail = fit ? [it.brand, show.code !== false && it.code].filter(Boolean).join('  ·  ')
              : it.kind === 'other' && it.role === 'Fitting' ? (it.brand || '').trim()
              : [show.brand === true && (it.brand || '').trim(), tile && show.finish && finishTag(o.finish) && o.finish, show.role && !(it.kind === 'other' && (it.role === 'Other' || it.role === 'Fitting')) && it.role].filter(Boolean).join('  ·  ');
            pen(doc, 'Poppins', 'normal', 7.5, C.grey);
            const det = detail ? doc.splitTextToSize(detail, descW).slice(0, 2) : [];
            const sizeLine = tile ? sizeText(o) : (it.size || '').trim();
            const size = col.size && sizeLine ? doc.splitTextToSize(sizeLine, col.size.w - 10).slice(0, 3) : [];
            const picPath = tile || fit ? it.photo || it.thumb_path || it.image_path : it.photo;
            const textH = name.length * 11 + det.length * 9.5;
            const h = Math.max(pics && picPath ? (tight ? 36 : 46) : (tight ? 24 : 28), textH + (tight ? 10 : 14), size.length * 9.5 + (tight ? 10 : 14));
            if (room(h)) tableHead();
            const mid = y + h / 2;
            if (col.serial) { pen(doc, 'Poppins', 'normal', 8.5, C.grey); doc.text(String(++serial), col.serial.x + 6, mid + 3); }
            if (pics && picPath) {
              // every picture is shown whole, fitted into the square
              const pic = await picOf(picPath);
              if (pic) {
                const side = tight ? 32 : 40, k = side / Math.max(pic.w, pic.h), pw = pic.w * k, ph = pic.h * k;
                doc.addImage(pic.src, 'JPEG', col.pic.x + 4 + (side - pw) / 2, y + (h - ph) / 2, pw, ph);
              }
            }
            let ty = mid - textH / 2 + 8;
            pen(doc, 'Poppins', 'bold', 9, C.ink);
            doc.text(name, col.desc.x + 6, ty);
            ty += name.length * 11;
            pen(doc, 'Poppins', 'normal', 7.5, C.grey);
            if (det.length) doc.text(det, col.desc.x + 6, ty - 1);
            if (size.length) { pen(doc, 'Poppins', 'normal', 7.8, C.ink); doc.text(size, col.size.x + 6, mid - (size.length * 9.5) / 2 + 7); }
            pen(doc, 'Poppins', 'normal', 8.8, C.ink);
            if (col.boxes && shownBoxes(it)) doc.text(String(shownBoxes(it)), col.boxes.right - 6, mid + 3, { align: 'right' });
            if (col.qty && qty) doc.text(tile ? `${money(qty)} sq ft` : `${qty} ${it.unit || ''}`.trim(), col.qty.right - 6, mid + 3, { align: 'right' });
            // a fitting always shows its MRP; with the NRP column its discount is the one given on NRP
            if (col.mrp && rate) doc.text(rs(shownRate(rate), 0), col.mrp.right - 6, mid + 3, { align: 'right' });
            if (col.nrp && it.nrp) doc.text(rs(shownRate(it.nrp), 0), col.nrp.right - 6, mid + 3, { align: 'right' });
            if (col.rate && rate) {
              doc.text(rs(shown, shown % 1 ? 2 : 0), col.rate.right - 6, mid + (tile ? 0 : 3), { align: 'right' });
              if (tile) { pen(doc, 'Poppins', 'normal', 6.8, C.grey); doc.text('per sq ft', col.rate.right - 6, mid + 9, { align: 'right' }); }
            }
            pen(doc, 'Poppins', 'normal', 8.8, C.ink);
            const dShown = col.nrp && it.base === 'nrp' ? Number(it.nrpDisc) || 0 : d;
            const d2 = disc2Of(it);
            if (col.disc && d2) {
              // the item's own discount, and the extra discount on top of it underneath: 5% / + 5%
              const own = col.nrp && it.base === 'nrp' ? Number(it.nrpDisc) || 0 : Number(clampPct(it.disc));
              doc.text(own > 0.005 ? pct(own) : '0%', col.disc.right - 6, mid - 1, { align: 'right' });
              doc.text(`+ ${pct(d2)}`, col.disc.right - 6, mid + 8, { align: 'right' });
            } else if (col.disc && dShown) doc.text(pct(dShown), col.disc.right - 6, mid + 3, { align: 'right' });
            if (col.offer && rate) {
              doc.text(rs(net, net % 1 ? 2 : 0), col.offer.right - 6, mid + (tile ? 0 : 3), { align: 'right' });
              if (tile) { pen(doc, 'Poppins', 'normal', 6.8, C.grey); doc.text('per sq ft', col.offer.right - 6, mid + 9, { align: 'right' }); }
            }
            pen(doc, 'Poppins', 'bold', 8.8, C.ink);
            if (col.amount && amt) doc.text(rs(amt), R - 6, mid + 3, { align: 'right' });
            doc.setDrawColor(...C.line); doc.setLineWidth(0.6); doc.line(M, y + h, R, y + h);
            y += h;
          }
          areaSums[ai][1] += subtotal - before;
        }
      }

      // the ticked lines, e.g. "Cartage charges will be extra"
      for (const l of q.lines.filter((x) => x.on && x.text.trim())) {
        pen(doc, 'Poppins', 'normal', 8.5, C.accentDark);
        const t = doc.splitTextToSize(l.text.trim(), W - 40);
        room(t.length * 11 + 8);
        doc.text(t, PW / 2, y + 15, { align: 'center', charSpace: 0.3 });
        y += t.length * 11 + 8;
      }
      y += 4;

      // each area's total, when the quotation has more than one area
      if (part.areas && areaSums.length > 1) {
        const sw = 300, sx = R - sw;
        room(areaSums.length * 20 + 50);
        y += 10;
        doc.setFillColor(...C.sand); doc.rect(sx, y, sw, 22, 'F');
        pen(doc, 'Poppins', 'bold', 7.5, C.accentDark);
        doc.text('AREA-WISE SUMMARY', sx + 10, y + 14.5, { charSpace: 1 });
        doc.text('AMOUNT', R - 10, y + 14.5, { align: 'right', charSpace: 1 });
        y += 22;
        const sh = tight ? 16 : 20;
        areaSums.forEach(([name, sum]) => {
          pen(doc, 'Poppins', 'normal', 9, C.ink); doc.text(name, sx + 10, y + sh - 6.5, { maxWidth: sw - 110 });
          doc.text(rs(sum), R - 10, y + sh - 6.5, { align: 'right' });
          doc.setDrawColor(...C.line); doc.line(sx, y + sh, R, y + sh);
          y += sh;
        });
        y += 6;
      }

      // totals
      const charges = chargeLines(d);
      const gst = gstMode === 'split' ? withGst - subtotal : gstMode === 'add' ? Math.round(subtotal * gstRate / 100) : 0;
      const grand = subtotal + gst + chargesTotal(d);
      const words = (top, width) => {
        pen(doc, 'Poppins', 'bold', 7.5, C.accentDark);
        doc.text('AMOUNT IN WORDS', M, top + 13, { charSpace: 1 });
        pen(doc, 'Poppins', 'normal', 9, C.ink);
        doc.text(doc.splitTextToSize(inWords(grand), width), M, top + 28);
      };
      if (part.totals) {
        const lines = [['Subtotal', subtotal], ...(gstMode !== 'in' ? [[`GST @ ${gstRate}%`, gst]] : []), ...charges];
        room(lines.length * 20 + 50);
        y += 12;
        const tx = R - 220;
        const top = y;
        lines.forEach(([k, v]) => {
          pen(doc, 'Poppins', 'normal', 9, C.grey); doc.text(k, tx + 10, y + 13);
          pen(doc, 'Poppins', 'normal', 9, C.ink); doc.text(rs(v), R - 10, y + 13, { align: 'right' });
          doc.setDrawColor(...C.line); doc.line(tx, y + 20, R, y + 20);
          y += 20;
        });
        y += 4;
        band(doc, tx, y, 220, 30, 4);
        pen(doc, 'Poppins', 'bold', 10.5, bandTitle()); doc.text('Grand Total', tx + 10, y + 19.5);
        doc.text(rs(grand), R - 10, y + 19.5, { align: 'right' });
        if (part.words) words(top, tx - M - 24);
        y += tight ? 40 : 46;
      } else if (part.words) {
        room(50);
        words(y + 6, W);
        y += 54;
      } else y += 12;

      // notes, terms and bank details
      const box = (x, w, title, body) => {
        pen(doc, 'Poppins', 'normal', 8.5, C.ink);
        const text = body.flatMap((t) => doc.splitTextToSize(t, w - 24));
        const lh = tight ? 10 : 11.5, h = text.length * lh + (tight ? 30 : 36);
        return { h, draw: (top) => {
          doc.setFillColor(...C.cream); doc.roundedRect(x, top, w, h, 6, 6, 'F');
          pen(doc, 'Poppins', 'bold', 7.5, C.accentDark); doc.text(title, x + 12, top + (tight ? 15 : 18), { charSpace: 1 });
          pen(doc, 'Poppins', 'normal', 8.5, C.ink); doc.text(text, x + 12, top + (tight ? 28 : 33));
        } };
      };
      const notes = (d.notes || '').trim();
      if (notes) {
        const b = box(M, W, 'NOTES', notes.split('\n'));
        room(b.h);
        b.draw(y);
        y += b.h + 12;
      }
      const bk = biz.bank || {};
      const termList = part.terms ? q.terms.map((t) => t.trim()).filter(Boolean) : [];
      const bankList = part.bank ? [bk.title, bk.name && `Bank: ${bk.name}`, bk.account && `A/c No: ${bk.account}`,
        bk.branch && `Branch: ${bk.branch}`, bk.ifsc && `IFSC: ${bk.ifsc}`, bk.upi && `UPI: ${bk.upi}`].filter(Boolean) : [];
      const both = termList.length && bankList.length;
      const blocks = [
        termList.length && box(M, both ? 300 : W, 'TERMS & CONDITIONS', termList.map((t, i) => `${i + 1}. ${t}`)),
        bankList.length && box(both ? M + 312 : M, both ? W - 312 : W, 'BANK DETAILS', bankList),
      ].filter(Boolean);
      if (blocks.length) {
        const h = Math.max(...blocks.map((b) => b.h));
        room(h + 10);
        blocks.forEach((b) => b.draw(y));
        y += h + (tight ? 20 : 24);
      }
      if (part.thanks) {
        room(22);
        pen(doc, 'Playfair', 'bold', 13, C.main);
        doc.text('Thank you for your business!', PW / 2, y, { align: 'center' });
        pen(doc, 'Poppins', 'normal', 8, C.grey);
        const ask = [biz.phone && `call ${biz.phone}`, biz.email && `write to ${biz.email}`].filter(Boolean).join(' or ');
        if (ask) doc.text(`For any questions about this quotation, ${ask}.`, PW / 2, y + 15, { align: 'center' });
        y += tight ? 24 : 28;
      }
      // strip of the brands Garg's Studio sells; KP Enterprises gets its own when Kirti sends it
      if (part.brands && SHOWROOMS[roomOf(sel)].brands) {
        // the strip may sit lower than the table (just above the page-number line) and shrink a little,
        // so it does not take a page of its own when it is the only thing left
        const fullH = W * 59 / 560, floor = PH - 36, left = floor - y;
        let sh = fullH;
        if (left < fullH) {
          if (left >= fullH * (tight ? 0.6 : 0.7)) sh = left;
          else { doc.addPage(); y = 40; }
        }
        const sw = sh * 560 / 59;
        doc.addImage(await staticData('icons/brand-strip.jpg'), 'JPEG', M + (W - sw) / 2, Math.max(y, floor - sh), sw, sh);
      }
      return doc;
    };
    let doc = await draw(false);
    if (doc.getNumberOfPages() > 1) {
      const tighter = await draw(true); if (tighter.getNumberOfPages() < doc.getNumberOfPages()) doc = tighter;
      if (tighter.getNumberOfPages() < doc.getNumberOfPages()) if (tighter.getNumberOfPages() < doc.getNumberOfPages()) doc = tighter;
    }

    pageNumbers(doc, `${SHOWROOMS[roomOf(sel)].name}  ·  Quotation ${sel.quote_no}  ·  ${sel.client}`, 1, false);
    await deliver(doc, `${sel.client} - Quote ${sel.quote_no}.pdf`);
    markSent();
  } finally {
    busy(false);
  }
}

$('sel-pdf').addEventListener('click', () => selectionPdf().catch(() => { busy(false); alert('Could not make the PDF. Check your internet and try again.'); }));
$('sel-quote').addEventListener('click', () => quotationPdf().catch(() => { busy(false); alert('Could not make the quotation. Check your internet and try again.'); }));

$('area-names').innerHTML = AREA_NAMES.map((n) => `<option value="${n}">`).join('');
$('nav-home').addEventListener('click', stopPicking);
