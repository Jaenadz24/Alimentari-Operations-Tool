/**
 * Kitchen.gs — Kitchen pull-outs and kitchen inventory.
 *
 * Once pulled out, stock belongs to the kitchen. Opened stock never returns to the warehouse (it can't be sold).
 * Only UNOPENED and UNDAMAGED sealed units may be returned (Movements: KITCHEN_RETURN), with that confirmed.
 *
 *   Pull out          several products (PullOuts + PullOutLines). Sealed units leave the warehouse lots, first expiry
 *                     first out (Movements: KITCHEN_OUT), and are added to KITCHEN INVENTORY as sealed units.
 *   Record leftovers  after service, per product of the pull-out: how many are still sealed and the opened leftover
 *                     (weighed / measured in any unit). Both stay in kitchen inventory. Used = pulled out − leftovers.
 *   Use / count       later, from kitchen inventory: sealed units opened and what is left now -> used.
 *   Return            sealed, unopened, undamaged units back to the warehouse (same batch), not expired.
 *   Discard           spoiled kitchen stock is written off with a reason.
 *
 * Kitchen inventory (KitchenStock) is kept per product + batch (LOT / BB date). Every change is logged in KitchenLog.
 * Amounts use the measurement library (Units.gs). Stock Movements only shows the warehouse side (KITCHEN_OUT).
 */

let _KITCHEN_READY = false;
const DIM_OF_BASE_ = { g: 'mass', ml: 'volume', pc: 'count' };

/** Older sheets: add tabs / columns on first use, and move older data to the current layout. */
function ensureKitchenSchema_() {
  if (_KITCHEN_READY) return;
  const ss = ss_();
  const has = n => !!ss.getSheetByName(n);
  if (!has('PullOuts') || headers_('PullOuts').indexOf('Lines') === -1) { ensureSheet_(ss, 'PullOuts', SCHEMA.PullOuts); invalidate_('PullOuts'); }
  const hadLines = has('PullOutLines');
  if (!hadLines) { ensureSheet_(ss, 'PullOutLines', SCHEMA.PullOutLines); invalidate_('PullOutLines'); }
  const hadStock = has('KitchenStock');
  if (!hadStock) { ensureSheet_(ss, 'KitchenStock', SCHEMA.KitchenStock); invalidate_('KitchenStock'); }
  if (!has('KitchenLog')) { ensureSheet_(ss, 'KitchenLog', SCHEMA.KitchenLog); invalidate_('KitchenLog'); }
  ensureColumn_('PullOutLines', 'ToWarehouse');
  ensureColumn_('Lots', 'OpenedQty');
  ensureColumn_('Movements', 'OpenedQty');
  ensureColumn_('Products', 'ContentQty');
  ensureColumn_('Products', 'ContentUnit');

  if (!hadLines) {   // first version: one product per pull-out, on the PullOuts row itself
    const old = readAll_('PullOuts').filter(r => str_(r.SKU));
    if (old.length) {
      appendRows_('PullOutLines', old.map(r => ({
        PullOutID: r.PullOutID, LineNo: 1, SKU: r.SKU, ProductName: r.ProductName, Unit: r.Unit, Units: r.Units,
        OpenedTakenBase: r.OpenedTakenBase, ContentBase: r.ContentBase, BaseUnit: r.BaseUnit, TotalBase: r.TotalBase,
        Allocation: r.Allocation, ReturnedUnits: r.ReturnedUnits, LeftoverBase: r.LeftoverBase, UsedBase: r.UsedBase,
      })));
      updateRows_('PullOuts', old.map(r => ({ row: r._row, patch: { Lines: 1 } })));
    }
  }
  if (!hadStock) {   // earlier version kept opened leftovers on the warehouse lots: move them into kitchen inventory
    const prods = productMap_();
    const opened = readAll_('Lots').filter(l => num_(l.OpenedQty) > 0);
    if (opened.length) {
      const now = new Date();
      appendRows_('KitchenStock', opened.map(l => {
        const c = productContent_(prods[str_(l.SKU)] || {});
        return { SKU: str_(l.SKU), ProductName: l.ProductName, Unit: str_((prods[str_(l.SKU)] || {}).Unit) || 'unit', LotID: l.LotID, LotNo: str_(l.LotNo),
          BBDate: l.BBDate, Sealed: 0, OpenedBase: num_(l.OpenedQty), BaseUnit: c ? c.baseUnit : '', ContentBase: c ? c.base : 0, UpdatedAt: now };
      }));
      appendRows_('KitchenLog', opened.map(l => kitchenLog_('MOVED', l, 0, num_(l.OpenedQty), '', '', '', { email: 'system' }, 'Opened leftovers moved from warehouse to kitchen inventory')));
      updateRows_('Lots', opened.map(l => ({ row: l._row, patch: { OpenedQty: 0, UpdatedAt: now } })));
    }
  }
  _KITCHEN_READY = true;
}

function kitchenLog_(type, x, sealedChange, openedChange, usedBase, baseUnit, refId, u, notes) {
  return {
    LogID: Utilities.getUuid().slice(0, 8).toUpperCase(), Timestamp: new Date(), Type: type,
    SKU: str_(x.SKU), ProductName: x.ProductName, LotID: x.LotID || '', LotNo: str_(x.LotNo),
    SealedChange: sealedChange || 0, OpenedChange: openedChange || 0, UsedBase: usedBase === '' || usedBase === undefined ? '' : usedBase,
    BaseUnit: baseUnit || str_(x.BaseUnit), RefID: refId || '', User: u.email, Notes: notes || '',
  };
}

/** Warehouse lots that may be used today, first expiry first. */
function usableLots_(sku) {
  return readAll_('Lots')
    .filter(l => str_(l.SKU) === sku && num_(l.QtyOnHand) > 0 && expiryInfo_(l.BBDate).status !== 'EXPIRED')
    .sort((a, b) => bbTime_(a.BBDate) - bbTime_(b.BBDate));
}

/** Kitchen stock rows for a product, first expiry first. */
function kitchenRows_(sku) {
  return readAll_('KitchenStock').filter(k => str_(k.SKU) === sku).sort((a, b) => bbTime_(a.BBDate) - bbTime_(b.BBDate));
}

/**
 * Moves sealed units from kitchen rows back to their warehouse lots (latest BB first, so the kitchen keeps the
 * earliest-expiring ones to use). Expired batches can't go back. Mutates rows / lots; returns patches + records.
 */
function kitchenToWarehouse_(rows, units, refId, u, notes) {
  const lotsById = {};
  readAll_('Lots').forEach(l => { lotsById[l.LotID] = l; });
  const ok = rows.filter(k => num_(k.Sealed) > 0 && expiryInfo_(k.BBDate).status !== 'EXPIRED' && lotsById[k.LotID])
    .sort((a, b) => bbTime_(b.BBDate) - bbTime_(a.BBDate));
  const can = ok.reduce((s, k) => s + num_(k.Sealed), 0);
  if (units > can) throw new Error('Only ' + can + ' sealed unit(s) can go back to the warehouse (expired batches stay out).');
  const now = new Date();
  const kPatches = [], lotPatches = [], moves = [], logs = [];
  let left = units;
  ok.forEach(k => {
    if (left <= 0) return;
    const put = Math.min(left, num_(k.Sealed));
    left -= put;
    k.Sealed = num_(k.Sealed) - put;
    kPatches.push({ row: k._row, patch: { Sealed: k.Sealed, UpdatedAt: now } });
    const lot = lotsById[k.LotID];
    lot.QtyOnHand = num_(lot.QtyOnHand) + put;
    lotPatches.push({ row: lot._row, patch: { QtyOnHand: lot.QtyOnHand, UpdatedAt: now } });
    moves.push(movement_('KITCHEN_RETURN', lot, put, 0, 'Kitchen', refId, u, 'Unopened & undamaged, back from kitchen' + (notes ? ': ' + notes : '')));
    logs.push(kitchenLog_('RETURNED', k, -put, 0, '', str_(k.BaseUnit), refId, u, 'Back to warehouse (unopened, undamaged)'));
  });
  return { kPatches: kPatches, lotPatches: lotPatches, moves: moves, logs: logs };
}

/** Kitchen inventory -> warehouse: unopened, undamaged sealed units. p = { sku, units, confirm, notes } */
function kitchenReturn_(p) {
  const u = require_('kitchen.pullout');
  ensureKitchenSchema_();
  const units = num_(p.units);
  if (!(units > 0) || Math.floor(units) !== units) throw new Error('Enter the number of sealed units (whole number).');
  if (!p.confirm) throw new Error('Confirm the units are unopened and undamaged.');
  return withLock_(() => {
    const rows = kitchenRows_(str_(p.sku));
    if (!rows.length) throw new Error('This product is not in kitchen inventory.');
    const r = kitchenToWarehouse_(rows, units, '', u, str_(p.notes));
    updateRows_('KitchenStock', r.kPatches);
    updateRows_('Lots', r.lotPatches);
    appendRows_('Movements', r.moves);
    appendRows_('KitchenLog', r.logs);
    return { returned: units };
  });
}

/** Pull-outs with their lines, newest first. */
function pullOutsWithLines_() {
  const lines = {};
  readAll_('PullOutLines').forEach(l => {
    (lines[l.PullOutID] = lines[l.PullOutID] || []).push(Object.assign({}, l, { Allocation: parseJson_(l.Allocation, []) }));
  });
  return readAll_('PullOuts').map(r => Object.assign({}, r, {
    lines: (lines[r.PullOutID] || []).sort((a, b) => num_(a.LineNo) - num_(b.LineNo)),
  })).sort((a, b) => (b.Date || 0) - (a.Date || 0));
}

/** Kitchen page data. */
function listKitchen_() {
  requireView_('kitchen.pullout');
  ensureKitchenSchema_();
  const prods = readAll_('Products').filter(p => productKey_(p) && isTrue_(p.Active));
  const prodMap = productMap_();
  const sealedWh = {};
  const firstLot = {};   // per product: the lot that goes out first (earliest BB date, not expired)
  readAll_('Lots').forEach(l => {
    const ex = expiryInfo_(l.BBDate);
    if (ex.status === 'EXPIRED') return;
    const sku = str_(l.SKU), q = num_(l.QtyOnHand);
    sealedWh[sku] = (sealedWh[sku] || 0) + q;
    if (q > 0 && (!firstLot[sku] || bbTime_(l.BBDate) < bbTime_(firstLot[sku].BBDate))) {
      firstLot[sku] = { BBDate: l.BBDate, LotNo: str_(l.LotNo), Qty: q, Status: ex.status, Days: ex.days };
    }
  });

  // kitchen inventory, one entry per product with its batches
  const kByS = {};
  readAll_('KitchenStock').filter(k => num_(k.Sealed) > 0 || num_(k.OpenedBase) > 0).forEach(k => {
    const sku = str_(k.SKU);
    const e = kByS[sku] || (kByS[sku] = { SKU: sku, ProductName: k.ProductName, Unit: str_(k.Unit) || 'unit', Sealed: 0, OpenedBase: 0, batches: [] });
    e.Sealed += num_(k.Sealed);
    e.OpenedBase = roundQty_(e.OpenedBase + num_(k.OpenedBase), 3);
    const ex = expiryInfo_(k.BBDate);
    e.batches.push({ LotNo: str_(k.LotNo), BBDate: k.BBDate, Sealed: num_(k.Sealed), OpenedBase: num_(k.OpenedBase), ExpiryStatus: ex.status, DaysToExpiry: ex.days });
  });
  const kitchen = Object.keys(kByS).map(sku => {
    const e = kByS[sku];
    e.Content = productContent_(prodMap[sku] || {});
    e.batches.sort((a, b) => bbTime_(a.BBDate) - bbTime_(b.BBDate));
    e.Expired = e.batches.some(b => b.ExpiryStatus === 'EXPIRED');
    return e;
  }).sort((a, b) => str_(a.ProductName).localeCompare(str_(b.ProductName)));

  const products = prods.map(p => {
    const key = productKey_(p);
    const k = kByS[key];
    return {
      SKU: key, Code: str_(p.SKU), Name: p.Name, Unit: str_(p.Unit) || 'unit', Category: p.Category, PackSize: str_(p.PackSize),
      Available: sealedWh[key] || 0, KitchenSealed: k ? k.Sealed : 0, KitchenOpened: k ? k.OpenedBase : 0, Content: productContent_(p),
      // pull-out suggestions: near-expiry stock should be used first
      NextBB: firstLot[key] ? firstLot[key].BBDate : '', NextLotNo: firstLot[key] ? firstLot[key].LotNo : '',
      NextQty: firstLot[key] ? firstLot[key].Qty : 0, DaysToExpiry: firstLot[key] ? firstLot[key].Days : null,
      NearExpiry: !!firstLot[key] && firstLot[key].Status === 'NEAR_EXPIRY',
    };
  }).filter(p => p.Available > 0);

  const all = pullOutsWithLines_();
  const log = readAll_('KitchenLog').filter(l => l.Type !== 'RECEIVED').sort((a, b) => (b.Timestamp || 0) - (a.Timestamp || 0)).slice(0, 100);
  return {
    products: products,
    kitchen: kitchen,
    out: all.filter(r => r.Status === 'OUT'),
    history: all.filter(r => r.Status !== 'OUT').slice(0, 150),
    log: log,
  };
}

/**
 * Pull out several products from the warehouse into kitchen inventory.
 * p = { purpose, notes, lines: [{ sku, units }] }
 */
function pullOut_(p) {
  const u = require_('kitchen.pullout');
  ensureKitchenSchema_();
  const raw = (p.lines || []).filter(l => str_(l.sku) && num_(l.units) > 0);
  if (!raw.length) throw new Error('Add at least one product with the number of sealed units.');
  return withLock_(() => {
    const products = productMap_();
    const seen = {};
    const plan = raw.map((l, i) => {
      const n = 'Line ' + (i + 1) + ': ';
      const sku = str_(l.sku);
      const prod = products[sku];
      if (!prod) throw new Error(n + 'choose a product.');
      if (seen[sku]) throw new Error(prod.Name + ' is listed twice. Combine it into one line.');
      seen[sku] = true;
      const units = num_(l.units);
      if (Math.floor(units) !== units) throw new Error(n + prod.Name + ': sealed units must be a whole number.');
      const have = usableLots_(sku).reduce((s, x) => s + num_(x.QtyOnHand), 0);
      if (units > have) throw new Error(n + 'only ' + have + ' sealed ' + (prod.Unit || 'unit') + '(s) of ' + prod.Name + ' in the warehouse (expired stock excluded).');
      return { sku: sku, prod: prod, content: productContent_(prod), units: units };
    });

    const now = new Date();
    const id = nextSeq_('KPO');
    const lotPatches = [], moves = [], lineRows = [], logs = [], kAdds = [], kPatches = [];
    const kitchen = readAll_('KitchenStock');
    plan.forEach((x, i) => {
      const alloc = [];
      let left = x.units;
      usableLots_(x.sku).forEach(l => {
        if (left <= 0) return;
        const take = Math.min(left, num_(l.QtyOnHand));
        left -= take;
        l.QtyOnHand = num_(l.QtyOnHand) - take;
        lotPatches.push({ row: l._row, patch: { QtyOnHand: l.QtyOnHand, UpdatedAt: now } });
        alloc.push({ lotId: l.LotID, lotNo: str_(l.LotNo), bbDate: fmtDate_(l.BBDate), units: take });
        moves.push(movement_('KITCHEN_OUT', l, -take, 0, 'Kitchen', id, u, str_(p.purpose) || 'Kitchen pull-out'));
        // into kitchen inventory (same batch)
        const row = { SKU: x.sku, ProductName: x.prod.Name, Unit: str_(x.prod.Unit) || 'unit', LotID: l.LotID, LotNo: str_(l.LotNo), BBDate: l.BBDate,
          BaseUnit: x.content ? x.content.baseUnit : '', ContentBase: x.content ? x.content.base : 0 };
        const k = kitchen.find(r => r.LotID === l.LotID) || kAdds.find(r => r.LotID === l.LotID);
        if (k && k._row) { k.Sealed = num_(k.Sealed) + take; kPatches.push({ row: k._row, patch: { Sealed: k.Sealed, UpdatedAt: now } }); }
        else if (k) k.Sealed += take;
        else kAdds.push(Object.assign(row, { Sealed: take, OpenedBase: 0, UpdatedAt: now }));
        logs.push(kitchenLog_('RECEIVED', row, take, 0, '', row.BaseUnit, id, u, 'From warehouse'));
      });
      const cb = x.content ? x.content.base : 0;
      lineRows.push({
        PullOutID: id, LineNo: i + 1, SKU: x.sku, ProductName: x.prod.Name, Unit: str_(x.prod.Unit) || 'unit',
        Units: x.units, OpenedTakenBase: 0, ContentBase: cb, BaseUnit: x.content ? x.content.baseUnit : '',
        TotalBase: roundQty_(x.units * cb, 3), Allocation: JSON.stringify(alloc),
      });
    });

    updateRows_('Lots', lotPatches);
    appendRows_('Movements', moves);
    updateRows_('KitchenStock', kPatches);
    appendRows_('KitchenStock', kAdds);
    appendRows_('KitchenLog', logs);
    appendRow_('PullOuts', { PullOutID: id, Date: now, Status: 'OUT', Purpose: str_(p.purpose), PulledBy: u.email, Notes: str_(p.notes), Lines: lineRows.length });
    appendRows_('PullOutLines', lineRows);
    return { pullOutId: id, lines: lineRows.length };
  });
}

/**
 * Leftovers report for a pull-out: per product, units still sealed and the opened leftover. Both stay in the kitchen.
 * Sealed units may also go back to the warehouse (returnUnits ≤ still sealed) if confirmed unopened & undamaged.
 * p = { pullOutId, notes, allUsed, confirmUndamaged, lines: [{ lineNo, unopenedUnits, returnUnits, leftoverQty, leftoverUnit }] }
 */
function returnPullOut_(p) {
  const u = require_('kitchen.pullout');
  ensureKitchenSchema_();
  return withLock_(() => {
    const po = readAll_('PullOuts').find(r => r.PullOutID === p.pullOutId);
    if (!po) throw new Error('Pull-out not found.');
    if (po.Status !== 'OUT') throw new Error('The leftovers for this pull-out were already recorded.');
    const lines = readAll_('PullOutLines').filter(l => l.PullOutID === po.PullOutID).sort((a, b) => num_(a.LineNo) - num_(b.LineNo));
    if (!lines.length) throw new Error('This pull-out has no products.');
    const entries = {};
    (p.allUsed ? [] : (p.lines || [])).forEach(e => { entries[num_(e.lineNo)] = e; });
    const kitchen = readAll_('KitchenStock');

    const plan = lines.map(l => {
      const e = entries[num_(l.LineNo)] || {};
      const cb = num_(l.ContentBase);
      const dim = DIM_OF_BASE_[str_(l.BaseUnit)] || null;
      const n = l.ProductName + ': ';
      const sealedLeft = num_(e.unopenedUnits);
      if (sealedLeft < 0 || Math.floor(sealedLeft) !== sealedLeft) throw new Error(n + 'units still sealed must be a whole number.');
      if (sealedLeft > num_(l.Units)) throw new Error(n + 'only ' + l.Units + ' unit(s) were pulled out.');
      const toWh = num_(e.returnUnits);
      if (toWh < 0 || Math.floor(toWh) !== toWh) throw new Error(n + 'units back to the warehouse must be a whole number.');
      if (toWh > sealedLeft) throw new Error(n + 'only sealed units can go back to the warehouse (' + sealedLeft + ' still sealed).');
      if (toWh && !p.confirmUndamaged) throw new Error('Confirm the units going back to the warehouse are unopened and undamaged.');
      let leftover = 0;
      if (num_(e.leftoverQty) > 0) {
        if (!dim || !cb) throw new Error(n + 'set the content per unit (Products page) to record an opened leftover.');
        const b = toBase_(e.leftoverQty, e.leftoverUnit || UNIT_BASE[dim]);
        if (b.dim !== dim) throw new Error(n + 'enter the leftover by ' + dim + ' (e.g. ' + UNIT_CHOICES[dim].slice(0, 2).join(' or ') + ').');
        leftover = roundQty_(b.base, 3);
      }
      const opened = num_(l.Units) - sealedLeft;                 // units opened in the kitchen
      const openedBase = roundQty_(opened * cb, 3);
      if (cb && leftover > openedBase + 0.0005) throw new Error(n + 'leftover (' + fmtBase_(leftover, dim) + ') is more than was opened (' + fmtBase_(openedBase, dim) + ').');
      // the opened units come out of this pull-out's batches in kitchen inventory, earliest first
      const alloc = parseJson_(l.Allocation, []);
      const rows = alloc.map(a => kitchen.find(k => k.LotID === a.lotId)).filter(Boolean);
      const sealedThere = rows.reduce((s, k) => s + num_(k.Sealed), 0);
      if (opened > sealedThere) throw new Error(n + 'kitchen inventory has only ' + sealedThere + ' sealed of this batch left. Use "Use / count" on Kitchen inventory instead.');
      return { l: l, sealedLeft: sealedLeft, toWh: toWh, opened: opened, leftover: leftover, openedBase: openedBase, cb: cb, dim: dim, rows: rows };
    });

    const now = new Date();
    const patches = {}, logs = [], lineUpdates = [];
    const patch = (k, f, v) => { (patches[k._row] = patches[k._row] || { UpdatedAt: now })[f] = v; };
    let anyLeft = false;
    plan.forEach(x => {
      let toOpen = x.opened;
      x.rows.forEach(k => {
        if (toOpen <= 0) return;
        const take = Math.min(toOpen, num_(k.Sealed));
        toOpen -= take;
        k.Sealed = num_(k.Sealed) - take;
        patch(k, 'Sealed', k.Sealed);
      });
      const used = x.cb ? roundQty_(x.openedBase - x.leftover, 3) : '';
      const target = x.rows[0];
      if (x.leftover && target) {
        target.OpenedBase = roundQty_(num_(target.OpenedBase) + x.leftover, 3);
        patch(target, 'OpenedBase', target.OpenedBase);
      }
      if (x.opened) logs.push(kitchenLog_('LEFTOVER', target || x.l, -x.opened, x.leftover, used, x.l.BaseUnit, po.PullOutID, u,
        (x.leftover ? 'Opened ' + x.opened + ', leftover kept' : 'Opened ' + x.opened + ', all used') + (p.notes ? ': ' + str_(p.notes) : '')));
      if (x.sealedLeft || x.leftover) anyLeft = true;
      lineUpdates.push({ row: x.l._row, patch: { ReturnedUnits: x.sealedLeft, LeftoverBase: x.leftover, UsedBase: used, ToWarehouse: x.toWh } });
    });

    // sealed units going back to the warehouse (from this pull-out's batches)
    const wh = { lotPatches: [], moves: [], logs: [] };
    plan.filter(x => x.toWh).forEach(x => {
      const r = kitchenToWarehouse_(x.rows, x.toWh, po.PullOutID, u, str_(p.notes));
      r.kPatches.forEach(kp => { patches[kp.row] = Object.assign(patches[kp.row] || {}, kp.patch); });
      wh.lotPatches = wh.lotPatches.concat(r.lotPatches); wh.moves = wh.moves.concat(r.moves); wh.logs = wh.logs.concat(r.logs);
    });

    updateRows_('KitchenStock', Object.keys(patches).map(r => ({ row: Number(r), patch: patches[r] })));
    updateRows_('Lots', wh.lotPatches);
    appendRows_('Movements', wh.moves);
    appendRows_('KitchenLog', wh.logs);
    appendRows_('KitchenLog', logs);
    updateRows_('PullOutLines', lineUpdates);
    updateRow_('PullOuts', po._row, { Status: anyLeft ? 'RETURNED' : 'USED', ReturnedBy: u.email, ReturnedAt: now, ReturnNotes: str_(p.notes) });
    return { used: plan.map(x => ({ product: x.l.ProductName, label: x.cb ? fmtBase_(x.openedBase - x.leftover, x.dim) : x.opened + ' ' + x.l.Unit })) };
  });
}

/**
 * Use / count kitchen stock of one product: sealed units opened now, and the opened amount left after.
 * Used = units opened × content + opened before − opened left now.
 * p = { sku, openUnits, leftQty, leftUnit, notes }
 */
function kitchenUse_(p) {
  const u = require_('kitchen.pullout');
  ensureKitchenSchema_();
  return withLock_(() => {
    const sku = str_(p.sku);
    const rows = kitchenRows_(sku);
    if (!rows.length) throw new Error('This product is not in kitchen inventory.');
    const content = productContent_(productMap_()[sku] || {}) || (num_(rows[0].ContentBase) ? { base: num_(rows[0].ContentBase), dim: DIM_OF_BASE_[str_(rows[0].BaseUnit)], baseUnit: str_(rows[0].BaseUnit) } : null);
    const sealed = rows.reduce((s, k) => s + num_(k.Sealed), 0);
    const openedNow = rows.reduce((s, k) => s + num_(k.OpenedBase), 0);
    const openUnits = num_(p.openUnits);
    if (openUnits < 0 || Math.floor(openUnits) !== openUnits) throw new Error('Sealed units opened must be a whole number.');
    if (openUnits > sealed) throw new Error('Only ' + sealed + ' sealed in kitchen inventory.');
    let left;
    if (content) {
      left = str_(p.leftQty) === '' ? (openUnits ? 0 : openedNow) : roundQty_(toBase_(p.leftQty, p.leftUnit || content.baseUnit).base, 3);
      if (str_(p.leftQty) !== '' && toBase_(p.leftQty, p.leftUnit || content.baseUnit).dim !== content.dim) throw new Error('Enter the amount by ' + content.dim + '.');
    } else {
      if (num_(p.leftQty) > 0) throw new Error('Set the content per unit (Products page) to track opened amounts.');
      left = 0;
    }
    const available = roundQty_(openUnits * (content ? content.base : 0) + openedNow, 3);
    if (left > available + 0.0005) throw new Error('Left now (' + fmtBase_(left, content.dim) + ') is more than there was (' + fmtBase_(available, content.dim) + ').');
    const used = content ? roundQty_(available - left, 3) : '';
    if (!openUnits && content && used <= 0) throw new Error('Nothing used: enter the units opened or a smaller amount left.');

    const now = new Date();
    const patches = [];
    let toOpen = openUnits;
    rows.forEach(k => {
      const pt = { UpdatedAt: now };
      if (toOpen > 0 && num_(k.Sealed) > 0) { const t = Math.min(toOpen, num_(k.Sealed)); toOpen -= t; pt.Sealed = num_(k.Sealed) - t; }
      pt.OpenedBase = 0;
      patches.push({ row: k._row, patch: pt });
    });
    patches[0].patch.OpenedBase = left;   // what is left now sits on the earliest batch
    updateRows_('KitchenStock', patches);
    appendRow_('KitchenLog', kitchenLog_('USED', rows[0], -openUnits, roundQty_(left - openedNow, 3), used, content ? content.baseUnit : '', '', u, str_(p.notes) || 'Kitchen use'));
    return { used: used, usedLabel: content ? fmtBase_(used, content.dim) : openUnits + ' unit(s)' };
  });
}

/** Write off spoiled kitchen stock: sealed units and / or an opened amount, with a reason. p = { sku, sealedUnits, openedQty, openedUnit, notes } */
function kitchenDiscard_(p) {
  const u = require_('kitchen.pullout');
  ensureKitchenSchema_();
  if (!str_(p.notes)) throw new Error('Say why it is discarded (e.g. spoiled, past opened shelf life, dropped).');
  return withLock_(() => {
    const sku = str_(p.sku);
    const rows = kitchenRows_(sku);
    if (!rows.length) throw new Error('This product is not in kitchen inventory.');
    const content = productContent_(productMap_()[sku] || {});
    const sealed = rows.reduce((s, k) => s + num_(k.Sealed), 0);
    const opened = rows.reduce((s, k) => s + num_(k.OpenedBase), 0);
    const units = num_(p.sealedUnits);
    if (units < 0 || Math.floor(units) !== units) throw new Error('Sealed units must be a whole number.');
    if (units > sealed) throw new Error('Only ' + sealed + ' sealed in kitchen inventory.');
    let amt = 0;
    if (num_(p.openedQty) > 0) {
      if (!content) throw new Error('Set the content per unit (Products page) to discard an opened amount.');
      const b = toBase_(p.openedQty, p.openedUnit || content.baseUnit);
      if (b.dim !== content.dim) throw new Error('Enter the amount by ' + content.dim + '.');
      amt = roundQty_(b.base, 3);
    }
    if (amt > opened + 0.0005) throw new Error('Only ' + fmtBase_(opened, content.dim) + ' opened in kitchen inventory.');
    if (!units && !amt) throw new Error('Enter the sealed units and / or the opened amount to discard.');
    const now = new Date();
    const patches = [];
    let u2 = units, a2 = amt;
    rows.forEach(k => {   // expired / earliest batches go first
      const pt = { UpdatedAt: now };
      if (u2 > 0 && num_(k.Sealed) > 0) { const t = Math.min(u2, num_(k.Sealed)); u2 -= t; pt.Sealed = num_(k.Sealed) - t; }
      if (a2 > 0 && num_(k.OpenedBase) > 0) { const t = Math.min(a2, num_(k.OpenedBase)); a2 = roundQty_(a2 - t, 3); pt.OpenedBase = roundQty_(num_(k.OpenedBase) - t, 3); }
      if (Object.keys(pt).length > 1) patches.push({ row: k._row, patch: pt });
    });
    updateRows_('KitchenStock', patches);
    appendRow_('KitchenLog', kitchenLog_('DISCARDED', rows[0], -units, -amt, '', content ? content.baseUnit : '', '', u, str_(p.notes)));
    return { ok: true };
  });
}
