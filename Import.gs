/**
 * Import.gs — loads the ALI Pricelist into the Products tab (the product master).
 *
 * How to use:
 *   1. In the Google Sheet: File > Import > Upload "ALI Pricelist.xlsx" > "Insert new sheet(s)".
 *   2. Alimentari > Import pricelist into Products…
 *   3. Read the preview, then choose whether to keep or replace products that are not on the pricelist.
 *   4. Check the "ImportReport" tab: one line per product showing what happened.
 *
 * Safe to run again whenever the pricelist changes: products are matched by SKU (or by name when
 * the pricelist has no item codes), so prices are updated in place and stock history is never touched.
 */

/** Pricelist header names the importer recognises, per Products column (lower case, no punctuation). */
const PRICELIST_COLS = {
  SKU: ['sku', 'item code', 'itemcode', 'code', 'product code', 'prod code', 'article', 'article code', 'art no', 'art code',
    'item no', 'item number', 'stock code', 'ref', 'reference', 'ref no', 'material', 'material code'],
  Barcode: ['barcode', 'bar code', 'ean', 'ean code', 'ean13', 'upc', 'gtin'],
  SRP: ['srp', 'suggested retail price', 'retail price', 'retail srp'],
  UnitPrice: ['unit price', 'price', 'selling price', 'wholesale price', 'wholesale', 'dealer price', 'net price',
    'price per unit', 'price vat inc', 'price vat inclusive', 'price vat incl', 'vat inclusive', 'vat inc', 'php',
    'price php', 'amount', 'rate', 'distributor price', 'trade price', 'horeca price', 'horeca'],
  ReorderLevel: ['reorder level', 'reorder', 'reorder point', 'min stock', 'minimum stock'],
  PiecesPerCase: ['n pieces', 'pieces per case', 'pieces per carton', 'pcs per case', 'pcs per carton', 'case size',
    'carton size', 'pcs carton', 'pcs case', 'qty per case', 'qty per carton'],
  Dosage: ['dosage', 'dosage g kg mix', 'g kg mix', 'dose'],
  PackSize: ['pack size', 'packsize', 'size', 'packaging', 'packing', 'pack', 'net weight', 'net wt', 'weight',
    'volume', 'content', 'format', 'grammage'],
  Unit: ['unit', 'uom', 'unit of measure', 'selling unit', 'um', 'u m', 'pkg', 'pkg type', 'package type'],
  Brand: ['brand', 'manufacturer', 'producer', 'maker'],
  Subcategory: ['subcategory', 'sub category', 'subgroup', 'sub group', 'sub class'],
  Storage: ['storage', 'storage type', 'temperature', 'temp', 'storage condition'],
  Category: ['category', 'type', 'group', 'class', 'classification', 'department', 'family'],
  Name: ['product name', 'item name', 'item description', 'product description', 'description', 'product',
    'name', 'particulars', 'products', 'item'],
};

/** Order fields are tried in when a header only partly matches (most specific first). */
const PRICELIST_FIELD_ORDER = ['Barcode', 'SKU', 'SRP', 'UnitPrice', 'ReorderLevel', 'PiecesPerCase', 'Dosage', 'PackSize', 'Unit', 'Brand', 'Subcategory', 'Storage', 'Category', 'Name'];

/** Columns added to Products after the first version (pricelist + grouping). */
const PRODUCT_EXTRA_COLS = ['Brand', 'PackSize', 'Barcode', 'SRP', 'UpdatedAt', 'Subcategory', 'Storage', 'Tags',
  'SupplierCode', 'PiecesPerCase', 'Dosage', 'InternalID'];

/** Common unit spellings -> one standard spelling. */
const UNIT_ALIASES = {
  pc: ['pc', 'pcs', 'piece', 'pieces', 'ea', 'each', 'unit', 'units'],
  btl: ['btl', 'btls', 'bottle', 'bottles', 'bot', 'botles', 'botle'],
  can: ['can', 'cans', 'tin', 'tins', 'latta', 'latte'],
  pail: ['pail', 'pails', 'bucket', 'buckets', 'secchio'],
  bib: ['bib', 'bibs', 'baginbox'],
  kit: ['kit', 'kits'],
  jar: ['jar', 'jars'],
  pack: ['pack', 'packs', 'pk', 'pkt', 'pkts', 'packet', 'packets', 'pck'],
  box: ['box', 'boxes', 'bx'],
  case: ['case', 'cases', 'cs', 'ctn', 'carton', 'cartons'],
  bag: ['bag', 'bags', 'sack'],
  tub: ['tub', 'tubs'],
  tray: ['tray', 'trays'],
  kg: ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms'],
  g: ['g', 'gm', 'gms', 'gr', 'gram', 'grams'],
  L: ['l', 'ltr', 'ltrs', 'liter', 'liters', 'litre', 'litres', 'lt'],
  ml: ['ml', 'mls'],
  wheel: ['wheel', 'wheels'],
};

/* ---------- sheet menu entry ---------- */

function importPricelist() {
  ownerOnly_();
  _SS = SpreadsheetApp.getActiveSpreadsheet();
  const ui = SpreadsheetApp.getUi();

  const candidates = pricelistTabs_();
  if (!candidates.length) {
    ui.alert('No pricelist tab found',
      'First add the pricelist to this spreadsheet:\nFile > Import > Upload "ALI Pricelist.xlsx" > Insert new sheet(s).\n\nThen run this again.',
      ui.ButtonSet.OK);
    return;
  }
  const ask = ui.prompt('Import pricelist into Products',
    'Tabs that look like a pricelist:\n• ' + candidates.join('\n• ') +
    '\n\nPress OK to import all of them, or type the tab name(s) to use (comma separated).',
    ui.ButtonSet.OK_CANCEL);
  if (ask.getSelectedButton() !== ui.Button.OK) return;
  const typed = ask.getResponseText().split(',').map(s => s.trim()).filter(String);
  const tabs = typed.length ? typed : candidates;

  const plan = buildPricelistPlan_(tabs);
  if (!plan.items.length) {
    ui.alert('Nothing to import',
      'No products were found.\n\n' + plan.warnings.join('\n') +
      '\n\nThe pricelist needs a header row with at least a product name or item code column.', ui.ButtonSet.OK);
    return;
  }

  const notListed = plan.notListed;
  const preview =
    'Read ' + plan.items.length + ' product(s) from: ' + tabs.join(', ') + '\n\n' +
    '• New products: ' + plan.items.filter(i => !i.existing).length + '\n' +
    '• Existing products updated: ' + plan.items.filter(i => i.existing).length + '\n' +
    '• Rows skipped: ' + plan.skipped.length + '\n' +
    '• Duplicates in the pricelist (last one kept): ' + plan.dupes.length + '\n' +
    '• Without a price: ' + plan.items.filter(i => !i.rec.UnitPrice).length + '\n' +
    (plan.generatedSku ? '• Without an item code (SKU left blank, tagged "Missing code"): ' + plan.generatedSku + '\n' : '') +
    '\nColumns used:\n' + plan.mappingText +
    (plan.unmapped.length ? '\nColumns ignored: ' + plan.unmapped.join(', ') + '\n' : '') +
    (plan.warnings.length ? '\n' + plan.warnings.join('\n') + '\n' : '') +
    '\n' + notListed.length + ' product(s) in the system are NOT on the pricelist' +
    (notListed.length ? ' (e.g. ' + notListed.slice(0, 3).map(p => p.Name).join(', ') + ')' : '') + '.\n\n' +
    'YES = import and REPLACE: remove those ' + notListed.length + ' (never-used ones are deleted, ones with stock/order history are set Inactive)\n' +
    'NO = import and KEEP them as they are\n' +
    'CANCEL = change nothing';
  const choice = ui.alert('Pricelist preview', preview, ui.ButtonSet.YES_NO_CANCEL);
  if (choice === ui.Button.CANCEL || choice === ui.Button.CLOSE) { ui.alert('Nothing was changed.'); return; }

  const result = applyPricelistPlan_(plan, choice === ui.Button.YES);
  ui.alert('Pricelist imported', result + '\n\nSee the "ImportReport" tab for every line.', ui.ButtonSet.OK);
}

/** Tabs that are not part of the system (so probably the imported pricelist). */
function pricelistTabs_() {
  const system = Object.keys(SCHEMA).concat(['ImportReport', 'Lists']);
  return ss_().getSheets()
    .filter(sh => system.indexOf(sh.getName()) === -1 && sh.getLastRow() > 1)
    .map(sh => sh.getName());
}

/* ---------- reading the pricelist ---------- */

function normHeader_(s) {
  return str_(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Which Products field a header belongs to ('' if none). */
function matchHeader_(h, taken) {
  const n = normHeader_(h);
  if (!n) return '';
  for (const f of PRICELIST_FIELD_ORDER) {          // exact match first
    if (!taken[f] && PRICELIST_COLS[f].indexOf(n) !== -1) return f;
  }
  for (const f of PRICELIST_FIELD_ORDER) {          // then "header contains alias" (aliases of 3+ letters)
    if (taken[f]) continue;
    const hit = PRICELIST_COLS[f].some(a => a.length >= 3 && (' ' + n + ' ').indexOf(' ' + a + ' ') !== -1);
    if (hit) return f;
  }
  return '';
}

/** Finds the header row in the first 25 rows and maps columns to Products fields. */
function detectHeader_(values) {
  let best = null;
  for (let r = 0; r < Math.min(values.length, 25); r++) {
    const taken = {};
    const map = {};
    values[r].forEach((h, c) => {
      const f = matchHeader_(h, taken);
      if (f) { taken[f] = true; map[f] = c; }
    });
    const score = Object.keys(map).length;
    if ((map.Name !== undefined || map.SKU !== undefined) && score >= 2 && (!best || score > best.score)) {
      best = { row: r, map: map, score: score };
    }
  }
  if (best && best.map.UnitPrice === undefined && best.map.SRP !== undefined) {
    best.map.UnitPrice = best.map.SRP;                // only an SRP column: use it as the selling price
  }
  return best;
}

function parsePrice_(v) {
  if (typeof v === 'number') return Math.round(v * 100) / 100;
  const s = str_(v).replace(/php|₱|,|\s/gi, '');
  const n = Number(s);
  return s && !isNaN(n) ? Math.round(n * 100) / 100 : '';
}

function cleanText_(v) { return str_(v).replace(/\s+/g, ' '); }

function cleanSku_(v) {
  if (typeof v === 'number') return String(v);
  return str_(v).toUpperCase().replace(/\s+/g, '-');
}

function cleanUnit_(v) {
  const s = str_(v).toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return '';
  for (const u in UNIT_ALIASES) if (UNIT_ALIASES[u].indexOf(s) !== -1) return u;
  return str_(v);
}

function cleanStorage_(v) {
  const s = str_(v).toLowerCase();
  if (!s) return '';
  if (/froz|freez/.test(s)) return 'Frozen';
  if (/chill|refrig|cold|cool/.test(s)) return 'Chilled';
  if (/dry|ambient|room|shelf/.test(s)) return 'Dry';
  return str_(v);
}

/** Matching key for products without an item code. */
function nameKey_(name, pack) {
  return (str_(name) + ' ' + str_(pack)).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Reads the tabs and works out what would change, without writing anything. */
function buildPricelistPlan_(tabs) {
  ensureProductColumns_();
  const warnings = [];
  const skipped = [];
  const dupes = [];
  const unmapped = [];
  const mappingLines = [];
  const rows = [];

  tabs.forEach(tab => {
    const sh = ss_().getSheetByName(tab);
    if (!sh) { warnings.push('Tab "' + tab + '" was not found.'); return; }
    const values = sh.getDataRange().getValues();
    const display = sh.getDataRange().getDisplayValues();   // keeps leading zeros of item codes
    const hdr = detectHeader_(display);
    if (!hdr) { warnings.push('Tab "' + tab + '": no header row with a product name or item code was found.'); return; }

    const m = hdr.map;
    mappingLines.push('  [' + tab + '] ' + Object.keys(m).map(f => f + ' ← "' + display[hdr.row][m[f]] + '"').join(', '));
    display[hdr.row].forEach((h, c) => {
      const used = Object.keys(m).some(f => m[f] === c);
      if (!used && str_(h) && unmapped.indexOf(str_(h)) === -1) unmapped.push(str_(h));
    });

    let section = '';
    for (let r = hdr.row + 1; r < values.length; r++) {
      const raw = values[r];
      const shown = display[r];
      const filled = shown.filter(c => str_(c) !== '');
      if (!filled.length) continue;
      const get = f => m[f] === undefined ? '' : shown[m[f]];
      const name = cleanText_(get('Name'));
      const price = m.UnitPrice === undefined ? '' : parsePrice_(raw[m.UnitPrice]);

      // A row with only one or two cells and no price/code is a section title (e.g. "PASTA"): use it as the category.
      if (filled.length <= 2 && price === '' && !str_(get('SKU'))) {
        section = cleanText_(filled[0]);
        continue;
      }
      if (!name) { skipped.push({ tab: tab, row: r + 1, reason: 'No product name', text: filled.join(' | ') }); continue; }
      if (m.Name !== undefined && normHeader_(name) === normHeader_(display[hdr.row][m.Name])) continue;   // header repeated on each page
      if (/^(total|subtotal|note|notes|prices are|price subject)/i.test(name)) {
        skipped.push({ tab: tab, row: r + 1, reason: 'Not a product line', text: name });
        continue;
      }

      rows.push({
        tab: tab, row: r + 1,
        rec: {
          SKU: cleanSku_(get('SKU')),
          Name: name,
          Brand: cleanText_(get('Brand')),
          Category: cleanText_(get('Category')) || section || (tabs.length > 1 ? tab : ''),
          Subcategory: cleanText_(get('Subcategory')),
          Storage: cleanStorage_(get('Storage')),
          PackSize: cleanText_(get('PackSize')),
          Unit: cleanUnit_(get('Unit')),
          UnitPrice: price,
          SRP: m.SRP === undefined || m.SRP === m.UnitPrice ? '' : parsePrice_(raw[m.SRP]),
          Barcode: str_(get('Barcode')),
          ReorderLevel: m.ReorderLevel === undefined || str_(raw[m.ReorderLevel]) === '' ? '' : num_(raw[m.ReorderLevel]),
          PiecesPerCase: m.PiecesPerCase === undefined || str_(raw[m.PiecesPerCase]) === '' ? '' : num_(raw[m.PiecesPerCase]),
          Dosage: cleanText_(get('Dosage')),
          SupplierCode: '',
        },
      });
    }
  });

  // Match to existing products: by SKU (any case), else by name + pack size.
  const existing = readAll_('Products');
  const bySku = {};
  const byName = {};
  existing.forEach(p => {
    const k = productKey_(p).toUpperCase();
    if (k && !bySku[k]) bySku[k] = p;
    const nk = nameKey_(p.Name, p.PackSize);
    if (nk && !byName[nk]) byName[nk] = p;
  });

  let nextGen = existing.reduce((mx, p) => {
    const mm = str_(p.InternalID).match(/^NC-(\d+)$/i);
    return mm ? Math.max(mx, Number(mm[1])) : mx;
  }, 0);
  let generatedSku = 0;

  const items = [];
  const seen = {};
  rows.forEach(x => {
    const rec = x.rec;
    let ex = rec.SKU ? bySku[rec.SKU.toUpperCase()] : null;
    if (!ex && !rec.SKU) ex = byName[nameKey_(rec.Name, rec.PackSize)] || null;
    if (ex) rec.SKU = productKey_(ex);                 // keep the stored key so stock history stays linked
    else if (rec.SKU) rec.SupplierCode = rec.SKU;      // the pricelist code is the supplier's code
    if (!rec.SKU) {
      const nk = 'N:' + nameKey_(rec.Name, rec.PackSize);
      if (seen[nk]) rec.SKU = seen[nk].rec.SKU;
      // No code: SKU stays blank; this InternalID (NC-…) is only the system's reference. Tagged "Missing code".
      else { nextGen++; generatedSku++; rec.SKU = INTERNAL_ID_PREFIX + ('000' + nextGen).slice(-4); }
      seen[nk] = x;
    }
    const key = rec.SKU.toUpperCase();
    const prev = items.findIndex(i => i.rec.SKU.toUpperCase() === key);
    if (prev !== -1) {
      dupes.push({ tab: x.tab, row: x.row, sku: rec.SKU, name: rec.Name, earlier: items[prev].tab + ' row ' + items[prev].row });
      items.splice(prev, 1);
    }
    items.push({ tab: x.tab, row: x.row, rec: rec, existing: ex });
  });

  const listed = {};
  items.forEach(i => { listed[i.rec.SKU.toUpperCase()] = true; });
  const notListed = existing.filter(p => !listed[productKey_(p).toUpperCase()]);

  return {
    items: items, skipped: skipped, dupes: dupes, warnings: warnings, unmapped: unmapped,
    notListed: notListed, existing: existing, generatedSku: generatedSku,
    mappingText: mappingLines.join('\n') + '\n',
  };
}

/* ---------- writing to Products ---------- */

function ensureProductColumns_() {
  SCHEMA.Products.concat(PRODUCT_EXTRA_COLS).forEach(c => ensureColumn_('Products', c));
  // Item codes and barcodes are text: stops Sheets turning "00123" into 123
  const sh = sheet_('Products');
  if (sh.getMaxRows() < 1000) sh.insertRowsAfter(sh.getMaxRows(), 1000 - sh.getMaxRows());
  const h = headers_('Products');
  ['SKU', 'Barcode', 'SupplierCode', 'Dosage'].forEach(c => {   // Dosage too: stops "33/35" turning into a date
    const i = h.indexOf(c);
    if (i !== -1) sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1).setNumberFormat('@');
  });
}

/** SKUs that have stock, receiving, order, movement or count history (upper case). */
function usedSkus_() {
  const used = {};
  ['Lots', 'ReceivingLines', 'OrderLines', 'Movements', 'CountLines'].forEach(t => {
    try { readAll_(t).forEach(r => { const k = str_(r.SKU).toUpperCase(); if (k) used[k] = true; }); } catch (e) { /* tab missing */ }
  });
  return used;
}

function applyPricelistPlan_(plan, replace) {
  return withLock_(() => {
    ensureProductColumns_();
    invalidate_('Products');
    const now = new Date();
    const current = readAll_('Products');
    const rowBySku = {};
    const extraRows = [];                               // duplicate rows of the same SKU already in Products
    current.forEach(p => {
      const k = productKey_(p).toUpperCase();
      if (!k) return;
      if (rowBySku[k]) extraRows.push(p); else rowBySku[k] = p;
    });

    const report = [];
    const updates = [];
    const adds = [];
    plan.items.forEach(i => {
      const r = i.rec;
      const ex = rowBySku[r.SKU.toUpperCase()];
      // Only fields the pricelist actually has a value for: anything typed by hand (tags, storage, reorder level…) is kept.
      const patch = { Active: true, UpdatedAt: now };
      ['Name', 'Category', 'Subcategory', 'Storage', 'Unit', 'UnitPrice', 'Brand', 'PackSize', 'Barcode', 'SRP', 'ReorderLevel',
        'SupplierCode', 'PiecesPerCase', 'Dosage']
        .forEach(k => { if (r[k] !== '' && r[k] !== undefined) patch[k] = r[k]; });
      const internal = isInternalKey_(r.SKU);
      patch.Tags = productTags_(ex ? ex.Tags : '', internal ? '' : r.SKU, patch.UnitPrice !== undefined ? patch.UnitPrice : (ex ? ex.UnitPrice : 0));
      const shown = internal ? '(no code)' : r.SKU;
      const note = r.UnitPrice ? '' : 'NO PRICE in pricelist. ';
      if (ex) {
        const changes = [];
        if (patch.UnitPrice !== undefined && num_(ex.UnitPrice) !== num_(r.UnitPrice)) changes.push('price ' + num_(ex.UnitPrice) + ' → ' + num_(r.UnitPrice));
        if (str_(ex.Name) !== r.Name) changes.push('name was "' + str_(ex.Name) + '"');
        if (!isTrue_(ex.Active)) changes.push('re-activated');
        updates.push({ row: ex._row, patch: patch });
        report.push(['Updated', shown, r.Name, r.Category, num_(r.UnitPrice), i.tab + ' row ' + i.row, note + changes.join('; ')]);
      } else {
        adds.push(Object.assign({ SKU: internal ? '' : r.SKU, InternalID: internal ? r.SKU : '',
          Unit: 'pc', UnitPrice: 0, ReorderLevel: 0, CreatedAt: now }, patch));
        report.push(['New', shown, r.Name, r.Category, num_(r.UnitPrice), i.tab + ' row ' + i.row, note]);
      }
    });

    // Products not on the pricelist
    const toDelete = [];
    let deactivated = 0;
    let removed = 0;
    if (replace) {
      const used = usedSkus_();
      const listed = {};
      plan.items.forEach(i => { listed[i.rec.SKU.toUpperCase()] = true; });
      Object.keys(rowBySku).filter(k => !listed[k]).forEach(k => {
        const p = rowBySku[k];
        if (used[k]) {
          if (isTrue_(p.Active)) updates.push({ row: p._row, patch: { Active: false, UpdatedAt: now } });
          deactivated++;
          report.push(['Set Inactive', str_(p.SKU), str_(p.Name), str_(p.Category), num_(p.UnitPrice), '', 'Not on pricelist; has stock/order history so it is kept']);
        } else {
          toDelete.push(p._row);
          removed++;
          report.push(['Deleted', str_(p.SKU), str_(p.Name), str_(p.Category), num_(p.UnitPrice), '', 'Not on pricelist and never used']);
        }
      });
    }
    // Same SKU on two rows: the first row is the real one, the rest are removed.
    extraRows.forEach(p => {
      toDelete.push(p._row);
      report.push(['Duplicate row removed', str_(p.SKU), str_(p.Name), str_(p.Category), num_(p.UnitPrice), 'Products row ' + p._row, 'Same SKU appears earlier in Products']);
    });

    plan.dupes.forEach(d => report.push(['Duplicate in pricelist', d.sku, d.name, '', '', d.tab + ' row ' + d.row, 'Also at ' + d.earlier + '; this later line was kept']));
    plan.skipped.forEach(s => report.push(['Skipped', '', s.text, '', '', s.tab + ' row ' + s.row, s.reason]));

    // Write: updates first, then new rows at the bottom, then deletions bottom-up (so row numbers stay valid).
    if (updates.length) updateRows_('Products', updates);
    if (adds.length) appendRows_('Products', adds);
    if (toDelete.length) deleteRows_('Products', toDelete);
    invalidate_('Products');

    writeImportReport_(report, now);
    const u = { email: str_(Session.getActiveUser().getEmail()) || 'Sheet owner' };
    if (typeof audit_ === 'function') {
      try { audit_(u, 'Pricelist import', 'products', '', adds.length + ' new, ' + plan.items.filter(i => i.existing).length + ' updated, ' + removed + ' deleted, ' + deactivated + ' set inactive'); } catch (e) { /* AuditLog optional */ }
    }

    return adds.length + ' new product(s) added\n' +
      (plan.items.length - adds.length) + ' product(s) updated\n' +
      (replace ? removed + ' unused product(s) deleted, ' + deactivated + ' set Inactive\n' : 'Products not on the pricelist were kept\n') +
      (extraRows.length ? extraRows.length + ' duplicate row(s) removed from Products\n' : '') +
      plan.items.filter(i => !i.rec.UnitPrice).length + ' product(s) have no price yet. Fill these in on the Products page.';
  });
}

function writeImportReport_(lines, when) {
  const ss = ss_();
  let sh = ss.getSheetByName('ImportReport');
  if (!sh) sh = ss.insertSheet('ImportReport');
  sh.clear();
  const head = ['Result', 'SKU', 'Product', 'Category', 'UnitPrice', 'Source', 'Notes'];
  sh.getRange(1, 1, 1, head.length).setValues([head])
    .setFontWeight('bold').setBackground('#8E1F1F').setFontColor('#FBF3DF');
  sh.setFrozenRows(1);
  if (lines.length) {
    sh.getRange(2, 2, lines.length, 1).setNumberFormat('@');
    sh.getRange(2, 1, lines.length, head.length).setValues(lines.map(l => l.map(cellValue_)));
  }
  sh.getRange(1, head.length + 2).setValue('Imported ' + fmtDateTime_(when));
  sh.autoResizeColumns(1, head.length);
}
