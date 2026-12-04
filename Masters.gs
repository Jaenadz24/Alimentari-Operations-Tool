/**
 * Masters.gs — Products, Clients and Users.
 */

/**
 * Products for the app. SKU = the product's key (its item code, or its InternalID NC-… when it has no code yet);
 * Code = the real item code ('' when missing). Screens show Code; they send SKU back to identify the product.
 */
function listProducts_() {
  currentUser_();
  assignInternalIds_();
  return readAll_('Products').filter(p => productKey_(p)).map(p => Object.assign({}, p, {
    SKU: productKey_(p), Code: str_(p.SKU), Active: isTrue_(p.Active),
    Content: typeof productContent_ === 'function' ? productContent_(p) : null,   // measurement library (Units.gs)
  }));
}

function cleanSkuInput_(v) { return str_(v).toUpperCase().replace(/\s+/g, '-'); }

/** Next free InternalID (NC-0001, NC-0002…). */
function nextInternalId_(rows) {
  const max = rows.reduce((m, p) => {
    const mm = str_(p.InternalID).match(/^NC-(\d+)$/i);
    return mm ? Math.max(m, Number(mm[1])) : m;
  }, 0);
  return INTERNAL_ID_PREFIX + ('000' + (max + 1)).slice(-4);
}

/**
 * Products typed straight into the sheet without an item code get an InternalID, so stock and orders
 * can still refer to them. The SKU itself stays blank. Writes only when something is missing.
 */
function assignInternalIds_() {
  const sh = ss_().getSheetByName('Products');
  if (!sh || headers_('Products').indexOf('InternalID') === -1) return;
  const need = readAll_('Products').filter(p => str_(p.Name) && !str_(p.SKU) && !str_(p.InternalID));
  if (!need.length) return;
  withLock_(() => {
    invalidate_('Products');
    const all = readAll_('Products');
    const updates = [];
    all.filter(p => str_(p.Name) && !str_(p.SKU) && !str_(p.InternalID)).forEach(p => {
      const id = nextInternalId_(all.concat(updates.map(u => ({ InternalID: u.patch.InternalID }))));
      updates.push({ row: p._row, patch: { InternalID: id, Tags: productTags_(p.Tags, '', p.UnitPrice) } });
    });
    if (updates.length) updateRows_('Products', updates);
  });
}

/**
 * Tags kept automatically: "Missing code" while the product has no item code (SKU blank),
 * "No price" while the price is 0. Every other tag is left as the user set it.
 */
function productTags_(tags, code, price) {
  const out = splitTags_(tags).filter(t => !/^(missing code|no price)$/i.test(t));
  if (!str_(code)) out.unshift('Missing code');
  if (!(num_(price) > 0)) out.push('No price');
  return out.join(', ');
}

/**
 * Changes product codes everywhere they are used (stock lots, receiving, movements, orders, counts),
 * so the history stays linked. map = { OLD KEY (upper case): 'NEW-CODE' }.
 * Products itself is updated by the caller. Call inside withLock_. Returns the number of history rows changed.
 */
function renameSkusEverywhere_(map) {
  let n = 0;
  ['Lots', 'ReceivingLines', 'Movements', 'OrderLines', 'CountLines'].forEach(t => {
    const sh = ss_().getSheetByName(t);
    if (!sh || sh.getLastRow() < 2) return;
    const col = headers_(t).indexOf('SKU');
    if (col === -1) return;
    const rng = sh.getRange(2, col + 1, sh.getLastRow() - 1, 1);
    let changed = false;
    // codes are written back as text so codes like 00123 keep their leading zeros
    const vals = rng.getValues().map(r => {
      const to = map[str_(r[0]).toUpperCase()];
      if (to) { changed = true; n++; return [to]; }
      return [r[0] === '' ? '' : String(r[0])];
    });
    if (changed) {
      rng.setNumberFormat('@').setValues(vals);
      invalidate_(t);
    }
  });
  return n;
}

function renameSkuEverywhere_(oldSku, newSku) {
  const map = {};
  map[str_(oldSku).toUpperCase()] = newSku;
  return renameSkusEverywhere_(map);
}

/* ---------- SKU suggestions & code entry (inventory personnel) ---------- */

/** One word -> its first n characters; several words -> their initials. "Asia Farm" -> AF, "Marrone" -> MAR. */
function codePart_(s, n) {
  const words = str_(s).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  return words.length === 1 ? words[0].slice(0, n) : words.map(w => w[0]).join('').slice(0, n);
}

/**
 * Suggested code: first letter of every word of the product name + one running number for ALL products,
 * counting up in the order products are encoded:
 *   1st product Mutti Tomato Passata 700g -> MTP7-001, next Barilla Penne Rigate 500g -> BPR5-002, Gelato -> G-003 …
 * The number continues from the highest one already used in a code of this form (LETTERS-NUMBER).
 * Up to 8 letters; symbols are ignored. taken = { 'CODE': true } of codes already used; the suggestion is added to it.
 */
function suggestSku_(p, taken) {
  const words = str_(p.Name).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  let prefix = (words.map(w => w[0]).join('').slice(0, 8) || 'PRD') + '-';
  if (isInternalKey_(prefix + '001')) prefix = prefix.replace(/-$/, 'X-');   // NC- is reserved for the system
  let n = skuCounter_(taken) + 1;
  const pad = x => (x < 1000 ? ('00' + x).slice(-3) : String(x));
  while (taken[prefix + pad(n)]) n++;
  const sku = prefix + pad(n);
  taken[sku] = true;
  return sku;
}

/** Highest running number already used in a LETTERS-NUMBER code (e.g. BPR5-002 -> 2). */
function skuCounter_(taken) {
  let max = 0;
  Object.keys(taken).forEach(c => {
    const m = /^[A-Z0-9]{1,8}-(\d{3,})$/.exec(c);
    if (m) max = Math.max(max, Number(m[1]));
  });
  return max;
}

/**
 * Suggested codes, for the user to confirm or change.
 *  p.draft = { Name }            -> one suggestion for a product being created.
 *  p.skus  = [product keys]      -> suggestions for those products.
 *  nothing                       -> every product that has no code yet (active ones first).
 */
function suggestSkus_(p) {
  requireAny_(['product.code', 'master.edit']);
  p = p || {};
  const all = readAll_('Products');
  const taken = {};
  all.forEach(x => { const c = str_(x.SKU).toUpperCase(); if (c) taken[c] = true; });
  if (p.draft) return { Suggested: suggestSku_(p.draft, taken) };
  const want = p.skus && p.skus.length ? p.skus.map(k => str_(k).toUpperCase()) : null;
  const rows = all.filter(x => productKey_(x) && (want ? want.indexOf(productKey_(x).toUpperCase()) !== -1 : !str_(x.SKU)))
    .sort((a, b) => (isTrue_(b.Active) - isTrue_(a.Active)) || str_(a.Category).localeCompare(str_(b.Category)) ||
      str_(a.Brand).localeCompare(str_(b.Brand)) || str_(a.Name).localeCompare(str_(b.Name)));
  return rows.map(x => ({
    SKU: productKey_(x), Code: str_(x.SKU), Name: str_(x.Name), Category: str_(x.Category), Brand: str_(x.Brand),
    Active: isTrue_(x.Active), Suggested: suggestSku_(x, taken),
  }));
}

/**
 * Add or change product codes (one or many). codes = [{ SKU: product key, Code: 'NEW-CODE' }].
 * Stock, orders and history move to the new code; "Missing code" clears itself.
 */
function setProductCodes_(p) {
  const u = requireAny_(['product.code', 'master.edit']);
  const list = ((p && p.codes) || []).map(c => ({ key: str_(c.SKU), code: cleanSkuInput_(c.Code) })).filter(c => c.key && c.code);
  if (!list.length) throw new Error('Type at least one SKU.');
  return withLock_(() => {
    ensureProductColumns_();
    invalidate_('Products');
    const all = readAll_('Products');
    const byKey = {};
    all.forEach(x => { const k = productKey_(x).toUpperCase(); if (k) byKey[k] = x; });
    const errors = [];
    const seen = {};
    list.forEach(c => {
      c.prod = byKey[c.key.toUpperCase()];
      if (!c.prod) { errors.push('A product was not found. Refresh and try again.'); return; }
      if (isInternalKey_(c.code)) errors.push(c.code + ': codes starting with ' + INTERNAL_ID_PREFIX + ' are reserved for the system.');
      const other = all.find(x => x !== c.prod && str_(x.SKU).toUpperCase() === c.code);
      if (other) errors.push(c.code + ' is already used by ' + other.Name + '.');
      if (seen[c.code]) errors.push(c.code + ' is typed for both ' + seen[c.code] + ' and ' + c.prod.Name + '.');
      seen[c.code] = c.prod.Name;
    });
    if (errors.length) throw new Error(errors.slice(0, 4).join(' ') + (errors.length > 4 ? ' (+' + (errors.length - 4) + ' more)' : ''));

    const now = new Date();
    const map = {};
    const updates = [];
    const log = [];
    list.forEach(c => {
      const cur = str_(c.prod.SKU);
      if (cur.toUpperCase() === c.code) return;                       // unchanged
      map[productKey_(c.prod).toUpperCase()] = c.code;
      updates.push({ row: c.prod._row, patch: { SKU: c.code, UpdatedAt: now, Tags: productTags_(c.prod.Tags, c.code, c.prod.UnitPrice) } });
      log.push([cur ? 'Changed code' : 'Added code', c.code, (cur || 'no code') + ' → ' + c.code + ' (' + c.prod.Name + ')']);
    });
    if (!updates.length) return { changed: 0, historyRows: 0 };
    const moved = renameSkusEverywhere_(map);
    updateRows_('Products', updates);
    if (typeof audit_ === 'function') {
      log.forEach(l => { try { audit_(u, l[0], 'product', l[1], l[2]); } catch (e) { /* optional */ } });
    }
    return { changed: updates.length, historyRows: moved };
  });
}

/**
 * Barcode scanner: save a scanned barcode to a product (p.sku = product key, p.barcode = code).
 * The Barcode cell can hold several codes (case barcode, piece barcode…), separated by commas.
 * Refuses a code that already belongs to another product.
 */
function linkBarcode_(p) {
  const u = requireAny_(['product.code', 'master.edit']);
  const code = str_(p && p.barcode).replace(/\s+/g, '');
  const key = str_(p && p.sku);
  if (!code) throw new Error('No barcode to save.');
  if (!key) throw new Error('Select the product for barcode ' + code + '.');
  const norm = c => {
    const x = str_(c).toUpperCase().replace(/\s+/g, '');
    return /^\d+$/.test(x) ? (x.replace(/^0+/, '') || x) : x;   // UPC-A = EAN-13 with a leading 0
  };
  const codesOf = prod => str_(prod.Barcode).split(/[,;|\n]+/).map(norm).filter(String);
  return withLock_(() => {
    ensureProductColumns_();
    invalidate_('Products');
    const all = readAll_('Products');
    const prod = all.find(x => productKey_(x).toUpperCase() === key.toUpperCase());
    if (!prod) throw new Error('Product not found. Refresh and try again.');
    const other = all.find(x => x !== prod && codesOf(x).indexOf(norm(code)) !== -1);
    if (other) throw new Error('Barcode ' + code + ' already belongs to ' + other.Name + '.');
    if (codesOf(prod).indexOf(norm(code)) !== -1) return { sku: productKey_(prod), barcode: str_(prod.Barcode), changed: false };
    const barcode = [str_(prod.Barcode), code].filter(String).join(', ');
    updateRow_('Products', prod._row, { Barcode: barcode, UpdatedAt: new Date() });
    try { CacheService.getScriptCache().remove('scan_index'); } catch (e) { /* scanner names refresh within 5 min anyway */ }
    if (typeof audit_ === 'function') {
      try { audit_(u, 'Linked barcode', 'product', productKey_(prod), code + ' → ' + prod.Name); } catch (e) { /* optional */ }
    }
    return { sku: productKey_(prod), barcode: barcode, changed: true };
  });
}

/**
 * Add or edit a product.
 *  New:  p.SKU = the item code typed in the form ('' = no code yet: SKU stays blank, an InternalID is given).
 *  Edit: p.SKU = the product's key from listProducts_; p.NewSKU = the code typed in the form
 *        (undefined = leave the code as it is). Adding or changing a code moves its stock and order history with it.
 */
function saveProduct_(p) {
  const u = require_('master.edit');
  const key = str_(p.SKU);
  const code = p.isNew ? cleanSkuInput_(p.SKU) : (p.NewSKU === undefined ? null : cleanSkuInput_(p.NewSKU));
  if (!p.isNew && !key) throw new Error('No product selected.');
  if (code && isInternalKey_(code)) throw new Error('Codes starting with ' + INTERNAL_ID_PREFIX + ' are reserved for the system.');
  if (!str_(p.Name)) throw new Error('Product name is required.');
  const rec = {
    Name: str_(p.Name),
    Category: str_(p.Category),
    Unit: str_(p.Unit) || 'pc',
    UnitPrice: num_(p.UnitPrice),
    ReorderLevel: num_(p.ReorderLevel),
    Active: p.Active === undefined ? true : !!p.Active,
    UpdatedAt: new Date(),
  };
  // Pricelist / grouping fields: only written when the form sends them, so a quick "Set Inactive" keeps them.
  ['Brand', 'PackSize', 'Barcode', 'Subcategory', 'Storage', 'SupplierCode', 'Dosage'].forEach(k => { if (p[k] !== undefined) rec[k] = str_(p[k]); });
  if (p.SRP !== undefined) rec.SRP = str_(p.SRP) === '' ? '' : num_(p.SRP);
  if (p.PiecesPerCase !== undefined) rec.PiecesPerCase = str_(p.PiecesPerCase) === '' ? '' : num_(p.PiecesPerCase);
  // Content per unit (measurement library, Units.gs). Blank = read from Pack size / name.
  if (p.ContentQty !== undefined) {
    const cq = str_(p.ContentQty) === '' ? '' : num_(p.ContentQty);
    if (cq !== '' && (!(cq > 0) || !unitInfo_(p.ContentUnit))) throw new Error('Content per unit: enter an amount above 0 and a unit such as g, kg, ml, L or pc.');
    rec.ContentQty = cq;
    rec.ContentUnit = cq === '' ? '' : (UNIT_DEFS[unitKey_(p.ContentUnit)].label || unitKey_(p.ContentUnit));
  }
  return withLock_(() => {
    ensureProductColumns_();   // older sheets: add the new columns; codes kept as text (Import.gs)
    const all = readAll_('Products');
    const existing = p.isNew ? null : all.find(x => productKey_(x).toUpperCase() === key.toUpperCase());
    if (!p.isNew && !existing) throw new Error('Product not found. It may have been changed by someone else. Refresh and try again.');
    if (code) {
      const other = all.find(x => x !== existing && str_(x.SKU).toUpperCase() === code);
      if (other) throw new Error('Code ' + code + ' is already used by ' + other.Name + '.');
    }
    if (rec.Barcode) {   // a barcode can belong to one product only (scanning must find exactly one)
      const norm = c => { const x = str_(c).toUpperCase().replace(/\s+/g, ''); return /^\d+$/.test(x) ? (x.replace(/^0+/, '') || x) : x; };
      const codesOf = v => str_(v).split(/[,;|\n]+/).map(norm).filter(String);
      const mine = codesOf(rec.Barcode);
      const clash = all.find(x => x !== existing && codesOf(x.Barcode).some(c => mine.indexOf(c) !== -1));
      if (clash) throw new Error('Barcode ' + rec.Barcode + ' is already used by ' + clash.Name + '.');
      rec.Barcode = str_(rec.Barcode).split(/[,;|\n]+/).map(x => x.trim()).filter(String).join(', ');
    }

    let finalKey;
    let renamedFrom = null;
    let finalCode;
    if (existing) {
      const curKey = productKey_(existing);
      const curCode = str_(existing.SKU);
      finalKey = curKey;
      finalCode = curCode;
      if (code === '' && curCode) throw new Error('The item code can\'t be removed. Type the correct code instead.');
      if (code && code !== curCode.toUpperCase()) {
        // Adding the missing code (or correcting one): stock, orders and history move with it
        const moved = renameSkuEverywhere_(curKey, code);
        renamedFrom = curCode;
        if (typeof audit_ === 'function') {
          try { audit_(u, curCode ? 'Changed code' : 'Added code', 'product', code, (curCode || curKey) + ' → ' + code + ' (' + rec.Name + '), ' + moved + ' history row(s) updated'); } catch (e) { /* optional */ }
        }
        rec.SKU = code;
        finalKey = code;
        finalCode = code;
      }
    } else if (code) {
      rec.SKU = code;
      finalKey = finalCode = code;
    } else {
      rec.SKU = '';                                    // no code yet: SKU stays blank
      rec.InternalID = nextInternalId_(all);
      finalKey = rec.InternalID;
      finalCode = '';
    }

    rec.Tags = productTags_(p.Tags !== undefined ? p.Tags : (existing ? existing.Tags : ''), finalCode, rec.UnitPrice);
    if (existing) updateRow_('Products', existing._row, rec);
    else appendRow_('Products', Object.assign(rec, { CreatedAt: new Date() }));
    try { CacheService.getScriptCache().remove('scan_index'); } catch (e) { /* scanner names refresh within 5 min anyway */ }
    return { SKU: finalKey, Code: finalCode, codeAdded: renamedFrom === '', renamedFrom: renamedFrom || '' };
  });
}

/** "Bestseller, HORECA; Retail" or ['Bestseller', ...] -> ['Bestseller', 'HORECA', 'Retail'] (trimmed, no repeats). */
function splitTags_(v) {
  const list = Array.isArray(v) ? v : str_(v).split(/[,;]/);
  const seen = {};
  return list.map(str_).filter(t => {
    const k = t.toLowerCase();
    if (!t || seen[k]) return false;
    seen[k] = true;
    return true;
  });
}

/**
 * Choices for the product form: the optional "Lists" tab (columns Category, Subcategory, Storage, Tags,
 * one list per column, in the order you want them shown) plus every value already used in Products.
 */
function productOptions_() {
  currentUser_();
  const out = { categories: [], subcategories: {}, storage: [], tags: [] };
  const add = (arr, v) => {
    v = str_(v);
    if (v && !arr.some(x => x.toLowerCase() === v.toLowerCase())) arr.push(v);
  };
  const sub = (cat, v) => add(out.subcategories[str_(cat)] = out.subcategories[str_(cat)] || [], v);

  if (ss_().getSheetByName('Lists')) {
    readAll_('Lists').forEach(r => {
      add(out.categories, r.Category);
      add(out.storage, r.Storage);
      splitTags_(r.Tags).forEach(t => add(out.tags, t));
      if (str_(r.Subcategory)) sub('', r.Subcategory);   // Lists has no link between columns: offered under every category
    });
  }
  ['Dry', 'Chilled', 'Frozen'].forEach(s => add(out.storage, s));

  const byName = (a, b) => a.localeCompare(b);
  const used = { categories: [], storage: [], tags: [] };
  readAll_('Products').forEach(p => {
    add(used.categories, p.Category);
    add(used.storage, p.Storage);
    splitTags_(p.Tags).forEach(t => add(used.tags, t));
    if (str_(p.Subcategory)) sub(p.Category, p.Subcategory);
  });
  ['categories', 'storage', 'tags'].forEach(k => used[k].sort(byName).forEach(v => add(out[k], v)));
  Object.keys(out.subcategories).forEach(k => out.subcategories[k].sort(byName));
  return out;
}

/**
 * Permanently removes a product — only if it was never used.
 * Products with stock, receiving, orders or movements keep their history: deactivate them instead.
 */
function deleteProduct_(p) {
  const u = require_('master.edit');
  const sku = str_(p.SKU).toUpperCase();   // the product's key (code or InternalID)
  if (!sku) throw new Error('No product selected.');
  return withLock_(() => {
    const prod = readAll_('Products').find(x => productKey_(x).toUpperCase() === sku);
    if (!prod) throw new Error('Product was not found. It may already be deleted.');
    const usedIn = [
      ['Lots', 'stock lots'], ['ReceivingLines', 'incoming stock records'],
      ['OrderLines', 'orders'], ['Movements', 'stock movements'], ['CountLines', 'inventory counts'],
    ].filter(t => readAll_(t[0]).some(r => str_(r.SKU).toUpperCase() === sku)).map(t => t[1]);
    if (usedIn.length) {
      throw new Error(prod.Name + ' cannot be deleted because it already has ' + usedIn.join(', ') +
        '. To keep the history correct, edit the product and untick "Active" instead. It will no longer appear in new orders or receiving.');
    }
    sheet_('Products').deleteRow(prod._row);
    invalidate_('Products');
    if (typeof audit_ === 'function') audit_(u, 'Deleted', 'product', sku, prod.Name);
    return { SKU: sku, name: prod.Name };
  });
}

/* ---------- suppliers & storage locations (dropdowns on Incoming Stocks / Stock In) ---------- */

/** Makes sure a list tab exists (older spreadsheets), then returns its rows. */
function listTab_(name) {
  if (!ss_().getSheetByName(name)) ensureSheet_(ss_(), name, SCHEMA[name]);   // Setup.gs
  return readAll_(name);
}

function addUnique_(arr, v) {
  v = str_(v);
  if (v && !arr.some(x => x.toLowerCase() === v.toLowerCase())) arr.push(v);
}

/**
 * Choices for the Incoming Stocks and Stock In forms, A–Z:
 *  suppliers = active rows of the Suppliers tab + any supplier already used on incoming stock
 *  locations = active rows of the Locations tab + any location already used on incoming stock or lots
 */
function receivingChoices_() {
  currentUser_();
  const suppliers = [], locations = [];
  listTab_('Suppliers').filter(s => s.Active === '' || isTrue_(s.Active)).forEach(s => addUnique_(suppliers, s.Name));
  listTab_('Locations').filter(l => l.Active === '' || isTrue_(l.Active)).forEach(l => addUnique_(locations, l.Location));
  readAll_('Receiving').forEach(r => { addUnique_(suppliers, r.Supplier); addUnique_(locations, r.Location); });
  readAll_('Lots').forEach(l => addUnique_(locations, l.Location));
  const az = (a, b) => a.localeCompare(b);
  return { suppliers: suppliers.sort(az), locations: locations.sort(az) };
}

/** Returns the supplier's stored spelling, adding it to the Suppliers tab if it is new. Call inside withLock_. */
function ensureSupplier_(name) {
  name = str_(name).replace(/\s+/g, ' ');
  if (!name) return name;
  const all = listTab_('Suppliers');
  const hit = all.find(s => str_(s.Name).toLowerCase() === name.toLowerCase());
  if (hit) return str_(hit.Name);
  const maxNo = all.reduce((m, s) => Math.max(m, Number(str_(s.SupplierID).replace(/\D/g, '')) || 0), 0);
  appendRow_('Suppliers', { SupplierID: 'SUP-' + ('000' + (maxNo + 1)).slice(-4), Name: name, Active: true, CreatedAt: new Date() });
  return name;
}

/** Returns the location's stored spelling, adding it to the Locations tab if it is new. Call inside withLock_. */
function ensureLocation_(name) {
  name = str_(name).replace(/\s+/g, ' ');
  if (!name) return name;
  const hit = listTab_('Locations').find(l => str_(l.Location).toLowerCase() === name.toLowerCase());
  if (hit) return str_(hit.Location);
  appendRow_('Locations', { Location: name, Active: true, CreatedAt: new Date() });
  return name;
}

function listClients_() {
  currentUser_();
  const balances = {};
  readAll_('Orders').forEach(o => {
    if (o.Status === 'CANCELLED' || !o.PaymentStatus || o.PaymentStatus === 'Paid') return;
    balances[o.ClientID] = (balances[o.ClientID] || 0) + num_(o.Total) - num_(o.PaidAmount);
  });
  return readAll_('Clients').map(c => Object.assign({}, c, {
    Active: isTrue_(c.Active),
    Outstanding: balances[c.ClientID] || 0,
  }));
}

function saveClient_(c) {
  require_('master.edit');
  if (!str_(c.Name)) throw new Error('Client name is required.');
  const rec = {
    Name: str_(c.Name),
    ContactPerson: str_(c.ContactPerson),
    Phone: str_(c.Phone),
    Email: str_(c.Email),
    Address: str_(c.Address),
    TIN: str_(c.TIN),
    PaymentTerms: str_(c.PaymentTerms) || (num_(c.TermsDays) > 0 ? 'Net ' + num_(c.TermsDays) : 'COD'),
    TermsDays: Math.max(0, num_(c.TermsDays)),
    CreditLimit: Math.max(0, num_(c.CreditLimit)),
    Active: c.Active === undefined ? true : !!c.Active,
  };
  return withLock_(() => {
    const all = readAll_('Clients');
    if (c.ClientID) {
      const existing = all.find(x => x.ClientID === c.ClientID);
      if (!existing) throw new Error('Client not found.');
      updateRow_('Clients', existing._row, rec);
      return { ClientID: c.ClientID };
    }
    const maxNo = all.reduce((m, x) => {
      const n = Number(str_(x.ClientID).replace(/\D/g, ''));
      return isNaN(n) ? m : Math.max(m, n);
    }, 0);
    const id = 'CL-' + ('000' + (maxNo + 1)).slice(-4);
    appendRow_('Clients', Object.assign({ ClientID: id }, rec, { CreatedAt: new Date() }));
    return { ClientID: id };
  });
}

// listUsers_ / saveUser_ (accounts) live in Auth.gs.

/* ---------- Suppliers ---------- */

/** Suppliers with their delivery history (from Incoming Stocks). */
function listSuppliers_() {
  requireView_('inventory.view');
  const stats = {};
  const key = n => str_(n).toLowerCase();
  const lineQty = {};
  readAll_('ReceivingLines').forEach(l => { lineQty[l.ReceivingID] = (lineQty[l.ReceivingID] || 0) + num_(l.QtyReceived); });
  readAll_('Receiving').forEach(r => {
    const k = key(r.Supplier);
    if (!k) return;
    const s = stats[k] || (stats[k] = { deliveries: 0, qty: 0, last: null, pending: 0 });
    s.deliveries++;
    s.qty += lineQty[r.ReceivingID] || 0;
    if (r.Status === 'FOR CHECKING') s.pending++;
    const d = r.Date instanceof Date ? r.Date : null;
    if (d && (!s.last || d > s.last)) s.last = d;
  });
  return listTab_('Suppliers').filter(s => str_(s.Name)).map(s => {
    const st = stats[key(s.Name)] || { deliveries: 0, qty: 0, last: null, pending: 0 };
    return Object.assign({}, s, {
      Active: s.Active === '' || isTrue_(s.Active),
      Deliveries: st.deliveries, QtyReceived: st.qty, LastDelivery: st.last || '', PendingDeliveries: st.pending,
      Incomplete: !str_(s.ContactPerson) && !str_(s.Phone) && !str_(s.Email),   // added by name only while recording stock
    });
  }).sort((a, b) => str_(a.Name).localeCompare(str_(b.Name)));
}

/** Register or edit a supplier. Renaming also renames it on past Incoming Stocks, so its history stays together. */
function saveSupplier_(p) {
  const u = requireAny_(['supplier.edit', 'master.edit']);
  const name = str_(p.Name).replace(/\s+/g, ' ');
  if (!name) throw new Error('Supplier name is required.');
  const email = str_(p.Email);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Check the email address.');
  return withLock_(() => {
    SCHEMA.Suppliers.forEach(c => ensureColumn_('Suppliers', c));
    invalidate_('Suppliers');
    const all = listTab_('Suppliers');
    const existing = p.SupplierID ? all.find(s => s.SupplierID === p.SupplierID) : null;
    if (p.SupplierID && !existing) throw new Error('Supplier not found. Refresh and try again.');
    const dup = all.find(s => s !== existing && str_(s.Name).toLowerCase() === name.toLowerCase());
    if (dup) throw new Error(dup.Name + ' is already registered (' + dup.SupplierID + ').');
    const rec = {
      Name: name, ContactPerson: str_(p.ContactPerson), Phone: str_(p.Phone), Email: email, Address: str_(p.Address),
      TIN: str_(p.TIN), PaymentTerms: str_(p.PaymentTerms), Products: str_(p.Products), Notes: str_(p.Notes),
      Active: p.Active === undefined ? true : !!p.Active, UpdatedAt: new Date(),
    };
    if (existing) {
      const oldName = str_(existing.Name);
      updateRow_('Suppliers', existing._row, rec);
      let renamed = 0;
      if (oldName && oldName !== name) {
        const rows = readAll_('Receiving').filter(r => str_(r.Supplier).toLowerCase() === oldName.toLowerCase());
        updateRows_('Receiving', rows.map(r => ({ row: r._row, patch: { Supplier: name } })));
        renamed = rows.length;
      }
      if (typeof audit_ === 'function') { try { audit_(u, 'Edited', 'supplier', existing.SupplierID, name + (renamed ? ' (renamed from ' + oldName + ', ' + renamed + ' deliveries)' : '')); } catch (e) { /* optional */ } }
      return { SupplierID: existing.SupplierID, renamed: renamed };
    }
    const maxNo = all.reduce((m, s) => Math.max(m, Number(str_(s.SupplierID).replace(/\D/g, '')) || 0), 0);
    const id = 'SUP-' + ('000' + (maxNo + 1)).slice(-4);
    appendRow_('Suppliers', Object.assign({ SupplierID: id, CreatedAt: new Date() }, rec));
    if (typeof audit_ === 'function') { try { audit_(u, 'Registered', 'supplier', id, name); } catch (e) { /* optional */ } }
    return { SupplierID: id };
  });
}
