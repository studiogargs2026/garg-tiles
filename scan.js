// Make a quotation (or selection) from a client's or designer's list, free: everything is read on the
// phone. A PDF's own text is read with pdf.js; a photo of a printed list (or a scanned PDF page) is
// read by Tesseract, a free text reader that runs on the phone (vendor/tesseract/); a list can also be
// pasted (e.g. from WhatsApp). Each line is split into brand, name, code, size, finish and quantity,
// scan_candidates() in the database (supabase/scan.sql) finds likely products, and the best one is
// chosen here. The person checks every line, with other choices for the doubtful ones, before the
// quotation is made. Pictures printed in a PDF next to a product are used when our app has none.
// (An earlier version read lists with a paid AI service; Kirti chose the free way, 2026-12-02.)
views.push('scan-view');

const SCAN_MAX_PAGES = 20;     // pages read per list
const UNIT_OF = { sqft: 'Sqft', box: 'Box', pcs: 'Pcs', set: 'Set', rft: 'Rft', bag: 'Bag' };

let scanPages = [];            // [{canvas, label, rows}] the list's pages; rows = PDF text lines with their place
let scanLines = [];            // lines as read, each with its matches and the person's choice
let scanBusy = false;

function scanMsg(text, error) {
  $('scan-msg').textContent = text;
  $('scan-msg').className = error ? 'error' : 'muted';
}

// ---------- the list's pages ----------

function pageCanvas(src, w, h) {
  const k = Math.min(1, 2000 / Math.max(w, h));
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

const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];

// where the pictures are on a PDF page, in the page picture's pixels
async function pdfPictures(lib, page, vp) {
  const ops = await page.getOperatorList();
  const O = lib.OPS;
  const paint = new Set([O.paintImageXObject, O.paintInlineImageXObject, O.paintImageXObjectRepeat, O.paintJpegXObject].filter((x) => x != null));
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const out = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    if (fn === O.save) stack.push(ctm);
    else if (fn === O.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === O.transform) ctm = mul(ctm, ops.argsArray[i]);
    else if (paint.has(fn)) {
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => vp.convertToViewportPoint(ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]));
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      // leave out specks, lines and full-page backgrounds or letterheads
      if (box.w > 18 && box.h > 18 && box.w < vp.width * 0.5 && box.h < vp.height * 0.4) out.push(box);
    }
  }
  return out;
}

async function pdfPages(file) {
  const lib = await loadPdfjs();     // stock.js
  const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  const out = [];
  for (let p = 1; p <= pdf.numPages && scanPages.length + out.length < SCAN_MAX_PAGES; p++) {
    const page = await pdf.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 1800 / Math.max(base.width, base.height) });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: g, viewport: vp }).promise;
    // the page's own text, one row per printed line, top to bottom
    const { items } = await page.getTextContent();
    const rows = [];
    for (const it of items) {
      const text = it.str.trim();
      if (!text) continue;
      const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
      const h = Math.max(4, (it.height || 8) * vp.scale);
      let row = rows.find((r) => Math.abs(r.y - y) <= Math.max(4, h * 0.45));
      if (!row) rows.push((row = { y, h, cells: [] }));
      row.cells.push({ text, x0: x, x1: x + (it.width || 0) * vp.scale });
    }
    rows.sort((a, b) => a.y - b.y);
    for (const r of rows) {
      r.cells.sort((a, b) => a.x0 - b.x0);
      let t = '', last = null;
      for (const cl of r.cells) { t += last && cl.x0 - last.x1 > 2 ? '  ' + cl.text : cl.text; last = cl; }
      r.text = t;
    }
    const text = rows.map((r) => r.text).join(' ');
    out.push({ canvas: c, label: `${file.name.replace(/\.pdf$/i, '')} p.${p}`,
      rows: text.replace(/\s/g, '').length > 20 ? rows : null,          // a scanned page has no text: read it like a photo
      pics: await pdfPictures(lib, page, vp).catch(() => []) });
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
        scanPages.push(...pages);
        cut ||= more;
      } else {
        scanPages.push({ canvas: await imagePage(f), label: `Photo ${scanPages.length + 1}`, rows: null, pics: [] });
      }
    }
  } catch {
    showScanPages();
    return scanMsg('Could not open this file. Try a clear photo or another PDF.', true);
  }
  showScanPages();
  scanMsg(cut ? `Only the first ${SCAN_MAX_PAGES} pages will be read.` : '');
}

function showScanPages() {
  $('scan-thumbs').innerHTML = scanPages.map((p, i) => `<figure><img src="${p.canvas.toDataURL('image/jpeg', 0.5)}" alt="">
    <button type="button" class="link danger" data-drop="${i}">Remove</button></figure>`).join('');
  scanReady();
  $('scan-count').textContent = scanPages.length ? `${scanPages.length} page${scanPages.length > 1 ? 's' : ''} ready` : '';
}

function scanReady() {
  $('scan-go').disabled = scanBusy || !(scanPages.length || $('scan-text').value.trim());
}

// a picture cut out of a page: box in the page picture's pixels
function cutPicture(page, box) {
  const p = scanPages[page];
  if (!p || !box) return null;
  const k = Math.min(1, 360 / Math.max(box.w, box.h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(box.w * k));
  c.height = Math.max(1, Math.round(box.h * k));
  c.getContext('2d').drawImage(p.canvas, box.x, box.y, box.w, box.h, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}

// ---------- reading photos on the phone (Tesseract, free) ----------

let ocrWorker = null;
async function ocr(canvas, onPart) {
  if (!ocrWorker) {
    if (!window.Tesseract) {
      await new Promise((ok, fail) => {
        const s = document.createElement('script');
        s.src = 'vendor/tesseract/tesseract.min.js';
        s.onload = ok;
        s.onerror = () => fail(new Error('Could not load the photo reader. Check your internet.'));
        document.head.appendChild(s);
      });
    }
    const here = (p) => new URL(p, location.href).href;
    ocrWorker = await Tesseract.createWorker('eng', 1, {
      workerPath: here('vendor/tesseract/worker.min.js'),
      corePath: here('vendor/tesseract/'),
      langPath: here('vendor/tesseract'),
      gzip: true,
      logger: (m) => { if (m.status === 'recognizing text' && onPart) onPart(m.progress); },
    });
  }
  const { data } = await ocrWorker.recognize(canvas);
  return data.text || '';
}

// ---------- understanding each line ----------

let scanBrands = null;       // {tiles: [...], fits: [...]}
async function brandLists() {
  if (scanBrands) return scanBrands;
  const [{ data: tf }, { data: fb }] = await Promise.all([db.rpc('tile_filters'), db.rpc('fitting_brands')]);
  scanBrands = { tiles: tf?.brands || [], fits: fb || [] };
  return scanBrands;
}

// how lists often write our brands (spelling, voice typing, the company name)
const BRAND_SAYS = { cooler: 'Kohler', kohlar: 'Kohler', koler: 'Kohler', jaguar: 'Jaquar', jacquer: 'Jaquar', jaquer: 'Jaquar', jacquar: 'Jaquar',
  sunheart: 'Sunhearrt', sunhert: 'Sunhearrt', timex: 'Timex Ceramic', exotica: 'Morson', hindwar: 'Hindware', hindwear: 'Hindware',
  colour: 'Colortile', color: 'Colortile', nueva: 'GruppoNueva', gruppo: 'GruppoNueva', 'grupo': 'GruppoNueva', subway: 'Subway Tiles LLP', status: 'Status Ceramic' };

function brandIn(text, lists) {
  const low = ` ${text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ')} `;
  for (const b of [...lists.tiles, ...lists.fits].sort((x, y) => y.length - x.length)) {
    const first = b.toLowerCase().split(' ')[0];
    if (low.includes(` ${b.toLowerCase()} `) || (first.length >= 4 && low.includes(` ${first} `))) return { brand: b, said: low.includes(` ${b.toLowerCase()} `) ? b : first };
  }
  for (const [w, b] of Object.entries(BRAND_SAYS)) if (low.includes(` ${w} `) && [...lists.tiles, ...lists.fits].includes(b)) return { brand: b, said: w };
  return null;
}

const AREA_WORDS = /\b(wash ?rooms?|toilets?|bath ?rooms?|bath|kitchens?|living|drawing|dining|bed ?rooms?|guest|balcon(y|ies)|stair(case)?s?|lobby|hall|puja|pooja|mandir|terrace|parking|rooms?|office|reception|common|master|powder|kids?|utility|lift|passage|verandah|elevation|outdoor|ground floor|first floor|second floor|1st floor|2nd floor|3rd floor|area|wc)\b/i;
const SKIP_LINE = /\b(total|sub ?total|grand|gst|cgst|sgst|igst|tax|amount|rupees|thank|terms|condition|bank|ifsc|a\/c|account|validity|valid|delivery|transport|freight|cartage|loading|discount|signature|regards|phone|mobile|email|gstin|date|quotation|estimate|invoice|page \d)\b/i;
const HEAD_LINE = /\b(s\.? ?no|sr\.? ?no|description|particulars|item|qty|quantity|rate|unit|image|picture)\b/i;
const FINISH_RE = /\b(high ?gloss|super ?gloss|glossy|gloss|gl|matt?e?|mt|polished|polish|satin|carving|rustic|lappato|lapato|sugar|lux|m ?-?tech|punch|anti ?skid|textured?|hg)\b/i;
const USE_RE = /\b(wall|floor(ing)?|highlighter|hl|feature|decor|slab|counter|skirting)\b/i;
const QTY_RE = /(\d+(?:[.,]\d+)?)\s*(sq\.? ?ft\.?|sqft|sft|sq\.?f|square feet|boxe?s|box|bx|ctn|pcs|pc|pieces?|nos\.?|no\.s|nos|units?|sets?|set|r\.? ?ft|rft|running feet|bags?)(?![a-z])/gi;
const SIZE_RE = /(\d+(?:\.\d+)?)\s*(?:mm|cm|ft|"|''|inch)?\s*[x*×X]\s*(\d+(?:\.\d+)?)\s*(?:mm|cm|ft|feet|"|''|inch(?:es)?)?/;

function unitOf(u) {
  u = u.toLowerCase().replace(/[^a-z]/g, '');
  if (/^(sqft|sft|sqf|squarefeet)/.test(u)) return 'sqft';
  if (/^(box|bx|ctn)/.test(u)) return 'box';
  if (/^(set)/.test(u)) return 'set';
  if (/^(rft|runningfeet)/.test(u)) return 'rft';
  if (/^(bag)/.test(u)) return 'bag';
  return 'pcs';
}

// "K-28362IN-4-CP", "ALD-CHR-135N": letters and digits mixed, or dashes, at least 5 long
function looksLikeCode(w) {
  const t = w.replace(/[(),.;:]+$/g, '').replace(/^[(]+/, '');
  if (t.length < 5 || /[/@]/.test(t) || SIZE_RE.test(t) || /^\d+(\.\d+)?$/.test(t) || /^\d+(kg|mm|cm|ml|ltr|l)$/i.test(t)) return false;
  return /\d/.test(t) && (/-/.test(t) || (/[a-z]/i.test(t) && /\d/.test(t)));
}

const normLine = (s) => s.replace(/[|_]+/g, ' ').replace(/\s+/g, ' ').trim();

const hasQty = (s) => new RegExp(QTY_RE.source, 'i').test(s);
const isHeading = (s) => !hasQty(s) && !SIZE_RE.test(s) && !/₹|\d{3,}/.test(s) && s.split(' ').length <= 6 && (AREA_WORDS.test(s) || /:$/.test(s));

// texts: the list's lines (or, for a table PDF, each product's rows put together). Returns the client's
// name if written, and each product line with the number of the text it came from (src).
function parseList(texts, lists) {
  const lines = [];
  let area = '', client = '';
  texts.forEach((t, src) => {
    const raw = normLine(t);
    if (!raw || !/[a-z]{2}/i.test(raw)) return;
    if (!client) {
      const m = /\b(mr|mrs|ms|shri|sri|smt|m\/s|dr)\.?\s+([a-z][a-z.]*(?:\s+[a-z][a-z.]*){0,3})/i.exec(raw);
      if (m && !hasQty(raw)) { client = raw.replace(/\s*[-–:].*(list|site|selection|requirement).*$/i, '').trim(); return; }
    }
    if (/@|www\.|https?:/i.test(raw)) return;                                    // email, website
    let s = raw.replace(/^\(?\d{1,3}[.)\]:-]\s+|^[-•*·]\s*/, '');                 // the serial number
    const qtys = [...s.matchAll(QTY_RE)];
    const size = SIZE_RE.exec(s);
    const words = s.split(' ');
    const code = words.find(looksLikeCode) || '';
    const found = brandIn(s, lists);
    // a heading: an area name, no quantity, size, code or brand
    if (!code && !found && isHeading(s)) {
      area = s.replace(/[:\-–]+$/, '').trim().replace(/\b\w/g, (c) => c.toUpperCase());
      return;
    }
    if ((SKIP_LINE.test(s) || HEAD_LINE.test(s)) && !qtys.length && !found) return;
    if (/₹|\brs\.?\s?\d/i.test(s) && !qtys.length && !found && !size) return;    // a subtotal
    const finish = (FINISH_RE.exec(s) || [''])[0];
    const use = (USE_RE.exec(s) || [''])[0];
    // a line with nothing that says "product" before any area heading is the letterhead or address
    if (!qtys.length && !size && !code && !found && (!area || words.length > 6)) return;
    const q = qtys[qtys.length - 1];
    let name = s;
    if (q) name = name.replace(q[0], ' ');
    name = name.replace(new RegExp(SIZE_RE.source, 'g'), ' ');
    if (code) name = name.replace(code, ' ');
    if (found) name = name.replace(new RegExp(`\\b${found.said}\\b`, 'i'), ' ');
    if (finish) name = name.replace(finish, ' ');
    name = name.replace(/₹\s?[\d,]+(\.\d+)?|\b(rs\.?|inr)\s?[\d,]+(\.\d+)?/gi, ' ')
      .replace(/\bper\s+(sq\.?\s*ft|sqft|sft|box|pcs?|piece|no)\b/gi, ' ')
      .replace(/\b(wall|floor(ing)?|highlighter|hl|feature|slab|counter|skirting)\b/gi, ' ')
      .replace(/\b(qty|quantity|req(uired)?|approx|nos?|pcs|sq\.? ?ft|sqft|sft)\b/gi, ' ')
      .replace(/[()·•+]|\s[-–:=@x]+(?=\s|$)|^[-–:=@]+|[-–:=@,]+$/g, ' ')
      .replace(/\b(ft|feet|mm|cm)\b/gi, ' ')
      .replace(/\s+/g, ' ').replace(/(^|\s)\d{1,2}(\.\d+)?(?=\s|$)/g, ' ')    // box counts, serial numbers
      .replace(/\s+/g, ' ').trim();
    const brand = found?.brand || '';
    const fitting = (brand && lists.fits.includes(brand)) || (!brand && (code || FIT_WORDS.test(s)));   // FIT_WORDS: selection.js
    const tile = (brand && lists.tiles.includes(brand)) || (!fitting && (size || finish || use));
    lines.push({
      src, area, text: raw, kind: fitting ? 'fitting' : tile ? 'tile' : 'other',
      use: !use ? '' : /wall|feature/i.test(use) ? 'Wall' : /floor|skirting/i.test(use) ? 'Floor' : /slab|counter/i.test(use) ? 'Slab' : 'Highlighter',
      brand, name, code, size: size ? size[0].trim() : '', finish: /^m ?-?tech$/i.test(finish) ? 'M tech' : finish,
      qty: q ? Number(q[1].replace(',', '.')) : 0, unit: q ? unitOf(q[2]) : '',
    });
  });
  return { client, lines };
}

// A PDF page's rows as products. In a table (another shop's or our own quotation) one product's
// description wraps over several printed rows; those rows sit close together and products are further
// apart, so close rows are put together. A plain list keeps one product per row.
function pageItems(page) {
  const rows = page.rows;
  const one = rows.map((r) => ({ text: r.text, y0: r.y - r.h, y1: r.y }));
  const tableish = page.pics?.length || rows.filter((r) => r.cells.length >= 3).length >= rows.length * 0.3;
  if (!tableish || rows.length < 4) return one;
  const gaps = rows.slice(1).map((r, i) => r.y - rows[i].y).filter((g) => g > 0).sort((x, y) => x - y);
  const tight = gaps[Math.floor(gaps.length * 0.25)] * 1.35;
  const items = [];
  rows.forEach((r, i) => {
    const t = normLine(r.text);
    const cur = items[items.length - 1];
    const close = cur && i > 0 && r.y - rows[i - 1].y <= tight;
    if (close && !isHeading(t) && !isHeading(normLine(cur.rows[cur.rows.length - 1])) && !(hasQty(cur.text) && hasQty(t))) {
      cur.rows.push(t); cur.text += ' ' + t; cur.y1 = r.y;
    } else items.push({ rows: [t], text: t, y0: r.y - r.h, y1: r.y });
  });
  return items;
}

// ---------- choosing the best product ----------

// "600x1200", "2x4", "24x48" -> [60, 120] (cm, small side first), like stock_size() in the database
function sizeCm(s) {
  const m = SIZE_RE.exec(s || '');
  if (!m) return null;
  let a = Number(m[1]), b = Number(m[2]);
  const t = s.toLowerCase();
  let k;
  if (/mm/.test(t)) k = 0.1; else if (/cm/.test(t)) k = 1; else if (/ft|feet/.test(t)) k = 30.48; else if (/"|inch/.test(t)) k = 2.54;
  else if (Math.max(a, b) <= 12) k = 30.48; else if (Math.max(a, b) >= 100) k = 0.1;
  else if ([[60, 120], [80, 160], [120, 180], [120, 240], [80, 240], [60, 60], [30, 60], [120, 120], [20, 120], [30, 90], [80, 80], [30, 30]].some(([x, y]) => Math.min(a, b) === x && Math.max(a, b) === y)) k = 1;
  else k = 2.54;
  const r = (v) => { const c = v * k, f = Math.round(c / 5) * 5; return Math.abs(c - f) <= Math.max(1.3, c * 0.02) ? f : Math.round(c); };
  [a, b] = [r(a), r(b)].sort((x, y) => x - y);
  return a && b ? [a, b] : null;
}
function offerCm(size) {
  const m = /([\d.]+)x([\d.]+)/.exec(size || '');
  return m ? [Math.round(Number(m[1])), Math.round(Number(m[2]))].sort((x, y) => x - y) : null;
}
const FINISH_GROUPS = [['carv', /carv/i], ['rustic', /rustic/i], ['satin', /satin|silk/i], ['lux', /\blux/i], ['polish', /polish/i],
  ['gloss', /gloss|pgvt|\bgl\b|\bhg\b/i], ['matt', /\bmatt?e?\b|\bmt\b/i], ['lappato', /lap+ato/i], ['sugar', /sugar|granula/i], ['punch', /punch/i]];
const finishKind = (f) => (FINISH_GROUPS.find(([, re]) => re.test(f || '')) || [''])[0];

// the tile's size and finish that fit the line: {id, note}
function pickOffer(l, t) {
  const offers = t.offers || [];
  let finish = l.finish;
  if (/m ?-?tech/i.test(finish)) finish = t.brand === 'Simero' ? 'lux' : /gryphon/i.test(t.brand) ? 'italian' : finish;
  const want = sizeCm(l.size);
  let fit = want ? offers.filter((o) => { const c = offerCm(o.size); return c && c[0] === want[0] && c[1] === want[1]; }) : offers;
  if (want && !fit.length) return { id: 0, note: `${t.name} is not in our list in ${l.size}: please choose the size` };
  const fk = finishKind(finish);
  if (fk && fit.length > 1) {
    const f2 = fit.filter((o) => finishKind(o.finish) === fk || (o.finish || '').toLowerCase().includes(finish.toLowerCase()));
    if (f2.length) fit = f2;
  }
  if (fit.length > 1) {
    // the finish written anywhere on the line, e.g. "Calacatta Michael Super White"
    const said = ' ' + (l.src || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
    const hits = (o) => (o.finish || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && said.includes(' ' + w + ' ')).length;
    const best = Math.max(...fit.map(hits));
    if (best > 0) fit = fit.filter((o) => hits(o) === best);
  }
  if (fit.length === 1) return { id: fit[0].id, note: '' };
  return { id: 0, note: fit.length ? 'Please choose the size and finish' : '' };
}

const words = (s) => (s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
const codeKey = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^k(?=\d)/, '');

function choose(l, c) {
  const tiles = c.tiles || [], fits = c.fits || [], saved = c.saved || [];
  l.pick = ''; l.sure = false; l.alts = []; l.note = ''; l.offer = 0;
  // a fitting with the same code
  const sameCode = l.code && fits.find((f) => codeKey(f.code) === codeKey(l.code));
  if (sameCode) {
    l.pick = 'f' + sameCode.id; l.sure = true;
    l.alts = fits.filter((f) => f !== sameCode).slice(0, 2).map((f) => 'f' + f.id);
    return;
  }
  // only one product whose code starts with the code on the list
  const pre = l.code ? fits.filter((f) => codeKey(f.code).startsWith(codeKey(l.code))) : [];
  if (pre.length === 1) {
    l.pick = 'f' + pre[0].id;
    l.note = `Please check: the list says ${l.code}`;
    return;
  }
  // a code that is not in our list: never guess another product for it
  if (l.code && l.kind === 'fitting' && !(l.name || '').trim()) {
    l.alts = fits.slice(0, 3).map((f) => 'f' + f.id);
    l.note = `Code ${l.code} is not in our list`;
    return;
  }
  // tiles whose whole name (and finish) is on the line come first
  const said = new Set(words(l.name + ' ' + l.finish));
  for (const t of tiles) {
    const own = words(t.name), fin = words((t.offers || []).map((o) => o.finish).join(' '));
    const cover = said.size ? [...said].filter((w) => own.includes(w) || fin.includes(w)).length / said.size : 0;
    t.s = Number(t.s) + 0.1 * cover - 0.03 * own.filter((w) => !said.has(w)).length;
  }
  tiles.sort((a, b) => b.s - a.s);
  // something the team already typed in an earlier quote, with the same name
  if (saved[0] && Number(saved[0].s) >= 0.9 && !(tiles[0] && tiles[0].s >= 0.9)) {
    l.pick = 's' + saved[0].id;
    l.alts = [...tiles.slice(0, 2).map((t) => 't' + t.id), ...saved.slice(1, 2).map((x) => 's' + x.id)];
    return;
  }
  const tTop = tiles[0], fTop = fits[0];
  const useTile = tTop && (!fTop || l.kind === 'tile' || (l.kind !== 'fitting' && Number(tTop.s) >= Number(fTop.s)));
  if (useTile && Number(tTop.s) >= 0.7) {
    const next = tiles[1];
    const o = pickOffer(l, tTop);
    l.pick = 't' + tTop.id;
    l.offer = o.id;
    l.sure = Number(tTop.s) >= 0.9 && (!next || Number(next.s) <= Number(tTop.s) - 0.12) && (!!o.id || !(tTop.offers || []).length);
    l.alts = tiles.slice(1, 4).map((t) => 't' + t.id);
    l.note = o.note || (!l.sure && next && Number(next.s) > Number(tTop.s) - 0.12 ? 'Several tiles have a similar name' : '');
    return;
  }
  if (fTop && l.kind === 'fitting' && Number(fTop.s) >= 0.7) {
    l.pick = 'f' + fTop.id;
    l.alts = fits.slice(1, 4).map((f) => 'f' + f.id);
    l.note = l.code ? `Code ${l.code} is not in our list exactly` : '';
    return;
  }
  if (saved[0] && Number(saved[0].s) >= 0.6) {
    l.pick = 's' + saved[0].id;
    l.alts = saved.slice(1, 2).map((s) => 's' + s.id);
    return;
  }
  l.alts = [...tiles.slice(0, 3).map((t) => 't' + t.id), ...fits.slice(0, 3).map((f) => 'f' + f.id), ...saved.slice(0, 1).map((s) => 's' + s.id)];
  if (l.code) l.note = `Code ${l.code} is not in our list`;
}

// ---------- reading and matching ----------

async function readScan() {
  if (scanBusy) return;
  const pasted = $('scan-text').value.trim();
  if (!scanPages.length && !pasted) return;
  scanBusy = true;
  scanReady();
  $('scan-review').hidden = true;
  scanLines = [];
  try {
    const lists = await brandLists();
    let client = '';
    const take = (texts, page, spans) => {
      const r = parseList(texts, lists);
      client ||= r.client;
      r.lines.forEach((l) => {
        l.page = page;
        // the line's place on the page, to find its picture
        if (spans) { l.y0 = spans[l.src].y0; l.y1 = spans[l.src].y1; }
      });
      if (scanLines.length && r.lines.length && !r.lines[0].area) r.lines.forEach((l) => { if (!l.area) l.area = scanLines[scanLines.length - 1].area; });
      scanLines.push(...r.lines);
    };
    for (let i = 0; i < scanPages.length; i++) {
      const p = scanPages[i];
      if (p.rows) { const items = pageItems(p); take(items.map((x) => x.text), i, items); }
      else {
        scanMsg(`Reading page ${i + 1} of ${scanPages.length}… (a photo takes about half a minute; the first time also loads the reader)`);
        take((await ocr(p.canvas, (f) => scanMsg(`Reading page ${i + 1} of ${scanPages.length}… ${Math.round(f * 100)}%`))).split(/\r?\n/), i, null);
      }
    }
    if (pasted) take(pasted.split(/\r?\n/), -1, null);
    if (!scanLines.length) throw new Error('No products were found. For a photo, take it straight from above in good light, or paste the list as text.');

    // pictures printed next to the products in a PDF: the product whose rows overlap the picture most
    scanPages.forEach((p, i) => {
      for (const box of p.pics || []) {
        let best = null, most = 0;
        for (const l of scanLines) {
          if (l.page !== i || l.y0 == null || l.cut) continue;
          const over = Math.min(l.y1, box.y + box.h) - Math.max(l.y0, box.y);
          if (over > most) { most = over; best = l; }
        }
        if (best) best.cut = cutPicture(i, box);
      }
    });

    scanMsg(`Found ${scanLines.length} products in the list. Finding them in our app…`);
    for (let i = 0; i < scanLines.length; i += 25) {
      const part = scanLines.slice(i, i + 25);
      const { data, error } = await db.rpc('scan_candidates', { p_lines: part.map(({ kind, brand, name, code, size, finish }) => ({ kind, brand, name, code, size, finish })) });
      if (error || !data) throw new Error('Could not look up our products. Check your internet and try again.');
      part.forEach((l, k) => {
        l.cands = data[k] || { tiles: [], fits: [], saved: [] };
        choose(l, l.cands);
        l.choice = l.pick || 'new';
      });
      if (scanLines.length > 25) scanMsg(`Finding them in our app… ${Math.min(i + 25, scanLines.length)} of ${scanLines.length}`);
    }
    $('scan-client').value = client;
    await showScanReview();
    scanMsg('');
  } catch (e) {
    scanMsg(e.message || String(e), true);
  } finally {
    scanBusy = false;
    scanReady();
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
    $('scan-text').value = '';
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
$('scan-text').addEventListener('input', scanReady);
$('scan-thumbs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-drop]');
  if (!b || scanBusy) return;
  scanPages.splice(Number(b.dataset.drop), 1);
  showScanPages();
});
$('scan-go').addEventListener('click', readScan);
$('scan-make').addEventListener('click', makeFromScan);
