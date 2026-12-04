/**
 * Ledger.gs — the horizontal stock ledger, kept in its own Google Spreadsheet ("Alimentari Stock Ledger").
 *
 * One tab per month ("Ledger 2026-11"):
 *   rows    = products
 *   left    = SKU, product, category, unit, opening, the month's totals and closing (live formulas)
 *   across  = each DAY (merged header) and under it ONE COLUMN PER MOVEMENT that day:
 *             stock in (supplier + RCV no.) first, then stock out (client + SO no.),
 *             then returns, damaged / expired, count adjustments and disposals.
 *
 * Written LIVE: every time the app saves a movement (stock in, stock out, return, damage, count…), the quantities go
 * straight into the ledger: into that day's column for the delivery / order (added if new), on the product's row.
 * The totals and Closing are formulas, so they update by themselves.
 *
 * The real record stays in the Movements tab. "Rebuild stock ledger" redraws a month from it (a repair tool,
 * e.g. after editing Movements by hand). If a live write ever fails, the 5-minute background timer rebuilds that month.
 *
 * Layout (hidden helpers make live writing possible):
 *   column A = product key (hidden) · column O = spacer (hidden) · row 7 = movement column key (hidden)
 */

const LEDGER_TITLE = 'Alimentari Stock Ledger';
const LEDGER_MARK = 'LEDGER-V3';             // in A7: tells live writing the tab has this layout (older tabs are redrawn)
// 1 title, 2 note, 3 day, 4 reference (RCV / SO no.), 5 supplier / client, 6 movement type, 7 key (hidden)
// Within a day, columns are grouped per reference: e.g. RCV-2611-0001 = STOCK IN + DMG ON ARRIVAL side by side.
const LEDGER_HEAD_ROWS = 7;
const LEDGER_TYPE_ROW = 6;
const LEDGER_FIRST_ROW = 8;
const LC = {                                 // ledger columns
  KEY: 1, SKU: 2, NAME: 3, CAT: 4, UNIT: 5, OPEN: 6, IN: 7, OUT: 8, RET: 9, DMG: 10, ADJ: 11,
  CLOSE: 12, ARRIVAL: 13, DISPOSED: 14, SPACER: 15, FIRST_MOVE: 16,
};
const LEDGER_FIXED = ['Key', 'SKU', 'Product', 'Category', 'Unit', 'Opening',
  'Stock In', 'Delivered + Kitchen', 'Returns', 'Damaged / Expired', 'Count Adj.', 'Closing', 'Dmg on Arrival', 'Disposed', ''];
const LEDGER_MAROON = '#8E1F1F';

/**
 * How each movement type shows. group = order inside a day. field = which quantity is shown
 * (Qty = sellable stock, SetAsideQty = damaged / expired stock kept apart). signed = show + / -.
 */
const LEDGER_KINDS = {
  STOCK_IN: { label: 'STOCK IN', group: 1, field: 'Qty', bg: '#DCEFD9', fg: '#1E6B2A' },
  STOCK_OUT: { label: 'DELIVERED', group: 2, field: 'Qty', bg: '#F6DCD3', fg: '#8E1F1F' },
  RETURN: { label: 'RETURN', group: 3, field: 'Qty', bg: '#DCE8F5', fg: '#1F4E8E' },
  DAMAGED: { label: 'DAMAGED', group: 4, field: 'Qty', bg: '#FBEBC8', fg: '#8A5A00' },
  EXPIRED: { label: 'EXPIRED', group: 4, field: 'Qty', bg: '#FBEBC8', fg: '#8A5A00' },
  RECEIVED_DAMAGED: { label: 'DMG ON ARRIVAL', group: 4, field: 'SetAsideQty', bg: '#FBEBC8', fg: '#8A5A00' },
  COUNT_ADJUST: { label: 'COUNT ADJ.', group: 5, field: 'Qty', signed: true, bg: '#E8E2F3', fg: '#4B2E83' },
  DISPOSED: { label: 'DISPOSED', group: 6, field: 'SetAsideQty', bg: '#E6E6E6', fg: '#444444' },
  // damaged stock sold as-is (Orders.gs) and damaged stock back from a cancelled order: set-aside quantities
  DAMAGED_SALE: { label: 'DMG SOLD', group: 6, field: 'SetAsideQty', bg: '#F6DCD3', fg: '#8E1F1F' },
  DAMAGED_RETURN: { label: 'DMG RETURN', group: 6, field: 'SetAsideQty', bg: '#E6E6E6', fg: '#444444' },
  // Kitchen pull-outs (Kitchen.gs): sealed units only. Opened leftovers (g / ml) are not part of the unit ledger.
  KITCHEN_OUT: { label: 'KITCHEN PULL-OUT', group: 2, field: 'Qty', bg: '#F3E0D2', fg: '#8E1F1F' },
  KITCHEN_RETURN: { label: 'KITCHEN RET.', group: 3, field: 'Qty', bg: '#DCE8F5', fg: '#1F4E8E' },
  OPENED_OUT: { skip: true }, OPENED_IN: { skip: true }, OPENED_DISCARD: { skip: true },
};
const LEDGER_OTHER = { label: 'OTHER', group: 9, field: 'Qty', signed: true, bg: '#EEEEEE', fg: '#333333' };

function ledgerKind_(type) { return LEDGER_KINDS[type] || LEDGER_OTHER; }

/** Column key "day|group|TYPE|ref|party" -> parts. refId groups columns: the reference, or the type when there is none. */
function ledgerParseKey_(k) {
  const p = String(k).split('|');
  return { day: p[0] || '', group: Number(p[1]) || 0, type: p[2] || '', ref: p[3] || '', party: p[4] || '', refId: p[3] || ('~' + (p[2] || '')) };
}

/**
 * Column order: by day; inside a day, one block per reference (RCV / SO no.), blocks ordered by their main
 * movement (stock in before stock out…), then by reference; inside a block, by movement type.
 */
function ledgerComparator_(allKeys) {
  const rank = {};
  allKeys.forEach(k => {
    const p = ledgerParseKey_(k);
    const id = p.day + '|' + p.refId;
    rank[id] = Math.min(rank[id] === undefined ? 99 : rank[id], p.group);
  });
  return (a, b) => {
    const x = ledgerParseKey_(a), y = ledgerParseKey_(b);
    return x.day.localeCompare(y.day) ||
      (rank[x.day + '|' + x.refId] - rank[y.day + '|' + y.refId]) ||
      x.refId.localeCompare(y.refId) || (x.group - y.group) || x.type.localeCompare(y.type);
  };
}
function ledgerTabName_(ym) { return 'Ledger ' + ym; }
function colLetter_(c) { let s = ''; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = (c - m - 1) / 26; } return s; }

/* ---------- the ledger spreadsheet ---------- */

/**
 * Folder for the ledger file: Settings > LEDGER_FOLDER_ID if filled in, otherwise the app's
 * "Alimentari Inventory Files" folder (ROOT_FOLDER_ID, created next to the main spreadsheet by setup).
 */
function ledgerFolder_() {
  const id = str_(setting_('LEDGER_FOLDER_ID', ''));
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { console.warn('LEDGER_FOLDER_ID not found (' + id + '): using Alimentari Inventory Files.'); }
  }
  try {
    ensureFolders_(ss_());                       // makes sure "Alimentari Inventory Files" exists (Setup.gs)
    return DriveApp.getFolderById(str_(setting_('ROOT_FOLDER_ID', '')));
  } catch (e) {
    console.warn('App folder not available (' + e.message + '): using the database folder.');
    const parents = DriveApp.getFileById(ss_().getId()).getParents();
    return parents.hasNext() ? parents.next() : null;
  }
}

let _LEDGER_BOOK = null;

/** Opens the ledger spreadsheet, creating it (in "Alimentari Inventory Files") the first time. */
function ledgerBook_() {
  if (_LEDGER_BOOK) return _LEDGER_BOOK;
  const id = str_(setting_('LEDGER_SPREADSHEET_ID', ''));
  if (id) {
    try {
      const existing = SpreadsheetApp.openById(id);
      ledgerAbout_(existing);          // a file made by hand: turn its empty "Sheet1" into the About tab
      return (_LEDGER_BOOK = existing);
    } catch (e) { console.warn('Ledger spreadsheet not found (' + id + '), creating a new one.'); }
  }
  const book = SpreadsheetApp.create(LEDGER_TITLE);
  const file = DriveApp.getFileById(book.getId());
  try {
    const folder = ledgerFolder_();
    if (folder) file.moveTo(folder);
  } catch (e) { console.warn('Could not move the ledger into the folder: ' + e.message); }
  shareFile_(file);
  ledgerAbout_(book);
  setSetting_('LEDGER_SPREADSHEET_ID', book.getId());
  return (_LEDGER_BOOK = book);
}

/** Writes the About tab once (reusing an empty first tab such as "Sheet1"). */
function ledgerAbout_(book) {
  if (book.getSheetByName('About')) return;
  let about = book.getSheets().find(s => s.getLastRow() === 0 && s.getName().indexOf('Ledger ') !== 0);
  if (about) about.setName('About');
  else about = book.insertSheet('About');
  about.getRange(1, 1, 6, 1).setValues([
    [LEDGER_TITLE],
    ['One tab per month. Products down the rows; each day across, with one column per movement that day.'],
    ['Green = stock in (supplier), red = delivered (client) / kitchen pull-out, blue = returns, amber = damaged / expired, purple = count adjustments, grey = disposed.'],
    ['Opening = closing of the month before. Closing = sellable stock (damaged / expired stock is kept apart).'],
    ['Filled in live by the inventory app as stock moves. Do not edit by hand: correct stock in the app.'],
    ['Database: ' + ss_().getUrl()],
  ]);
  about.getRange(1, 1).setFontSize(16).setFontWeight('bold').setFontColor(LEDGER_MAROON);
  about.setColumnWidth(1, 900);
}

/* ---------- shared pieces ---------- */

/** Who the movement was with: supplier for stock in, client for stock out / returns, count type for adjustments. */
function ledgerParty_(m, rcv, ord) {
  const ref = str_(m.RefID);
  switch (m.Type) {
    case 'STOCK_IN': return str_(m.Notes) || rcv[ref] || '';
    case 'RECEIVED_DAMAGED': return rcv[ref] || '';
    case 'STOCK_OUT': return str_(m.Notes) || ord[ref] || '';
    case 'RETURN': return ord[ref] || '';
    case 'COUNT_ADJUST': return str_(m.RefType);
    case 'DAMAGED': case 'EXPIRED': case 'DISPOSED': return 'Warehouse';
    case 'DAMAGED_SALE': case 'DAMAGED_RETURN': return ord[ref] || '';
    default: return str_(m.Type);
  }
}

function ledgerLookups_() {
  const rcv = {}, ord = {};
  try { readAll_('Receiving').forEach(r => { rcv[str_(r.ReceivingID)] = str_(r.Supplier); }); } catch (e) { /* tab missing */ }
  try { readAll_('Orders').forEach(o => { ord[str_(o.OrderID)] = str_(o.ClientName); }); } catch (e) { /* tab missing */ }
  return { rcv: rcv, ord: ord };
}

/** Groups movements into ledger columns: one per day + type + reference + supplier / client. */
function ledgerColumns_(moves, lk) {
  const tz = tz_();
  const cols = {}, list = [];
  moves.forEach(m => {
    const key = str_(m.SKU).toUpperCase();
    const ts = m.Timestamp instanceof Date ? m.Timestamp : new Date(m.Timestamp || Date.now());
    if (!key || isNaN(ts.getTime())) return;
    const kind = ledgerKind_(m.Type);
    if (kind.skip) return;   // opened-stock moves (g / ml) don't belong in the unit ledger
    const day = Utilities.formatDate(ts, tz, 'yyyy-MM-dd');
    const party = ledgerParty_(m, lk.rcv, lk.ord);
    const ref = str_(m.RefID);
    const ck = [day, kind.group, str_(m.Type), ref, party].join('|');
    let c = cols[ck];
    if (!c) {
      c = cols[ck] = { ck: ck, day: day, date: ts, ts: ts.getTime(), type: str_(m.Type), kind: kind, party: party, ref: ref, qty: {}, names: {} };
      list.push(c);
    }
    c.qty[key] = (c.qty[key] || 0) + num_(m[kind.field]);
    c.names[key] = str_(m.ProductName);
  });
  const cmp = ledgerComparator_(list.map(c => c.ck));
  list.sort((a, b) => cmp(a.ck, b.ck) || a.ts - b.ts);
  return list;
}

/** Value shown in a movement cell: + / - for adjustments, otherwise the plain quantity. */
function ledgerShow_(kind, v) { return kind.signed ? v : Math.abs(v); }

/** Live formulas for one product row: month totals from the movement columns, and Closing. */
function ledgerFormulas_(r) {
  const hdr = '$' + colLetter_(LC.SPACER) + '$' + LEDGER_TYPE_ROW + ':$' + LEDGER_TYPE_ROW;   // movement type row
  const row = '$' + colLetter_(LC.SPACER) + r + ':' + r;
  const s = label => 'SUMIF(' + hdr + ',"' + label + '",' + row + ')';
  const blankZero = x => '=IF(' + x + '=0,"",' + x + ')';
  const n = c => 'N(' + colLetter_(c) + r + ')';
  return [
    blankZero(s('STOCK IN')),
    blankZero(s('DELIVERED') + '+' + s('KITCHEN PULL-OUT') + '+' + s('STOCK OUT') + '+' + s('KITCHEN OUT')),   // old labels: months made before the rename
    blankZero(s('RETURN') + '+' + s('KITCHEN RET.')),
    blankZero(s('DAMAGED') + '+' + s('EXPIRED')),
    blankZero(s('COUNT ADJ.') + '+' + s('OTHER')),
    '=' + colLetter_(LC.OPEN) + r + '+' + n(LC.IN) + '-' + n(LC.OUT) + '+' + n(LC.RET) + '-' + n(LC.DMG) + '+' + n(LC.ADJ),
    blankZero(s('DMG ON ARRIVAL')),
    blankZero(s('DISPOSED') + '+' + s('DMG SOLD') + '-' + s('DMG RETURN')),   // set-aside stock leaving (disposed or sold as-is)
  ];
}

/** Header cells (rows 3–7) and formats for one movement column. */
function ledgerStyleColumn_(sh, col, c, lastRow) {
  const tz = tz_();
  sh.showColumns(col);                         // a column inserted next to the hidden spacer could inherit "hidden"
  sh.getRange(3, col, 5, 1).setNumberFormat('@').setValues([
    [Utilities.formatDate(c.date, tz, 'EEE, MMM d')], [c.ref], [c.party], [c.kind.label], [c.ck]]);
  sh.getRange(3, col).setBackground(LEDGER_MAROON).setFontColor('#FBF3DF').setFontWeight('bold');
  sh.getRange(4, col, 3, 1).setBackground(c.kind.bg).setFontColor(c.kind.fg).setFontWeight('normal');
  sh.getRange(4, col).setFontWeight('bold');                 // reference
  sh.getRange(LEDGER_TYPE_ROW, col).setFontWeight('bold');   // movement type
  sh.getRange(3, col, 4, 1).setWrap(true).setVerticalAlignment('middle').setHorizontalAlignment('center').setFontSize(9);
  if (lastRow >= LEDGER_FIRST_ROW) {
    sh.getRange(LEDGER_FIRST_ROW, col, lastRow - LEDGER_FIRST_ROW + 1, 1)
      .setNumberFormat('General').setHorizontalAlignment('center').setBackground(null).setFontWeight('normal');
  }
  sh.setColumnWidth(col, 92);
}

/**
 * One reference = one block: merges its reference (row 4) and supplier / client (row 5) across its columns,
 * and draws a thin line before the block. keys = row-7 keys from column P on.
 */
function ledgerFixGroup_(sh, keys, day, refId, lastRow) {
  const idx = keys.map((k, i) => { const p = ledgerParseKey_(k); return p.day === day && p.refId === refId ? i : -1; }).filter(i => i !== -1);
  if (!idx.length) return;
  const c0 = LC.FIRST_MOVE + idx[0];
  const n = idx[idx.length - 1] - idx[0] + 1;
  [4, 5].forEach(r => {
    const rg = sh.getRange(r, c0, 1, n);
    rg.breakApart();
    if (n > 1) rg.merge();
  });
  sh.getRange(4, c0, Math.max(1, lastRow - 3), n)
    .setBorder(null, true, null, true, false, null, '#B9A98F', SpreadsheetApp.BorderStyle.SOLID);
}

/** Merges one day's header across its columns and draws the line before it. keys = row-7 keys from column P on. */
function ledgerFixDay_(sh, keys, day, dayLabel, lastRow) {
  const idx = keys.map((k, i) => (k.split('|')[0] === day ? i : -1)).filter(i => i !== -1);
  if (!idx.length) return;
  const c0 = LC.FIRST_MOVE + idx[0];
  const n = idx[idx.length - 1] - idx[0] + 1;
  const head = sh.getRange(3, c0, 1, n);
  head.breakApart();
  sh.getRange(3, c0).setValue(dayLabel);
  if (n > 1) head.merge();
  sh.getRange(3, c0, Math.max(1, lastRow - 2), n)      // left edge only: the lines between reference blocks stay
    .setBorder(null, true, null, null, null, null, LEDGER_MAROON, SpreadsheetApp.BorderStyle.SOLID_MEDIUM);
}

/* ---------- full build of one month (first movement of a month, or "Rebuild") ---------- */

/** (Re)draws the tab "Ledger yyyy-MM" from Movements. Returns a short summary. */
function buildLedger_(ym) {
  const mm = str_(ym).match(/^(\d{4})-(\d{1,2})$/);
  if (!mm) throw new Error('Month must look like 2026-11.');
  const y = Number(mm[1]), mo = Number(mm[2]);
  ym = y + '-' + ('0' + mo).slice(-2);
  const start = new Date(y, mo - 1, 1);
  const end = new Date(y, mo, 1);
  const tz = tz_();

  // 1) Movements: before the month -> opening; inside the month -> columns
  const opening = {}, names = {}, inMonth = [];
  readAll_('Movements').forEach(m => {
    const ts = m.Timestamp instanceof Date ? m.Timestamp : new Date(m.Timestamp);
    const key = str_(m.SKU).toUpperCase();
    if (!key || isNaN(ts.getTime())) return;
    if (!names[key]) names[key] = str_(m.ProductName);
    if (ts < start) opening[key] = (opening[key] || 0) + num_(m.Qty);
    else if (ts < end) inMonth.push(m);
  });
  const colList = ledgerColumns_(inMonth, ledgerLookups_());

  // 2) Rows: active products, plus any product that moved or still has stock (even if inactive / deleted)
  const rows = [], seen = {};
  readAll_('Products').forEach(p => {
    const key = productKey_(p).toUpperCase();
    if (!key || seen[key]) return;
    const moved = colList.some(c => c.qty[key] !== undefined);
    if (!isTrue_(p.Active) && !moved && !opening[key]) return;
    seen[key] = true;
    rows.push({ key: key, sku: skuLabel_(productKey_(p)), name: str_(p.Name), cat: str_(p.Category), unit: str_(p.Unit) });
  });
  Object.keys(names).forEach(key => {
    if (seen[key] || (!opening[key] && !colList.some(c => c.qty[key] !== undefined))) return;
    seen[key] = true;
    rows.push({ key: key, sku: skuLabel_(key), name: names[key] + ' (not in Products)', cat: '', unit: '' });
  });
  rows.sort((a, b) => a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name));

  // 3) Header values (rows 1–7)
  const nFixed = LEDGER_FIXED.length;                 // A..O
  const width = nFixed + colList.length;
  const blank = () => new Array(width).fill('');
  const head = [blank(), blank(), blank(), blank(), blank(), blank(), blank()];
  head[0][LC.SKU - 1] = 'STOCK LEDGER — ' + Utilities.formatDate(start, tz, 'MMMM yyyy');   // column A is hidden
  head[1][LC.SKU - 1] = 'Updated live by the inventory app (redrawn ' + fmtDateTime_(new Date()) + '). Do not edit: correct stock in the app. ' +
    'Closing = sellable stock; damaged / expired stock is kept apart.' + (colList.length ? '' : '   No movements yet this month.');
  head[2][LC.SKU - 1] = 'Products ↓   ·   Days and movements →';
  head[2][LC.OPEN - 1] = 'MONTH SUMMARY';
  LEDGER_FIXED.forEach((h, i) => { head[5][i] = h; });
  head[6][LC.KEY - 1] = LEDGER_MARK;
  colList.forEach((c, i) => {
    const j = nFixed + i;
    head[2][j] = Utilities.formatDate(c.date, tz, 'EEE, MMM d');
    head[3][j] = c.ref;              // row 4: reference (merged per block)
    head[4][j] = c.party;            // row 5: supplier / client (merged per block)
    head[5][j] = c.kind.label;       // row 6: movement type (the totals formulas read this row)
    head[6][j] = c.ck;
  });

  // 4) Write (redraws the whole tab)
  const book = ledgerBook_();
  const tabName = ledgerTabName_(ym);
  let sh = book.getSheetByName(tabName);
  if (!sh) sh = book.insertSheet(tabName, 0);                  // newest month first
  else {
    sh.getDataRange().breakApart();
    sh.clear();
    sh.setFrozenRows(0); sh.setFrozenColumns(0);
    sh.showColumns(1, sh.getMaxColumns());
    sh.showRows(1, sh.getMaxRows());
  }
  const lastRow = LEDGER_HEAD_ROWS + rows.length;
  if (sh.getMaxColumns() < width + 1) sh.insertColumnsAfter(sh.getMaxColumns(), width + 1 - sh.getMaxColumns());
  if (sh.getMaxRows() < lastRow + 1) sh.insertRowsAfter(sh.getMaxRows(), lastRow + 1 - sh.getMaxRows());
  sh.getRange(1, 1, LEDGER_HEAD_ROWS, width).setNumberFormat('@').setValues(head);

  if (rows.length) {
    // key, SKU, product, category, unit as text (keeps codes like 00123)
    sh.getRange(LEDGER_FIRST_ROW, 1, rows.length, 5).setNumberFormat('@')
      .setValues(rows.map(r => [r.key, r.sku, cellValue_(r.name), cellValue_(r.cat), cellValue_(r.unit)]));
    sh.getRange(LEDGER_FIRST_ROW, LC.OPEN, rows.length, 1).setNumberFormat('General')
      .setValues(rows.map(r => [opening[r.key] || 0]));
    sh.getRange(LEDGER_FIRST_ROW, LC.IN, rows.length, LC.DISPOSED - LC.IN + 1).setNumberFormat('General')
      .setFormulas(rows.map((r, i) => ledgerFormulas_(LEDGER_FIRST_ROW + i)));
    if (colList.length) {
      sh.getRange(LEDGER_FIRST_ROW, LC.FIRST_MOVE, rows.length, colList.length).setNumberFormat('General')
        .setValues(rows.map(r => colList.map(c => (c.qty[r.key] === undefined ? '' : ledgerShow_(c.kind, c.qty[r.key])))));
    }
    sh.getRange(LEDGER_FIRST_ROW, LC.OPEN, rows.length, width - LC.OPEN + 1).setHorizontalAlignment('center');
    sh.getRange(LEDGER_FIRST_ROW, LC.OPEN, rows.length, LC.DISPOSED - LC.OPEN + 1).setBackground('#FCF9F2');
    sh.getRange(LEDGER_FIRST_ROW, LC.CLOSE, rows.length, 1).setFontWeight('bold').setBackground('#FFF4D6');
  }

  // 5) Header formats
  const hb = [], hf = [], hw = [];
  for (let r = 0; r < 4; r++) {                     // rows 3..6
    const b = [], f = [], w = [];
    for (let j = 0; j < width; j++) {
      const c = colList[j - nFixed];
      if (j < nFixed) { b.push(r === 3 ? LEDGER_MAROON : '#F3EAD7'); f.push(r === 3 ? '#FBF3DF' : '#5A4A3A'); w.push('bold'); }
      else if (r === 0) { b.push(LEDGER_MAROON); f.push('#FBF3DF'); w.push('bold'); }
      else { b.push(c.kind.bg); f.push(c.kind.fg); w.push(r === 1 || r === 3 ? 'bold' : 'normal'); }
    }
    hb.push(b); hf.push(f); hw.push(w);
  }
  sh.getRange(3, 1, 4, width).setBackgrounds(hb).setFontColors(hf).setFontWeights(hw)
    .setWrap(true).setVerticalAlignment('middle').setHorizontalAlignment('center').setFontSize(9);
  // merges must not cross the frozen line (columns A–C frozen)
  sh.getRange(3, LC.SKU, 3, 2).merge().setHorizontalAlignment('left').setFontSize(10);
  sh.getRange(3, LC.CAT, 3, 2).merge();
  sh.getRange(3, LC.OPEN, 3, LC.DISPOSED - LC.OPEN + 1).merge().setFontSize(10);

  // one block per reference (merged reference + supplier / client), then day headers on top, line between days
  const keys = colList.map(c => c.ck);
  const doneGroups = {}, doneDays = {};
  colList.forEach(c => {
    const g = c.day + '|' + ledgerParseKey_(c.ck).refId;
    if (doneGroups[g]) return;
    doneGroups[g] = true;
    ledgerFixGroup_(sh, keys, c.day, ledgerParseKey_(c.ck).refId, lastRow);
  });
  colList.forEach(c => {
    if (doneDays[c.day]) return;
    doneDays[c.day] = true;
    ledgerFixDay_(sh, keys, c.day, Utilities.formatDate(c.date, tz, 'EEE, MMM d'), lastRow);
  });
  if (colList.length) {
    sh.getRange(3, LC.FIRST_MOVE, Math.max(1, lastRow - 2), 1)
      .setBorder(null, true, null, null, null, null, LEDGER_MAROON, SpreadsheetApp.BorderStyle.SOLID_THICK);
  }

  sh.getRange(1, LC.SKU).setFontSize(15).setFontWeight('bold').setFontColor(LEDGER_MAROON);
  sh.getRange(2, LC.SKU).setFontSize(9).setFontColor('#7A6E66');
  sh.setFrozenRows(LEDGER_HEAD_ROWS);
  sh.setFrozenColumns(LC.NAME);
  sh.setColumnWidth(LC.SKU, 105); sh.setColumnWidth(LC.NAME, 280); sh.setColumnWidth(LC.CAT, 130); sh.setColumnWidth(LC.UNIT, 50);
  sh.setColumnWidths(LC.OPEN, LC.DISPOSED - LC.OPEN + 1, 78);
  if (colList.length) sh.setColumnWidths(LC.FIRST_MOVE, colList.length, 92);
  sh.setRowHeights(4, 3, 30);
  sh.hideColumns(LC.KEY);
  sh.hideColumns(LC.SPACER);
  sh.hideRows(LEDGER_HEAD_ROWS);
  return tabName + ': ' + rows.length + ' product(s), ' + colList.length + ' movement column(s).';
}

/* ---------- live writing (every movement the app saves) ---------- */

/**
 * Called by appendRows_ whenever the app adds rows to Movements: writes them straight into the ledger.
 * Never breaks the stock action itself: if the ledger can't be written, the month is queued for the
 * background rebuild instead.
 */
function ledgerOnMovements_(moves) {
  try {
    ledgerRecord_(moves);
  } catch (e) {
    console.warn('Ledger live write failed, queued for rebuild: ' + e.message);
    markLedgerDirty_(moves);
  }
}

function ledgerRecord_(moves) {
  const tz = tz_();
  const byMonth = {};
  (moves || []).forEach(m => {
    const ts = m.Timestamp instanceof Date ? m.Timestamp : new Date();
    const ym = Utilities.formatDate(ts, tz, 'yyyy-MM');
    (byMonth[ym] = byMonth[ym] || []).push(m);
  });
  Object.keys(byMonth).forEach(ym => {
    const sh = ledgerBook_().getSheetByName(ledgerTabName_(ym));
    // first movement of the month (or a tab in the old layout): draw the month; it already includes these movements
    if (!sh || str_(sh.getRange(LEDGER_HEAD_ROWS, LC.KEY).getValue()) !== LEDGER_MARK) { buildLedger_(ym); return; }
    ledgerAddMoves_(sh, byMonth[ym]);
  });
}

/** Adds movements to an existing month tab: finds or inserts the movement's column and adds the quantities. */
function ledgerAddMoves_(sh, moves) {
  const tz = tz_();
  const list = ledgerColumns_(moves, ledgerLookups_());
  if (!list.length) return;

  // product rows by key (column A)
  let lastRow = Math.max(sh.getLastRow(), LEDGER_HEAD_ROWS);
  const rowOf = {};
  if (lastRow >= LEDGER_FIRST_ROW) {
    sh.getRange(LEDGER_FIRST_ROW, LC.KEY, lastRow - LEDGER_FIRST_ROW + 1, 1).getValues()
      .forEach((r, i) => { const k = str_(r[0]).toUpperCase(); if (k) rowOf[k] = LEDGER_FIRST_ROW + i; });
  }
  // a product not on the tab yet (added after the month was drawn): new row at the bottom, with its formulas
  const prods = {};
  readAll_('Products').forEach(p => { const k = productKey_(p).toUpperCase(); if (k) prods[k] = p; });
  list.forEach(c => Object.keys(c.qty).forEach(k => {
    if (rowOf[k]) return;
    lastRow++;
    if (sh.getMaxRows() < lastRow) sh.insertRowsAfter(sh.getMaxRows(), lastRow - sh.getMaxRows());
    const p = prods[k];
    sh.getRange(lastRow, 1, 1, 5).setNumberFormat('@').setValues([[k, skuLabel_(p ? productKey_(p) : k),
      cellValue_(p ? str_(p.Name) : c.names[k] + ' (not in Products)'), cellValue_(p ? str_(p.Category) : ''), cellValue_(p ? str_(p.Unit) : '')]]);
    sh.getRange(lastRow, LC.OPEN).setNumberFormat('General').setValue(0);
    sh.getRange(lastRow, LC.IN, 1, LC.DISPOSED - LC.IN + 1).setFormulas([ledgerFormulas_(lastRow)]);
    sh.getRange(lastRow, LC.OPEN, 1, LC.DISPOSED - LC.OPEN + 1).setBackground('#FCF9F2').setHorizontalAlignment('center');
    sh.getRange(lastRow, LC.CLOSE).setFontWeight('bold').setBackground('#FFF4D6');
    rowOf[k] = lastRow;
  }));

  list.forEach(c => {
    // current movement columns (row-7 keys from column P on)
    const lastCol = sh.getLastColumn();
    const n = Math.max(0, lastCol - LC.SPACER);
    const keys = n ? sh.getRange(LEDGER_HEAD_ROWS, LC.FIRST_MOVE, 1, n).getValues()[0].map(str_) : [];
    let col;
    const idx = keys.indexOf(c.ck);
    if (idx !== -1) {
      col = LC.FIRST_MOVE + idx;                       // same delivery / order already has a column today
    } else {
      // new column: inside its reference's block (e.g. DMG ON ARRIVAL right after that delivery's STOCK IN),
      // blocks ordered stock in before stock out…, later days after
      const cmp = ledgerComparator_(keys.concat([c.ck]));
      const pos = keys.findIndex(k => cmp(k, c.ck) > 0);
      // unmerge this day's header rows first (inserting into a merged block would split it); re-merged below
      const dayIdx = keys.map((k, i) => (ledgerParseKey_(k).day === c.day ? i : -1)).filter(i => i !== -1);
      if (dayIdx.length) sh.getRange(3, LC.FIRST_MOVE + dayIdx[0], 3, dayIdx[dayIdx.length - 1] - dayIdx[0] + 1).breakApart();
      if (pos === -1) {
        col = LC.FIRST_MOVE + keys.length;
        sh.insertColumnAfter(col - 1);
        keys.push(c.ck);
      } else {
        col = LC.FIRST_MOVE + pos;
        sh.insertColumnBefore(col);
        keys.splice(pos, 0, c.ck);
      }
      ledgerStyleColumn_(sh, col, c, lastRow);
      // re-merge every reference block of this day, then the day header
      const refIds = {};
      keys.forEach(k => { const p = ledgerParseKey_(k); if (p.day === c.day) refIds[p.refId] = true; });
      Object.keys(refIds).forEach(id => ledgerFixGroup_(sh, keys, c.day, id, lastRow));
      ledgerFixDay_(sh, keys, c.day, Utilities.formatDate(c.date, tz, 'EEE, MMM d'), lastRow);
      sh.getRange(3, LC.FIRST_MOVE, Math.max(1, lastRow - 2), 1)
        .setBorder(null, true, null, null, null, null, LEDGER_MAROON, SpreadsheetApp.BorderStyle.SOLID_THICK);
    }
    // add the quantities on each product's row
    const rng = sh.getRange(LEDGER_FIRST_ROW, col, lastRow - LEDGER_FIRST_ROW + 1, 1);
    const vals = rng.getValues();
    Object.keys(c.qty).forEach(k => {
      const i = rowOf[k] - LEDGER_FIRST_ROW;
      const v = num_(vals[i][0]) + ledgerShow_(c.kind, c.qty[k]);
      vals[i][0] = v === 0 ? '' : v;
    });
    rng.setValues(vals);
  });
  sh.getRange(2, LC.SKU).setValue('Updated live by the inventory app (last movement ' + fmtDateTime_(new Date()) + '). ' +
    'Do not edit: correct stock in the app. Closing = sellable stock; damaged / expired stock is kept apart.');
}

/* ---------- backup: rebuild a month if a live write failed ---------- */

/** Remembers the month(s) whose live write failed; the background timer rebuilds them. */
function markLedgerDirty_(moves) {
  try {
    const props = PropertiesService.getScriptProperties();
    const months = parseJson_(props.getProperty('LEDGER_DIRTY'), []);
    (moves || []).forEach(m => {
      const ts = m.Timestamp instanceof Date ? m.Timestamp : new Date();
      const ym = Utilities.formatDate(ts, tz_(), 'yyyy-MM');
      if (months.indexOf(ym) === -1) months.push(ym);
    });
    props.setProperty('LEDGER_DIRTY', JSON.stringify(months));
  } catch (e) {
    console.warn('Ledger rebuild not queued: ' + e.message + ' (use Rebuild stock ledger).');
  }
}

/** Timer target (every 5 minutes): rebuilds months whose live write failed. Does nothing otherwise. */
function rebuildDirtyLedgers() {
  const props = PropertiesService.getScriptProperties();
  const months = parseJson_(props.getProperty('LEDGER_DIRTY'), []);
  if (!months.length) return;
  props.deleteProperty('LEDGER_DIRTY');
  months.forEach(ym => {
    try { buildLedger_(ym); } catch (e) {
      console.error('Ledger ' + ym + ' failed: ' + e.message);
      markLedgerDirty_([{ Timestamp: new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)) - 1, 1) }]);   // try again next run
    }
  });
}

/**
 * Installs the backup timer (one, every 5 minutes). Run from the sheet menu (setup / rebuild), where Google
 * can ask the owner for the timer permission. Safe to run again: it replaces any older ledger timers.
 */
function installLedgerTimer_() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'rebuildDirtyLedgers')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('rebuildDirtyLedgers').timeBased().everyMinutes(5).create();
}

function thisMonth_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM'); }

/* ---------- app (Stock Movements page) ---------- */

function ledgerInfo_() {
  requireView_('inventory.view');
  const id = str_(setting_('LEDGER_SPREADSHEET_ID', ''));
  return { url: id ? 'https://docs.google.com/spreadsheets/d/' + id + '/edit' : '', month: thisMonth_() };
}

function rebuildLedger_(p) {
  require_('inventory.view');
  const msg = buildLedger_(str_(p && p.month) || thisMonth_());
  return { message: msg, url: ledgerInfo_().url };
}

/* ---------- sheet menu ---------- */

function rebuildLedgerThisMonth() {
  ownerOnly_();
  _SS = SpreadsheetApp.getActiveSpreadsheet();
  installLedgerTimer_();                 // make sure the backup timer is on
  const msg = buildLedger_(thisMonth_());
  SpreadsheetApp.getUi().alert('Stock ledger rebuilt', msg + '\n\n' + ledgerBook_().getUrl(), SpreadsheetApp.getUi().ButtonSet.OK);
}

function rebuildLedgerForMonth() {
  ownerOnly_();
  _SS = SpreadsheetApp.getActiveSpreadsheet();
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('Rebuild stock ledger', 'Month to rebuild (e.g. 2026-10):', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  ui.alert('Stock ledger rebuilt', buildLedger_(r.getResponseText().trim()) + '\n\n' + ledgerBook_().getUrl(), ui.ButtonSet.OK);
}
