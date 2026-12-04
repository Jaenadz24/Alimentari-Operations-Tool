/**
 * MonthEnd.gs — Month-end inventory and spot checks.
 * Start a count -> system quantities are snapshotted per lot -> Admin & warehouse enter physical counts
 * -> variances shown -> Admin posts, and the system is adjusted to tally with the manual count.
 */

function listCounts_() {
  requireView_('inventory.view');
  const stats = {};
  readAll_('CountLines').forEach(l => {
    const s = stats[l.CountID] || (stats[l.CountID] = { lines: 0, counted: 0, withVariance: 0 });
    s.lines++;
    if (l.PhysicalQty !== '' && l.PhysicalQty !== null) {
      s.counted++;
      if (num_(l.Variance) !== 0) s.withVariance++;
    }
  });
  return readAll_('Counts')
    .map(c => Object.assign({}, c, stats[c.CountID] || { lines: 0, counted: 0, withVariance: 0 }))
    .sort((a, b) => (b.CreatedAt || 0) - (a.CreatedAt || 0));
}

function getCount_(p) {
  requireView_('inventory.view');
  const count = readAll_('Counts').find(c => c.CountID === p.countId);
  if (!count) throw new Error('Count not found.');
  const lines = readAll_('CountLines').filter(l => l.CountID === p.countId)
    .sort((a, b) => str_(a.ProductName).localeCompare(str_(b.ProductName)) || bbTime_(a.BBDate) - bbTime_(b.BBDate));
  return { count: count, lines: lines };
}

function startCount_(p) {
  const u = require_('count.edit');
  const type = p.type === 'SPOT CHECK' ? 'SPOT CHECK' : 'MONTH-END';
  const period = str_(p.period) || Utilities.formatDate(new Date(), tz_(), 'yyyy-MM');
  return withLock_(() => {
    if (readAll_('Counts').some(c => c.Status === 'OPEN')) throw new Error('Finish or post the open count first.');
    const lots = readAll_('Lots').filter(l => num_(l.QtyOnHand) !== 0 && (!p.sku || str_(l.SKU) === str_(p.sku)));
    if (!lots.length) throw new Error('No stock on hand to count.');
    const id = nextSeq_('CNT');
    appendRow_('Counts', { CountID: id, Type: type, Period: period, Status: 'OPEN', CreatedBy: u.email, CreatedAt: new Date(), Notes: str_(p.notes) });
    appendRows_('CountLines', lots.map(l => ({
      CountID: id, LotID: l.LotID, SKU: str_(l.SKU), ProductName: l.ProductName, LotNo: str_(l.LotNo), BBDate: l.BBDate,
      SystemQty: num_(l.QtyOnHand), PhysicalQty: '', Variance: '', CountedBy: '', Remarks: '',
    })));
    return { countId: id, lines: lots.length };
  });
}

function saveCount_(p) {
  const u = require_('count.edit');
  return withLock_(() => {
    const count = readAll_('Counts').find(c => c.CountID === p.countId);
    if (!count) throw new Error('Count not found.');
    if (count.Status !== 'OPEN') throw new Error('This count is already posted.');
    const byLot = {};
    readAll_('CountLines').filter(l => l.CountID === p.countId).forEach(l => { byLot[l.LotID] = l; });
    const updates = [];
    (p.lines || []).forEach(e => {
      const l = byLot[e.lotId];
      if (!l) return;
      const hasQty = e.physicalQty !== '' && e.physicalQty !== null && e.physicalQty !== undefined;
      const phys = hasQty ? num_(e.physicalQty) : '';
      if (hasQty && phys < 0) throw new Error('Physical count cannot be negative (' + l.ProductName + ').');
      updates.push({ row: l._row, patch: {
        PhysicalQty: phys, Variance: hasQty ? phys - num_(l.SystemQty) : '',
        CountedBy: hasQty ? u.email : '', Remarks: str_(e.remarks),
      } });
    });
    updateRows_('CountLines', updates);
    return { saved: updates.length };
  });
}

function postCount_(p) {
  const u = require_('count.post');
  return withLock_(() => {
    const count = readAll_('Counts').find(c => c.CountID === p.countId);
    if (!count) throw new Error('Count not found.');
    if (count.Status !== 'OPEN') throw new Error('Already posted.');
    const lines = readAll_('CountLines').filter(l => l.CountID === p.countId);
    const missing = lines.filter(l => l.PhysicalQty === '' || l.PhysicalQty === null);
    if (missing.length) throw new Error(missing.length + ' lot(s) have no physical count yet. Enter 0 if none were found.');
    const variances = lines.filter(l => num_(l.Variance) !== 0);
    const unexplained = variances.filter(l => !str_(l.Remarks));
    if (unexplained.length) throw new Error('Add remarks for every lot with a variance (' + unexplained.length + ' missing).');

    const lots = readAll_('Lots');
    const byId = {};
    lots.forEach(l => { byId[l.LotID] = l; });
    const now = new Date();
    const updates = [], moves = [];
    variances.forEach(v => {
      const lot = byId[v.LotID];
      if (!lot) return;
      const delta = num_(v.Variance);
      updates.push({ row: lot._row, patch: { QtyOnHand: Math.max(0, num_(lot.QtyOnHand) + delta), UpdatedAt: now } });
      moves.push(movement_('COUNT_ADJUST', lot, delta, 0, count.Type, count.CountID, u, v.Remarks));
    });
    updateRows_('Lots', updates);
    appendRows_('Movements', moves);
    updateRow_('Counts', count._row, { Status: 'POSTED', PostedBy: u.email, PostedAt: now });
    return { adjusted: variances.length, netVariance: variances.reduce((s, v) => s + num_(v.Variance), 0) };
  });
}

/* ---------- Monthly stock breakdown (per product) ----------
 *
 *   Beginning (stock on the 1st)  + Stocked in + Returns − Dispatched − Kitchen pull-outs − Damaged / expired ± Adjustments
 *   = Ending (end of the month, or now for the current month)
 *
 * With a count (p.countId): "Expected at count" = the system stock when the count was started (what the physical
 * count is compared with). Movements between the month end and the count start are shown separately.
 * Built from the Movements log and the current lot quantities, so every figure ties back to Stock Movements.
 */
const MONTH_BUCKETS_ = {
  STOCK_IN: 'In', RETURN: 'Returns', KITCHEN_RETURN: 'Returns', STOCK_OUT: 'Dispatched', KITCHEN_OUT: 'Kitchen',
  DAMAGED: 'Loss', EXPIRED: 'Loss', COUNT_ADJUST: 'Adjust',
};

function monthReport_(p) {
  requireView_('inventory.view');
  return monthReportData_(p);
}

/** The breakdown itself (no sign-in check: also used by the automatic end-of-month report, Reports.gs). */
function monthReportData_(p) {
  p = p || {};
  let count = null;
  if (p.countId) {
    count = readAll_('Counts').find(c => c.CountID === p.countId);
    if (!count) throw new Error('Count not found.');
  }
  const period = str_(p.period) || (count ? str_(count.Period) : '') || Utilities.formatDate(new Date(), tz_(), 'yyyy-MM');
  if (!/^\d{4}-\d{2}$/.test(period)) throw new Error('Choose a month (YYYY-MM).');
  const start = parseDate_(period + '-01');
  const end = addMonths_(start, 1);
  const now = new Date();
  const cut = count && count.CreatedAt instanceof Date ? count.CreatedAt : null;   // count start = "expected" moment

  const rows = {};
  const row = (sku, name) => rows[sku] || (rows[sku] = {
    SKU: sku, ProductName: name || '', Unit: '', NowQty: 0, In: 0, Returns: 0, Dispatched: 0, Kitchen: 0, Loss: 0, Adjust: 0,
    AfterStart: 0, AfterEnd: 0, AfterCut: 0, MonthEndToCut: 0, Physical: null, CountedLots: 0, CountLots: 0, SystemAtCount: 0,
  });
  readAll_('Lots').forEach(l => { const r = row(str_(l.SKU), l.ProductName); r.NowQty += num_(l.QtyOnHand); });
  readAll_('Movements').forEach(m => {
    if (!(m.Timestamp instanceof Date) || m.Timestamp < start) return;
    const q = num_(m.Qty);
    if (!q) return;                                   // set-aside only (received damaged, disposed): not in on-hand stock
    const r = row(str_(m.SKU), m.ProductName);
    r.AfterStart += q;
    if (m.Timestamp >= end) r.AfterEnd += q;
    if (cut && m.Timestamp >= cut) r.AfterCut += q;
    if (cut && m.Timestamp >= end && m.Timestamp < cut) r.MonthEndToCut += q;
    if (m.Timestamp < end) {
      const b = MONTH_BUCKETS_[m.Type] || 'Adjust';
      r[b] += (b === 'Dispatched' || b === 'Kitchen' || b === 'Loss') ? -q : q;   // outflows shown as positive numbers
    }
  });
  if (count) {
    readAll_('CountLines').filter(l => l.CountID === count.CountID).forEach(l => {
      const r = row(str_(l.SKU), l.ProductName);
      r.CountLots++;
      r.SystemAtCount += num_(l.SystemQty);
      if (l.PhysicalQty !== '' && l.PhysicalQty !== null) { r.CountedLots++; r.Physical = (r.Physical || 0) + num_(l.PhysicalQty); }
    });
  }
  const prods = productMap_();
  const out = Object.keys(rows).map(k => {
    const r = rows[k], pr = prods[k] || {};
    const beginning = r.NowQty - r.AfterStart;
    const ending = r.NowQty - r.AfterEnd;           // = beginning + this month's movements
    const o = {
      SKU: k, Code: skuLabel_(k), ProductName: str_(pr.Name) || r.ProductName, Unit: str_(pr.Unit) || 'pc', Category: str_(pr.Category),
      Beginning: beginning, In: r.In, Returns: r.Returns, Dispatched: r.Dispatched, Kitchen: r.Kitchen, Loss: r.Loss, Adjust: r.Adjust,
      Ending: ending,
    };
    if (count) {
      o.AfterMonthEnd = r.MonthEndToCut;               // movements between month end and the count start (usually 0)
      o.Expected = r.NowQty - r.AfterCut;              // system stock when the count started
      o.Physical = r.Physical;
      o.CountedLots = r.CountedLots; o.CountLots = r.CountLots;
      o.Variance = r.Physical === null ? null : r.Physical - o.Expected;
    }
    return o;
  }).filter(o => o.Beginning || o.In || o.Returns || o.Dispatched || o.Kitchen || o.Loss || o.Adjust || o.Ending ||
    (count && (o.Expected || o.CountLots)))
    .sort((a, b) => a.ProductName.localeCompare(b.ProductName));

  const sum = k => out.reduce((s, o) => s + (num_(o[k]) || 0), 0);
  const totals = {};
  ['Beginning', 'In', 'Returns', 'Dispatched', 'Kitchen', 'Loss', 'Adjust', 'Ending', 'AfterMonthEnd', 'Expected', 'Physical', 'Variance'].forEach(k => { totals[k] = sum(k); });
  return {
    period: period, label: Utilities.formatDate(start, tz_(), 'MMMM yyyy'),
    from: start, to: addDays_(end, -1), current: now < end,
    countId: count ? count.CountID : '', countType: count ? count.Type : '', countStarted: cut || '',
    rows: out, totals: totals,
  };
}

/** The monthly breakdown as a Google Sheet (saved in the documents folder). Returns its link. */
function monthReportSheet_(p) {
  const r = monthReport_(p);
  const withCount = !!r.countId;
  const head = ['SKU', 'Product', 'Unit', 'Beginning', 'Stocked in', 'Returns', 'Delivered', 'Kitchen Pull-outs', 'Damaged / expired', 'Adjustments', 'Ending']
    .concat(withCount ? ['After month end', 'Expected at count', 'Physical', 'Variance'] : []);
  const line = o => [o.Code, o.ProductName, o.Unit, o.Beginning, o.In, o.Returns, o.Dispatched, o.Kitchen, o.Loss, o.Adjust, o.Ending]
    .concat(withCount ? [o.AfterMonthEnd, o.Expected, o.Physical === null ? '' : o.Physical, o.Variance === null ? '' : o.Variance] : []);
  const t = r.totals;
  const totalRow = ['', 'TOTAL', '', t.Beginning, t.In, t.Returns, t.Dispatched, t.Kitchen, t.Loss, t.Adjust, t.Ending]
    .concat(withCount ? [t.AfterMonthEnd, t.Expected, t.Physical, t.Variance] : []);
  const title = 'Alimentari stock ' + r.period + (withCount ? ' · ' + r.countType + ' ' + r.countId : '');
  const ss = SpreadsheetApp.create(title);
  const sh = ss.getSheets()[0];
  sh.setName(r.period);
  sh.getRange(1, 1).setValue(title).setFontWeight('bold').setFontSize(13).setFontColor('#8E1F1F');
  sh.getRange(2, 1).setValue('Beginning + Stocked in + Returns − Delivered − Kitchen Pull-outs − Damaged/expired ± Adjustments = Ending · generated ' +
    Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd HH:mm'));
  sh.getRange(4, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#8E1F1F').setFontColor('#FFFFFF');
  if (r.rows.length) sh.getRange(5, 1, r.rows.length, head.length).setValues(r.rows.map(line));
  sh.getRange(5 + r.rows.length, 1, 1, head.length).setValues([totalRow]).setFontWeight('bold').setBorder(true, null, null, null, null, null);
  sh.setFrozenRows(4);
  sh.getRange(5, 1, r.rows.length + 1, 1).setNumberFormat('@');
  sh.autoResizeColumns(1, head.length);
  SpreadsheetApp.flush();
  const file = DriveApp.getFileById(ss.getId());
  try { file.moveTo(folder_('DOCS_FOLDER_ID')); } catch (e) { /* stays in My Drive */ }
  shareFile_(file);
  return Object.assign({ name: title }, reportLinks_(ss.getId()));   // Excel / Print / Google Sheet (Reports.gs)
}
