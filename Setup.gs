/**
 * Setup.gs — creates tabs, settings, Drive folders and the first Admin user.
 * Safe to run again any time ("repair"): it never deletes data.
 */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Alimentari')
    .addItem('Run / repair setup', 'setupSystem')
    .addItem('Import pricelist into Products…', 'importPricelist')
    .addItem('Load sample products & clients', 'loadSampleData')
    .addItem('Load demo stock movements only…', 'loadDemoMovements')
    .addItem('Load demo data (dashboard testing)…', 'loadDemoData')
    .addItem('Remove demo data…', 'removeDemoData')
    .addItem('Refresh damage photo links', 'refreshDamagePhotoLinks')
    .addItem('Rebuild stock ledger (this month)', 'rebuildLedgerThisMonth')
    .addItem('Rebuild stock ledger for a month…', 'rebuildLedgerForMonth')
    .addSeparator()
    .addItem('Show hidden tabs', 'showHiddenTabs')
    .addItem('Hide technical tabs', 'hideTechnicalTabsMenu')
    .addSeparator()
    .addItem('Set up Google sign-in', 'setupGoogleSignIn')
    .addItem('Turn on daily late-delivery email', 'installLateDeliveryAlerts')
    .addItem('Send late-delivery email now', 'sendLateDeliveryAlertNow')
    .addItem('Turn on automatic end-of-month report', 'installMonthEndReports')
    .addItem('Make last month\'s end-of-month report now', 'makeLastMonthReportNow')
    .addSeparator()
    .addItem('Show web app link', 'showWebAppUrl')
    .addSeparator()
    .addItem('Clear test data (keep products)…', 'clearTestData')
    .addItem('Reset ALL data incl. products (start fresh)…', 'resetSystemData')
    .addToUi();
}

/* ---------- reset (start fresh after testing) ---------- */

const RESET_TABS = ['Lots', 'Receiving', 'ReceivingLines', 'Movements', 'Orders', 'OrderLines',
  'Counts', 'CountLines', 'PullOuts', 'PullOutLines', 'KitchenStock', 'KitchenLog'];
const RESET_MASTER_TABS = ['Products', 'Clients', 'Suppliers', 'Locations'];

/** Sheet menu: asks the user to type RESET, then clears everything except Settings and Users. */
function resetSystemData() {
  ownerOnly_();
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('Reset ALL data',
    'This will:\n' +
    '• clear stock lots, incoming stock, movements, orders, counts, products and clients\n' +
    '• restart numbering (SO / RCV / LOT IDs and DR / SI / Quotation numbers)\n' +
    '• move generated PDFs, delivery proofs and damage photos to Google Drive Trash (restorable for 30 days)\n\n' +
    'Settings and Users are kept. Spreadsheet changes can be undone with File > Version history.\n\n' +
    'Type RESET to continue.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK || r.getResponseText().trim() !== 'RESET') {
    ui.alert('Nothing was changed.');
    return;
  }
  ui.alert('Reset complete', resetSystemData_(true), ui.ButtonSet.OK);
}

/**
 * Sheet menu: clears test data but KEEPS Products (and Users, Settings, Clients):
 * deliveries, stock lots, movements, orders, counts, suppliers, locations, the stock ledger's month tabs,
 * generated documents and photos (to Drive Trash); numbering restarts. Asks the user to type CLEAR.
 */
function clearTestData() {
  ownerOnly_();
  _SS = SpreadsheetApp.getActiveSpreadsheet();
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('Clear test data (keep products)',
    'This will clear:\n' +
    '• incoming stocks, stock lots, stock movements, orders and counts\n' +
    '• the Suppliers and Locations lists\n' +
    '• the stock ledger\'s month tabs\n' +
    '• generated PDFs, delivery proofs and damage photos (to Drive Trash, restorable for 30 days)\n' +
    'and restart numbering (RCV / LOT / SO, DR / SI / Quotation).\n\n' +
    'Products, Clients, Users and Settings are kept. Sheet changes can be undone with File > Version history.\n\n' +
    'Type CLEAR to continue.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK || r.getResponseText().trim().toUpperCase() !== 'CLEAR') {
    ui.alert('Nothing was changed.');
    return;
  }
  const msg = resetSystemData_(false);
  let lists = 0;
  ['Suppliers', 'Locations'].forEach(name => {
    const sh = _SS.getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return;
    lists += sh.getLastRow() - 1;
    sh.getRange(2, 1, sh.getMaxRows() - 1, sh.getMaxColumns()).clearContent();
    invalidate_(name);
  });
  ui.alert('Test data cleared', msg.replace(', Suppliers and Locations', '') + '\n' + lists + ' supplier / location row(s) cleared.', ui.ButtonSet.OK);
}

/** Clears transactions (and Products / Clients when includeMasters). Used by the sheet menu and the Data Management page. */
function resetSystemData_(includeMasters) {
  const ss = ss_();
  return withLock_(() => {
    let rows = 0;
    RESET_TABS.concat(includeMasters ? RESET_MASTER_TABS : []).forEach(name => {
      const sh = ss.getSheetByName(name);
      if (!sh) return;
      const last = sh.getLastRow();
      if (last > 1) {
        rows += last - 1;
        sh.getRange(2, 1, sh.getMaxRows() - 1, sh.getMaxColumns()).clearContent();
      }
      invalidate_(name);
    });

    ['QUOTE_NEXT_NO', 'DR_NEXT_NO', 'SI_NEXT_NO'].forEach(k => setSetting_(k, 1));
    const props = PropertiesService.getScriptProperties();
    Object.keys(props.getProperties()).filter(k => k.indexOf('SEQ_') === 0).forEach(k => props.deleteProperty(k));
    props.deleteProperty('LEDGER_DIRTY');

    // The stock ledger is drawn from Movements: remove its month tabs too (the About tab stays)
    let ledgerTabs = 0;
    try {
      if (str_(setting_('LEDGER_SPREADSHEET_ID', ''))) {
        const book = ledgerBook_();
        book.getSheets().filter(s => s.getName().indexOf('Ledger ') === 0).forEach(s => {
          if (book.getSheets().length > 1) { book.deleteSheet(s); ledgerTabs++; }
        });
      }
    } catch (e) { console.warn('Ledger tabs not removed: ' + e.message); }

    let files = 0;
    ['DOCS_FOLDER_ID', 'PROOF_FOLDER_ID', 'DAMAGE_FOLDER_ID'].forEach(k => {
      const id = str_(setting_(k, ''));
      if (!id) return;
      let folder;
      try { folder = DriveApp.getFolderById(id); } catch (e) { return; }
      files += trashContents_(folder);   // the folder itself is kept
    });
    return rows + ' row(s) cleared, numbering restarted, ' + files +
      ' file(s) moved to Drive Trash, ' + ledgerTabs + ' stock ledger tab(s) removed. Settings, Users' +
      (includeMasters ? '' : ', Products, Clients, Suppliers and Locations') +
      ' were kept. Set DR_NEXT_NO / SI_NEXT_NO in Settings to match your booklets.';
  });
}

/** Moves every file and subfolder inside a folder to Trash; returns how many files. */
function trashContents_(folder) {
  let n = 0;
  const fi = folder.getFiles();
  while (fi.hasNext()) { fi.next().setTrashed(true); n++; }
  const sub = folder.getFolders();
  while (sub.hasNext()) {
    const s = sub.next();
    n += trashContents_(s);
    s.setTrashed(true);
  }
  return n;
}

function setupSystem() {
  ownerOnly_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Run setup from the Apps Script editor opened via Extensions > Apps Script inside the Google Sheet.');
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
  _SS = ss;

  Object.keys(SCHEMA).forEach(name => ensureSheet_(ss, name, SCHEMA[name]));
  migrateOrderLog_();        // old OrderLog tab -> AuditLog (RecordType "order"), then OrderLog is deleted (Admin.gs)

  // Default settings (only adds missing keys)
  const settingsSh = ss.getSheetByName('Settings');
  const existing = settingsSh.getDataRange().getValues().map(r => String(r[0]).trim());
  const toAdd = DEFAULT_SETTINGS.filter(s => existing.indexOf(s[0]) === -1);
  if (toAdd.length) settingsSh.getRange(settingsSh.getLastRow() + 1, 1, toAdd.length, 3).setValues(toAdd);
  invalidate_('Settings');

  ensureFolders_(ss);

  // First admin = the person running setup (username "admin"). Set its password with Alimentari > Set account password…
  const me = str_(Session.getEffectiveUser().getEmail()).toLowerCase();
  const usersSh = ss.getSheetByName('Users');
  if (usersSh.getLastRow() < 2) {
    appendRow_('Users', { Email: me, Name: 'System Admin', Role: 'ADMIN', Active: true, CreatedAt: new Date(), CreatedBy: 'Setup' });
  }

  // Role dropdown on Users (no checkboxes: they would fill empty rows with FALSE)
  const roleRule = SpreadsheetApp.newDataValidation().requireValueInList(Object.keys(ROLES), true).build();
  usersSh.getRange('C2:C').setDataValidation(roleRule);
  // PIN hashes (and the old password columns) are not useful to read: keep those columns out of the way
  ensureAccountColumns_();
  const uh = usersSh.getRange(1, 1, 1, usersSh.getLastColumn()).getValues()[0].map(String);
  ['PasswordHash', 'PasswordSalt', 'MustChangePassword', 'PinHash', 'PinSalt'].forEach(c => { const i = uh.indexOf(c); if (i !== -1) usersSh.hideColumns(i + 1); });

  // Date formats
  ss.getSheetByName('Lots').getRange('E2:E').setNumberFormat('yyyy-mm-dd');
  ss.getSheetByName('ReceivingLines').getRange('F2:F').setNumberFormat('yyyy-mm-dd');
  ensureProductColumns_();   // Products: pricelist columns + SKU/Barcode kept as text (Import.gs)
  assignInternalIds_();      // products with a blank SKU get their NC-… reference (Masters.gs)

  // Remove the empty default tab
  const s1 = ss.getSheetByName('Sheet1');
  if (s1 && s1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s1);

  hideTechnicalTabs_(ss);
  installLedgerTimer_();     // stock ledger refreshes itself every 5 minutes after any movement (Ledger.gs)

  SpreadsheetApp.flush();
  try {
    ss.toast('Setup complete. Next: Deploy > New deployment > Web app.', 'Alimentari', 8);
  } catch (e) { /* run from editor */ }
  return 'Setup complete';
}

/** Hides the tabs only the app writes to (HIDDEN_TABS in Config.gs). The app keeps using them. */
function hideTechnicalTabs_(ss) {
  ss = ss || ss_();
  const visible = ss.getSheets().filter(s => !s.isSheetHidden() && HIDDEN_TABS.indexOf(s.getName()) === -1);
  if (!visible.length) return;                       // a spreadsheet must keep one visible tab
  if (HIDDEN_TABS.indexOf(ss.getActiveSheet().getName()) !== -1) ss.setActiveSheet(visible[0]);
  HIDDEN_TABS.forEach(n => { const s = ss.getSheetByName(n); if (s && !s.isSheetHidden()) s.hideSheet(); });
}

/** Sheet menu: shows every hidden tab again (e.g. to check Movements). Setup hides them again. */
function showHiddenTabs() {
  ownerOnly_();
  SpreadsheetApp.getActiveSpreadsheet().getSheets().forEach(s => { if (s.isSheetHidden()) s.showSheet(); });
}

function hideTechnicalTabsMenu() {
  ownerOnly_();
  hideTechnicalTabs_(SpreadsheetApp.getActiveSpreadsheet());
}

function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const lastCol = sh.getLastColumn();
  const current = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
  if (!current.filter(String).length) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  } else {
    const missing = headers.filter(h => current.indexOf(h) === -1);
    if (missing.length) sh.getRange(1, current.length + 1, 1, missing.length).setValues([missing]);
  }
  const width = sh.getLastColumn();
  sh.getRange(1, 1, 1, width)
    .setFontWeight('bold').setBackground('#8E1F1F').setFontColor('#FBF3DF');
  sh.setFrozenRows(1);
  return sh;
}

function ensureFolders_(ss) {
  let root;
  const rootId = str_(setting_('ROOT_FOLDER_ID', ''));
  if (rootId) {
    try { root = DriveApp.getFolderById(rootId); } catch (e) { root = null; }
  }
  if (!root) {
    const parents = DriveApp.getFileById(ss.getId()).getParents();
    const parent = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
    // The spreadsheet may already live inside "Alimentari Inventory Files": use that folder, don't nest a second one
    root = parent.getName() === 'Alimentari Inventory Files' ? parent : subFolder_(parent, 'Alimentari Inventory Files');
    setSetting_('ROOT_FOLDER_ID', root.getId());
  }
  if (!str_(setting_('DOCS_FOLDER_ID', ''))) setSetting_('DOCS_FOLDER_ID', subFolder_(root, 'Documents (Quotation, Order Form, DR, SI)').getId());
  if (!str_(setting_('PROOF_FOLDER_ID', ''))) setSetting_('PROOF_FOLDER_ID', subFolder_(root, 'Delivery Proofs').getId());
}

function showWebAppUrl() {
  ownerOnly_();
  const url = ScriptApp.getService().getUrl();
  const msg = url
    ? 'Web app link:\n' + url
    : 'Not deployed yet. In the Apps Script editor: Deploy > New deployment > Web app.';
  SpreadsheetApp.getUi().alert(msg);
}

/** Optional: a few products and clients so you can test the full flow. */
function loadSampleData() {
  ownerOnly_();
  _SS = SpreadsheetApp.getActiveSpreadsheet();
  const now = new Date();
  if (readAll_('Products').length === 0) {
    appendRows_('Products', [
      { SKU: 'OIL-EVOO-1L', Name: 'Extra Virgin Olive Oil 1L', Category: 'Oils', Unit: 'btl', UnitPrice: 850, ReorderLevel: 24, Active: true, CreatedAt: now },
      { SKU: 'PAS-SPAG-500', Name: 'Spaghetti No.5 500g', Category: 'Pasta', Unit: 'pack', UnitPrice: 145, ReorderLevel: 60, Active: true, CreatedAt: now },
      { SKU: 'TOM-PEEL-400', Name: 'Peeled Tomatoes 400g', Category: 'Canned', Unit: 'can', UnitPrice: 120, ReorderLevel: 48, Active: true, CreatedAt: now },
      { SKU: 'CHE-PARM-1K', Name: 'Parmigiano Reggiano 1kg', Category: 'Cheese', Unit: 'kg', UnitPrice: 2450, ReorderLevel: 10, Active: true, CreatedAt: now },
    ]);
  }
  if (readAll_('Clients').length === 0) {
    appendRows_('Clients', [
      { ClientID: 'CL-0001', Name: 'Sample Restaurant (COD)', ContactPerson: 'Maria Santos', Phone: '0917 000 0000', Email: '', Address: 'Makati City', TIN: '', PaymentTerms: 'COD', TermsDays: 0, CreditLimit: 0, Active: true, CreatedAt: now },
      { ClientID: 'CL-0002', Name: 'Sample Hotel (30 days)', ContactPerson: 'Jose Reyes', Phone: '0918 000 0000', Email: '', Address: 'Taguig City', TIN: '', PaymentTerms: 'Net 30', TermsDays: 30, CreditLimit: 200000, Active: true, CreatedAt: now },
    ]);
  }
  try { SpreadsheetApp.getActiveSpreadsheet().toast('Sample products and clients added.', 'Alimentari', 5); } catch (e) {}
}
