/**
 * Main.gs — web app entry point, access control and the single API router.
 */

function doGet(e) {
  const t = HtmlService.createTemplateFromFile('Index');
  t.idPass = str_(e && e.parameter && e.parameter.id);   // pass from the Alimentari Sign-in app (Auth.gs)
  return t.evaluate()
    .setTitle('Alimentari Inventory System')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/**
 * Every browser call goes through here: google.script.run.api('name', payload).
 * Returns a JSON string {ok, data} or {ok:false, error}.
 */
function api(name, payload) {
  // action -> [server function, file it lives in]. Looked up only when called,
  // so a missing file breaks only its own screens and names itself in the error.
  const routes = {
    bootstrap: ['getBootstrap_', 'Main.gs'],
    dashboard: ['getDashboard_', 'Dashboard.gs'],
    listProducts: ['listProducts_', 'Masters.gs'], saveProduct: ['saveProduct_', 'Masters.gs'],
    deleteProduct: ['deleteProduct_', 'Masters.gs'], productOptions: ['productOptions_', 'Masters.gs'],
    receivingChoices: ['receivingChoices_', 'Masters.gs'],
    suggestSkus: ['suggestSkus_', 'Masters.gs'], setProductCodes: ['setProductCodes_', 'Masters.gs'],
    linkBarcode: ['linkBarcode_', 'Masters.gs'],
    startScan: ['startScanSession_', 'Scan.gs'], scanPoll: ['scanPoll_', 'Scan.gs'],
    listClients: ['listClients_', 'Masters.gs'], saveClient: ['saveClient_', 'Masters.gs'],
    listSuppliers: ['listSuppliers_', 'Masters.gs'], saveSupplier: ['saveSupplier_', 'Masters.gs'],
    listUsers: ['listUsers_', 'Auth.gs'], saveUser: ['saveUser_', 'Auth.gs'], resetPin: ['resetPin_', 'Auth.gs'],
    unlockUser: ['unlockUser_', 'Auth.gs'], signOutUser: ['signOutUser_', 'Auth.gs'], deleteUser: ['deleteUser_', 'Auth.gs'],
    logout: ['logout_', 'Auth.gs'], googleCheck: ['googleCheck_', 'Auth.gs'], googleLogin: ['googleLogin_', 'Auth.gs'],
    bridgeLogin: ['bridgeLogin_', 'Auth.gs'],
    unlockPin: ['unlockPin_', 'Auth.gs'], setPin: ['setPin_', 'Auth.gs'], lockPin: ['lockPin_', 'Auth.gs'],
    stockSummary: ['getStockSummary_', 'Inventory.gs'],
    monthReport: ['monthReport_', 'MonthEnd.gs'], monthReportSheet: ['monthReportSheet_', 'MonthEnd.gs'], listLots: ['listLots_', 'Inventory.gs'],
    listMovements: ['listMovements_', 'Inventory.gs'],
    ledgerInfo: ['ledgerInfo_', 'Ledger.gs'], rebuildLedger: ['rebuildLedger_', 'Ledger.gs'], declareDamage: ['declareDamage_', 'Inventory.gs'],
    setAsideExpired: ['setAsideExpired_', 'Inventory.gs'], disposeSetAside: ['disposeSetAside_', 'Inventory.gs'],
    listReceiving: ['listReceiving_', 'Inventory.gs'], getReceiving: ['getReceiving_', 'Inventory.gs'],
    createReceiving: ['createReceiving_', 'Inventory.gs'], checkReceiving: ['checkReceiving_', 'Inventory.gs'], stockIn: ['stockIn_', 'Inventory.gs'],
    uploadDamagePhoto: ['uploadDamagePhoto_', 'Inventory.gs'], damageFolder: ['getDamageFolder_', 'Inventory.gs'],
    listPendingDamage: ['listPendingDamage_', 'Inventory.gs'],
    dataSummary: ['getDataSummary_', 'Admin.gs'], deleteRecord: ['deleteRecord_', 'Admin.gs'],
    adminReset: ['adminReset_', 'Admin.gs'],
    listOrders: ['listOrders_', 'Orders.gs'], getOrder: ['getOrder_', 'Orders.gs'],
    createOrder: ['createOrder_', 'Orders.gs'], orderAction: ['orderAction_', 'Orders.gs'],
    uploadProof: ['uploadProof_', 'Dispatch.gs'], dispatchTracker: ['getDispatchTracker_', 'Dispatch.gs'],
    dispatchHistory: ['dispatchHistory_', 'Dispatch.gs'],
    exportReport: ['exportReport_', 'Reports.gs'],
    listMonthEndReports: ['listMonthEndReports_', 'Reports.gs'], generateMonthEndReport: ['generateMonthEndReport_', 'Reports.gs'],
    listCounts: ['listCounts_', 'MonthEnd.gs'], getCount: ['getCount_', 'MonthEnd.gs'],
    startCount: ['startCount_', 'MonthEnd.gs'], saveCount: ['saveCount_', 'MonthEnd.gs'],
    postCount: ['postCount_', 'MonthEnd.gs'],
    listKitchen: ['listKitchen_', 'Kitchen.gs'], pullOut: ['pullOut_', 'Kitchen.gs'],
    returnPullOut: ['returnPullOut_', 'Kitchen.gs'],
    kitchenUse: ['kitchenUse_', 'Kitchen.gs'], kitchenDiscard: ['kitchenDiscard_', 'Kitchen.gs'],
    kitchenReturn: ['kitchenReturn_', 'Kitchen.gs'],
  };
  try {
    const route = routes[name];
    if (!route) throw new Error('Unknown action: ' + name);
    const fn = globalThis[route[0]];
    if (typeof fn !== 'function') {
      throw new Error('Server function ' + route[0] + ' is missing. Open ' + route[1] +
        ' in the Apps Script editor, paste its full contents from the project folder, save, then deploy a new version.');
    }
    payload = payload || {};
    _TOKEN = str_(payload.__token).toLowerCase();       // session token from the sign-in screen
    delete payload.__token;
    _VIEW_AS = str_(payload.__viewAs).toUpperCase();   // Role View preview (developer only, read-only)
    delete payload.__viewAs;
    // Every route except sign-in needs a valid session (the web app itself is open to anyone with the link).
    if (PUBLIC_API.indexOf(name) === -1) {
      const u = currentUser_();
      if (VIEW_ONLY_ROLES[u.role] && VIEW_ONLY_API.indexOf(name) === -1) {
        throw new Error('Your role (' + ROLES[u.role] + ') can only view the Dashboard, Stock on Hand and the Dispatch Tracker.');
      }
    }
    return JSON.stringify({ ok: true, data: plain_(fn(payload)) });
  } catch (err) {
    console.error('api(' + name + ') failed: ' + (err && err.stack ? err.stack : err));
    return JSON.stringify({ ok: false, error: (err && err.message) ? err.message : String(err) });
  }
}

/* ---------- access control ---------- */

let _USER = null;
let _VIEW_AS = '';

/** Routes that work without signing in. */
const PUBLIC_API = ['googleCheck', 'googleLogin', 'bridgeLogin', 'logout'];

/** True if the account's email is listed in DEVELOPER_EMAILS (Config.gs). */
function isDeveloper_(user) {
  const list = DEVELOPER_EMAILS.map(e => str_(e).toLowerCase());
  return !!user && list.indexOf(str_(user.email).toLowerCase()) !== -1;
}

/**
 * The signed-in user. When the developer previews another role (Role View),
 * role = the previewed role and preview = true: screens and buttons follow that role, and every change is blocked.
 */
function currentUser_() {
  if (_USER) return _USER;
  const real = realUser_();
  if (_VIEW_AS && _VIEW_AS !== real.role) {
    if (!isDeveloper_(real)) throw new Error('Role View is only available to the system developer.');
    if (!ROLES[_VIEW_AS]) throw new Error('Unknown role to preview: ' + _VIEW_AS);
    _USER = Object.assign({}, real, { role: _VIEW_AS, realRole: real.role, preview: true });
    return _USER;
  }
  _USER = real;
  return _USER;
}

/** The signed-in account, from this request's session token (see Auth.gs). */
function realUser_() {
  const s = session_();
  if (!s) throw new Error(SESSION_EXPIRED + ' Please sign in.');
  const row = accountForSession_(s);
  if (!row || !isTrue_(row.Active)) throw new Error(SESSION_EXPIRED + ' This Google account no longer has access. Ask the Admin.');
  const role = str_(row.Role).toUpperCase();
  if (!ROLES[role]) throw new Error('Your role "' + row.Role + '" is not valid. Ask the Admin to fix it on Users & Roles.');
  const email = str_(row.Email).toLowerCase();
  return {
    key: accountKey_(row),
    username: '',
    email: email,                      // shown in "Recorded by", "Checked by", etc.
    name: str_(row.Name) || email,
    role: role, realRole: role, preview: false,
    pinRole: hasPinRole_(role),
    hasPin: !!str_(row.PinHash),
    pinUnlocked: pinUnlocked_(s, row),
    via: 'google',
  };
}

function can_(user, perm) {
  if (SUPER_ROLES.indexOf(user.role) !== -1 && NO_SUPER_PERMS.indexOf(perm) === -1) return true;
  const allowed = PERMISSIONS[perm];
  return !!allowed && allowed.indexOf(user.role) !== -1;
}

function require_(perm) {
  const u = currentUser_();
  if (u.preview) {
    throw new Error('Role View is read-only. You are previewing as ' + ROLES[u.role] +
      (can_(u, perm) ? ' (this role CAN do this step).' : ' (this role CANNOT do this step).') +
      ' Exit Role View to make changes.');
  }
  if (!can_(u, perm)) throw new Error('Your role (' + (ROLES[u.role] || u.role) + ') is not allowed to do this.');
  if (PIN_PERMS.indexOf(perm) !== -1) requirePin_(u);   // sensitive step: needs the person's PIN (Auth.gs)
  return u;
}

/** Read-only access check (works in Role View, unlike require_ which blocks every change there). */
function requireView_(perm) {
  return currentUser_();   // everyone who is signed in can view every page; actions still follow the role
}

/** Passes if the user holds ANY of the permissions (still read-only in Role View). */
function requireAny_(perms) {
  const u = currentUser_();
  const ok = perms.find(p => can_(u, p));
  return require_(ok || perms[0]);
}

/* ---------- bootstrap ---------- */

function getBootstrap_() {
  const u = currentUser_();
  return {
    user: u,
    roleLabel: ROLES[u.role],
    realRoleLabel: ROLES[u.realRole],
    preview: !!u.preview,
    isDeveloper: isDeveloper_(u),
    perms: Object.keys(PERMISSIONS).filter(p => can_(u, p)),
    pages: VIEW_ONLY_ROLES[u.role] || null,   // null = all pages (subject to perms)
    viewOnlyRoles: VIEW_ONLY_ROLES,
    permRoles: PERMISSIONS,
    pinPerms: PIN_PERMS,
    pinRoles: PIN_ROLES,
    pinMinutes: num_(setting_('PIN_UNLOCK_MINUTES', 15)),
    permLabels: isDeveloper_(u) ? PERMISSION_LABELS : {},
    superRoles: SUPER_ROLES,
    noSuperPerms: NO_SUPER_PERMS,
    roles: ROLES,
    flow: ORDER_FLOW,
    nextAction: NEXT_ACTION,
    settings: {
      company: setting_('COMPANY_NAME', 'Alimentari'),
      currency: setting_('CURRENCY_SYMBOL', '₱'),
      nearExpiryMonths: num_(setting_('NEAR_EXPIRY_MONTHS', 3)),
      leadDays: num_(setting_('ORDER_LEAD_DAYS', 3)),
      lowStockQty: num_(setting_('LOW_STOCK_QTY', 30)),
      damagedDisclaimer: typeof damagedDisclaimer_ === 'function' ? damagedDisclaimer_() : '',
      maxDeliveries: num_(setting_('MAX_DELIVERIES_PER_DAY', 10)),
      vatRate: num_(setting_('VAT_RATE', 12)),
      vatInclusive: isTrue_(setting_('PRICES_VAT_INCLUSIVE', true)),
    },
    logo: logoDataUri_(),
    units: typeof unitsForClient_ === 'function' ? unitsForClient_() : null,   // measurement library (Units.gs)
    today: fmtDate_(today_()),
    version: APP.version,
  };
}

/** Logo from Settings > LOGO_FILE_ID, cached for 6 hours. */
function logoDataUri_() {
  const id = str_(setting_('LOGO_FILE_ID', ''));
  if (!id) return '';
  const cache = CacheService.getScriptCache();
  const key = 'logo_' + id;
  const hit = cache.get(key);
  if (hit) return hit;
  try {
    const blob = DriveApp.getFileById(id).getBlob();
    const uri = 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
    if (uri.length < 95000) cache.put(key, uri, 21600);
    return uri;
  } catch (e) {
    console.warn('Logo could not be loaded: ' + e.message);
    return '';
  }
}

/* ---------- Drive helpers ---------- */

function folder_(settingKey) {
  const id = str_(setting_(settingKey, ''));
  if (!id) throw new Error('Drive folder not set (' + settingKey + '). Run Alimentari > Run / repair setup.');
  return DriveApp.getFolderById(id);
}

function subFolder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function shareFile_(file) {
  const mode = str_(setting_('FILE_SHARING', 'DOMAIN')).toUpperCase();
  try {
    if (mode === 'DOMAIN') file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW);
    else if (mode === 'ANYONE') file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (e) {
    console.warn('Could not set sharing (' + mode + '): ' + e.message);
  }
}

function trashByUrl_(url) {
  const m = str_(url).match(/[-\w]{25,}/);
  if (!m) return;
  try { DriveApp.getFileById(m[0]).setTrashed(true); } catch (e) { /* already gone */ }
}
