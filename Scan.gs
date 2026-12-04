/**
 * Scan.gs — live camera scanning through the external scanner page (GitHub Pages).
 *
 * Google blocks the live camera inside Apps Script pages, so the app opens the scanner page
 * (Settings > SCANNER_URL) in a new tab. That page sends each scanned code here (doPost) and,
 * when the browser allows it, straight to the app tab as well. The app collects the codes with
 * scanPoll_ and adds them to the form exactly like a scan made inside the app.
 *
 * Codes live only in the script cache for a short time; nothing is written to the sheets here.
 */

const DEFAULT_SCANNER_URL = 'https://jaenadz24.github.io/Alimentari-Scanner/';
const SCAN_TTL_SECONDS = 7200;        // a scanning session lasts up to 2 hours
const SCAN_MAX_CODES = 400;           // per session (older codes drop off; the app has collected them by then)

function scanCacheKey_(sid) { return 'scan_' + sid; }

/** App: start a scanning session for the signed-in user. Returns the link details for the scanner page. */
function startScanSession_() {
  const u = currentUser_();
  const sid = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 40).toLowerCase();
  CacheService.getScriptCache().put(scanCacheKey_(sid), JSON.stringify({ user: u.key, codes: [] }), SCAN_TTL_SECONDS);
  return {
    sid: sid,
    api: str_(setting_('WEBAPP_URL', '')) || ScriptApp.getService().getUrl(),
    scannerUrl: str_(setting_('SCANNER_URL', DEFAULT_SCANNER_URL)),
  };
}

/** App: codes received for this session after scan number `after`. */
function scanPoll_(p) {
  const u = currentUser_();
  const raw = CacheService.getScriptCache().get(scanCacheKey_(str_(p.sid)));
  if (!raw) return { alive: false, codes: [] };
  const s = JSON.parse(raw);
  if (s.user !== u.key) throw new Error('This scanning session belongs to another user.');
  const after = num_(p.after);
  return { alive: true, codes: s.codes.filter(c => c.n > after) };
}

/** Scanner page: receives one scanned code. Public (the page has no sign-in); the session id is the key. */
function doPost(e) {
  let out;
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = scanReceive_(body);
  } catch (err) {
    out = { ok: false, error: (err && err.message) ? err.message : String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function scanReceive_(b) {
  const sid = str_(b.sid).toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(sid)) throw new Error('Not linked to the app. Open the scanner from the app (Scan button).');
  const cache = CacheService.getScriptCache();
  const key = scanCacheKey_(sid);
  const raw = cache.get(key);
  if (!raw) return { ok: false, expired: true, error: 'This scanning session has ended. Close this tab and tap Scan again in the app.' };
  if (b.ping) return { ok: true, ping: true };

  const code = str_(b.code).replace(/\s+/g, '').slice(0, 80);
  const n = Math.floor(num_(b.n));
  if (!code || n < 1) throw new Error('No code received.');
  const s = JSON.parse(raw);
  if (!s.codes.some(c => c.n === n)) {          // a retry of the same scan is ignored
    s.codes.push({ n: n, code: code });
    if (s.codes.length > SCAN_MAX_CODES) s.codes = s.codes.slice(-SCAN_MAX_CODES);
    cache.put(key, JSON.stringify(s), SCAN_TTL_SECONDS);
  }
  const name = productNameForCode_(code);
  return { ok: true, n: n, known: !!name, name: name || '' };
}

/* ---------- product lookup for the scanner page's feedback ---------- */

function scanNormKeys_(code) {
  const c = str_(code).toUpperCase().replace(/\s+/g, '');
  if (!c) return [];
  const keys = [c];
  if (/^\d+$/.test(c)) { const z = c.replace(/^0+/, ''); if (z && z !== c) keys.push(z); }   // UPC-A = EAN-13 with a leading 0
  return keys;
}

/** Product name for a barcode / item code / supplier code (index cached for 5 minutes). */
function productNameForCode_(code) {
  const cache = CacheService.getScriptCache();
  let idx = null;
  const hit = cache.get('scan_index');
  if (hit) { try { idx = JSON.parse(hit); } catch (e) { idx = null; } }
  if (!idx) {
    idx = { b: {}, c: {} };
    readAll_('Products').forEach(p => {
      const name = str_(p.Name);
      if (!name) return;
      str_(p.Barcode).split(/[,;|\n]+/).forEach(bc => scanNormKeys_(bc).forEach(k => { if (!idx.b[k]) idx.b[k] = name; }));
      [p.SKU, p.InternalID, p.SupplierCode].forEach(c => { const k = str_(c).toUpperCase(); if (k && !idx.c[k]) idx.c[k] = name; });
    });
    try { cache.put('scan_index', JSON.stringify(idx), 300); } catch (e) { /* too big to cache: rebuilt next time */ }
  }
  const keys = scanNormKeys_(code);
  for (let i = 0; i < keys.length; i++) if (idx.b[keys[i]]) return idx.b[keys[i]];
  return keys.length ? (idx.c[keys[0]] || '') : '';
}
