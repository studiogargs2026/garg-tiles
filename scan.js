// Make a quotation (or selection) from a client's or designer's list. The person takes photos of the
// list or picks a PDF; the phone turns every page into a picture and the scan-list function reads it
// with Claude, then finds each product in our database (see supabase/scan.sql). The person checks
// every line here, with other choices for the doubtful ones, before the quotation is made. When a
// product has no picture in the app and the list shows one, the picture is cut out of the list.
views.push('scan-view');

// Switched off (Kirti 2026-12-02: no paid AI account). The button and the Admin card are hidden in
// index.html; remove `hidden` from #sel-scan and #scan-admin to bring them back once a key is added.

const SCAN_MAX_PAGES = 20;     // pages read per list
const SCAN_PART = 4;           // pages per call to the reading service (must match MAX_PAGES there)
const SCAN_MATCH_PART = 20;    // lines per matching call
const UNIT_OF = { sqft: 'Sqft', box: 'Box', pcs: 'Pcs', set: 'Set', rft: 'Rft', bag: 'Bag' };

let scanPages = [];            // [{canvas, label}] the list's pages as pictures
let scanLines = [];            // lines as read, each with its matches and the person's choice
let scanBusy = false;

function scanMsg(text, error) {
  $('scan-msg').textContent = text;
  $('scan-msg').className = error ? 'error' : 'muted';
}

// ---------- the list's pages as pictures ----------

function pageCanvas(src, w, h) {
  const k = Math.min(1, 1600 / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

async function imagePage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return pageCanvas(img, img.naturalWidth, img.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function pdfPages(file) {
  const lib = await loadPdfjs();     // stock.js
  const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  const out = [];
  for (let p = 1; p <= pdf.numPages && scanPages.length + out.length < SCAN_MAX_PAGES; p++) {
    const page = await pdf.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 1600 / Math.max(base.width, base.height) });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: g, viewport: vp }).promise;
    out.push(c);
  }
  return { pages: out, more: pdf.numPages > out.length };
}

async function addScanFiles(files) {
  if (scanBusy || !files.length) return;
  scanMsg('Getting the pages ready…');
  let cut = false;
  try {
    for (const f of files) {
      if (scanPages.length >= SCAN_MAX_PAGES) { cut = true; break; }
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
        const { pages, more } = await pdfPages(f);
        pages.forEach((c, i) => scanPages.push({ canvas: c, label: `${f.name.replace(/\.pdf$/i, '')} p.${i + 1}` }));
        cut ||= more;
      } else {
        scanPages.push({ canvas: await imagePage(f), label: `Photo ${scanPages.length + 1}` });
      }
    }
  } catch {
    return scanMsg('Could not open this file. Try a clear photo or another PDF.', true);
  }
  showScanPages();
  scanMsg(cut ? `Only the first ${SCAN_MAX_PAGES} pages will be read.` : '');
}

function showScanPages() {
  $('scan-thumbs').innerHTML = scanPages.map((p, i) => `<figure><img src="${p.canvas.toDataURL('image/jpeg', 0.5)}" alt="">
    <button type="button" class="link danger" data-drop="${i}">Remove</button></figure>`).join('');
  $('scan-go').disabled = !scanPages.length;
  $('scan-count').textContent = scanPages.length ? `${scanPages.length} page${scanPages.length > 1 ? 's' : ''} ready` : '';
}

// the product's picture cut out of the list: box is [left, top, right, bottom] in 0-1000 of the page
function cutPicture(pageNo, box) {
  const p = scanPages[pageNo - 1];
  if (!p || !box || box.length !== 4) return null;
  let [l, t, r, b] = box.map((v) => Math.min(1000, Math.max(0, Number(v) || 0)));
  if (r - l < 15 || b - t < 15) return null;
  const W = p.canvas.width, H = p.canvas.height;
  const x = (l / 1000) * W, y = (t / 1000) * H, w = ((r - l) / 1000) * W, h = ((b - t) / 1000) * H;
  const k = Math.min(1, 360 / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  c.getContext('2d').drawImage(p.canvas, x, y, w, h, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}

// ---------- reading and matching ----------

async function callScan(body) {
  const { data, error } = await db.functions.invoke('scan-list', { body });
  if (error) {
    let msg = '';
    try { msg = (await error.context?.json())?.error || ''; } catch { /* not JSON */ }
    throw new Error(msg || 'Could not reach the reading service. Check your internet and try again.');
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

async function readScan() {
  if (scanBusy || !scanPages.length) return;
  scanBusy = true;
  $('scan-go').disabled = true;
  $('scan-review').hidden = true;
  scanLines = [];
  let client = '';
  try {
    // read a few pages at a time, so each call stays short
    for (let from = 0; from < scanPages.length; from += SCAN_PART) {
      const part = scanPages.slice(from, from + SCAN_PART);
      const to = from + part.length;
      scanMsg(scanPages.length > SCAN_PART ? `Reading pages ${from + 1} to ${to} of ${scanPages.length}… (about a minute each)` : 'Reading the list… this takes about a minute');
      const res = await callScan({
        op: 'read', first: from === 0, area: scanLines.length ? scanLines[scanLines.length - 1].area : '',
        pages: part.map((p) => p.canvas.toDataURL('image/jpeg', 0.85)),
      });
      client ||= (res.client || '').trim();
      for (const l of res.lines || []) {
        const page = l.page > 0 && l.page <= part.length ? from + l.page : 0;
        scanLines.push({ ...l, page, cut: page ? cutPicture(page, l.box) : null });
      }
    }
    if (!scanLines.length) throw new Error('No products were found in this list. Try a clearer photo.');

    scanMsg(`Found ${scanLines.length} products in the list. Finding them in our app…`);
    const parts = [];
    for (let i = 0; i < scanLines.length; i += SCAN_MATCH_PART) parts.push(scanLines.slice(i, i + SCAN_MATCH_PART));
    let done = 0;
    await Promise.all(parts.map(async (part, pi) => {
      const res = await callScan({ op: 'match', lines: part.map(({ cut, box, ...l }) => l) });
      part.forEach((l, i) => {
        const p = (res.picks || []).find((x) => x.line === i) || {};
        l.cands = res.candidates?.[i] || { tiles: [], fits: [], saved: [] };
        l.pick = p.pick || '';
        l.offer = p.offer || 0;
        l.sure = !!p.sure && !!l.pick;
        l.alts = (p.alts || []).filter((a) => a !== l.pick && candOf(l, a));
        l.note = p.note || '';
        if (l.pick && !candOf(l, l.pick)) { l.pick = ''; l.sure = false; }
        l.choice = l.pick || 'new';
      });
      done += part.length;
      if (parts.length > 1) scanMsg(`Finding them in our app… ${done} of ${scanLines.length}`);
      void pi;
    }));
    $('scan-client').value = client;
    await showScanReview();
    scanMsg('');
  } catch (e) {
    scanMsg(e.message || String(e), true);
    if (/Admin/.test(e.message || '') && isAdmin) scanMsg(e.message + ' (Admin is at the top right.)', true);
  } finally {
    scanBusy = false;
    $('scan-go').disabled = !scanPages.length;
  }
}

// a candidate by its id: "t12" tile, "f34" fitting, "s5" product added by hand before
function candOf(l, id) {
  const n = Number(String(id).slice(1));
  const list = { t: l.cands?.tiles, f: l.cands?.fits, s: l.cands?.saved }[String(id)[0]] || [];
  return list.find((c) => Number(c.id) === n) || null;
}

function candName(id, c) {
  if (id[0] === 't') return `${c.brand} ${c.name}`;
  if (id[0] === 'f') return `${c.brand} ${c.code} · ${c.name}`;
  return `${c.name}${c.size ? ' · ' + c.size : ''} (added by hand before)`;
}

// the tile's size and finish to use: Claude's choice, else the only one, else the first in the list's size
function offerFor(l, c) {
  const offers = c.offers || [];
  if (offers.some((o) => o.id === l.offer)) return l.offer;
  if (offers.length === 1) return offers[0].id;
  return 0;
}

// ---------- checking the lines ----------

function scanLineHtml(l, i) {
  const ids = [...new Set([l.pick, ...l.alts].filter(Boolean))];
  // when nothing was picked, show the best few candidates to choose from
  if (!ids.length) {
    for (const t of (l.cands?.tiles || []).slice(0, 3)) ids.push('t' + t.id);
    for (const f of (l.cands?.fits || []).slice(0, 3)) ids.push('f' + f.id);
    for (const s of (l.cands?.saved || []).slice(0, 1)) ids.push('s' + s.id);
  }
  const state = l.choice === 'skip' ? 'skip' : l.sure && l.choice === l.pick ? 'ok' : l.choice === 'new' && !l.pick ? 'none' : 'check';
  const badge = { ok: '✓ Found', check: '? Please check', none: '✗ Not found in the app', skip: 'Left out' }[state];
  const qty = l.qty ? `${money(l.qty)} ${l.unit || ''}`.trim() : 'no quantity written';
  const opts = ids.map((id) => {
    const c = candOf(l, id);
    if (!c) return '';
    const on = l.choice === id;
    const sizes = id[0] === 't' && on && (c.offers || []).length > 1
      ? `<select data-size="${i}"><option value="0">Choose size and finish</option>${c.offers.map((o) => `<option value="${o.id}"${o.id === l.offerPick ? ' selected' : ''}>${esc(o.size || '')}${o.finish ? ' · ' + esc(o.finish) : ''}</option>`).join('')}</select>`
      : id[0] === 't' && on && c.offers?.[0] ? `<span class="muted">${esc(c.offers[0].size || '')}${c.offers[0].finish ? ' · ' + esc(c.offers[0].finish) : ''}</span>` : '';
    const thumb = id[0] === 's' ? '' : c.thumb_path ? `<img class="sel-thumb" data-thumb="${esc(c.thumb_path)}" alt="">` : l.cut ? `<img class="sel-thumb" src="${l.cut}" alt="">` : '<span class="sel-thumb"></span>';
    return `<label class="scan-opt${on ? ' on' : ''}"><input type="radio" name="scan-${i}" value="${id}"${on ? ' checked' : ''}>${thumb}
      <span class="grow"><b>${esc(candName(id, c))}</b>${id === l.pick && !l.sure ? ' <span class="muted">(best guess)</span>' : ''}${sizes ? '<br>' + sizes : ''}</span></label>`;
  }).join('');
  return `<div class="card pad scan-line ${state}" data-line="${i}">
    <div class="scan-head"><span class="scan-badge">${badge}</span><input class="scan-area" data-area="${i}" value="${esc(l.area)}" aria-label="Area"></div>
    <p class="scan-written">${l.cut ? `<img class="scan-cut" src="${l.cut}" alt="">` : ''}List says: <b>${esc(l.text)}</b> <span class="muted">· ${esc(qty)}</span></p>
    ${l.note ? `<p class="muted scan-note">${esc(l.note)}</p>` : ''}
    ${opts}
    <label class="scan-opt${l.choice === 'new' ? ' on' : ''}"><input type="radio" name="scan-${i}" value="new"${l.choice === 'new' ? ' checked' : ''}><span class="grow">Not in the app: add it as written</span></label>
    <label class="scan-opt${l.choice === 'skip' ? ' on' : ''}"><input type="radio" name="scan-${i}" value="skip"${l.choice === 'skip' ? ' checked' : ''}><span class="grow">Leave it out</span></label>
  </div>`;
}

async function showScanReview() {
  for (const l of scanLines) {
    const c = l.choice[0] === 't' ? candOf(l, l.choice) : null;
    l.offerPick = c ? offerFor(l, c) : 0;
  }
  const n = { ok: 0, check: 0, none: 0 };
  scanLines.forEach((l) => n[l.sure ? 'ok' : l.pick ? 'check' : 'none']++);
  $('scan-summary').innerHTML = `<b>${scanLines.length} products read.</b> ${n.ok} found, <span class="scan-c">${n.check} to check</span>, <span class="scan-n">${n.none} not found</span>. Please look at each one, choose the right product, then tap the button at the bottom.`;
  $('scan-lines').innerHTML = scanLines.map(scanLineHtml).join('');
  $('scan-review').hidden = false;
  const imgs = [...$('scan-lines').querySelectorAll('img[data-thumb]')];
  const urls = await signedUrls(imgs.map((im) => im.dataset.thumb));
  imgs.forEach((im) => { if (urls[im.dataset.thumb]) im.src = urls[im.dataset.thumb]; });
}

function redrawLine(i) {
  const el = $('scan-lines').querySelector(`[data-line="${i}"]`);
  const l = scanLines[i];
  const c = l.choice[0] === 't' ? candOf(l, l.choice) : null;
  if (c && !(c.offers || []).some((o) => o.id === l.offerPick)) l.offerPick = offerFor(l, c);
  el.outerHTML = scanLineHtml(l, i);
  const imgs = [...$('scan-lines').querySelector(`[data-line="${i}"]`).querySelectorAll('img[data-thumb]')];
  signedUrls(imgs.map((im) => im.dataset.thumb)).then((urls) => imgs.forEach((im) => { if (urls[im.dataset.thumb]) im.src = urls[im.dataset.thumb]; }));
}

$('scan-lines').addEventListener('change', (e) => {
  const t = e.target;
  if (t.type === 'radio') {
    const i = Number(t.closest('[data-line]').dataset.line);
    scanLines[i].choice = t.value;
    if (t.value !== scanLines[i].pick) scanLines[i].sure = false;
    redrawLine(i);
  } else if (t.dataset.size) {
    scanLines[Number(t.dataset.size)].offerPick = Number(t.value);
  }
});
$('scan-lines').addEventListener('input', (e) => {
  if (e.target.dataset.area) scanLines[Number(e.target.dataset.area)].area = e.target.value;
});

// ---------- making the quotation ----------

async function makeFromScan() {
  const keep = scanLines.filter((l) => l.choice !== 'skip');
  if (!keep.length) return alert('All lines are left out. Choose at least one product.');
  const noSize = keep.filter((l) => l.choice[0] === 't' && !l.offerPick);
  if (noSize.length && !confirm(`${noSize.length} tile${noSize.length > 1 ? 's have' : ' has'} no size chosen; the first size will be used. You can change it in the quotation. Continue?`)) return;
  const draft = readDraft();
  if (draft?.sel && !draft.sel.id && (draft.sel.client || draft.sel.data?.areas?.length)
    && !confirm('You have an unfinished selection or quotation that is not saved online. Start a new one anyway?')) return;

  $('scan-make').disabled = true;
  scanMsg('Making it…');
  try {
    const ids = (k) => [...new Set(keep.filter((l) => l.choice[0] === k).map((l) => Number(l.choice.slice(1))))];
    const [tiles, offers, fits, saved] = await Promise.all([
      ids('t').length ? db.from('tiles').select('id, brand, name, image_path, thumb_path').in('id', ids('t')) : { data: [] },
      ids('t').length ? db.from('offers').select('id, tile_id, size, finish, packing, box_sqft, selling_price, unit').in('tile_id', ids('t')).order('size') : { data: [] },
      ids('f').length ? db.from('fittings').select('*').in('id', ids('f')) : { data: [] },
      ids('s').length ? db.from('saved_products').select('*').in('id', ids('s')) : { data: [] },
    ]);
    if ([tiles, offers, fits, saved].some((r) => r.error)) throw new Error('Could not load the products. Check your internet.');

    sel = blankSelection(listKind);
    sel.client = $('scan-client').value.trim();
    const areaOf = (name) => {
      const n = (name || '').trim() || 'General';
      let a = sel.data.areas.find((x) => x.name.toLowerCase() === n.toLowerCase());
      if (!a) sel.data.areas.push((a = { name: n, items: [] }));
      return a;
    };
    for (const l of keep) {
      const id = Number(l.choice.slice(1));
      const qty = Number(l.qty) || 0;
      let it = null;
      if (l.choice[0] === 't') {
        const t = tiles.data.find((x) => x.id === id);
        if (t) {
          it = tileItem(t, offers.data.filter((o) => o.tile_id === id).map(({ tile_id, ...o }) => o), l.use || 'Wall');
          const k = it.offers.findIndex((o) => o.id === l.offerPick);
          if (k > 0) { it.pick = k; it.rate = Math.round(Number(offerOf(it).selling_price) || 0) || ''; }
          if (qty && l.unit === 'box') setBoxes(it, qty);
          else if (qty && l.unit === 'pcs' && pcsOf(it)) setBoxes(it, Math.ceil(qty / pcsOf(it)));
          else if (qty && l.unit !== 'pcs') setSqft(it, qty);
        }
      } else if (l.choice[0] === 'f') {
        const f = fits.data.find((x) => x.id === id);
        if (f) { it = fitItem(f); if (qty) it.qty = qty; }
      } else if (l.choice[0] === 's') {
        const p = saved.data.find((x) => x.id === id);
        if (p) it = { kind: 'other', desc: p.name, role: p.role || 'Other', size: p.size || '', qty: qty || '', unit: p.unit || 'Pcs', rate: p.rate ?? '', photo: p.photo || l.cut || null,
          disc: sel.data.discAll || '', pcs: p.pcs ?? '', boxSqft: p.box_sqft ?? '', boxes: '' };
      }
      if (!it) {
        // not in the app: the line as written
        const desc = (l.name || l.code ? [l.brand, l.name, l.code, l.finish].filter(Boolean).join(' ') : l.text).replace(/\s+/g, ' ').trim();
        it = { kind: 'other', desc, role: l.kind === 'fitting' ? 'Fitting' : l.use || 'Other', roleSet: l.kind === 'fitting', size: l.size || '', qty: qty || '', unit: UNIT_OF[l.unit] || (l.kind === 'tile' ? 'Sqft' : 'Pcs'),
          rate: '', photo: l.cut || null, disc: sel.data.discAll || '' };
        guessFitting(it);
      }
      // a product with no picture in the app takes the one printed in the list
      if (l.cut && (it.kind === 'tile' || it.kind === 'fit') && !it.thumb_path) { it.thumb_path = l.cut; it.image_path = l.cut; }
      areaOf(l.area).items.push(it);
    }
    renderSelection();
    show('selection-view');
    changed(true);
    draftNote(`Made from the client's list. Check the quantities and rates${sel.client ? '' : ", type the client's name"}, then save.`);
    scanPages = [];
    scanLines = [];
    showScanPages();
    $('scan-review').hidden = true;
    scanMsg('');
  } catch (e) {
    scanMsg(e.message || 'Could not make it. Try again.', true);
  } finally {
    $('scan-make').disabled = false;
  }
}

// ---------- buttons ----------

$('sel-scan').addEventListener('click', () => {
  $('scan-title').textContent = `New ${listKind} from a client's list`;
  $('scan-make').textContent = `Make the ${listKind}`;
  scanMsg('');
  show('scan-view');
});
$('scan-cam').addEventListener('change', (e) => { addScanFiles([...e.target.files]); e.target.value = ''; });
$('scan-files').addEventListener('change', (e) => { addScanFiles([...e.target.files]); e.target.value = ''; });
$('scan-thumbs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-drop]');
  if (!b || scanBusy) return;
  scanPages.splice(Number(b.dataset.drop), 1);
  showScanPages();
});
$('scan-go').addEventListener('click', readScan);
$('scan-make').addEventListener('click', makeFromScan);

// ---------- Admin: the reading key and what it costs ----------

const USD_RS = 90;   // rough rupees per US dollar, for the monthly cost shown to admins

async function scanAdmin() {
  if (!isAdmin) return;
  const { data } = await db.rpc('scan_status');
  if (!data) return ($('scan-key-state').textContent = '');
  const use = (m) => `${m.lists} list${m.lists === 1 ? '' : 's'}, about ₹${money(Math.round(m.usd * USD_RS))} (US$ ${Number(m.usd).toFixed(2)})`;
  $('scan-key-state').innerHTML = data.has_key
    ? `<b>Switched on.</b> This month: ${use(data.month)}. Last month: ${use(data.last_month)}.`
    : '<b>Not switched on yet.</b> Paste the key from Anthropic below.';
  $('scan-key-off').hidden = !data.has_key;
}
$('admin').addEventListener('click', () => scanAdmin().catch(() => {}));
$('scan-key-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const key = $('scan-key').value.trim();
  if (!/^sk-ant-/.test(key)) return ($('scan-key-msg').textContent = 'This does not look like an Anthropic key. It starts with sk-ant-');
  const { error } = await db.rpc('set_reading_key', { p_key: key });
  $('scan-key-msg').textContent = error ? 'Could not save. Check your internet.' : 'Saved. Reading client lists is now switched on for everyone.';
  $('scan-key').value = '';
  scanAdmin().catch(() => {});
});
$('scan-key-off').addEventListener('click', async () => {
  if (!confirm('Switch off reading client lists for everyone?')) return;
  const { error } = await db.rpc('set_reading_key', { p_key: '' });
  $('scan-key-msg').textContent = error ? 'Could not switch off. Check your internet.' : 'Switched off.';
  scanAdmin().catch(() => {});
});
