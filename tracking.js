// Quote tracking (Kirti 2026-12-24, after comparing SalesDesk with Makquick):
// - the Sales Executive's name on every quotation and selection (must be filled before it saves online)
// - a reference (architect, interior designer…) that is NEVER printed on any PDF or Excel file
// - a status on each quotation (New, Sent, Followed up, Won, Lost) with the next follow-up date,
//   its history, and "Follow-ups due" at the top of the Quotes list
// - the admin's table per Sales Executive (won, lost, value) and per reference, by month
// - past clients offered while typing a client's name
// - other charges (transport, labour…) each with its own GST
// - an Excel copy of a quotation
// Everything is kept inside the quotation's own data, so no database change is needed.

const STATUS = { made: 'New', sent: 'Sent', follow: 'Followed up', won: 'Won', lost: 'Lost' };
const OPEN_ST = ['made', 'sent', 'follow'];
// dates in India time, as YYYY-MM-DD
const indiaDay = (ms = Date.now()) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const daysFromNow = (n) => indiaDay(Date.now() + n * 864e5);
const statusOf = (s) => (s.data ? s.data.status : s.status) || 'made';
const followOf = (s) => (s.data ? s.data.follow : s.follow) || '';
const isDue = (s) => OPEN_ST.includes(statusOf(s)) && followOf(s) && followOf(s) <= indiaDay();
const stDay = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

let myName = null;
async function whoAmI() {
  if (myName === null) {
    const { data } = await db.from('profiles').select('full_name, email').eq('id', userId).maybeSingle();
    myName = data?.full_name || data?.email || '';
  }
  return myName;
}

// ---------- the Quotes / Selections list ----------

let stFilter = '';
function statusChip(s) {
  const st = statusOf(s);
  const due = isDue(s) ? ` · follow up ${followOf(s) < indiaDay() ? stDay(followOf(s)) : 'today'}` : '';
  return `<span class="st-chip st-${st}">${STATUS[st] || 'New'}${due}</span>`;
}
function statusMatch(s) {
  if (listKind !== 'quotation' || !stFilter) return true;
  if (stFilter === 'open') return OPEN_ST.includes(statusOf(s));
  return statusOf(s) === stFilter;
}
function inMonth(s) {
  const m = isAdmin ? $('sel-f-month').value : '';
  if (!m) return true;
  const day = indiaDay(new Date(s.created_at || s.updated_at).getTime());
  if (m.startsWith('fy')) return day >= `${m.slice(2)}-04-01` && day <= `${Number(m.slice(2)) + 1}-03-31`;
  return day.startsWith(m);
}

function fillMonths() {
  const box = $('sel-f-month');
  if (box.options.length > 1) return;
  const now = new Date(Date.now() + 5.5 * 3600e3);
  const fy = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  let html = `<option value="fy${fy}">This year (Apr ${fy} to Mar ${fy + 1})</option>`;
  for (let i = 0; i < 12; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    html += `<option value="${d.toISOString().slice(0, 7)}">${i === 0 ? 'This month' : d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</option>`;
  }
  box.insertAdjacentHTML('beforeend', html);
}

// called by showSelectionList: follow-ups due, the status buttons and the typing suggestions
function listExtras(mine) {
  const quotes = listKind === 'quotation';
  $('st-filter').hidden = !quotes;
  if (isAdmin) fillMonths();
  const due = quotes ? mine.filter((s) => kindOf(s) === 'quotation' && isDue(s)).sort((a, b) => followOf(a).localeCompare(followOf(b))) : [];
  $('fu-box').hidden = !due.length;
  $('fu-box').innerHTML = due.length ? `<h3>Follow-ups due (${due.length})</h3>
    <p class="muted">Call these clients, then change the status or the next follow-up date.</p>
    <ul class="plain fu-list">${due.map((s) => `<li><button type="button" data-fu="${s.id}">
      <b>${esc(s.client)}</b><span class="muted">${s.phone ? esc(s.phone) + ' · ' : ''}${s.total ? '₹' + money(s.total) + ' · ' : ''}${esc(s.salesman || '')}</span>
      <span class="${followOf(s) < indiaDay() ? 'late' : 'today'}">${followOf(s) < indiaDay() ? 'Was due ' + stDay(followOf(s)) : 'Today'}</span></button></li>`).join('')}</ul>` : '';
  fillSuggestions();
}

$('st-filter').addEventListener('click', (e) => {
  const b = e.target.closest('[data-stf]');
  if (!b) return;
  stFilter = b.dataset.stf;
  $('st-filter').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  showSelectionList();
});
$('fu-box').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fu]');
  if (b) openQuote(b.dataset.fu);
});

// named openQuote, not openSaved: app.js has its own openSaved for products added by hand
async function openQuote(id) {
  const { data, error } = await db.from('selections').select('*').eq('id', id).single();
  if (error) return alert('Could not open this quotation.');
  sel = { ...data, data: { ...blankSelection().data, ...data.data } };
  renderSelection();
  draftNote('');
  show('selection-view');
  fillFitPictures(sel);
}

// names typed before, offered while typing: clients, Sales Executives, references
let peopleNames = null;
async function fillSuggestions() {
  const uniq = (list) => [...new Map(list.filter((x) => x && x.trim()).map((x) => [x.trim().toLowerCase(), x.trim()])).values()];
  const opt = (v, label) => `<option value="${esc(v)}"${label ? ` label="${esc(label)}"` : ''}></option>`;
  const seen = new Set();
  $('client-names').innerHTML = allSelections.filter((s) => {
    const k = (s.client || '').trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 400).map((s) => opt(s.client.trim(), s.phone || '')).join('');
  $('ref-names').innerHTML = uniq(allSelections.map((s) => s.refname)).map((n) => opt(n)).join('');
}

// ---------- drop-downs: Sales Executive and reference ----------

const nameKey = (n) => (n || '').trim().replace(/\s+/g, ' ').toLowerCase();
const salesKey = (s) => nameKey(s.salesman) || '-';
const refKey = (s) => nameKey(s.refname) || '-';

// one entry per name (spelling case ignored), shown as most often typed, A to Z
function namesFrom(list) {
  const by = new Map();
  for (const n of list) {
    const k = nameKey(n);
    if (!k) continue;
    const e = by.get(k) || { key: k, forms: {} };
    const f = n.trim().replace(/\s+/g, ' ');
    e.forms[f] = (e.forms[f] || 0) + 1;
    by.set(k, e);
  }
  return [...by.values()].map((e) => ({ key: e.key, name: Object.entries(e.forms).sort((a, b) => b[1] - a[1])[0][0] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// admin filters above the Quotes / Selections list
function fillNameFilters() {
  const fill = (id, names, all, none) => {
    const box = $(id), keep = box.value;
    box.innerHTML = `<option value="">${all}</option>` + names.map((n) => `<option value="${esc(n.key)}">${esc(n.name)}</option>`).join('') + `<option value="-">${none}</option>`;
    box.value = [...box.options].some((o) => o.value === keep) ? keep : '';
  };
  fill('sel-f-sales', namesFrom(allSelections.map((s) => s.salesman)), 'All Sales Executives', 'Name not filled');
  fill('sel-f-ref', namesFrom(allSelections.map((s) => s.refname)), 'All references', 'No reference');
}

function showCount(n, sales, ref) {
  const label = (id) => $(id).selectedOptions[0]?.textContent || '';
  const parts = [];
  if (sales) parts.push(sales === '-' ? 'with no Sales Executive name' : `by ${label('sel-f-sales')}`);
  if (ref) parts.push(ref === '-' ? 'with no reference' : `from reference ${label('sel-f-ref')}`);
  const word = listKind === 'quotation' ? 'quotation' : 'selection';
  $('sel-count').textContent = `${n} ${word}${n === 1 ? '' : 's'}${parts.length ? ' ' + parts.join(' ') : ''}`;
}

// tap a row of the admin tables to see only those quotes
$('sel-admin').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-fk]');
  if (!tr) return;
  const box = $(tr.dataset.fk === 'sales' ? 'sel-f-sales' : 'sel-f-ref');
  box.value = box.value === tr.dataset.fv ? '' : tr.dataset.fv;
  showSelectionList();
  $('sel-count').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// the Sales Executive drop-down on a quotation or selection: only the names admins keep in
// Admin > "Sales Executive names on quotes" (app_settings 'salesmen', Kirti 2026-12-27)
let salesList = null;
async function loadSalesNames() {
  const { data } = await db.from('app_settings').select('value').eq('key', 'salesmen').maybeSingle();
  salesList = Array.isArray(data?.value) ? data.value : [];
  return salesList;
}
function fillSalesSelect() {
  const box = $('sel-salesman'), cur = (sel.data.salesman || '').trim();
  const names = [...(salesList || [])].sort((a, b) => a.localeCompare(b));
  // an older quote keeps the name typed on it, even if that name is not in the list
  const hit = names.find((n) => nameKey(n) === nameKey(cur));
  if (cur && !hit) names.push(cur);
  box.innerHTML = '<option value="">Choose who is handling this client</option>'
    + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  box.value = hit || cur;
  $('sel-salesman-help').hidden = !(salesList && !isAdmin);
}
function renderSalesman() {
  fillSalesSelect();
  loadSalesNames().then(() => { if (current === 'selection-view') fillSalesSelect(); });
}
$('sel-salesman').addEventListener('change', (e) => (sel.data.salesman = e.target.value));

// Admin screen: add or remove names
async function loadSalesAdmin() {
  const list = await loadSalesNames();
  $('sm-list').innerHTML = list.length ? [...list].sort((a, b) => a.localeCompare(b)).map((n) => `<li><span>${esc(n)}</span>
    <span><button type="button" class="link" data-sm-edit="${esc(n)}">Edit</button>
    <button type="button" class="link danger" data-sm="${esc(n)}">Delete</button></span></li>`).join('') : '<li class="muted">No names yet.</li>';
}
async function saveSalesNames(list, msg) {
  const { error } = await db.from('app_settings').upsert({ key: 'salesmen', value: list });
  $('sm-msg').textContent = error ? 'Could not save. Check your internet.' : msg;
  if (!error) salesList = list;
  loadSalesAdmin();
}
$('sm-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('sm-name').value.trim().replace(/\s+/g, ' ');
  if (!name) return;
  const list = await loadSalesNames();
  if (list.some((n) => nameKey(n) === nameKey(name))) { $('sm-msg').textContent = `${name} is already in the list.`; return; }
  $('sm-name').value = '';
  saveSalesNames([...list, name], `${name} added.`);
});
$('sm-list').addEventListener('click', async (e) => {
  const ed = e.target.closest('[data-sm-edit]');
  if (ed) return renameSalesName(ed.dataset.smEdit);
  const b = e.target.closest('[data-sm]');
  if (!b || !confirm(`Delete ${b.dataset.sm} from the list? Old quotes keep this name.`)) return;
  const list = await loadSalesNames();
  saveSalesNames(list.filter((n) => n !== b.dataset.sm), `${b.dataset.sm} deleted.`);
});

// a corrected name is changed in the list and on every quotation and selection that has the old name
async function renameSalesName(old) {
  const name = (prompt(`Change the name "${old}" to:`, old) || '').trim().replace(/\s+/g, ' ');
  if (!name || name === old) return;
  const list = await loadSalesNames();
  if (list.some((n) => n !== old && nameKey(n) === nameKey(name))) return alert(`${name} is already in the list.`);
  $('sm-msg').textContent = 'Saving…';
  const { data, error } = await db.from('selections').select('id, data').ilike('data->>salesman', old);
  let moved = 0;
  for (const r of error ? [] : data || []) {
    if (!r.data || nameKey(r.data.salesman) !== nameKey(old)) continue;
    const { error: e2 } = await db.from('selections').update({ data: { ...r.data, salesman: name } }).eq('id', r.id);
    if (!e2) moved++;
  }
  for (const s of allSelections) if (nameKey(s.salesman) === nameKey(old)) s.salesman = name;
  await saveSalesNames(list.map((n) => (n === old ? name : n)),
    `${old} changed to ${name}${moved ? ` on the list and on ${moved} quote${moved > 1 ? 's' : ''}` : ''}.`);
}

// admin: quotes per Sales Executive (by the name typed on each quote) and per reference
function summary(rows) {
  const by = {}, refs = {};
  for (const s of rows) {
    const k = (s.salesman || '').trim() || `${staff[s.created_by] || 'Unknown'} (name not filled)`;
    const r = (by[(s.salesman || '').trim() ? salesKey(s) : k.toLowerCase()] ||= { name: k, key: salesKey(s), sel: 0, quotes: 0, value: 0, won: 0, wonValue: 0, lost: 0, due: 0 });
    if (kindOf(s) !== 'quotation') { r.sel++; continue; }
    const v = Number(s.total) || 0, st = statusOf(s);
    r.quotes++; r.value += v;
    if (st === 'won') { r.won++; r.wonValue += v; }
    if (st === 'lost') r.lost++;
    if (isDue(s)) r.due++;
    if (s.refname) {
      const f = (refs[refKey(s)] ||= { name: s.refname.trim(), key: refKey(s), type: s.reftype || '', quotes: 0, value: 0, won: 0, wonValue: 0 });
      f.quotes++; f.value += v;
      if (st === 'won') { f.won++; f.wonValue += v; }
    }
  }
  const list = Object.values(by).sort((a, b) => b.value - a.value);
  const all = list.reduce((t, r) => { for (const k of ['sel', 'quotes', 'value', 'won', 'wonValue', 'lost', 'due']) t[k] += r[k]; return t; },
    { name: 'Total', sel: 0, quotes: 0, value: 0, won: 0, wonValue: 0, lost: 0, due: 0 });
  const line = (r, cls = '') => `<tr class="${cls}"${r.key ? ` data-fk="sales" data-fv="${esc(r.key)}"` : ''}><td>${esc(r.name)}</td><td>${r.sel}</td><td>${r.quotes}</td><td>₹${money(r.value)}</td><td>${r.won}</td><td>₹${money(r.wonValue)}</td><td>${r.lost}</td><td>${r.due}</td></tr>`;
  $('sel-by-person').innerHTML = '<tr><th>Sales Executive</th><th>Selections</th><th>Quotes</th><th>Quoted value</th><th>Won</th><th>Won value</th><th>Lost</th><th>Follow-ups due</th></tr>'
    + list.map((r) => line(r)).join('') + (list.length > 1 ? line(all, 'all') : '');
  let box = $('sel-by-ref');
  if (!box) {
    $('sel-by-person').insertAdjacentHTML('afterend', '<h4 class="ref-title" id="sel-ref-title">References (only admins see this)</h4><table id="sel-by-ref" class="by-person"></table>');
    box = $('sel-by-ref');
  }
  const rl = Object.values(refs).sort((a, b) => b.value - a.value);
  $('sel-ref-title').hidden = box.hidden = !rl.length;
  box.innerHTML = '<tr><th>Reference</th><th>Type</th><th>Quotes</th><th>Quoted value</th><th>Won</th><th>Won value</th></tr>'
    + rl.map((f) => `<tr data-fk="ref" data-fv="${esc(f.key)}"><td>${esc(f.name)}</td><td>${esc(f.type)}</td><td>${f.quotes}</td><td>₹${money(f.value)}</td><td>${f.won}</td><td>₹${money(f.wonValue)}</td></tr>`).join('');
}

// ---------- on the quotation ----------

// called by renderSelection
function renderTracking() {
  const d = sel.data, quote = kindOf(sel) === 'quotation';
  d.ref ||= {};
  renderSalesman();
  $('sel-ref-type').value = d.ref.type || '';
  $('sel-ref-name').value = d.ref.name || '';
  $('sel-ref-phone').value = d.ref.phone || '';
  $('sel-client-note').hidden = true;
  // the old single "Labour charges" box becomes the first of the other charges
  if (Number(d.labour)) { d.charges = [{ name: 'Labour charges', amt: Number(d.labour), gst: 0 }, ...(d.charges || [])]; d.labour = ''; }
  d.charges ||= [];
  $('sel-excel').hidden = !quote;
  $('st-card').hidden = !quote;
  if (quote) renderStatus();
  renderCharges();
}

function renderStatus() {
  const d = sel.data, st = d.status || 'made', open = OPEN_ST.includes(st);
  $('st-btns').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.st === st));
  $('st-follow-wrap').hidden = !open;
  $('st-follow').value = d.follow || '';
  $('st-why-wrap').hidden = st !== 'lost';
  $('st-why').value = d.lostWhy || '';
  const fmt = (t) => new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
  $('st-log').innerHTML = (d.statusLog || []).slice().reverse().map((l) => `<li><b>${STATUS[l.s] || l.s}</b> · ${fmt(l.at)}${l.by ? ' · ' + esc(l.by) : ''}</li>`).join('');
}

async function setStatus(st, quiet) {
  const d = sel.data;
  d.status = st;
  (d.statusLog ||= []).push({ s: st, at: new Date().toISOString(), by: await whoAmI() });
  if (st === 'sent' || st === 'follow') { if (!d.follow || d.follow <= indiaDay()) d.follow = daysFromNow(3); }
  if (!OPEN_ST.includes(st)) d.follow = '';
  if (st !== 'lost') d.lostWhy = '';
  if (current === 'selection-view' && !$('st-card').hidden) renderStatus();
  if (!quiet) changed();
}

// the quotation PDF was made and shared: a new quotation counts as sent
function markSent() {
  if (kindOf(sel) === 'quotation' && (sel.data.status || 'made') === 'made') setStatus('sent');
}
// the client approved it and it went to DispatchDesk
function markWon() {
  if (sel.data.status !== 'won') {
    sel.data.status = 'won';
    (sel.data.statusLog ||= []).push({ s: 'won', at: new Date().toISOString(), by: myName || '' });
    sel.data.follow = '';
  }
}
// a copy (duplicate, or a selection made into a quotation) starts again as New
function freshStatus(data) {
  return { ...data, status: 'made', follow: '', lostWhy: '', statusLog: [] };
}

$('st-btns').addEventListener('click', (e) => {
  const b = e.target.closest('[data-st]');
  if (b && b.dataset.st !== (sel.data.status || 'made') || b?.dataset.st === 'follow') setStatus(b.dataset.st);
});
$('st-follow').addEventListener('change', (e) => (sel.data.follow = e.target.value));
$('st-why').addEventListener('change', (e) => (sel.data.lostWhy = e.target.value));

[['sel-ref-type', 'type'], ['sel-ref-name', 'name'], ['sel-ref-phone', 'phone']].forEach(([id, k]) =>
  $(id).addEventListener('input', (e) => { sel.data.ref = { ...(sel.data.ref || {}), [k]: e.target.value }; }));
$('sel-ref-type').addEventListener('change', (e) => { sel.data.ref = { ...(sel.data.ref || {}), type: e.target.value }; });

// a client from an earlier quote or selection: fill the address and phone when they are still empty
$('sel-client').addEventListener('change', async (e) => {
  const name = e.target.value.trim().toLowerCase();
  const past = allSelections.filter((s) => s.id !== sel.id && (s.client || '').trim().toLowerCase() === name);
  const note = $('sel-client-note');
  note.hidden = !past.length;
  if (!past.length) return;
  const last = past[0];
  let filled = '';
  if (!sel.data.address && last.address) { sel.data.address = last.address; $('sel-address').value = last.address; filled = ' Address'; }
  if (!sel.data.phone && last.phone) { sel.data.phone = last.phone; $('sel-phone').value = last.phone; filled += filled ? ' and phone' : ' Phone'; }
  note.textContent = `This client has ${past.length} earlier quotation${past.length > 1 ? 's or selections' : ' or selection'}.${filled ? filled + ' filled from the last one.' : ''}`;
  changed();
});

// ---------- other charges ----------

const GST_RATES = [0, 5, 12, 18, 28];
function chargesTotal(d) {
  return (d.charges || []).reduce((t, c) => t + Math.round((Number(c.amt) || 0) * (1 + (Number(c.gst) || 0) / 100)), 0) + (Number(d.labour) || 0);
}
// [label, amount with GST] for the PDF and the Excel file
function chargeLines(d) {
  const lines = (d.charges || []).filter((c) => Number(c.amt)).map((c) => [
    `${(c.name || '').trim() || 'Other charges'}${Number(c.gst) ? ` (incl. ${c.gst}% GST)` : ''}`,
    Math.round(Number(c.amt) * (1 + (Number(c.gst) || 0) / 100))]);
  if (Number(d.labour)) lines.push(['Labour charges', Number(d.labour)]);
  return lines;
}
function renderCharges() {
  $('ch-list').innerHTML = sel.data.charges.map((c, i) => `<div class="ch-row" data-ch="${i}">
      <input data-f="name" list="charge-names" value="${esc(c.name || '')}" placeholder="e.g. Transportation" aria-label="Charge">
      <input data-f="amt" type="number" inputmode="decimal" value="${esc(c.amt ?? '')}" placeholder="₹" aria-label="Amount">
      <select data-f="gst" aria-label="GST">${GST_RATES.map((r) => `<option value="${r}"${Number(c.gst || 0) === r ? ' selected' : ''}>${r ? r + '% GST' : 'No GST'}</option>`).join('')}</select>
      <button type="button" class="link danger" data-f="del" aria-label="Remove">✕</button>
    </div>`).join('');
}
$('ch-add').addEventListener('click', () => {
  sel.data.charges.push({ name: '', amt: '', gst: 18 });
  renderCharges();
  $('ch-list').lastElementChild?.querySelector('input')?.focus();
  changed();
});
$('ch-list').addEventListener('input', (e) => {
  const row = e.target.closest('[data-ch]');
  if (!row) return;
  const c = sel.data.charges[row.dataset.ch], f = e.target.dataset.f;
  if (f === 'name') c.name = e.target.value;
  if (f === 'amt') c.amt = e.target.value;
  if (f === 'gst') c.gst = Number(e.target.value);
  updateTotal();
});
$('ch-list').addEventListener('click', (e) => {
  if (e.target.dataset.f !== 'del') return;
  sel.data.charges.splice(Number(e.target.closest('[data-ch]').dataset.ch), 1);
  renderCharges();
  updateTotal();
  changed();
});

// ---------- Excel copy of the quotation ----------

$('sel-excel').addEventListener('click', async () => {
  const rows = sel.data.areas.filter((a) => a.items.length);
  if (!rows.length) return alert('Add at least one tile or item first.');
  if (!sel.quote_no) { sel.quote_no = await nextQuoteNo(); $('sel-quote-no').value = sel.quote_no; }
  if (!(await saveSelection(true))) return;
  const d = sel.data, gstMode = d.gst || 'in', gstRate = Number(d.gstRate) || 18;
  const shownRate = (r) => (gstMode === 'split' ? r / (1 + gstRate / 100) : r);
  const nos = serialNumbers();
  const out = [
    [{ b: (d.q?.title || '').trim() || 'QUOTATION' }, SHOWROOMS[roomOf(sel)].name],
    ['Quote No.', sel.quote_no], ['Client', sel.client], ['Address', d.address || ''], ['Phone', d.phone || ''],
    ['Date', new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })], [],
    ['Sr. no.', 'Area', 'Product', 'Brand', 'Size', 'Finish', 'Used as', 'Boxes', 'Quantity', 'Unit',
      gstMode === 'split' ? 'Rate (ex. GST)' : 'Rate', 'Discount %', 'Net rate', 'Amount'].map((b) => ({ b })),
  ];
  let subtotal = 0, withGst = 0;
  for (const fits of [false, true]) {
    for (const area of rows) {
      for (const it of area.items.filter((x) => inFitTable(x) === fits)) {
        const tile = it.kind === 'tile', o = tile ? offerOf(it) : {};
        const rate = Number(it.rate) || 0, qty = tile ? Number(it.sqft) || 0 : Number(it.qty) || 0;
        const disc = discOf(it), net = Math.round(shownRate(rate) * (1 - disc / 100) * 100) / 100, amt = Math.round(qty * net);
        subtotal += amt; withGst += amountOf(it);
        out.push([nos.get(it) || '', area.name || '', tile || isFit(it) ? it.pdfName || it.name || '' : it.desc || '', (it.brand || '').trim(),
          tile ? sizeText(o) : (it.size || '').trim(), tile ? o.finish || '' : '', it.role || '', shownBoxes(it) || '', qty || '',
          tile ? 'sq ft' : it.unit || '', Math.round(shownRate(rate) * 100) / 100 || '', disc ? Math.round(disc * 100) / 100 : '', net || '', amt || '']);
      }
    }
  }
  const gst = gstMode === 'split' ? withGst - subtotal : gstMode === 'add' ? Math.round(subtotal * gstRate / 100) : 0;
  const tot = (k, v) => ['', '', '', '', '', '', '', '', '', '', '', '', { b: k }, { b: v }];
  out.push([], tot('Subtotal', subtotal));
  if (gstMode !== 'in') out.push(tot(`GST @ ${gstRate}%`, gst));
  for (const [k, v] of chargeLines(d)) out.push(tot(k, v));
  out.push(tot('Grand Total', subtotal + gst + chargesTotal(d)));
  const blob = xlsxBlob(out, [8, 18, 40, 14, 16, 14, 12, 8, 11, 8, 12, 11, 12, 14]);
  const file = new File([blob], deliverName(`${sel.client} - Quote ${sel.quote_no}.xlsx`), { type: blob.type });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
});

// A small .xlsx writer: one sheet, text and numbers, {b: value} for bold. The zip is stored (not compressed).
function xlsxBlob(rows, widths) {
  const x = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const colName = (i) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));
  const sheet = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => {
    const bold = c && typeof c === 'object', v = bold ? c.b : c;
    if (v === '' || v == null) return '';
    const ref = colName(ci) + (ri + 1), s = bold ? ' s="1"' : '';
    return typeof v === 'number' ? `<c r="${ref}"${s}><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${x(v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Quotation" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${sheet}</sheetData></worksheet>`,
  };
  return new Blob([zipStore(files)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zipStore(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameB = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(8, 0, true);
    head.setUint32(14, crc, true); head.setUint32(18, data.length, true); head.setUint32(22, data.length, true);
    head.setUint16(26, nameB.length, true);
    parts.push(new Uint8Array(head.buffer), nameB, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, nameB.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameB);
    offset += 30 + nameB.length + data.length;
  }
  const size = central.reduce((t, p) => t + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, Object.keys(files).length, true); end.setUint16(10, Object.keys(files).length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)]);
}
