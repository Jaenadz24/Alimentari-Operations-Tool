/**
 * Db.gs — small helpers to use Google Sheets tabs as tables.
 */

let _SS = null;
let _SETTINGS = null;
const _CACHE = {};

function ss_() {
  if (_SS) return _SS;
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  _SS = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!_SS) throw new Error('Spreadsheet not found. Open the sheet and run Alimentari > Run / repair setup.');
  return _SS;
}

function sheet_(name) {
  const sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('Missing tab "' + name + '". Run Alimentari > Run / repair setup.');
  return sh;
}

function headers_(name) {
  const sh = sheet_(name);
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
}

/** Returns every non-blank row as an object keyed by header, plus _row (sheet row number). */
function readAll_(name) {
  if (_CACHE[name]) return _CACHE[name];
  const sh = sheet_(name);
  const lastRow = sh.getLastRow();
  const lastCol = sh.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return (_CACHE[name] = []);
  const values = sh.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values.shift().map(String);
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const r = values[i];
    if (r.every(c => c === '' || c === null)) continue;
    const o = { _row: i + 2 };
    headers.forEach((h, j) => { if (h) o[h] = r[j]; });
    out.push(o);
  }
  return (_CACHE[name] = out);
}

function invalidate_(name) { delete _CACHE[name]; if (name === 'Settings') _SETTINGS = null; }

function cellValue_(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string' && /^[=+@]/.test(v)) return "'" + v; // stop formula injection
  return v;
}

function appendRows_(name, objs) {
  if (!objs || !objs.length) return;
  const sh = sheet_(name);
  const h = headers_(name);
  const rows = objs.map(o => h.map(k => cellValue_(o[k])));
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, h.length).setValues(rows);
  invalidate_(name);
  // every stock in / out / adjustment goes straight into the horizontal stock ledger (Ledger.gs)
  if (name === 'Movements' && typeof ledgerOnMovements_ === 'function') ledgerOnMovements_(objs);
}

function appendRow_(name, obj) { appendRows_(name, [obj]); }

/** Deletes whole rows (bottom-up so row numbers stay valid). */
function deleteRows_(name, rowNums) {
  const sh = sheet_(name);
  rowNums.slice().sort((a, b) => b - a).forEach(r => {
    try { sh.deleteRow(r); }
    catch (e) { sh.getRange(r, 1, 1, sh.getMaxColumns()).clearContent(); }   // a sheet must keep one non-frozen row
  });
  invalidate_(name);
}

/** Adds a header column if an older sheet is missing it (so new features work without re-running setup). */
function ensureColumn_(name, col) {
  const h = headers_(name);
  if (h.indexOf(col) !== -1) return;
  sheet_(name).getRange(1, h.length + 1).setValue(col)
    .setFontWeight('bold').setBackground('#8E1F1F').setFontColor('#FBF3DF');
  invalidate_(name);
}

function updateRow_(name, rowNum, patch) {
  updateRows_(name, [{ row: rowNum, patch: patch }]);
}

/** Batch update: updates = [{row, patch}]. Reads/writes only the affected block of rows. */
function updateRows_(name, updates) {
  if (!updates || !updates.length) return;
  const sh = sheet_(name);
  const h = headers_(name);
  const rows = updates.map(u => u.row);
  const minRow = Math.min.apply(null, rows);
  const maxRow = Math.max.apply(null, rows);
  const range = sh.getRange(minRow, 1, maxRow - minRow + 1, h.length);
  const data = range.getValues();
  // keep formulas (e.g., DamagePhotos links) that the patch doesn't touch; setValues treats "=..." as a formula
  const formulas = range.getFormulas();
  formulas.forEach((row, ri) => row.forEach((f, ci) => { if (f) data[ri][ci] = f; }));
  updates.forEach(u => {
    const r = data[u.row - minRow];
    Object.keys(u.patch).forEach(k => {
      const i = h.indexOf(k);
      if (i === -1) throw new Error('Unknown column "' + k + '" in ' + name + '. Run setup to repair.');
      r[i] = cellValue_(u.patch[k]);
    });
  });
  range.setValues(data);
  invalidate_(name);
}

/* ---------- settings ---------- */

function settings_() {
  if (_SETTINGS) return _SETTINGS;
  const m = {};
  readAll_('Settings').forEach(r => { if (r.Key) m[String(r.Key).trim()] = r.Value; });
  return (_SETTINGS = m);
}

function setting_(key, def) {
  const v = settings_()[key];
  return (v === undefined || v === '' || v === null) ? def : v;
}

function setSetting_(key, value) {
  const r = readAll_('Settings').find(x => String(x.Key).trim() === key);
  if (r) updateRow_('Settings', r._row, { Value: value });
  else appendRow_('Settings', { Key: key, Value: value, Description: '' });
  _SETTINGS = null;
}

/* ---------- ids and numbering ---------- */

/** e.g. nextSeq_('SO') -> SO-2611-0001 (resets monthly). Call inside withLock_. */
function nextSeq_(prefix) {
  const props = PropertiesService.getScriptProperties();
  const ym = Utilities.formatDate(new Date(), tz_(), 'yyMM');
  const key = 'SEQ_' + prefix + '_' + ym;
  const n = Number(props.getProperty(key) || 0) + 1;
  props.setProperty(key, String(n));
  return prefix + '-' + ym + '-' + ('000' + n).slice(-4);
}

/** Document numbers kept in Settings so they can match printed booklets. Call inside withLock_. */
function nextDocNo_(settingKey, prefix) {
  const n = Math.max(1, Math.floor(num_(setting_(settingKey, 1))));
  setSetting_(settingKey, n + 1);
  return prefix + '-' + ('00000' + n).slice(-6);
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('The system is busy. Please try again in a few seconds.');
  try {
    const result = fn();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

/* ---------- value helpers ---------- */

function tz_() { return Session.getScriptTimeZone() || 'Asia/Manila'; }

function num_(v) { const n = Number(v); return isNaN(n) ? 0 : n; }

function isTrue_(v) {
  if (v === true) return true;
  const s = String(v).trim().toUpperCase();
  return s === 'TRUE' || s === 'YES' || s === 'Y' || s === '1';
}

function str_(v) { return String(v === undefined || v === null ? '' : v).trim(); }

function today_() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }

function addMonths_(d, n) { const x = new Date(d.getTime()); x.setMonth(x.getMonth() + n); return x; }

function addDays_(d, n) { const x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }

function parseDate_(s) {
  if (!s) return '';
  if (s instanceof Date) return s;
  const m = String(s).match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) throw new Error('Invalid date "' + s + '". Use YYYY-MM-DD.');
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function fmtDate_(d) { return d instanceof Date ? Utilities.formatDate(d, tz_(), 'yyyy-MM-dd') : str_(d); }

function fmtDateTime_(d) { return d instanceof Date ? Utilities.formatDate(d, tz_(), 'yyyy-MM-dd HH:mm') : str_(d); }

function fmtNice_(d) { return d instanceof Date ? Utilities.formatDate(d, tz_(), 'MMM d, yyyy') : str_(d); }

function sameDay_(a, b) { return fmtDate_(a) === fmtDate_(b); }

/** Convert Dates (and nested objects) into plain strings for the browser. */
function plain_(v) {
  if (v instanceof Date) {
    return (v.getHours() === 0 && v.getMinutes() === 0 && v.getSeconds() === 0) ? fmtDate_(v) : fmtDateTime_(v);
  }
  if (Array.isArray(v)) return v.map(plain_);
  if (v && typeof v === 'object') {
    const o = {};
    Object.keys(v).forEach(k => { o[k] = plain_(v[k]); });
    return o;
  }
  return v;
}

function parseJson_(s, def) {
  if (!s) return def;
  try { return JSON.parse(s); } catch (e) { return def; }
}

function esc_(s) {
  return str_(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function money_(n) {
  const sym = setting_('CURRENCY_SYMBOL', '₱');
  const s = (Math.round(num_(n) * 100) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sym + s;
}

/* ---------- product keys ---------- */

/** Prefix of the system reference given to products that have no item code yet. */
const INTERNAL_ID_PREFIX = 'NC-';

/**
 * How stock, orders and movements refer to a product: its item code (SKU),
 * or its InternalID (NC-0001…) while the SKU is still blank.
 */
function productKey_(p) { return str_(p.SKU) || str_(p.InternalID); }

function isInternalKey_(k) { return str_(k).toUpperCase().indexOf(INTERNAL_ID_PREFIX) === 0; }

/** The code to show people: blank for an internal reference. */
function skuLabel_(k) { return isInternalKey_(k) ? '' : str_(k); }

function productMap_() {
  const m = {};
  readAll_('Products').forEach(p => { const k = productKey_(p); if (k) m[k] = p; });
  return m;
}
