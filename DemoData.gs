/**
 * DemoData.gs — fills the system with realistic dummy transactions so the Dashboard charts can be tested.
 *
 * - Uses the EXISTING products only (nothing is added to or changed in Products).
 * - Adds stock lots, incoming stocks, stock movements, orders (open + delivered) and, only if there are
 *   fewer than 4 active clients, a few demo clients.
 * - Every demo record's ID starts with "DEMO-", so "Remove demo data" deletes exactly those rows.
 * - Demo movements are NOT written into the horizontal stock ledger file.
 *
 * Sheet menu: Alimentari > Load demo data… / Remove demo data…
 */

const DEMO_PREFIX = 'DEMO-';

/** Tab -> column that holds the record ID (used to find demo rows). */
const DEMO_TABS = {
  Orders: 'OrderID', OrderLines: 'OrderID', Lots: 'LotID', Movements: 'MoveID',
  Receiving: 'ReceivingID', ReceivingLines: 'ReceivingID', Clients: 'ClientID', AuditLog: 'RecordID',
  Counts: 'CountID', CountLines: 'CountID', PullOuts: 'PullOutID', PullOutLines: 'PullOutID',
  KitchenStock: 'LotID', KitchenLog: 'LogID',
};

function loadDemoData() {
  ownerOnly_();
  _SS = SpreadsheetApp.getActiveSpreadsheet();
  const ui = SpreadsheetApp.getUi();
  const r = ui.alert('Load demo data',
    'This adds dummy stock lots, incoming stocks, movements and orders (IDs start with DEMO-) using your existing products. ' +
    'Products are not changed.\n\nDemo stock will show in Stock on Hand until you run "Remove demo data".\n\nContinue?',
    ui.ButtonSet.YES_NO);
  if (r !== ui.Button.YES) return;
  ui.alert('Demo data loaded', loadDemoData_(), ui.ButtonSet.OK);
}

function removeDemoData() {
  ownerOnly_();
  _SS = SpreadsheetApp.getActiveSpreadsheet();
  const ui = SpreadsheetApp.getUi();
  const r = ui.alert('Remove demo data', 'Delete every row whose ID starts with DEMO- (orders, lots, movements, incoming stocks, demo clients)?', ui.ButtonSet.YES_NO);
  if (r !== ui.Button.YES) return;
  ui.alert('Demo data removed', removeDemoData_(), ui.ButtonSet.OK);
}

/* ---------- helpers ---------- */

function demoRand_(a, b) { return a + Math.floor(Math.random() * (b - a + 1)); }
function demoPick_(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function demoShuffle_(arr) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
function demoId_(kind, n, w) { return DEMO_PREFIX + kind + '-' + ('0000' + n).slice(-(w || 4)); }
function demoAt_(day, h) { const d = new Date(day.getTime()); d.setHours(h || demoRand_(8, 17), demoRand_(0, 59), 0, 0); return d; }

/** Like appendRows_ but never touches the stock ledger file. */
function demoAppend_(name, objs) {
  if (!objs.length) return;
  const sh = sheet_(name);
  const h = headers_(name);
  sh.getRange(sh.getLastRow() + 1, 1, objs.length, h.length).setValues(objs.map(o => h.map(k => cellValue_(o[k]))));
  invalidate_(name);
}

/* ---------- load ---------- */

/** Sheet menu: stock movements only (stock in / out / damaged + the lots and incoming stocks behind them). No orders, no clients. */
function loadDemoMovements() {
  ownerOnly_();
  _SS = SpreadsheetApp.getActiveSpreadsheet();
  const ui = SpreadsheetApp.getUi();
  const r = ui.alert('Load demo stock movements',
    'This adds 6 months of dummy stock in, stock out and damaged movements (IDs start with DEMO-), with the stock lots and ' +
    'incoming stocks they belong to, plus 6 demo clients and month-end / spot check counts, using your existing products. No orders are added and Products are not changed.\n\n' +
    'Demo stock will show in Stock on Hand until you run "Remove demo data".\n\nContinue?', ui.ButtonSet.YES_NO);
  if (r !== ui.Button.YES) return;
  ui.alert('Demo stock movements loaded', loadDemoData_({ movementsOnly: true }), ui.ButtonSet.OK);
}

function loadDemoData_(opts) {
  const only = !!(opts && opts.movementsOnly);
  return withLock_(() => {
    if (readAll_('Movements').some(m => str_(m.MoveID).indexOf(DEMO_PREFIX) === 0)) {
      throw new Error('Demo data is already loaded. Run "Remove demo data" first.');
    }
    const products = readAll_('Products').filter(p => productKey_(p) && isTrue_(p.Active));
    if (products.length < 5) throw new Error('At least 5 active products are needed. Import the pricelist first.');

    if (typeof ensureKitchenSchema_ === 'function') ensureKitchenSchema_();   // PullOuts tabs + OpenedQty columns
    const today = today_(), now = new Date();
    const user = str_(Session.getEffectiveUser().getEmail()) || 'demo';
    const nearMonths = num_(setting_('NEAR_EXPIRY_MONTHS', 3));
    const nearLimit = addMonths_(today, nearMonths);

    // ---- clients (only if there are too few real ones) ----
    let clients = readAll_('Clients').filter(c => str_(c.ClientID) && isTrue_(c.Active));
    const newClients = [];
    {   // demo clients are always added (IDs DEMO-CL-..)
      [['Casa Verde Restaurant', 'COD', 0, 0, 'Makati City'],
       ['Harbor View Hotel', 'Net 30', 30, 300000, 'Pasay City'],
       ['Bella Trattoria', 'Net 15', 15, 120000, 'Quezon City'],
       ['Green Basket Grocer', 'Net 30', 30, 250000, 'Taguig City'],
       ['Cafe Amalfi', 'COD', 0, 0, 'Pasig City'],
       ['Summit Events Catering', 'Net 45', 45, 400000, 'Mandaluyong City'],
      ].forEach((c, i) => newClients.push({
        ClientID: demoId_('CL', i + 1, 2), Name: c[0] + ' (demo)', ContactPerson: 'Demo Contact', Phone: '0917 000 00' + (10 + i),
        Address: c[4], PaymentTerms: c[1], TermsDays: c[2], CreditLimit: c[3], Active: true, CreatedAt: now,
      }));
      demoAppend_('Clients', newClients);
      clients = clients.concat(newClients);
    }

    // ---- incoming stocks: 10 checked deliveries over the last ~6 months ----
    const suppliers = ['Demo Supplier – Italia Imports', 'Demo Supplier – Euro Fine Foods', 'Demo Supplier – Manila Cold Chain'];
    const locations = ['Main Warehouse', 'Chiller 1', 'Dry Storage A'];
    const receivings = [];
    for (let i = 0; i < 10; i++) {
      const day = addDays_(today, -(170 - i * 17) - demoRand_(0, 3));
      receivings.push({
        ReceivingID: demoId_('RCV', i + 1, 3), Date: day, Supplier: demoPick_(suppliers), SupplierRef: 'INV-' + demoRand_(10000, 99999),
        Status: 'STOCKED IN', RecordedBy: user, RecordedAt: demoAt_(day, 9), CheckedBy: user, CheckedAt: demoAt_(day, 15),
        Location: demoPick_(locations), Notes: 'Demo data',
      });
    }

    // ---- lots + stock-in movements ----
    const picked = demoShuffle_(products).slice(0, Math.min(40, products.length));
    const withReorder = picked.filter(p => num_(p.ReorderLevel) > 0);
    const lowKeys = {};
    demoShuffle_(withReorder).slice(0, Math.max(1, Math.round(withReorder.length * 0.3))).forEach(p => { lowKeys[productKey_(p)] = true; });

    const lots = [], moves = [], rcvLines = [];
    let lotN = 0, moveN = 0;
    const lineNo = {};
    const mv = (type, lot, qty, setAside, ts, refType, refId, notes) => moves.push({
      MoveID: demoId_('MV', ++moveN, 5), Timestamp: ts, Type: type, SKU: lot.SKU, ProductName: lot.ProductName,
      LotID: lot.LotID, LotNo: lot.LotNo, BBDate: lot.BBDate, Qty: qty, SetAsideQty: setAside,
      RefType: refType, RefID: refId, User: user, Notes: notes || 'Demo data',
    });

    picked.forEach(p => {
      const key = productKey_(p);
      const isLow = lowKeys[key];
      const nLots = isLow ? 1 : demoRand_(1, 3);
      for (let i = 0; i < nLots; i++) {
        const rcv = demoPick_(receivings);
        const roll = Math.random();
        let bb;
        if (!isLow && roll < 0.08) bb = addDays_(today, -demoRand_(5, 60));          // expired, still on hand
        else if (!isLow && roll < 0.25) bb = addDays_(today, demoRand_(5, nearMonths * 30 - 5));   // near expiry
        else bb = addDays_(today, demoRand_(nearMonths * 30 + 10, 540));             // OK
        const received = isLow ? Math.max(1, Math.round(num_(p.ReorderLevel) * (0.2 + Math.random() * 0.6))) : demoRand_(4, 40) * 6;
        const damaged = !isLow && Math.random() < 0.1 ? demoRand_(1, 4) : 0;
        const lot = {
          LotID: demoId_('LOT', ++lotN), SKU: key, ProductName: p.Name, LotNo: 'L' + Utilities.formatDate(rcv.Date, tz_(), 'yyMM') + '-' + demoRand_(100, 999),
          BBDate: bb, QtyOnHand: received, QtySetAside: damaged, Location: rcv.Location,
          ReceivingID: rcv.ReceivingID, ReceivedAt: rcv.CheckedAt, UpdatedAt: now,
        };
        lots.push(lot);
        lineNo[rcv.ReceivingID] = (lineNo[rcv.ReceivingID] || 0) + 1;
        rcvLines.push({
          ReceivingID: rcv.ReceivingID, LineNo: lineNo[rcv.ReceivingID], SKU: key, ProductName: p.Name, LotNo: lot.LotNo, BBDate: bb,
          QtyReceived: received + damaged, QtyGood: received, QtyDamaged: damaged, Condition: damaged ? 'Partly damaged' : 'Good',
          Remarks: damaged ? 'Dented / crushed on arrival (demo)' : '', LotID: lot.LotID,
        });
        mv('STOCK_IN', lot, received, 0, rcv.CheckedAt, 'Receiving', rcv.ReceivingID, rcv.Supplier);
        if (damaged) mv('RECEIVED_DAMAGED', lot, 0, damaged, rcv.CheckedAt, 'Receiving', rcv.ReceivingID, 'Damaged on arrival (demo)');
      }
    });

    // 2 deliveries still waiting to be checked (no lots yet)
    for (let i = 0; i < (only ? 0 : 2); i++) {
      const id = demoId_('RCV', 11 + i, 3), day = addDays_(today, -i);
      receivings.push({ ReceivingID: id, Date: day, Supplier: demoPick_(suppliers), SupplierRef: 'INV-' + demoRand_(10000, 99999),
        Status: 'FOR CHECKING', RecordedBy: user, RecordedAt: demoAt_(day, 10), Location: demoPick_(locations), Notes: 'Demo data' });
      demoShuffle_(picked).slice(0, 3).forEach((p, j) => rcvLines.push({
        ReceivingID: id, LineNo: j + 1, SKU: productKey_(p), ProductName: p.Name, LotNo: 'L' + Utilities.formatDate(day, tz_(), 'yyMM') + '-' + demoRand_(100, 999),
        BBDate: addDays_(today, demoRand_(180, 540)), QtyReceived: demoRand_(2, 10) * 6,
      }));
    }

    // ---- orders ----
    const flowKeys = ORDER_FLOW.map(f => f.key);
    const idxOf = k => flowKeys.indexOf(k);
    const openStatuses = ['RECEIVED', 'RECEIVED', 'STOCK_CHECKED', 'QUOTED', 'QUOTED', 'CONFIRMED', 'PAYMENT_CLEARED',
      'STOCKED_OUT', 'SCHEDULED', 'DOCS_PREPARED', 'DOCS_APPROVED', 'CLIENT_NOTIFIED', 'RELEASED', 'RELEASED'];
    const plan = [];
    for (let i = 0; i < 40; i++) plan.push({ status: 'DELIVERED', orderDay: addDays_(today, -demoRand_(4, 175)) });
    openStatuses.forEach(s => plan.push({ status: s, orderDay: addDays_(today, -demoRand_(0, 8)) }));
    plan.push({ status: 'DELIVERED', orderDay: addDays_(today, -3), deliverToday: true });
    // deliveries scheduled for today
    plan.filter(o => ['SCHEDULED', 'CLIENT_NOTIFIED', 'RELEASED'].indexOf(o.status) !== -1).slice(0, 3).forEach(o => { o.deliverToday = true; });
    plan.sort((a, b) => a.orderDay - b.orderDay);
    if (only) plan.length = 0;   // movements only: no orders

    const lotById = {};
    lots.forEach(l => { lotById[l.LotID] = l; });
    const orders = [], orderLines = [], audit = [];
    const dispatchers = ['Juan Dela Cruz', 'Mark Santos', 'Rico Villanueva'];

    plan.forEach((o, n) => {
      const id = demoId_('SO', n + 1, 3);
      const client = demoPick_(clients);
      const terms = num_(client.TermsDays);
      const si = idxOf(o.status);
      const stocked = si >= idxOf('STOCKED_OUT');
      const stockOutAt = demoAt_(addDays_(o.orderDay, 1), 10);
      const lines = [];
      demoShuffle_(picked).slice(0, demoRand_(1, 4)).forEach(p => {
        const key = productKey_(p);
        let want = demoRand_(3, 15) * (Math.random() < 0.5 ? 1 : 4);
        let alloc = [];
        if (stocked) {
          // first expiry, first out, from lots that were good on the stock-out day
          const usable = lots.filter(l => l.SKU === key && l.QtyOnHand > 0 && l.BBDate > stockOutAt && l.ReceivedAt < stockOutAt)
            .sort((a, b) => a.BBDate - b.BBDate);
          const have = usable.reduce((s, l) => s + l.QtyOnHand, 0);
          if (have <= 0) return;
          want = Math.min(want, Math.max(1, Math.floor(have * 0.6)));
          let left = want;
          usable.forEach(l => {
            if (left <= 0) return;
            const take = Math.min(left, l.QtyOnHand);
            l.QtyOnHand -= take; left -= take;
            alloc.push({ lotId: l.LotID, lotNo: l.LotNo, bbDate: fmtDate_(l.BBDate), qty: take });
            mv('STOCK_OUT', l, -take, 0, stockOutAt, 'Order', id, client.Name);
          });
          want -= left;
          if (want <= 0) return;
        }
        const price = num_(p.UnitPrice) || 100;
        lines.push({ OrderID: id, LineNo: lines.length + 1, SKU: key, ProductName: p.Name, Unit: p.Unit, Qty: want,
          UnitPrice: price, Amount: Math.round(want * price * 100) / 100, Allocation: alloc.length ? JSON.stringify(alloc) : '' });
      });
      if (!lines.length) return;   // no stock for any line: skip this order
      lines.forEach(l => orderLines.push(l));

      const t = computeTotals_(lines.reduce((s, l) => s + l.Amount, 0));
      const total = Math.round(t.total * 100) / 100;
      const delivered = o.status === 'DELIVERED';
      const deliveryDay = o.deliverToday ? today : delivered ? addDays_(o.orderDay, demoRand_(2, 4)) : si >= idxOf('SCHEDULED') ? addDays_(today, demoRand_(1, 5)) : '';
      const cleared = si >= idxOf('PAYMENT_CLEARED');
      let payStatus = '', paid = 0, paidAt = '';
      if (cleared) {
        if (terms <= 0) { payStatus = 'Paid'; paid = total; paidAt = demoAt_(o.orderDay, 14); }
        else if (delivered && Math.random() < 0.55) { payStatus = 'Paid'; paid = total; paidAt = addDays_(deliveryDay, demoRand_(5, terms)); }
        else payStatus = 'Unpaid (Terms)';
      }
      const has = k => si >= idxOf(k);
      orders.push({
        OrderID: id, OrderDate: o.orderDay, ClientID: client.ClientID, ClientName: client.Name, ClientPO: 'PO-' + demoRand_(1000, 9999),
        PaymentTerms: str_(client.PaymentTerms) || (terms > 0 ? 'Net ' + terms : 'COD'), Status: o.status,
        Subtotal: t.subtotal, VatAmount: Math.round(t.vat * 100) / 100, Total: total, BalanceNote: 'Demo data',
        QuoteNo: has('QUOTED') ? 'DEMO-Q-' + (n + 1) : '', QuoteSentAt: has('QUOTED') ? demoAt_(o.orderDay, 11) : '',
        ClientApprovedAt: has('CONFIRMED') ? demoAt_(o.orderDay, 16) : '',
        PaymentStatus: payStatus, PaidAmount: paid, PaidAt: paidAt, PaymentRef: paid ? 'DEMO-OR-' + (n + 1) : '',
        CreditCheckedBy: cleared && terms > 0 ? 'Demo' : '',
        StockOutBy: stocked ? user : '', StockOutAt: stocked ? stockOutAt : '',
        DeliveryDate: deliveryDay, DeliverySlot: deliveryDay ? demoPick_(['AM', 'PM']) : '', DispatcherName: deliveryDay ? demoPick_(dispatchers) : '',
        Vehicle: deliveryDay ? demoPick_(['Van 1', 'Van 2', 'Truck']) : '',
        DRNo: has('DOCS_PREPARED') ? 'DEMO-DR-' + (n + 1) : '', SINo: has('DOCS_PREPARED') ? 'DEMO-SI-' + (n + 1) : '',
        DocsApprovedAt: has('DOCS_APPROVED') ? demoAt_(o.orderDay, 17) : '',
        ClientNotifiedAt: has('CLIENT_NOTIFIED') ? demoAt_(o.orderDay, 17) : '',
        ReleasedAt: has('RELEASED') ? demoAt_(deliveryDay || today, 7) : '',
        DeliveryType: delivered ? 'Own fleet' : '', ReceivedBy: delivered ? 'Demo Receiver' : '',
        DeliveredAt: delivered ? demoAt_(deliveryDay, 13) : '',
        CreatedBy: user, CreatedAt: demoAt_(o.orderDay, 9), UpdatedAt: now, Notes: 'Demo data',
      });
      audit.push({ Timestamp: demoAt_(o.orderDay, 9), User: user, Action: 'Order received', RecordType: 'order', RecordID: id, Details: 'Demo data', FromStatus: '', ToStatus: 'RECEIVED' });
    });

    // ---- movements only: stock out spread over the 6 months (first expiry, first out per product) ----
    if (only) {
      const byKey = {};
      lots.forEach(l => { (byKey[l.SKU] = byKey[l.SKU] || []).push(l); });
      for (let i = 0; i < 90; i++) {
        const ts = demoAt_(addDays_(today, -demoRand_(0, 165)));
        const key = demoPick_(Object.keys(byKey));
        const usable = byKey[key].filter(l => l.QtyOnHand > 0 && l.ReceivedAt < ts && l.BBDate > ts).sort((a, b) => a.BBDate - b.BBDate);
        const have = usable.reduce((s, l) => s + l.QtyOnHand, 0);
        if (have <= 2) continue;
        let left = Math.min(demoRand_(3, 15) * (Math.random() < 0.5 ? 1 : 4), Math.floor(have * 0.5));
        const ref = 'DEMO-SALE-' + ('000' + (i + 1)).slice(-3);
        usable.forEach(l => {
          if (left <= 0) return;
          const take = Math.min(left, l.QtyOnHand);
          l.QtyOnHand -= take; left -= take;
          mv('STOCK_OUT', l, -take, 0, ts, 'Demo', ref, 'Demo sale');
        });
      }
    }

    // ---- kitchen: 10 pull-outs (8 with leftovers recorded, 2 waiting), kitchen inventory, use, returns, a discard ----
    const pullOuts = [], pullLines = [], kStock = [], kLog = [];
    {
      const contentOf = {};
      picked.forEach(p => { contentOf[productKey_(p)] = typeof productContent_ === 'function' ? productContent_(p) : null; });
      const withContent = picked.filter(p => contentOf[productKey_(p)]);
      const pool = withContent.length >= 3 ? withContent : picked;
      const purposes = ['Kitchen prep', 'Event / catering', 'Tasting / sampling', 'Staff meal', 'R&D / recipe test'];
      let logN = 0;
      const klog = (type, k, ts, sealed, opened, used, ref, notes) => kLog.push({ LogID: demoId_('KL', ++logN, 4), Timestamp: ts, Type: type,
        SKU: k.SKU, ProductName: k.ProductName, LotID: k.LotID, LotNo: k.LotNo, SealedChange: sealed, OpenedChange: opened,
        UsedBase: used === undefined ? '' : used, BaseUnit: k.BaseUnit, RefID: ref || '', User: user, Notes: notes || 'Demo data' });
      const kRow = (lot, p, c) => {
        let k = kStock.find(x => x.LotID === lot.LotID);
        if (!k) { k = { SKU: lot.SKU, ProductName: lot.ProductName, Unit: str_(p.Unit) || 'unit', LotID: lot.LotID, LotNo: lot.LotNo, BBDate: lot.BBDate,
          Sealed: 0, OpenedBase: 0, BaseUnit: c ? c.baseUnit : '', ContentBase: c ? c.base : 0, UpdatedAt: now }; kStock.push(k); }
        return k;
      };
      const kPlan = [];
      for (let i = 0; i < 8; i++) kPlan.push({ ts: demoAt_(addDays_(today, -demoRand_(2, 60)), demoRand_(8, 14)), closed: true });
      kPlan.push({ ts: demoAt_(addDays_(today, -1), 15), closed: false }, { ts: demoAt_(today, 9), closed: false });
      kPlan.sort((a, b) => a.ts - b.ts);
      kPlan.forEach((kp, n) => {
        const id = demoId_('KPO', n + 1, 3);
        const purpose = demoPick_(purposes);
        const lines = [];
        demoShuffle_(pool).slice(0, demoRand_(2, 3)).forEach(p => {
          const key = productKey_(p), c = contentOf[key];
          const usable = lots.filter(l => l.SKU === key && l.QtyOnHand > 0 && l.ReceivedAt < kp.ts && l.BBDate > kp.ts).sort((a, b) => a.BBDate - b.BBDate);
          const have = usable.reduce((s, l) => s + l.QtyOnHand, 0);
          const units = Math.min(demoRand_(1, 4), have);
          if (!units) return;
          const alloc = [];
          let left = units;
          usable.forEach(l => {
            if (left <= 0) return;
            const take = Math.min(left, l.QtyOnHand);
            l.QtyOnHand -= take; left -= take;
            alloc.push({ lotId: l.LotID, lotNo: l.LotNo, bbDate: fmtDate_(l.BBDate), units: take });
            mv('KITCHEN_OUT', l, -take, 0, kp.ts, 'Kitchen', id, purpose);
            const k = kRow(l, p, c);
            k.Sealed += take;
            klog('RECEIVED', k, kp.ts, take, 0, undefined, id, 'From warehouse');
          });
          const cb = c ? c.base : 0;
          lines.push({ PullOutID: id, LineNo: lines.length + 1, SKU: key, ProductName: p.Name, Unit: str_(p.Unit) || 'unit',
            Units: units, OpenedTakenBase: 0, ContentBase: cb, BaseUnit: c ? c.baseUnit : '', TotalBase: units * cb,
            Allocation: JSON.stringify(alloc), _alloc: alloc, _c: c });
        });
        if (!lines.length) return;
        const recAt = new Date(kp.ts.getTime() + demoRand_(3, 6) * 3600000);
        let anyLeft = false;
        lines.forEach(l => {
          if (kp.closed) {
            const sealedLeft = l.Units > 1 && Math.random() < 0.45 ? demoRand_(1, Math.min(2, l.Units - 1)) : 0;
            const toWh = sealedLeft && Math.random() < 0.5 ? 1 : 0;
            const opened = l.Units - sealedLeft;
            let leftover = 0;
            if (l._c && opened > 0 && Math.random() < 0.7) {
              const step = l._c.dim === 'count' ? 1 : 10;
              leftover = Math.min(opened * l._c.base, Math.round((l._c.base * (0.1 + Math.random() * 0.6)) / step) * step);
            }
            const rows = l._alloc.map(a => kStock.find(k => k.LotID === a.lotId)).filter(Boolean);
            let toOpen = opened;
            rows.forEach(k => { const t = Math.min(toOpen, k.Sealed); k.Sealed -= t; toOpen -= t; });
            if (leftover) rows[0].OpenedBase = Math.round((rows[0].OpenedBase + leftover) * 1000) / 1000;
            const used = l.ContentBase ? Math.round((opened * l.ContentBase - leftover) * 1000) / 1000 : '';
            if (opened) klog('LEFTOVER', rows[0], recAt, -opened, leftover, used, id, leftover ? 'Opened ' + opened + ', leftover kept' : 'Opened ' + opened + ', all used');
            if (toWh) {   // unopened & undamaged back to the warehouse (latest batch first)
              const k = rows.slice().reverse().find(x => x.Sealed > 0 && x.BBDate > recAt);
              const lot = k && lots.find(x => x.LotID === k.LotID);
              if (lot) { k.Sealed -= 1; lot.QtyOnHand += 1; mv('KITCHEN_RETURN', lot, 1, 0, recAt, 'Kitchen', id, 'Unopened & undamaged, back from kitchen (demo)');
                klog('RETURNED', k, recAt, -1, 0, undefined, id, 'Back to warehouse (unopened, undamaged)'); }
            }
            if (sealedLeft || leftover) anyLeft = true;
            l.ReturnedUnits = sealedLeft; l.LeftoverBase = leftover; l.UsedBase = used; l.ToWarehouse = toWh;
          }
          delete l._alloc; delete l._c;
          pullLines.push(l);
        });
        pullOuts.push({ PullOutID: id, Date: kp.ts, Status: kp.closed ? (anyLeft ? 'RETURNED' : 'USED') : 'OUT', Purpose: purpose,
          PulledBy: user, Notes: 'Demo data', ReturnedBy: kp.closed ? user : '', ReturnedAt: kp.closed ? recAt : '', Lines: lines.length });
      });
      // later kitchen use of leftovers, and one spoiled discard
      kStock.filter(k => k.OpenedBase > 0).slice(0, 2).forEach(k => {
        const left = Math.round(k.OpenedBase * 0.4);
        const used = Math.round((k.OpenedBase - left) * 1000) / 1000;
        klog('USED', k, demoAt_(addDays_(today, -1), 12), 0, -used, used, '', 'Lunch service (demo)');
        k.OpenedBase = left;
      });
      const spoiled = kStock.find(k => k.OpenedBase > 0);
      if (spoiled) {
        const q = spoiled.OpenedBase;
        klog('DISCARDED', spoiled, demoAt_(today, 8), 0, -q, undefined, '', 'Spoiled, past opened shelf life (demo)');
        spoiled.OpenedBase = 0;
      }
    }

    // ---- a few damaged / expired declarations from stock checks ----
    let dmg = 0;
    demoShuffle_(lots.filter(l => l.QtyOnHand > 6)).slice(0, 8).forEach(l => {
      const q = demoRand_(1, 3);
      const ts = demoAt_(addDays_(today, -demoRand_(1, 150)));
      if (ts < l.ReceivedAt) return;
      l.QtyOnHand -= q; l.QtySetAside += q; dmg++;
      mv('DAMAGED', l, -q, q, ts, 'Stock Check', '', 'Damaged in storage (demo)');
    });

    // ---- month-end inventory (last 3 months, posted) + spot checks (2 posted, 1 open) ----
    const counts = [], countLines = [];
    const lotQtyAt = (lot, when) => moves.reduce((s, m) => s + (m.LotID === lot.LotID && m.Timestamp <= when ? num_(m.Qty) : 0), 0);
    const reasons = ['Recount confirmed — breakage not reported', 'Found in wrong location', 'Miscount on last delivery', 'Sample given to client, not recorded'];
    const countPlan = [];
    for (let i = 3; i >= 1; i--) {
      const end = addDays_(new Date(today.getFullYear(), today.getMonth() - i + 1, 1), -1);   // last day of that month
      countPlan.push({ type: 'MONTH-END', when: demoAt_(end, 16), period: Utilities.formatDate(end, tz_(), 'yyyy-MM'), all: true, post: true });
    }
    countPlan.push({ type: 'SPOT CHECK', when: demoAt_(addDays_(today, -45), 10), all: false, post: true });
    countPlan.push({ type: 'SPOT CHECK', when: demoAt_(addDays_(today, -12), 10), all: false, post: true });
    countPlan.push({ type: 'SPOT CHECK', when: demoAt_(today, 9), all: false, post: false });
    countPlan.sort((a, b) => a.when - b.when);
    countPlan.forEach((c, i) => {
      const id = demoId_('CNT', i + 1, 3);
      let inScope = lots.filter(l => l.ReceivedAt <= c.when && lotQtyAt(l, c.when) > 0);
      if (!c.all) inScope = demoShuffle_(inScope).slice(0, 8);
      if (!inScope.length) return;
      const period = c.period || Utilities.formatDate(c.when, tz_(), 'yyyy-MM');
      counts.push({ CountID: id, Type: c.type, Period: period, Status: c.post ? 'POSTED' : 'OPEN', CreatedBy: user, CreatedAt: c.when,
        PostedBy: c.post ? user : '', PostedAt: c.post ? new Date(c.when.getTime() + 3 * 3600000) : '',
        Notes: (c.type === 'MONTH-END' ? 'Month-end count ' + period : 'Spot check') + ' (demo)' });
      inScope.forEach((l, j) => {
        const sys = lotQtyAt(l, c.when);
        const counted = c.post || j % 2 === 0;    // the open spot check is half done
        let variance = 0;
        if (counted && Math.random() < 0.12) {
          variance = Math.random() < 0.7 ? -demoRand_(1, 3) : demoRand_(1, 2);
          if (l.QtyOnHand + variance < 0 || sys + variance < 0) variance = 0;   // never push stock below zero
        }
        countLines.push({ CountID: id, LotID: l.LotID, SKU: l.SKU, ProductName: l.ProductName, LotNo: l.LotNo, BBDate: l.BBDate,
          SystemQty: sys, PhysicalQty: counted ? sys + variance : '', Variance: counted ? variance : '',
          CountedBy: counted ? user : '', Remarks: variance ? demoPick_(reasons) : '' });
        if (c.post && variance) {
          l.QtyOnHand += variance;
          mv('COUNT_ADJUST', l, variance, 0, new Date(c.when.getTime() + 3 * 3600000), c.type, id, demoPick_(reasons));
        }
      });
    });

    moves.sort((a, b) => a.Timestamp - b.Timestamp);
    demoAppend_('Counts', counts);
    demoAppend_('PullOuts', pullOuts);
    demoAppend_('PullOutLines', pullLines);
    demoAppend_('KitchenStock', kStock.filter(k => k.Sealed > 0 || k.OpenedBase > 0));
    demoAppend_('KitchenLog', kLog);
    demoAppend_('CountLines', countLines);
    demoAppend_('Receiving', receivings);
    demoAppend_('ReceivingLines', rcvLines);
    demoAppend_('Lots', lots);
    demoAppend_('Movements', moves);
    demoAppend_('Orders', orders);
    demoAppend_('OrderLines', orderLines);
    demoAppend_('AuditLog', audit);

    return lots.length + ' lots for ' + picked.length + ' existing products, ' + receivings.length + ' incoming stocks, ' +
      moves.length + ' movements' + (only ? '' : ', ' + orders.length + ' orders') + ', ' + counts.length + ' counts (month-end & spot checks), ' + pullOuts.length + ' kitchen pull-outs' + (newClients.length ? ', ' + newClients.length + ' demo clients' : '') +
      '. Products were not changed.' +
      (withReorder.length ? '' : '\n\nNote: none of the products used has a ReorderLevel, so the Low stock chart will stay empty.');
  });
}

/* ---------- remove ---------- */

function removeDemoData_() {
  const ss = ss_();
  return withLock_(() => {
    const out = [];
    Object.keys(DEMO_TABS).forEach(name => {
      const sh = ss.getSheetByName(name);
      if (!sh || sh.getLastRow() < 2) return;
      const lastCol = sh.getLastColumn();
      const values = sh.getRange(1, 1, sh.getLastRow(), lastCol).getValues();
      const head = values.shift().map(String);
      const c = head.indexOf(DEMO_TABS[name]);
      if (c === -1) return;
      const keep = values.filter(r => String(r[c]).indexOf(DEMO_PREFIX) !== 0);
      const removed = values.length - keep.length;
      if (!removed) return;
      sh.getRange(2, 1, values.length, lastCol).clearContent();
      if (keep.length) sh.getRange(2, 1, keep.length, lastCol).setValues(keep);
      invalidate_(name);
      out.push(name + ': ' + removed);
    });
    return out.length ? 'Rows removed — ' + out.join(', ') + '.' : 'No demo data found.';
  });
}
