// "Client approved: send to Dispatch" (2026-12-16). A quotation the client said yes to goes to the
// Dispatch app: one dispatch_orders row for the client and one loading_items row per tile, so the
// Loading tab and the Dispatch app share the same list (supabase/dispatch.sql). Every product needs a
// brand and the weight of one box before it can go; catalog tiles bring both, hand-typed ones are
// filled here. Bathroom fittings are not sent (the Dispatch app is for tiles).
// Step 1 is the Sales Executive's stock check (Kirti 2026-12-16): every new product is marked "In our
// stock", "To order" or "Part in stock" before it can go; the dispatch team then orders the rest.
// What is in our stock is NOT sent (Kirti 2026-12-16): it is only remembered on the quotation item
// (it.dsStock = { key, qty }), so a later "Send changes" knows those boxes were already checked.
views.push('dsend-view', 'sent-view');

let dsLines = [];         // the products on the send screen
let dsOrder = null;       // the dispatch_orders row when this quotation was sent before
let dsGone = [];          // rows in DispatchDesk whose line is no longer on the quotation

function dsIsFitting(it) { return isFit(it) || (it.kind === 'other' && it.role === 'Fitting'); }

// one line per tile of the quotation, with what Dispatch needs
function dsCollect() {
  const out = [];
  sel.data.areas.forEach((area, ai) => area.items.forEach((it, ii) => {
    if (dsIsFitting(it)) return;
    if (it.kind === 'tile') {
      const o = offerOf(it);
      const boxes = Number(it.boxes) || 0;
      out.push({ it, area: area.name || `Area ${ai + 1}`, key: `${area.name || ai}|t${it.id}|${o.size || ''}|${o.finish || ''}`,
        tile_id: it.id, name: it.name, brand: (it.brand || '').trim(), size: o.size || '', finish: o.finish || '',
        qty: boxes || Number(it.sqft) || 0, unit: boxes ? 'box' : 'sqft', box_sqft: boxSqftOf(it) || null, pcs: pcsOf(it) || null,
        kg: Number(it.kgBox) > 0 ? Number(it.kgBox) : null, est: false, stock: null, inStock: null });
    } else if (it.kind === 'other' && (it.desc || '').trim()) {
      const boxes = Number(it.boxes) || 0;
      const unit = boxes ? 'box' : it.unit === 'Sqft' ? 'sqft' : 'pcs';
      out.push({ it, area: area.name || `Area ${ai + 1}`, key: `${area.name || ai}|o|${it.desc.trim().toLowerCase()}|${(it.size || '').trim()}`,
        tile_id: null, name: it.desc.trim(), brand: (it.brand || '').trim(), size: (it.size || '').trim(), finish: '',
        qty: boxes || Number(it.qty) || 0, unit, box_sqft: otherBoxSqft(it), pcs: Number(it.pcs) || null,
        kg: Number(it.kgBox) > 0 ? Number(it.kgBox) : null, est: false, stock: null, inStock: null });
    }
  }));
  return out;
}

// weight of one box from the catalog (or worked out from size and thickness, flagged as estimate)
async function dsFillWeights(lines) {
  const ids = [...new Set(lines.filter((l) => l.tile_id && !l.kg).map((l) => l.tile_id))];
  if (!ids.length) return;
  const { data } = await db.from('offers').select('id, tile_id, size, finish, packing, box_sqft, weight_kg, thickness_mm').in('tile_id', ids);
  for (const l of lines) {
    if (!l.tile_id) continue;
    const offers = (data || []).filter((o) => o.tile_id === l.tile_id);
    const o = offers.find((x) => x.size === l.size && (x.finish || '') === l.finish) || offers.find((x) => x.size === l.size) || null;
    l.offer_id = o?.id || null;
    if (!l.kg && o) { const w = ldBoxKg(o, l.size, l.pcs); if (w.kg) { l.kg = w.kg; l.est = w.est; } }
  }
}

async function openDispatchSend() {
  if (!sel.client.trim()) return alert("Please type the client's name first.");
  if (!(await saveSelection(true))) return;
  show('dsend-view');
  $('ds-client').textContent = `${sel.client.trim()}${sel.quote_no ? ` · Quote ${sel.quote_no}` : ''} · ${SHOWROOMS[roomOf(sel)].name}`;
  $('ds-list').innerHTML = '<p class="muted">Getting the tiles ready…</p>';
  $('ds-msg').textContent = '';
  $('ds-done').hidden = true;
  $('ds-send').hidden = false;
  await db.rpc('set_my_showroom', { p_showroom: showroom });
  const [{ data: order }] = await Promise.all([db.from('dispatch_orders').select('id, approved_at').eq('selection_id', sel.id).maybeSingle()]);
  dsOrder = order || null;
  let rows = [];
  if (dsOrder) {
    const { data } = await db.from('loading_items').select('id, quote_key, name, qty, client_qty, unit, status, note').eq('dispatch_id', dsOrder.id);
    rows = data || [];
  }
  dsLines = dsCollect();
  // what changed since it was sent: new lines, new quantities, and lines taken off the quotation
  const byKey = new Map();
  for (const r of rows) if (r.quote_key && Number(r.client_qty ?? r.qty) > 0) (byKey.get(r.quote_key) || byKey.set(r.quote_key, []).get(r.quote_key)).push(r);
  for (const l of dsLines) {
    const prev = byKey.get(l.key);
    const st = l.it.dsStock?.key === l.key ? Number(l.it.dsStock.qty) || 0 : 0;
    l.prev = prev || null;
    l.stockOnly = !prev && st > 0 && Math.abs(st - l.qty) < 0.001;     // all of it in our stock, nothing sent
    l.stockQty = prev || l.stockOnly ? st : 0;
    l.sent = !!prev || l.stockOnly;
    l.was = (prev ? prev.reduce((s, r) => s + Number(r.client_qty ?? r.qty), 0) : 0) + l.stockQty;
    l.changed = !!prev && Math.abs(l.was - l.qty) > 0.001;
  }
  const keys = new Set(dsLines.map((l) => l.key));
  dsGone = [...byKey.entries()].filter(([k]) => !keys.has(k)).flatMap(([, rs]) => rs);
  await dsFillWeights(dsLines);
  dsRender();
}

function dsRender() {
  const fits = sel.data.areas.flatMap((a) => a.items).filter(dsIsFitting).length;
  $('ds-before').innerHTML = dsOrder
    ? `<p class="ds-note">Sent to DispatchDesk before, on ${new Date(dsOrder.approved_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}. If the client changed the order, the changes below will be sent.</p>` : '';
  $('ds-send').textContent = dsOrder ? 'Send changes to DispatchDesk' : 'Send to DispatchDesk';
  $('ds-fits').textContent = fits ? `${fits} bathroom fitting${fits > 1 ? 's are' : ' is'} not sent (Dispatch is for tiles).` : '';
  if (!dsLines.length) { $('ds-list').innerHTML = '<p class="muted">This quotation has no tiles to send.</p>'; $('ds-send').hidden = true; return; }
  $('ds-list').innerHTML = dsLines.map((l, i) => `<div class="ds-line${l.sent && !l.changed ? ' sent' : ''}" data-ds="${i}">
      <div class="ds-top"><b>${esc(l.name)}</b><span class="muted">${esc([l.area, l.size && (/cm$/.test(l.size) ? printedSize(l.size) : l.size), l.finish].filter(Boolean).join(' · '))}</span>
        <span class="ds-qty">${ldNum(l.qty)} ${l.unit === 'box' ? 'box' : l.unit === 'sqft' ? 'sq ft' : 'pcs'}</span></div>
      ${l.changed ? `<p class="ds-chg">Quantity changed: ${ldNum(l.was)} → ${ldNum(l.qty)}. DispatchDesk will be updated.</p>`
        : l.stockOnly ? '<p class="muted">In our stock: not sent to DispatchDesk</p>'
        : l.sent ? `<p class="muted">Already in DispatchDesk, no change${l.stockQty ? ` (${ldNum(l.stockQty)} from our stock)` : ''}</p>` : `<div class="qty-row">
        <label>Brand<input data-ds-f="brand" value="${esc(l.brand)}" placeholder="needed"${l.brand ? '' : ' class="need"'}></label>
        <label>Weight of 1 box, kg<input data-ds-f="kg" type="number" inputmode="decimal" value="${l.kg ?? ''}" placeholder="needed"${l.kg ? '' : ' class="need"'}></label>
      </div>${l.est ? '<p class="muted ds-est">Weight worked out from size and thickness. Change it if the box says otherwise.</p>' : ''}
      <div class="ds-stock${l.stock ? '' : ' need'}"><span>Stock check</span>
        ${[['stock', 'In our stock'], ['order', 'To order'], ['part', 'Part in stock']].map(([k, t]) => `<button type="button" data-ds-stock="${k}" class="${l.stock === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      ${l.stock === 'part' ? `<div class="qty-row"><label>How many in our stock (${l.unit === 'box' ? 'box' : l.unit === 'sqft' ? 'sq ft' : 'pcs'})<input data-ds-f="inStock" type="number" inputmode="decimal" value="${l.inStock ?? ''}" placeholder="needed"${l.inStock > 0 && l.inStock < l.qty ? '' : ' class="need"'}></label>
        <p class="muted">${l.inStock > 0 && l.inStock < l.qty ? `${ldNum(l.qty - l.inStock)} to order` : `Less than ${ldNum(l.qty)}`}</p></div>` : ''}`}
    </div>`).join('') + (dsGone.length ? `<div class="ds-line ds-gone"><b>Taken off the quotation</b>
      ${dsGone.map((r) => `<p>${esc(r.name)} · ${ldNum(r.client_qty ?? r.qty)} ${r.unit === 'sqft' ? 'sq ft' : r.unit}</p>`).join('')}
      <p class="muted">Not ordered yet: removed from DispatchDesk. Already ordered: kept as our stock.</p></div>` : '');
}

$('ds-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ds-stock]');
  const l = dsLines[e.target.closest('[data-ds]')?.dataset.ds];
  if (!b || !l) return;
  l.stock = b.dataset.dsStock;
  dsRender();
  if (l.stock === 'part') document.querySelector(`[data-ds="${dsLines.indexOf(l)}"] [data-ds-f="inStock"]`)?.focus();
});
$('ds-list').addEventListener('input', (e) => {
  const f = e.target.dataset.dsF;
  const l = dsLines[e.target.closest('[data-ds]')?.dataset.ds];
  if (!f || !l) return;
  if (f === 'brand') l.brand = e.target.value.trim();
  else if (f === 'inStock') {
    l.inStock = Number(e.target.value) > 0 ? Number(e.target.value) : null;
    const ok = l.inStock > 0 && l.inStock < l.qty;
    e.target.classList.toggle('need', !ok);
    e.target.closest('.qty-row').querySelector('p').textContent = ok ? `${ldNum(l.qty - l.inStock)} to order` : `Less than ${ldNum(l.qty)}`;
    return;
  } else { l.kg = Number(e.target.value) > 0 ? Number(e.target.value) : null; l.est = false; }
  e.target.classList.toggle('need', !(f === 'brand' ? l.brand : l.kg));
});

// a new quantity for a line already in DispatchDesk. Not ordered yet: the order follows (extra boxes
// for our stock stay). Already ordered and the client wants more: the extra goes in as a new line to order.
// Wants less: the client's share goes down and the rest becomes our stock.
async function dsApplyChanges(changed, room, client, dispatchId) {
  for (const l of changed) {
    let need = Math.max(0, l.qty - (l.stockQty || 0));   // boxes in our stock were never sent
    const rows = [...l.prev].sort((a, b) => (a.status === 'to_order') - (b.status === 'to_order'));
    for (const r of rows) {
      const cq = Number(r.client_qty ?? r.qty), q = Number(r.qty);
      const isLast = r === rows[rows.length - 1];
      let patch;
      if (r.status === 'to_order' && isLast) patch = { client_qty: need, qty: Math.max(need, need + (q - cq)) };
      else { const give = Math.min(need, q); patch = { client_qty: give }; }
      need -= patch.client_qty;
      const { error } = await db.from('loading_items').update(patch).eq('id', r.id);
      if (error) throw error;
    }
    if (need > 0.001) {
      const r = l.prev[0];
      const { data: full } = await db.from('loading_items').select('*').eq('id', r.id).single();
      const { id, created_at, updated_at, updated_name, log, created_by, truck_id, order_no, ready_by, ...copy } = full;
      const { error } = await db.from('loading_items').insert({ ...copy, qty: need, client_qty: need, status: 'to_order', note: 'Client added more after the order', approved: isAdmin });
      if (error) throw error;
    }
  }
}

// lines taken off the quotation: not ordered yet -> removed; already ordered -> kept as our stock
async function dsTakeOff(rows) {
  const day = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  for (const r of rows) {
    const extra = Number(r.qty) - Number(r.client_qty ?? r.qty);
    const res = r.status === 'to_order' && extra <= 0 ? await db.from('loading_items').delete().eq('id', r.id)
      : await db.from('loading_items').update({ client_qty: 0, note: [r.note, `Client took this off on ${day}; now our stock`].filter(Boolean).join(' · ') }).eq('id', r.id);
    if (res.error) throw res.error;
  }
}

async function dsSend() {
  const todo = dsLines.filter((l) => !l.sent);
  const changed = dsLines.filter((l) => l.changed);
  if (!todo.length && !changed.length && !dsGone.length) { $('ds-msg').textContent = 'Everything in this quotation is already in DispatchDesk.'; return; }
  const missing = todo.filter((l) => !l.brand || !l.kg || !(l.qty > 0));
  if (missing.length) {
    document.querySelectorAll('#ds-list input').forEach((i) => i.classList.toggle('need', !i.value.trim()));
    $('ds-msg').textContent = `Please fill the brand and box weight for all products (${missing.length} left${missing.some((l) => !(l.qty > 0)) ? '; some have no quantity in the quotation' : ''}).`;
    return;
  }
  const unchecked = todo.filter((l) => !l.stock || (l.stock === 'part' && !(l.inStock > 0 && l.inStock < l.qty)));
  if (unchecked.length) {
    dsRender();
    $('ds-msg').textContent = `Stock check: please mark ${unchecked.length === todo.length ? 'every product' : `${unchecked.length} more product${unchecked.length > 1 ? 's' : ''}`} as "In our stock", "To order" or "Part in stock".`;
    return;
  }
  $('ds-send').disabled = true;
  $('ds-msg').textContent = 'Sending…';
  try {
    const room = roomOf(sel);
    const sendable = todo.filter((l) => l.stock !== 'stock');
    // everything new is in our stock and nothing else changed: DispatchDesk gets nothing
    if (!sendable.length && !changed.length && !dsGone.length) {
      for (const l of todo) { l.it.brand = l.brand; l.it.kgBox = l.kg; l.it.dsStock = { key: l.key, qty: l.qty }; l.sent = true; l.stockOnly = true; l.stockQty = l.qty; }
      await saveSelection(true);
      dsRender();
      $('ds-msg').textContent = '';
      $('ds-send').hidden = true;
      $('ds-done').hidden = false;
      $('ds-open').hidden = true;
      $('ds-done-text').textContent = `${todo.length === 1 ? 'This product is' : `All ${todo.length} products are`} in our stock, so nothing was sent to DispatchDesk.`;
      return;
    }
    const head = { client: sel.client.trim(), phone: sel.data.phone || null, address: sel.data.address || null, quote_no: sel.quote_no || null };
    let id = dsOrder?.id;
    if (id) {
      const { error } = await db.from('dispatch_orders').update({ ...head, status: 'open' }).eq('id', id);
      if (error) throw error;
    } else {
      const { data, error } = await db.from('dispatch_orders').insert({ ...head, selection_id: sel.id, showroom: room }).select('id, approved_at').single();
      if (error) throw error;
      dsOrder = data; id = data.id;
    }
    const row = (l, qty, status) => ({ showroom: room, client: head.client, brand: l.brand, tile_id: l.tile_id, offer_id: l.offer_id || null,
      name: l.name, size: l.size || null, finish: l.finish || null, qty, client_qty: qty, unit: l.unit,
      box_sqft: l.box_sqft, pcs_per_box: l.pcs, kg_per_box: l.kg, kg_estimated: !!l.est, status, dispatch_id: id, quote_key: l.key, approved: isAdmin });
    // the stock check: only what must be ordered goes; the part in our stock stays in SalesDesk
    const rows = sendable.map((l) => row(l, l.stock === 'part' ? Math.round((l.qty - l.inStock) * 100) / 100 : l.qty, 'to_order'));
    const toOrder = sendable.length, inStock = todo.length - toOrder;
    const gone = dsGone.length;
    if (rows.length) { const { error } = await db.from('loading_items').insert(rows); if (error) throw error; }
    await dsApplyChanges(changed, room, head.client, id);
    await dsTakeOff(dsGone);
    dsGone = [];
    changed.forEach((l) => { l.changed = false; });
    // keep the brand and weight typed here on the quotation too
    for (const l of todo) {
      l.it.brand = l.brand; l.it.kgBox = l.kg;
      l.stockQty = l.stock === 'stock' ? l.qty : l.stock === 'part' ? l.inStock : 0;
      l.it.dsStock = l.stockQty ? { key: l.key, qty: l.stockQty } : null;
      l.stockOnly = l.stock === 'stock';
      l.sent = true;
    }
    markWon();
    await saveSelection(true);
    dsRender();
    $('ds-msg').textContent = '';
    $('ds-send').hidden = true;
    $('ds-done').hidden = false;
    $('ds-open').href = `dispatch/?client=${id}`;
    $('ds-open').hidden = false;
    $('ds-open').textContent = isDispatch ? 'Open DispatchDesk' : 'See it in DispatchDesk (view only)';
    $('ds-done-text').textContent = todo.length && !changed.length ? `${toOrder} product${toOrder > 1 ? 's' : ''} to order sent to DispatchDesk for ${head.client}. ${isAdmin ? `The dispatch team will order ${toOrder > 1 ? 'them' : 'it'} from the factory.` : 'An admin will approve, then the dispatch team orders from the factory.'}${inStock ? ` ${inStock} in our stock ${inStock > 1 ? 'were' : 'was'} not sent.` : ''}`
      : `DispatchDesk updated for ${head.client}: ${[rows.length && `${toOrder} new`, changed.length && `${changed.length} changed`, gone && `${gone} taken off`].filter(Boolean).join(', ')}.`;
  } catch (err) {
    $('ds-msg').textContent = /permission|policy|denied/i.test(err?.message || '') ? 'This quotation belongs to another showroom. Ask an admin to send it.'
      : 'Could not send. Check your internet and try again.';
  } finally {
    $('ds-send').disabled = false;
  }
}

$('sel-dispatch').addEventListener('click', () => openDispatchSend().catch(() => alert('Could not open. Check your internet and try again.')));
$('ds-send').addEventListener('click', dsSend);
$('ds-back').addEventListener('click', () => history.back());

// "Sent" in the bottom bar (Kirti 2026-12-16): the orders sent to Dispatch, with quote no., client and
// value, and how far the tiles have got. Sales Executives see their showroom's; admins see all.
const SENT_STAGE = [['to_order', 'to order'], ['ordered', 'under production'], ['not_ready', 'under production'], ['ready', 'ready'], ['pending', 'ready'],
  ['loaded', 'dispatched'], ['received', 'in godown'], ['in_stock', 'in godown'], ['delivered', 'delivered']];
let sentRows = [];

async function openSentOrders() {
  if (current === 'selection-view') leftSelection();
  show('sent-view');
  $('sent-dd').hidden = false;
  $('sent-dd').textContent = isDispatch ? 'Open DispatchDesk' : 'Open DispatchDesk (view only)';
  $('sent-list').innerHTML = '<li class="muted">Loading…</li>';
  $('sent-total').textContent = '';
  const { data: orders, error } = await db.from('dispatch_orders').select('id, selection_id, client, quote_no, showroom, approved_at, status').order('approved_at', { ascending: false }).limit(500);
  if (error) { $('sent-list').innerHTML = '<li class="error">Could not load. Check your internet.</li>'; return; }
  const selIds = [...new Set((orders || []).map((o) => o.selection_id).filter(Boolean))];
  const ids = (orders || []).map((o) => o.id);
  const [sels, its] = await Promise.all([
    selIds.length ? db.from('selections').select('id, total, quote_no, client').in('id', selIds) : { data: [] },
    ids.length ? db.from('loading_items').select('dispatch_id, status, qty').in('dispatch_id', ids) : { data: [] },
  ]);
  const selBy = new Map((sels.data || []).map((s) => [s.id, s]));
  sentRows = (orders || []).map((o) => {
    const s = selBy.get(o.selection_id);
    const stages = {};
    for (const it of (its.data || []).filter((i) => i.dispatch_id === o.id)) {
      const st = (SENT_STAGE.find(([k]) => k === it.status) || [, it.status])[1];
      stages[st] = (stages[st] || 0) + 1;
    }
    return { ...o, quote_no: s?.quote_no || o.quote_no, client: s?.client || o.client, total: s?.total ?? null, stages };
  });
  showSentOrders();
}

function showSentOrders() {
  const words = $('sent-search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = sentRows.filter((o) => words.every((w) => [o.client, o.quote_no].join(' ').toLowerCase().includes(w)));
  const value = rows.reduce((t, o) => t + (Number(o.total) || 0), 0);
  $('sent-total').innerHTML = rows.length ? `<b>${rows.length}</b> order${rows.length > 1 ? 's' : ''}${value ? ` · total value <b>₹${money(value)}</b>` : ''}` : '';
  const order = SENT_STAGE.map(([, w]) => w).filter((w, i, a) => a.indexOf(w) === i);
  $('sent-list').innerHTML = rows.length ? rows.map((o) => `<li class="card sel-row"><button data-sent="${o.selection_id || ''}">
      <span><b>${esc(o.client)}</b>${isAdmin ? `<span class="room-tag ${roomOf(o)}">${SHOWROOMS[roomOf(o)].code}</span>` : ''}${o.status === 'done' ? '<span class="sent-done">Done</span>' : ''}</span>
      <span class="muted">${o.quote_no ? `Quote ${esc(o.quote_no)} · ` : ''}${o.total != null ? `₹${money(o.total)} · ` : ''}Sent ${new Date(o.approved_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}</span>
      <span class="sent-stages">${Object.keys(o.stages).length ? order.filter((w) => o.stages[w]).map((w) => `<i class="st-${w.replace(/ /g, '-')}">${o.stages[w]} ${w}</i>`).join('') : '<i>nothing to order</i>'}</span>
    </button></li>`).join('') : `<li class="muted">${sentRows.length ? 'No order matches this search.' : 'Nothing sent to Dispatch yet.'}</li>`;
}

$('nav-load').addEventListener('click', () => openSentOrders());
$('sent-search').addEventListener('input', showSentOrders);
$('sent-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-sent]');
  if (!b) return;
  if (!b.dataset.sent) return alert('This order did not come from a quotation.');
  const { data, error } = await db.from('selections').select('*').eq('id', b.dataset.sent).single();
  if (error) return alert('Could not open this quotation. It may belong to another Sales Executive.');
  sel = { ...data, data: { ...blankSelection().data, ...data.data } };
  renderSelection();
  draftNote('');
  show('selection-view');
});
