/**
 * Auth.gs — Google sign-in, and personal PINs for Admin / OM / GM.
 *
 * Only Google accounts listed as Active on the Users tab can sign in. The app learns who the visitor is in one of two ways:
 *  1. Directly from Google: works for the script owner and for accounts in the owner's Google Workspace domain.
 *  2. Through the small "Alimentari Sign-in" web app (folder signin-app/). It runs as the visitor, reads their Google
 *     email and sends them back here with a signed pass (?id=…) that expires in 5 minutes and works once. Needed for
 *     personal @gmail.com accounts, because Google hides their email from this app.
 * Sessions are random tokens kept in Script Properties; they expire after SESSION_HOURS without use.
 *
 * Sensitive steps (PIN_PERMS in Config.gs) also need the person's own PIN, entered once per PIN_UNLOCK_MINUTES.
 * Admin, OM and GM create their PIN the first time it is asked for. PINs are never stored, only a salted,
 * repeated HMAC-SHA256 hash (Users tab, PinHash / PinSalt).
 */

const AUTH = {
  rounds: 300,          // hashing rounds (stored with each hash, so this can be raised later)
  maxFails: 5,          // wrong PINs in a row before the PIN is locked
  lockMinutes: 15,
  touchMinutes: 10,     // how often an active session's expiry is pushed forward
};

/** Columns the Users tab needs (added automatically to older sheets). */
const ACCOUNT_COLUMNS = ['PinHash', 'PinSalt', 'LastLoginAt', 'CreatedBy'];

/** Errors starting with these tell the browser what to show. */
const SESSION_EXPIRED = 'SESSION_EXPIRED:';
const PIN_REQUIRED = 'PIN_REQUIRED:';
const PIN_SETUP = 'PIN_SETUP:';

const SESSION_PREFIX = 'SESS_';
const SESSION_VERSION = 2;          // sessions from the old username/password sign-in are not accepted
let _TOKEN = '';
let _SESSION = null;

function ensureAccountColumns_() { ACCOUNT_COLUMNS.forEach(c => ensureColumn_('Users', c)); }

/* ---------- hashing (PINs) ---------- */

function newSalt_() { return 's' + Utilities.getUuid().replace(/-/g, ''); }

function hashSecret_(secret, salt, rounds) {
  rounds = rounds || AUTH.rounds;
  const key = Utilities.newBlob(salt).getBytes();
  let h = Utilities.computeHmacSha256Signature(Utilities.newBlob(String(secret)).getBytes(), key);
  for (let i = 1; i < rounds; i++) h = Utilities.computeHmacSha256Signature(h, key);
  return 'v1$' + rounds + '$' + Utilities.base64Encode(h);
}

function checkPin_(row, pin) {
  const stored = str_(row.PinHash), salt = str_(row.PinSalt);
  if (!stored || !salt || !pin) return false;
  const parts = stored.split('$');
  return hashSecret_(pin, salt, parts[0] === 'v1' ? Number(parts[1]) : AUTH.rounds) === stored;
}

function validatePin_(pin) {
  pin = str_(pin);
  if (!/^\d{4,6}$/.test(pin)) throw new Error('A PIN is 4 to 6 digits.');
  if (/^(\d)\1+$/.test(pin) || '0123456789'.indexOf(pin) !== -1 || '9876543210'.indexOf(pin) !== -1) {
    throw new Error('That PIN is too easy to guess (like 1111 or 1234). Choose another.');
  }
  return pin;
}

function pinPatch_(pin) {
  const salt = newSalt_();
  return { PinSalt: salt, PinHash: hashSecret_(pin, salt) };
}

function hasPinRole_(role) { return PIN_ROLES.indexOf(str_(role).toUpperCase()) !== -1; }

/* ---------- sessions ---------- */

function sessionMs_() { return Math.max(1, num_(setting_('SESSION_HOURS', 12))) * 3600000; }
function pinMs_() { return Math.max(1, num_(setting_('PIN_UNLOCK_MINUTES', 15))) * 60000; }

function validToken_(t) { return /^[a-f0-9]{64}$/.test(str_(t)); }

/** Creates a session for an account row and returns its token. Call inside withLock_. */
function startSession_(row) {
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
  const now = Date.now();
  const sess = { v: SESSION_VERSION, e: str_(row.Email).toLowerCase(), x: now + sessionMs_(), t: now, p: 0, ps: '' };
  PropertiesService.getScriptProperties().setProperty(SESSION_PREFIX + token, JSON.stringify(sess));
  try { updateRow_('Users', row._row, { LastLoginAt: new Date() }); } catch (e) { console.warn('LastLoginAt not saved: ' + e.message); }
  if (Math.random() < 0.2) cleanupSessions_();
  return token;
}

function saveSession_(s) {
  if (validToken_(_TOKEN)) PropertiesService.getScriptProperties().setProperty(SESSION_PREFIX + _TOKEN, JSON.stringify(s));
  _SESSION = s;
}

/** Removes expired sessions and sessions from the old sign-in. */
function cleanupSessions_() {
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  const now = Date.now();
  Object.keys(all).forEach(k => {
    if (k.indexOf(SESSION_PREFIX) !== 0) return;
    const s = parseJson_(all[k], null);
    if (!s || s.v !== SESSION_VERSION || !(s.x > now)) props.deleteProperty(k);
  });
}

/** The session for this request's token, or null. Keeps an active session alive. */
function session_() {
  if (_SESSION) return _SESSION;
  if (!validToken_(_TOKEN)) return null;
  const props = PropertiesService.getScriptProperties();
  const key = SESSION_PREFIX + _TOKEN;
  const s = parseJson_(props.getProperty(key), null);
  const now = Date.now();
  if (!s || s.v !== SESSION_VERSION || !s.e || !(s.x > now)) {
    if (s) props.deleteProperty(key);
    return null;
  }
  if (now - num_(s.t) > AUTH.touchMinutes * 60000) {
    s.t = now;
    s.x = now + sessionMs_();
    props.setProperty(key, JSON.stringify(s));
  }
  return (_SESSION = s);
}

function accountByEmail_(email) {
  email = str_(email).toLowerCase();
  if (!email) return null;
  return readAll_('Users').find(r => str_(r.Email).toLowerCase() === email) || null;
}

/** The Users row a session belongs to. */
function accountForSession_(s) { return s ? accountByEmail_(s.e) : null; }

/** Identity key for each Users row (email; older rows without one fall back to their username). */
function accountKey_(r) { return str_(r.Email).toLowerCase() || str_(r.Username).toLowerCase(); }

/** True if this session has its PIN entered (and the PIN hasn't been changed or reset since). */
function pinUnlocked_(s, row) { return !!s && !!row && num_(s.p) > Date.now() && s.ps === str_(row.PinSalt) && !!str_(row.PinHash); }

/* ---------- sign-in (public routes: no session needed) ---------- */

/** The visitor's Google email, when Google shares it with this app (owner / same Workspace domain only). */
function googleEmail_() {
  try { return str_(Session.getActiveUser().getEmail()).toLowerCase(); } catch (e) { return ''; }
}

function activeAccount_(email) {
  const row = accountByEmail_(email);
  return row && isTrue_(row.Active) ? row : null;
}

/** What the sign-in screen can offer: direct "Continue as …" and/or the Sign-in app link. */
function googleCheck_() {
  const row = activeAccount_(googleEmail_());
  return { email: row ? str_(row.Email).toLowerCase() : '', signInUrl: str_(setting_('SIGNIN_URL', '')) };
}

function googleLogin_() {
  const row = activeAccount_(googleEmail_());
  if (!row) return { token: '' };
  return withLock_(() => ({ token: startSession_(row) }));
}

/** Signs in with the pass from the Sign-in app: base64url(JSON {e, x, n}) + '.' + base64url(HMAC-SHA256). */
function bridgeLogin_(p) {
  const secret = PropertiesService.getScriptProperties().getProperty('ID_BRIDGE_SECRET');
  if (!secret) throw new Error('Google sign-in is not set up yet. The Admin needs to run setupGoogleSignIn (see SETUP_GUIDE.md).');
  const parts = str_(p.id).split('.');
  if (parts.length !== 2) throw new Error('This sign-in link is not valid. Please sign in again.');
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(parts[0], secret));
  if (sig !== parts[1]) throw new Error('This sign-in link is not valid. Please sign in again.');
  let data = null;
  try { data = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString()); } catch (e) { data = null; }
  if (!data || !data.e || !data.n) throw new Error('This sign-in link is not valid. Please sign in again.');
  if (!(num_(data.x) > Date.now())) throw new Error('This sign-in link has expired. Please sign in again.');
  const cache = CacheService.getScriptCache();
  const used = 'IDPASS_' + data.n;
  if (cache.get(used)) throw new Error('This sign-in link was already used. Please sign in again.');
  cache.put(used, '1', 900);
  const email = str_(data.e).toLowerCase();
  const row = activeAccount_(email);
  if (!row) throw new Error(email + ' does not have access to Alimentari. Ask the Admin to add it on Users & Roles.');
  return withLock_(() => ({ token: startSession_(row), email: email }));
}

function logout_() {
  if (validToken_(_TOKEN)) PropertiesService.getScriptProperties().deleteProperty(SESSION_PREFIX + _TOKEN);
  _SESSION = null;
  return { signedOut: true };
}

/* ---------- PIN (Admin / OM / GM) ---------- */

/**
 * Stops unless the signed-in person has entered their PIN recently. Call for every PIN_PERMS step
 * (require_ does this automatically) and for the PIN-locked pages. Each use keeps the unlock alive.
 */
function requirePin_(u) {
  u = u || currentUser_();
  if (!hasPinRole_(u.role)) throw new Error('This step needs the PIN of an Admin, Operations Manager, General Manager or Sales Manager.');
  const s = session_();
  const row = accountForSession_(s);
  if (!row) throw new Error(SESSION_EXPIRED + ' Please sign in again.');
  if (!pinUnlocked_(s, row)) {
    throw new Error(str_(row.PinHash) ? PIN_REQUIRED + ' Enter your PIN to continue.' : PIN_SETUP + ' Create your PIN to continue.');
  }
  if (num_(s.p) - Date.now() < pinMs_() / 2) { s.p = Date.now() + pinMs_(); saveSession_(s); }
  return u;
}

function pinFailKey_(email) { return 'PINFAIL_' + str_(email).toLowerCase(); }

function checkPinOrCount_(row, pin) {
  const cache = CacheService.getScriptCache();
  const key = pinFailKey_(row.Email);
  const fails = num_(cache.get(key));
  if (fails >= AUTH.maxFails) throw new Error('Too many wrong PINs. Wait ' + AUTH.lockMinutes + ' minutes, or ask the Admin to unlock it.');
  if (!checkPin_(row, str_(pin))) {
    cache.put(key, String(fails + 1), AUTH.lockMinutes * 60);
    const left = AUTH.maxFails - fails - 1;
    throw new Error('Wrong PIN.' + (left > 0 ? ' ' + left + ' tr' + (left === 1 ? 'y' : 'ies') + ' left.' : ' The PIN is now locked for ' + AUTH.lockMinutes + ' minutes.'));
  }
  cache.remove(key);
}

function myPinRow_() {
  const u = currentUser_();
  if (u.preview) throw new Error('Exit Role View first.');
  if (!hasPinRole_(u.realRole)) throw new Error('Only Admin, Operations Manager, General Manager and Sales Manager have a PIN.');
  ensureAccountColumns_();
  const s = session_();
  const row = accountForSession_(s);
  if (!row) throw new Error(SESSION_EXPIRED + ' Please sign in again.');
  return { s: s, row: row };
}

function markUnlocked_(s, salt) {
  s.p = Date.now() + pinMs_();
  s.ps = salt;
  saveSession_(s);
  return { until: s.p };
}

/** Enter PIN: unlocks PIN steps for PIN_UNLOCK_MINUTES. */
function unlockPin_(p) {
  const m = myPinRow_();
  if (!str_(m.row.PinHash)) throw new Error('You have no PIN yet. Close this and try again to create one.');
  checkPinOrCount_(m.row, p.pin);
  return markUnlocked_(m.s, str_(m.row.PinSalt));
}

/** Create your PIN (first time), or change it (needs the current PIN). Also unlocks. */
function setPin_(p) {
  const m = myPinRow_();
  const pin = validatePin_(p.pin);
  return withLock_(() => {
    const row = accountForSession_(m.s);
    if (str_(row.PinHash)) checkPinOrCount_(row, p.current);
    const patch = pinPatch_(pin);
    updateRow_('Users', row._row, patch);
    return markUnlocked_(m.s, patch.PinSalt);
  });
}

/** Lock now: PIN steps need the PIN again. */
function lockPin_() {
  const s = session_();
  if (s) { s.p = 0; saveSession_(s); }
  return { locked: true };
}

/* ---------- account management (Users & Roles page: Admin / OM / GM with PIN) ---------- */

function isActiveAdmin_(r) { return isTrue_(r.Active) && str_(r.Role).toUpperCase() === 'ADMIN' && !!str_(r.Email); }
function otherActiveAdmin_(rows, row) { return rows.some(r => r !== row && isActiveAdmin_(r)); }

/** Live sessions per email. */
function sessionCounts_() {
  const all = PropertiesService.getScriptProperties().getProperties();
  const now = Date.now(), out = {};
  Object.keys(all).forEach(k => {
    if (k.indexOf(SESSION_PREFIX) !== 0) return;
    const s = parseJson_(all[k], null);
    if (!s || s.v !== SESSION_VERSION || !(s.x > now)) return;
    out[s.e] = (out[s.e] || 0) + 1;
  });
  return out;
}

/** Ends every session of one account. Returns how many were ended. */
function endSessions_(row) {
  const email = str_(row.Email).toLowerCase();
  if (!email) return 0;
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  let n = 0;
  Object.keys(all).forEach(k => {
    if (k.indexOf(SESSION_PREFIX) !== 0) return;
    const s = parseJson_(all[k], null);
    if (s && s.e === email) { props.deleteProperty(k); n++; }
  });
  return n;
}

function accountByKey_(key) {
  const row = readAll_('Users').find(r => accountKey_(r) === str_(key).toLowerCase());
  if (!row) throw new Error('Account not found. Refresh the page and try again.');
  return row;
}

function listUsers_() {
  const me = requirePin_();   // read-only, so it also works in Role View
  ensureAccountColumns_();
  const users = readAll_('Users');
  const emails = users.map(u => str_(u.Email).toLowerCase()).filter(String);
  const fails = emails.length ? CacheService.getScriptCache().getAll(emails.map(pinFailKey_)) : {};
  const sessions = sessionCounts_();
  return users.map(u => {
    const email = str_(u.Email).toLowerCase();
    return {
      Key: accountKey_(u), Email: email, Name: str_(u.Name) || email, LegacyUsername: email ? '' : str_(u.Username),
      Role: str_(u.Role).toUpperCase(), Active: isTrue_(u.Active),
      PinRole: hasPinRole_(u.Role), HasPin: !!str_(u.PinHash),
      PinLocked: !!email && num_(fails[pinFailKey_(email)]) >= AUTH.maxFails,
      Sessions: sessions[email] || 0,
      LastLoginAt: u.LastLoginAt || '', CreatedAt: u.CreatedAt || '', CreatedBy: str_(u.CreatedBy),
      IsMe: accountKey_(u) === me.key,
    };
  });
}

/** Adds or edits an account. p = {Key (existing row, blank = new), Email, Name, Role, Active}. */
function saveUser_(p) {
  const me = require_('users.edit');
  ensureAccountColumns_();
  const email = str_(p.Email).toLowerCase();
  const role = str_(p.Role).toUpperCase();
  const active = p.Active === undefined ? true : !!p.Active;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter the person\'s Google account email.');
  if (!ROLES[role]) throw new Error('Choose a valid role.');

  return withLock_(() => {
    const rows = readAll_('Users');
    const key = str_(p.Key).toLowerCase();
    const existing = key ? rows.find(r => accountKey_(r) === key) : null;
    if (key && !existing) throw new Error('Account not found. Refresh the page and try again.');
    if (rows.some(r => r !== existing && str_(r.Email).toLowerCase() === email)) throw new Error(email + ' already has an account.');
    if (existing && accountKey_(existing) === me.key && (!active || role !== me.role || email !== me.email)) {
      throw new Error('You cannot change your own email or role, or deactivate yourself. Ask another Admin.');
    }
    if (existing && isActiveAdmin_(existing) && (role !== 'ADMIN' || !active) && !otherActiveAdmin_(rows, existing)) {
      throw new Error('This is the last active Admin account. Make another account Admin first.');
    }
    const rec = { Email: email, Name: str_(p.Name) || email, Role: role, Active: active };
    if (existing) {
      // a new email means a different Google account: end its sessions and clear its PIN
      if (str_(existing.Email).toLowerCase() !== email) { endSessions_(existing); Object.assign(rec, { PinHash: '', PinSalt: '' }); }
      if (!active) endSessions_(existing);
      updateRow_('Users', existing._row, rec);
    } else {
      appendRow_('Users', Object.assign(rec, { CreatedAt: new Date(), CreatedBy: me.email }));
    }
    return { Key: email, created: !existing };
  });
}

/** Clears someone's PIN: they create a new one the next time it is asked for. */
function resetPin_(p) {
  const me = require_('users.edit');
  return withLock_(() => {
    const row = accountByKey_(p.key);
    if (accountKey_(row) === me.key) throw new Error('To change your own PIN, use My account > Change PIN.');
    updateRow_('Users', row._row, { PinHash: '', PinSalt: '' });
    CacheService.getScriptCache().remove(pinFailKey_(row.Email));
    audit_(me, 'PIN reset', 'user', accountKey_(row), 'PIN cleared; they create a new one at next use');
    return { Key: accountKey_(row) };
  });
}

/** Clears the "too many wrong PINs" lock. */
function unlockUser_(p) {
  const me = require_('users.edit');
  const row = accountByKey_(p.key);
  CacheService.getScriptCache().remove(pinFailKey_(row.Email));
  audit_(me, 'PIN unlocked', 'user', accountKey_(row), 'Wrong-PIN lock cleared');
  return { Key: accountKey_(row) };
}

/** Signs an account out on every device. */
function signOutUser_(p) {
  const me = require_('users.edit');
  const row = accountByKey_(p.key);
  if (accountKey_(row) === me.key) throw new Error('To sign yourself out, use My account > Sign out.');
  const n = withLock_(() => endSessions_(row));
  audit_(me, 'Signed out', 'user', accountKey_(row), n + ' session(s) ended');
  return { count: n };
}

/** Removes an account (records it made keep the name/email they were saved with). */
function deleteUser_(p) {
  const me = require_('users.edit');
  return withLock_(() => {
    const rows = readAll_('Users');
    const row = accountByKey_(p.key);
    if (accountKey_(row) === me.key) throw new Error('You cannot delete your own account. Ask another Admin.');
    if (isActiveAdmin_(row) && !otherActiveAdmin_(rows, row)) throw new Error('This is the last active Admin account and cannot be deleted.');
    const key = accountKey_(row);
    endSessions_(row);
    deleteRows_('Users', [row._row]);
    audit_(me, 'Deleted', 'user', key, (str_(row.Name) || key) + ' (' + (ROLES[str_(row.Role).toUpperCase()] || row.Role) + ') account deleted');
    return { Key: key };
  });
}

/* ---------- owner-only (Google Sheet menu / Apps Script editor) ---------- */

/**
 * Blocks sheet-menu / editor functions from being called through the public web app.
 * In the web app, the visitor (active user) is not the owner (effective user), or is blank.
 */
function ownerOnly_() {
  const active = str_(Session.getActiveUser().getEmail()).toLowerCase();
  const effective = str_(Session.getEffectiveUser().getEmail()).toLowerCase();
  if (!active || active !== effective) {
    throw new Error('This can only be run from the Google Sheet menu or the Apps Script editor.');
  }
}

function alertOrLog_(title, msg) {
  console.log(title + ': ' + msg);
  try { SpreadsheetApp.getUi().alert(title, msg, SpreadsheetApp.getUi().ButtonSet.OK); } catch (e) { /* run from the editor: see the log */ }
}

/**
 * One-time setup for Google sign-in (run from the Apps Script editor or Alimentari > Set up Google sign-in).
 * Creates the shared secret for the Sign-in app and adds the SIGNIN_URL / PIN_UNLOCK_MINUTES rows to Settings.
 * The secret is shown in the log: paste it into signin-app/Code.gs (SECRET).
 */
function setupGoogleSignIn() {
  ownerOnly_();
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('ID_BRIDGE_SECRET');
  if (!secret) {
    secret = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('ID_BRIDGE_SECRET', secret);
  }
  const sh = sheet_('Settings');
  const keys = sh.getDataRange().getValues().map(r => str_(r[0]));
  const add = DEFAULT_SETTINGS.filter(s => ['SIGNIN_URL', 'PIN_UNLOCK_MINUTES'].indexOf(s[0]) !== -1 && keys.indexOf(s[0]) === -1);
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, 3).setValues(add);
  invalidate_('Settings');
  cleanupSessions_();   // everyone signed in with the old username/password is signed out
  alertOrLog_('Google sign-in',
    'Secret for the Sign-in app (paste into signin-app/Code.gs, SECRET):\n\n' + secret +
    '\n\nThen deploy the Sign-in app and paste its web app URL into Settings > SIGNIN_URL.');
  return secret;
}

/**
 * Adds or updates Google accounts from the Apps Script editor (for first setup, or if nobody can get in).
 * Fill ACCOUNTS_TO_ADD, choose addAccountsFromEditor and press Run. Existing emails get the role / name and are set Active.
 */
const ACCOUNTS_TO_ADD = [
  { email: 'baltar.johnmaynard@gmail.com', name: 'Jae', role: 'ADMIN' },
];

function addAccountsFromEditor() {
  ownerOnly_();
  ensureAccountColumns_();
  const lines = withLock_(() => ACCOUNTS_TO_ADD.map(a => {
    const email = str_(a.email).toLowerCase(), role = str_(a.role).toUpperCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return 'Skipped "' + a.email + '": not an email.';
    if (!ROLES[role]) return 'Skipped ' + email + ': unknown role "' + a.role + '".';
    const row = accountByEmail_(email);
    const rec = { Email: email, Name: str_(a.name) || (row && str_(row.Name)) || email, Role: role, Active: true };
    if (row) { updateRow_('Users', row._row, rec); return 'Updated ' + email + ' (' + ROLES[role] + ').'; }
    appendRow_('Users', Object.assign(rec, { CreatedAt: new Date(), CreatedBy: 'Apps Script editor' }));
    return 'Added ' + email + ' (' + ROLES[role] + ').';
  }));
  alertOrLog_('Accounts', lines.join('\n'));
  return lines;
}
