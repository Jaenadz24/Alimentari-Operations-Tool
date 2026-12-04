/**
 * Inventory.gs — Incoming Stocks, Stock In, lots, damage / expiry set-aside, stock ledger.
 *
 * Inventory flow:
 *   Incoming Stocks (record every LOT + BB date, declare damage)
 *   -> Stock In (warehouse checks condition, confirms, goods go on hand)
 *   -> Stock Check (declare damaged / expired, set aside immediately)
 *   -> Month-End Inventory (see MonthEnd.gs)
 */

/* ---------- expiry ---------- */

function expiryInfo_(bb) {
  if (!(bb instanceof Date)) return { status: 'NO_DATE', days: null };
  const t = today_();
  const days = Math.round((bb.getTime() - t.getTime()) / 86400000);
  if (bb < t) return { status: 'EXPIRED', days: days };
  const months = num_(setting_('NEAR_EXPIRY_MONTHS', 3));
  if (bb <= addMonths_(t, months)) return { status: 'NEAR_EXPIRY', days: days };
  return { status: 'OK', days: days };
}

function bbTime_(d) { return d instanceof Date ? d.getTime() : 8.64e15; }

/* ---------- lots & stock summary ---------- */

function decorateLot_(l) {
  const e = expiryInfo_(l.BBDate);
  return Object.assign({}, l, {
    SKU: str_(l.SKU), LotNo: str_(l.LotNo),
    QtyOnHand: num_(l.QtyOnHand), QtySetAside: num_(l.QtySetAside), OpenedQty: num_(l.OpenedQty),
    ExpiryStatus: e.status, DaysToExpiry: e.days,
  });
}

function listLots_(p) {
  currentUser_();
  p = p || {};
  return readAll_('Lots')
    .filter(l => p.includeEmpty || num_(l.QtyOnHand) !== 0 || num_(l.QtySetAside) !== 0)
    .filter(l => !p.sku || str_(l.SKU) === str_(p.sku))
    .filter(l => !p.setAsideOnly || num_(l.QtySetAside) > 0)
    .map(decorateLot_)
    .sort((a, b) => a.SKU.localeCompare(b.SKU) || bbTime_(a.BBDate) - bbTime_(b.BBDate));
}

function getStockSummary_() {
  currentUser_();
  const byS = {};
  readAll_('Lots').forEach(l => {
    const sku = str_(l.SKU);
    const s = byS[sku] || (byS[sku] = { onHand: 0, available: 0, nearExpiry: 0, expired: 0, setAside: 0, lots: 0, nextExpiry: null, opened: 0, damagedSellable: 0 });
    s.opened += num_(l.OpenedQty);
    if (num_(l.QtySetAside) > 0 && expiryInfo_(l.BBDate).status !== 'EXPIRED') s.damagedSellable += num_(l.QtySetAside);   // can be sold as-is
    const on = num_(l.QtyOnHand);
    const e = expiryInfo_(l.BBDate);
    s.onHand += on;
    s.setAside += num_(l.QtySetAside);
    if (on > 0) {
      s.lots++;
      if (e.status === 'EXPIRED') s.expired += on;
      else {
        s.available += on;
        if (e.status === 'NEAR_EXPIRY') s.nearExpiry += on;
        if (l.BBDate instanceof Date && (!s.nextExpiry || l.BBDate < s.nextExpiry)) s.nextExpiry = l.BBDate;
      }
    }
  });
  assignInternalIds_();
  const lowDefault = num_(setting_('LOW_STOCK_QTY', 30));
  return readAll_('Products').filter(p => productKey_(p)).map(p => {
    const key = productKey_(p);
    const s = byS[key] || { onHand: 0, available: 0, nearExpiry: 0, expired: 0, setAside: 0, lots: 0, nextExpiry: null, opened: 0, damagedSellable: 0 };
    const content = typeof productContent_ === 'function' ? productContent_(p) : null;
    return {
      SKU: key, Code: str_(p.SKU), Name: p.Name, Category: p.Category, Unit: p.Unit, UnitPrice: num_(p.UnitPrice),
      Brand: str_(p.Brand), PackSize: str_(p.PackSize),
      Subcategory: str_(p.Subcategory), Storage: str_(p.Storage), Tags: str_(p.Tags),
      ReorderLevel: num_(p.ReorderLevel), Active: isTrue_(p.Active),
      OnHand: s.onHand, Available: s.available, NearExpiry: s.nearExpiry, Expired: s.expired,
      SetAside: s.setAside, DamagedAvailable: s.damagedSellable || 0, Lots: s.lots, NextExpiry: s.nextExpiry || '',
      Opened: s.opened, OpenedLabel: s.opened > 0 && content ? fmtBase_(s.opened, content.dim) : '', Content: content,
      // Low stock: at or below the product's Reorder level, or the standard LOW_STOCK_QTY (30) when none is set.
      // Only products that have been stocked before (a product never received is not "low").
      LowAt: num_(p.ReorderLevel) > 0 ? num_(p.ReorderLevel) : lowDefault,
      Low: isTrue_(p.Active) && !!byS[key] && s.available <= (num_(p.ReorderLevel) > 0 ? num_(p.ReorderLevel) : lowDefault),
    };
  });
}

/* ---------- movements ---------- */

function movement_(type, lot, qty, setAsideQty, refType, refId, user, notes) {
  return {
    MoveID: Utilities.getUuid().slice(0, 8).toUpperCase(),
    Timestamp: new Date(), Type: type,
    SKU: str_(lot.SKU), ProductName: lot.ProductName, LotID: lot.LotID, LotNo: str_(lot.LotNo), BBDate: lot.BBDate,
    Qty: qty || 0, SetAsideQty: setAsideQty || 0,
    RefType: refType || '', RefID: refId || '', User: user.email, Notes: notes || '',
  };
}

function listMovements_(p) {
  requireView_('inventory.view');
  p = p || {};
  const from = p.from ? parseDate_(p.from) : null;
  const to = p.to ? addDays_(parseDate_(p.to), 1) : null;
  const q = str_(p.search).toLowerCase();
  const rows = readAll_('Movements').filter(m =>
    (!p.type || m.Type === p.type) &&
    (!p.sku || str_(m.SKU) === str_(p.sku)) &&
    (!from || m.Timestamp >= from) && (!to || m.Timestamp < to) &&
    (!q || [m.SKU, m.ProductName, m.LotNo, m.RefID, m.Notes].join(' ').toLowerCase().indexOf(q) !== -1)
  );
  rows.sort((a, b) => b.Timestamp - a.Timestamp);
  const out = rows.slice(0, num_(p.limit) || 500);
  // opened-stock changes (kitchen leftovers) shown with their unit, e.g. "+650 g"
  if (out.some(m => num_(m.OpenedQty)) && typeof productContent_ === 'function') {
    const prods = productMap_();
    return out.map(m => {
      const q = num_(m.OpenedQty);
      if (!q) return m;
      const c = productContent_(prods[str_(m.SKU)] || {});
      return Object.assign({}, m, { OpenedLabel: (q > 0 ? '+' : '−') + fmtBase_(Math.abs(q), c ? c.dim : 'count') });
    });
  }
  return out;
}

/* ---------- Incoming Stocks ---------- */

function listReceiving_(p) {
  requireView_('inventory.view');
  p = p || {};
  const counts = {};
  readAll_('ReceivingLines').forEach(l => {
    const c = counts[l.ReceivingID] || (counts[l.ReceivingID] = { lines: 0, qty: 0, damaged: 0 });
    c.lines++; c.qty += num_(l.QtyReceived); c.damaged += num_(l.QtyDamaged);
  });
  return readAll_('Receiving')
    .filter(r => !p.status || r.Status === p.status)
    .map(r => Object.assign({}, r, counts[r.ReceivingID] || { lines: 0, qty: 0, damaged: 0 }))
    .sort((a, b) => (b.RecordedAt || 0) - (a.RecordedAt || 0));
}

/** Damaged items recorded on deliveries that are not stocked in yet (shown on Damaged / Expired). */
function listPendingDamage_() {
  requireView_('inventory.view');
  const open = {};
  readAll_('Receiving').filter(r => r.Status === 'FOR CHECKING').forEach(r => { open[r.ReceivingID] = r; });
  return readAll_('ReceivingLines')
    .filter(l => open[l.ReceivingID] && num_(l.QtyDamaged) > 0)
    .map(l => ({
      ReceivingID: l.ReceivingID, Supplier: open[l.ReceivingID].Supplier, Date: open[l.ReceivingID].Date,
      LineNo: l.LineNo, SKU: str_(l.SKU), ProductName: l.ProductName, LotNo: str_(l.LotNo), BBDate: l.BBDate,
      QtyDamaged: num_(l.QtyDamaged), Remarks: str_(l.Remarks), PhotoUrls: str_(l.PhotoUrls),
    }));
}

function getReceiving_(p) {
  requireView_('inventory.view');
  const r = readAll_('Receiving').find(x => x.ReceivingID === p.receivingId);
  if (!r) throw new Error('Receiving record not found.');
  const lines = readAll_('ReceivingLines').filter(l => l.ReceivingID === p.receivingId)
    .sort((a, b) => num_(a.LineNo) - num_(b.LineNo));
  return { receiving: r, lines: lines };
}

/**
 * Checks incoming-stock lines before saving and returns warnings (nothing is saved):
 *  - BB date already passed, or already inside the near-expiry window
 *  - this batch expires BEFORE stock already on hand (it will go out first)
 *  - the same LOT no. was recorded before for this product with a different BB date (typo?)
 */
function checkReceiving_(p) {
  require_('receiving.record');
  const products = productMap_();
  const today = today_();
  const nearMonths = num_(setting_('NEAR_EXPIRY_MONTHS', 3));
  const nearLimit = addMonths_(today, nearMonths);
  const lots = readAll_('Lots');
  const pastLines = readAll_('ReceivingLines');
  const warnings = [];
  const seen = {};
  (p.lines || []).filter(l => str_(l.sku) && l.bbDate).forEach((l, i) => {
    const n = 'Line ' + (i + 1) + ' · ' + ((products[str_(l.sku)] || {}).Name || l.sku) + ': ';
    let bb;
    try { bb = parseDate_(l.bbDate); } catch (e) { return; }
    const sku = str_(l.sku), lotNo = str_(l.lotNo);
    if (bb < today) warnings.push({ level: 'bad', text: n + 'BB date ' + fmtNice_(bb) + ' has already passed. This stock is expired on arrival.' });
    else if (bb <= nearLimit) warnings.push({ level: 'warn', text: n + 'expires ' + fmtNice_(bb) + ', already within ' + nearMonths + ' months (near expiry on arrival).' });

    const later = lots.filter(x => str_(x.SKU) === sku && num_(x.QtyOnHand) > 0 && x.BBDate instanceof Date && x.BBDate > bb && x.BBDate >= today);
    if (later.length && bb >= today) {
      const latest = later.reduce((a, b) => (b.BBDate > a.BBDate ? b : a));
      warnings.push({ level: 'info', text: n + 'this batch (BB ' + fmtNice_(bb) + ') expires before stock already on hand (up to BB ' +
        fmtNice_(latest.BBDate) + '). It will be picked first.' });
    }
    if (lotNo) {
      const other = lots.concat(pastLines).find(x => str_(x.SKU) === sku && str_(x.LotNo).toUpperCase() === lotNo.toUpperCase() &&
        x.BBDate instanceof Date && fmtDate_(x.BBDate) !== fmtDate_(bb));
      if (other) warnings.push({ level: 'warn', text: n + 'LOT ' + lotNo + ' was recorded before with BB date ' + fmtNice_(other.BBDate) + '. Check the date on the label.' });
      const k = (sku + '|' + lotNo).toUpperCase();
      if (seen[k] && seen[k] !== fmtDate_(bb)) warnings.push({ level: 'warn', text: n + 'LOT ' + lotNo + ' appears on another line with a different BB date.' });
      seen[k] = seen[k] || fmtDate_(bb);
    }
  });
  return { warnings: warnings };
}

function createReceiving_(p) {
  const u = require_('receiving.record');
  if (!str_(p.supplier)) throw new Error('Supplier is required.');
  const products = productMap_();
  const lines = (p.lines || []).filter(l => str_(l.sku));
  if (!lines.length) throw new Error('Add at least one item.');
  lines.forEach((l, i) => {
    const n = 'Line ' + (i + 1) + ': ';
    if (!products[str_(l.sku)]) throw new Error(n + 'unknown product ' + l.sku + '.');
    if (!str_(l.lotNo)) throw new Error(n + 'LOT number is required.');
    if (!l.bbDate) throw new Error(n + 'Expiration / BB date is required.');
    if (num_(l.qtyReceived) <= 0) throw new Error(n + 'quantity received must be more than 0.');
  });
  // Damage is NOT reported here: the checker reports it at Stock In. Every line starts as all good.
  return withLock_(() => {
    // stored spelling, or added to the Suppliers / Locations tabs if new (Masters.gs)
    const supplier = ensureSupplier_(p.supplier);
    const loc = ensureLocation_(p.location);
    const id = nextSeq_('RCV');
    appendRow_('Receiving', {
      ReceivingID: id, Date: p.date ? parseDate_(p.date) : today_(), Supplier: supplier,
      SupplierRef: str_(p.supplierRef), Status: 'FOR CHECKING', RecordedBy: u.email, RecordedAt: new Date(),
      Location: loc, Notes: str_(p.notes),
    });
    appendRows_('ReceivingLines', lines.map((l, i) => {
      const rec = num_(l.qtyReceived);
      return {
        ReceivingID: id, LineNo: i + 1, SKU: str_(l.sku), ProductName: products[str_(l.sku)].Name,
        LotNo: str_(l.lotNo), BBDate: parseDate_(l.bbDate), QtyReceived: rec, QtyGood: rec, QtyDamaged: 0,
        Condition: 'For checking', Remarks: str_(l.remarks), LotID: '',
      };
    }));
    return { receivingId: id };
  });
}

/** Stock In: warehouse confirms condition per line, then quantities post to lots. */
function stockIn_(p) {
  const u = require_('receiving.stockin');
  return withLock_(() => {
    const rcv = readAll_('Receiving').find(r => r.ReceivingID === p.receivingId);
    if (!rcv) throw new Error('Receiving record not found.');
    if (rcv.Status !== 'FOR CHECKING') throw new Error('This delivery was already stocked in.');
    ensureColumn_('Movements', 'PhotoUrls');
    const rlines = readAll_('ReceivingLines').filter(l => l.ReceivingID === p.receivingId);
    const edits = {};
    (p.lines || []).forEach(e => { edits[String(e.lineNo)] = e; });
    const location = ensureLocation_(str_(p.location) || str_(rcv.Location));   // new locations join the Locations tab

    const lots = readAll_('Lots');
    const lotUpdates = {};   // _row -> {lot, good, dmg}
    const newLots = {};      // key -> lot object
    const lineUpdates = [];
    const moves = [];
    const now = new Date();

    rlines.forEach(l => {
      const e = edits[String(l.LineNo)] || {};
      const good = e.qtyGood !== undefined && e.qtyGood !== '' ? num_(e.qtyGood) : num_(l.QtyGood);
      const dmg = e.qtyDamaged !== undefined && e.qtyDamaged !== '' ? num_(e.qtyDamaged) : num_(l.QtyDamaged);
      if (good < 0 || dmg < 0) throw new Error('Line ' + l.LineNo + ': quantities cannot be negative.');
      if (good + dmg > num_(l.QtyReceived)) throw new Error('Line ' + l.LineNo + ': good + damaged is more than quantity received (' + l.QtyReceived + ').');
      const remarks = e.remarks !== undefined ? str_(e.remarks) : str_(l.Remarks);
      if (dmg > 0 && !remarks) throw new Error('Line ' + l.LineNo + ': describe the damage in Remarks.');

      const key = str_(l.SKU) + '|' + str_(l.LotNo) + '|' + fmtDate_(l.BBDate);
      let lot = lots.find(x => str_(x.SKU) + '|' + str_(x.LotNo) + '|' + fmtDate_(x.BBDate) === key);
      if (lot) {
        const acc = lotUpdates[lot._row] || (lotUpdates[lot._row] = { lot: lot, good: 0, dmg: 0 });
        acc.good += good; acc.dmg += dmg;
      } else {
        lot = newLots[key];
        if (!lot) {
          lot = newLots[key] = {
            LotID: nextSeq_('LOT'), SKU: str_(l.SKU), ProductName: l.ProductName, LotNo: str_(l.LotNo),
            BBDate: l.BBDate, QtyOnHand: 0, QtySetAside: 0, Location: location,
            ReceivingID: rcv.ReceivingID, ReceivedAt: now, UpdatedAt: now,
          };
        }
        lot.QtyOnHand += good; lot.QtySetAside += dmg;
      }
      if (good > 0) moves.push(movement_('STOCK_IN', lot, good, 0, 'Receiving', rcv.ReceivingID, u, rcv.Supplier));
      if (dmg > 0) {
        const mv = movement_('RECEIVED_DAMAGED', lot, 0, dmg, 'Receiving', rcv.ReceivingID, u, remarks);
        mv.PhotoUrls = str_(l.PhotoUrls);   // damage photos taken at receiving / stock in
        moves.push(mv);
      }
      lineUpdates.push({
        row: l._row,
        patch: { QtyGood: good, QtyDamaged: dmg, Remarks: remarks, Condition: dmg > 0 ? 'With damage' : 'Good', LotID: lot.LotID },
      });
    });

    updateRows_('Lots', Object.keys(lotUpdates).map(r => {
      const a = lotUpdates[r];
      return { row: Number(r), patch: { QtyOnHand: num_(a.lot.QtyOnHand) + a.good, QtySetAside: num_(a.lot.QtySetAside) + a.dmg, UpdatedAt: now } };
    }));
    appendRows_('Lots', Object.keys(newLots).map(k => newLots[k]));
    updateRows_('ReceivingLines', lineUpdates);
    appendRows_('Movements', moves);
    const withPhotos = moves.filter(mv => mv.PhotoUrls);
    if (withPhotos.length) {
      const all = readAll_('Movements');
      withPhotos.forEach(mv => {
        const r = all.find(x => x.MoveID === mv.MoveID);
        if (r) setPhotoLink_('Movements', r._row, parseJson_(mv.PhotoUrls, []));
      });
    }
    updateRow_('Receiving', rcv._row, {
      Status: 'STOCKED IN', CheckedBy: u.email, CheckedAt: now, Location: location,
      Notes: [str_(rcv.Notes), str_(p.notes)].filter(String).join(' | '),
    });
    return { receivingId: rcv.ReceivingID, lines: rlines.length };
  });
}

/* ---------- Stock Check: damage / expiry ---------- */

function declareDamage_(p) {
  const u = require_('stock.damage');
  const qty = num_(p.qty);
  const reason = p.reason === 'EXPIRED' ? 'EXPIRED' : 'DAMAGED';
  if (qty <= 0) throw new Error('Enter a quantity.');
  if (!str_(p.notes) && reason === 'DAMAGED') throw new Error('Describe the damage.');
  return withLock_(() => {
    const lot = readAll_('Lots').find(l => l.LotID === p.lotId);
    if (!lot) throw new Error('Lot not found.');
    if (qty > num_(lot.QtyOnHand)) throw new Error('Only ' + lot.QtyOnHand + ' on hand for this lot.');
    updateRow_('Lots', lot._row, {
      QtyOnHand: num_(lot.QtyOnHand) - qty, QtySetAside: num_(lot.QtySetAside) + qty, UpdatedAt: new Date(),
    });
    const mv = movement_(reason, lot, -qty, qty, 'Stock Check', '', u, p.notes);
    appendRow_('Movements', mv);
    return { lotId: lot.LotID, moveId: mv.MoveID };
  });
}

function setAsideExpired_() {
  const u = require_('stock.damage');
  return withLock_(() => {
    const expired = readAll_('Lots').filter(l => num_(l.QtyOnHand) > 0 && expiryInfo_(l.BBDate).status === 'EXPIRED');
    const now = new Date();
    updateRows_('Lots', expired.map(l => ({
      row: l._row, patch: { QtyOnHand: 0, QtySetAside: num_(l.QtySetAside) + num_(l.QtyOnHand), UpdatedAt: now },
    })));
    appendRows_('Movements', expired.map(l =>
      movement_('EXPIRED', l, -num_(l.QtyOnHand), num_(l.QtyOnHand), 'Stock Check', '', u, 'Expired — set aside')));
    return { lots: expired.length, units: expired.reduce((s, l) => s + num_(l.QtyOnHand), 0) };
  });
}

/* ---------- damage photo proof (Google Drive) ---------- */

/** Drive folder "Alimentari Inventory Files / Damage Proofs", created on first use. */
function damageFolder_() {
  const id = str_(setting_('DAMAGE_FOLDER_ID', ''));
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* deleted: make a new one */ }
  }
  const f = subFolder_(folder_('ROOT_FOLDER_ID'), 'Damage Proofs');
  setSetting_('DAMAGE_FOLDER_ID', f.getId());
  return f;
}

function getDamageFolder_() {
  requireView_('inventory.view');
  return withLock_(() => ({ url: damageFolder_().getUrl() }));
}

/**
 * Saves one damage photo to Drive and links it to what it proves.
 * target = {kind:'receivingLine', receivingId, lineNo}  (incoming stock / stock in)
 *        | {kind:'movement', moveId}                     (damage declared at a stock check)
 * Files go to Damage Proofs / <Receiving ID or LOT ID>.
 */
function uploadDamagePhoto_(p) {
  const t = p.target || {};
  // Damage photos on incoming stock come from the checker at Stock In only.
  const u = t.kind === 'movement' ? require_('stock.damage') : require_('receiving.stockin');
  const mime = str_(p.mimeType) || 'image/jpeg';
  if (!/^image\/|^application\/pdf$/.test(mime)) throw new Error('Upload a photo or PDF only.');
  if (!p.data) throw new Error('No file received.');
  const bytes = Utilities.base64Decode(p.data);
  if (bytes.length > 10 * 1024 * 1024) throw new Error('File is too large (max 10 MB).');

  return withLock_(() => {
    let sheetName, row, refId, label;
    if (t.kind === 'receivingLine') {
      row = readAll_('ReceivingLines').find(x => x.ReceivingID === t.receivingId && String(x.LineNo) === String(t.lineNo));
      if (!row) throw new Error('Receiving line not found.');
      const rcv = readAll_('Receiving').find(x => x.ReceivingID === t.receivingId);
      if (!rcv || rcv.Status !== 'FOR CHECKING') throw new Error('Damage photos can only be added while the delivery is being checked (before Stock In).');
      sheetName = 'ReceivingLines';
      refId = t.receivingId;
      label = refId + ' L' + row.LineNo + ' ' + row.ProductName + ' LOT ' + row.LotNo;
    } else if (t.kind === 'movement') {
      row = readAll_('Movements').find(x => x.MoveID === t.moveId);
      if (!row) throw new Error('Damage record not found.');
      sheetName = 'Movements';
      refId = str_(row.LotID) || row.MoveID;
      label = row.Type + ' ' + row.ProductName + ' LOT ' + row.LotNo;
    } else {
      throw new Error('Unknown photo target.');
    }
    ensureColumn_(sheetName, 'PhotoUrls');
    const folder = subFolder_(damageFolder_(), refId);
    const ext = mime === 'application/pdf' ? '.pdf' : (mime === 'image/png' ? '.png' : '.jpg');
    const name = (label + ' - ' + Utilities.formatDate(new Date(), tz_(), 'yyyyMMdd-HHmmss')).replace(/[\\/:*?"<>|]/g, '-') + ext;
    const file = folder.createFile(Utilities.newBlob(bytes, mime, name));
    shareFile_(file);
    const photos = parseJson_(row.PhotoUrls, []);
    photos.push({ url: file.getUrl(), name: name, folder: folder.getUrl(), by: u.email, at: fmtDateTime_(new Date()) });
    updateRow_(sheetName, row._row, { PhotoUrls: JSON.stringify(photos) });
    setPhotoLink_(sheetName, row._row, photos);
    return { photos: photos, folderUrl: folder.getUrl() };
  });
}

/** Drive folder holding a record's photos (stored with each photo; older entries are looked up). */
function photoFolderUrl_(photos) {
  const withFolder = photos.find(p => p.folder);
  if (withFolder) return withFolder.folder;
  const m = str_(photos.length ? photos[0].url : '').match(/[-\w]{25,}/);
  if (!m) return '';
  try {
    const parents = DriveApp.getFileById(m[0]).getParents();
    return parents.hasNext() ? parents.next().getUrl() : '';
  } catch (e) {
    return '';
  }
}

/** Writes a clickable "N photos - open folder" link in the sheet's DamagePhotos column. */
function setPhotoLink_(sheetName, rowNum, photos) {
  ensureColumn_(sheetName, 'DamagePhotos');
  const col = headers_(sheetName).indexOf('DamagePhotos') + 1;
  const cell = sheet_(sheetName).getRange(rowNum, col);
  const url = photos && photos.length ? photoFolderUrl_(photos) : '';
  if (!url) cell.setValue('');
  else cell.setFormula('=HYPERLINK("' + url + '","' + photos.length + (photos.length === 1 ? ' photo' : ' photos') + ' - open folder")');
  invalidate_(sheetName);
}

/** One-time / repair: rebuilds the DamagePhotos links for every row that has photos. Also on the Alimentari menu. */
function refreshDamagePhotoLinks() {
  ownerOnly_();
  let n = 0;
  ['ReceivingLines', 'Movements'].forEach(name => {
    ensureColumn_(name, 'PhotoUrls');
    readAll_(name).filter(r => str_(r.PhotoUrls)).forEach(r => {
      setPhotoLink_(name, r._row, parseJson_(r.PhotoUrls, []));
      n++;
    });
  });
  return n + ' row(s) linked';
}

function disposeSetAside_(p) {
  const u = require_('stock.dispose');
  const qty = num_(p.qty);
  if (qty <= 0) throw new Error('Enter a quantity.');
  if (!str_(p.notes)) throw new Error('Add a note (e.g., returned to supplier, disposed, written off).');
  return withLock_(() => {
    const lot = readAll_('Lots').find(l => l.LotID === p.lotId);
    if (!lot) throw new Error('Lot not found.');
    if (qty > num_(lot.QtySetAside)) throw new Error('Only ' + lot.QtySetAside + ' set aside for this lot.');
    updateRow_('Lots', lot._row, { QtySetAside: num_(lot.QtySetAside) - qty, UpdatedAt: new Date() });
    appendRow_('Movements', movement_('DISPOSED', lot, 0, -qty, 'Set Aside', '', u, p.notes));
    return { lotId: lot.LotID };
  });
}
