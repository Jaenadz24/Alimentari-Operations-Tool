/**
 * Orders.gs — Order Processing & Releasing.
 *
 * Receiving of Orders -> Stock Check -> Order Confirmation (quotation + client approval)
 * -> Order Payment (paid, or credit check for clients with terms) -> Stock Out
 * -> Delivery Schedule -> DR & SI (prepared by Admin, then approved by OM / GM)
 * -> Notify Client -> Releasing of Items (WM) -> Delivery (signed DR/SI, courier ID if 3rd party)
 */

function flowIndex_(status) { return ORDER_FLOW.map(s => s.key).indexOf(status); }

function statusLabel_(status) {
  if (status === 'CANCELLED') return 'Cancelled';
  const s = ORDER_FLOW.find(x => x.key === status);
  return s ? s.label : status;
}

/** Unpaid balance from orders already cleared on terms (excluding one order if given). */
function clientBalance_(clientId, excludeOrderId) {
  return readAll_('Orders')
    .filter(o => o.ClientID === clientId && o.OrderID !== excludeOrderId && o.Status !== 'CANCELLED' &&
      o.PaymentStatus && o.PaymentStatus !== 'Paid')
    .reduce((s, o) => s + num_(o.Total) - num_(o.PaidAmount), 0);
}

function computeTotals_(subtotal) {
  const rate = num_(setting_('VAT_RATE', 12)) / 100;
  const inclusive = isTrue_(setting_('PRICES_VAT_INCLUSIVE', true));
  if (!rate) return { subtotal: subtotal, vat: 0, total: subtotal, vatable: subtotal };
  if (inclusive) {
    const vatable = subtotal / (1 + rate);
    return { subtotal: subtotal, vat: subtotal - vatable, total: subtotal, vatable: vatable };
  }
  return { subtotal: subtotal, vat: subtotal * rate, total: subtotal * (1 + rate), vatable: subtotal };
}

/* ---------- FEFO stock availability (first expiry, first out) ---------- */

/** Order line sold as damaged (as-is), from the set-aside stock. */
function isDamagedLine_(line) { return str_(line.Condition || line.condition).toUpperCase() === 'DAMAGED'; }

/** Disclaimer for orders with damaged items (Settings > DAMAGED_SALE_DISCLAIMER). */
function damagedDisclaimer_() {
  return str_(setting_('DAMAGED_SALE_DISCLAIMER', 'Item(s) marked DAMAGED are sold as-is, in their current condition, at the agreed price. ' +
    'The client was informed of the damage and accepted it before purchase. Not returnable or exchangeable for the declared damage.'));
}

function availability_(lines, lots) {
  const work = lots.map(l => Object.assign({}, l, { _left: num_(l.QtyOnHand) }))
    .filter(l => l._left > 0 && expiryInfo_(l.BBDate).status !== 'EXPIRED')
    .sort((a, b) => bbTime_(a.BBDate) - bbTime_(b.BBDate));
  // Damaged items sold as-is come from the set-aside quantity of lots that are NOT expired (expired stock is never sold)
  const dmgWork = lots.map(l => Object.assign({}, l, { _left: num_(l.QtySetAside) }))
    .filter(l => l._left > 0 && expiryInfo_(l.BBDate).status !== 'EXPIRED')
    .sort((a, b) => bbTime_(a.BBDate) - bbTime_(b.BBDate));
  let anyShort = false, anyNear = false;
  const result = lines.map(line => {
    const sku = str_(line.SKU);
    const damaged = isDamagedLine_(line);
    const mine = (damaged ? dmgWork : work).filter(l => str_(l.SKU) === sku);
    const available = mine.reduce((s, l) => s + l._left, 0);
    let need = num_(line.Qty);
    const plan = [];
    mine.forEach(l => {
      if (need <= 0 || l._left <= 0) return;
      const take = Math.min(need, l._left);
      l._left -= take; need -= take;
      const e = expiryInfo_(l.BBDate);
      plan.push({ lotId: l.LotID, lotNo: str_(l.LotNo), bbDate: fmtDate_(l.BBDate), qty: take, expiryStatus: e.status, days: e.days, damaged: damaged || undefined });
    });
    const near = plan.some(x => x.expiryStatus === 'NEAR_EXPIRY');
    if (need > 0) anyShort = true;
    if (near) anyNear = true;
    return {
      lineNo: line.LineNo, sku: sku, name: line.ProductName + (damaged ? ' (damaged, as-is)' : ''), qty: num_(line.Qty), damaged: damaged,
      available: available, shortage: Math.max(0, need), near: near, plan: plan,
    };
  });
  return { lines: result, anyShort: anyShort, anyNear: anyNear };
}

/* ---------- read ---------- */

function listOrders_(p) {
  currentUser_();
  p = p || {};
  const q = str_(p.search).toLowerCase();
  return readAll_('Orders')
    .filter(o => {
      if (p.status === 'OPEN') { if (o.Status === 'DELIVERED' || o.Status === 'CANCELLED') return false; }
      else if (p.status && o.Status !== p.status) return false;
      if (q && [o.OrderID, o.ClientName, o.ClientPO, o.DRNo, o.SINo, o.QuoteNo].join(' ').toLowerCase().indexOf(q) === -1) return false;
      return true;
    })
    .map(o => ({
      OrderID: o.OrderID, OrderDate: o.OrderDate, ClientName: o.ClientName, ClientPO: o.ClientPO,
      Total: num_(o.Total), Status: o.Status, StatusLabel: statusLabel_(o.Status),
      PaymentStatus: o.PaymentStatus, DeliveryDate: o.DeliveryDate, DRNo: o.DRNo, SINo: o.SINo,
      CreatedAt: o.CreatedAt,
    }))
    .sort((a, b) => (b.CreatedAt || 0) - (a.CreatedAt || 0));
}

function getOrder_(p) {
  const u = currentUser_();
  const order = readAll_('Orders').find(o => o.OrderID === p.orderId);
  if (!order) throw new Error('Order not found.');
  const lines = readAll_('OrderLines').filter(l => l.OrderID === order.OrderID)
    .sort((a, b) => num_(a.LineNo) - num_(b.LineNo))
    .map(l => Object.assign({}, l, { Allocation: parseJson_(l.Allocation, []) }));
  const client = readAll_('Clients').find(c => c.ClientID === order.ClientID) || {};
  const log = orderHistory_(order.OrderID);   // AuditLog, RecordType "order" (Admin.gs)
  const idx = flowIndex_(order.Status);
  const next = NEXT_ACTION[order.Status];
  const res = {
    order: Object.assign({}, order, { StatusLabel: statusLabel_(order.Status), ProofUrls: parseJson_(order.ProofUrls, []) }),
    lines: lines,
    client: client,
    log: log,
    outstanding: clientBalance_(order.ClientID, order.OrderID),
    nextAction: next ? Object.assign({}, next, { allowed: can_(u, next.perm) }) : null,
    flowIndex: idx,
    // DR (Admin / Sales) and SI (Accounting) are made separately while the order is "Delivery Scheduled"
    docs: { needDR: !str_(order.DRPreparedBy), needSI: !str_(order.SIPreparedBy), canDR: can_(u, 'docs.dr'), canSI: can_(u, 'docs.si') },
    canVerifyPayment: can_(u, 'order.payment.verify'),
  };
  if (idx >= 0 && idx < flowIndex_('STOCKED_OUT')) res.availability = availability_(lines, readAll_('Lots'));
  if (order.DeliveryDate instanceof Date) {
    res.dayLoad = readAll_('Orders').filter(o => o.Status !== 'CANCELLED' && sameDay_(o.DeliveryDate, order.DeliveryDate)).length;
  }
  return res;
}

/* ---------- create ---------- */

function createOrder_(p) {
  const u = require_('order.create');
  // Sales can pick a client or type a new one (registered with the order, COD until Admin sets terms)
  let client = p.clientId ? readAll_('Clients').find(c => c.ClientID === p.clientId) : null;
  const typed = str_(p.clientName).replace(/\s+/g, ' ');
  if (!client && typed) client = readAll_('Clients').find(c => str_(c.Name).toLowerCase() === typed.toLowerCase()) || null;
  let newClient = null;
  if (!client) {
    if (!typed) throw new Error('Choose or type the client.');
    const nc = p.newClient || {};
    if (!str_(nc.Phone) && !str_(nc.Email)) throw new Error('New client ' + typed + ': enter a phone number or email, so the client can be reached.');
    if (str_(nc.Email) && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(str_(nc.Email))) throw new Error('Check the client email address.');
    newClient = { Name: typed, ContactPerson: str_(nc.ContactPerson), Phone: str_(nc.Phone), Email: str_(nc.Email), Address: str_(nc.Address),
      TIN: '', PaymentTerms: 'COD', TermsDays: 0, CreditLimit: 0, Active: true };
    client = Object.assign({ ClientID: '' }, newClient);
  }
  if (!isTrue_(client.Active)) throw new Error('This client is inactive.');
  const products = productMap_();
  const lines = (p.lines || []).filter(l => str_(l.sku));
  if (!lines.length) throw new Error('Add at least one item.');
  const seen = {};
  const built = lines.map((l, i) => {
    const prod = products[str_(l.sku)];
    if (!prod) throw new Error('Line ' + (i + 1) + ': unknown product.');
    const damaged = str_(l.condition).toUpperCase() === 'DAMAGED';
    const key = str_(l.sku) + (damaged ? '|DAMAGED' : '');
    if (seen[key]) throw new Error(prod.Name + (damaged ? ' (damaged)' : '') + ' is listed twice. Combine the quantities.');
    seen[key] = true;
    if (damaged && !str_(l.damageNote)) throw new Error('Line ' + (i + 1) + ' · ' + prod.Name + ': describe the damage (it is printed with the disclaimer).');
    const qty = num_(l.qty);
    if (qty <= 0) throw new Error('Line ' + (i + 1) + ': quantity must be more than 0.');
    const price = l.unitPrice === '' || l.unitPrice === undefined ? num_(prod.UnitPrice) : num_(l.unitPrice);
    return {
      LineNo: i + 1, SKU: productKey_(prod), ProductName: prod.Name, Unit: prod.Unit,
      Qty: qty, UnitPrice: price, Amount: Math.round(qty * price * 100) / 100, Allocation: '',
      Condition: damaged ? 'DAMAGED' : '', DamageNote: damaged ? str_(l.damageNote) : '',
      ListPrice: damaged ? num_(prod.UnitPrice) : '',   // regular price, to show the discount the OM approves
    };
  });
  const hasDamaged = built.some(l => l.Condition === 'DAMAGED');
  if (hasDamaged) {
    ['Condition', 'DamageNote', 'ListPrice'].forEach(c => ensureColumn_('OrderLines', c));
    ['DamagedDisclaimer', 'DamagedPriceStatus', 'DamagedPriceBy', 'DamagedPriceAt', 'DamagedPriceNote'].forEach(c => ensureColumn_('Orders', c));
  }
  const subtotal = built.reduce((s, l) => s + l.Amount, 0);
  const t = computeTotals_(subtotal);
  const outstanding = clientBalance_(client.ClientID);
  const balanceNote = outstanding > 0
    ? 'Client has an unpaid balance of ' + money_(outstanding) + '. Admin / Accounting to contact client about receivables.'
    : 'No outstanding balance.';

  return withLock_(() => {
    if (newClient) {   // register the typed client (Clients tab), same numbering as the Clients page
      const all = readAll_('Clients');
      const dup = all.find(c => str_(c.Name).toLowerCase() === newClient.Name.toLowerCase());
      if (dup) client = dup;
      else {
        const maxNo = all.reduce((m, x) => { const n = Number(str_(x.ClientID).replace(/\D/g, '')); return isNaN(n) ? m : Math.max(m, n); }, 0);
        client = Object.assign({ ClientID: 'CL-' + ('000' + (maxNo + 1)).slice(-4) }, newClient);
        appendRow_('Clients', Object.assign({}, client, { CreatedAt: new Date() }));
        if (typeof audit_ === 'function') { try { audit_(u, 'Registered (from order)', 'client', client.ClientID, client.Name); } catch (e) { /* optional */ } }
      }
    }
    const id = nextSeq_('SO');
    const now = new Date();
    appendRow_('Orders', {
      OrderID: id, OrderDate: p.orderDate ? parseDate_(p.orderDate) : today_(),
      ClientID: client.ClientID, ClientName: client.Name, ClientPO: str_(p.clientPO),
      PaymentTerms: str_(client.PaymentTerms) || (num_(client.TermsDays) > 0 ? 'Net ' + client.TermsDays : 'COD'),
      Status: 'RECEIVED', Subtotal: t.subtotal, VatAmount: Math.round(t.vat * 100) / 100, Total: Math.round(t.total * 100) / 100,
      OutstandingAtOrder: outstanding, BalanceNote: balanceNote, PaidAmount: 0,
      CreatedBy: u.email, CreatedAt: now, UpdatedAt: now, Notes: str_(p.notes),
      // the disclaimer as worded when the order was taken (printed on quotation, DR and SI)
      DamagedDisclaimer: hasDamaged ? damagedDisclaimer_() : '',
      DamagedPriceStatus: hasDamaged ? 'PENDING' : '',   // OM approves the discounted price before the quotation / stock out
    });
    appendRows_('OrderLines', built.map(l => Object.assign({ OrderID: id }, l)));
    orderLog_(id, 'Order received', '', 'RECEIVED', u.email, balanceNote);
    return { orderId: id, outstanding: outstanding, balanceNote: balanceNote };
  });
}

/* ---------- workflow actions ---------- */

function orderAction_(p) {
  const handlers = {
    checkStock: actCheckStock_, sendQuote: actSendQuote_, clientApproved: actClientApproved_,
    payment: actPayment_, stockOut: actStockOut_, schedule: actSchedule_,
    prepareDocs: actPrepareDocs_, approveDocs: actApproveDocs_, returnDocs: actReturnDocs_,
    notifyClient: actNotifyClient_, release: actRelease_, deliver: actDeliver_,
    collect: actCollect_, cancel: actCancel_,
    prepareDR: actPrepareDR_, prepareSI: actPrepareSI_, verifyPayment: actVerifyPayment_,
    setDamagedPrice: actSetDamagedPrice_, approveDamagedPrice: actApproveDamagedPrice_, rejectDamagedPrice: actRejectDamagedPrice_,
  };
  const h = handlers[p.action];
  if (!h) throw new Error('Unknown step: ' + p.action);
  return withLock_(() => {
    const order = readAll_('Orders').find(o => o.OrderID === p.orderId);
    if (!order) throw new Error('Order not found.');
    const ctx = {
      order: order,
      data: p.data || {},
      lines: readAll_('OrderLines').filter(l => l.OrderID === order.OrderID).sort((a, b) => num_(a.LineNo) - num_(b.LineNo)),
      client: readAll_('Clients').find(c => c.ClientID === order.ClientID) || {},
    };
    const res = h(ctx) || {};
    return Object.assign({ orderId: order.OrderID, status: ctx.order.Status }, res);
  });
}

function expectStatus_(order, status) {
  if (order.Status !== status) {
    throw new Error('This order is at "' + statusLabel_(order.Status) + '". This step needs "' + statusLabel_(status) + '".');
  }
}

function setOrder_(order, patch, action, u, notes) {
  const from = order.Status;
  patch.UpdatedAt = new Date();
  updateRow_('Orders', order._row, patch);
  orderLog_(order.OrderID, action, from, patch.Status || from, u.email, notes);
  Object.assign(order, patch);
}

// 2. Stock Check — near expiry (within NEAR_EXPIRY_MONTHS) must be communicated to the client
function actCheckStock_(ctx) {
  const u = require_('order.process');
  expectStatus_(ctx.order, 'RECEIVED');
  const av = availability_(ctx.lines, readAll_('Lots'));
  if (av.anyShort) {
    const short = av.lines.filter(l => l.shortage > 0).map(l => l.name + ' (short ' + l.shortage + ')').join(', ');
    throw new Error('Not enough stock: ' + short + '. Edit the order or wait for incoming stock.');
  }
  let nearNote = '';
  if (av.anyNear) {
    nearNote = av.lines.filter(l => l.near).map(l =>
      l.name + ': ' + l.plan.filter(x => x.expiryStatus === 'NEAR_EXPIRY').map(x => 'Lot ' + x.lotNo + ' BB ' + x.bbDate).join(', ')
    ).join('; ');
    if (!ctx.data.clientInformed) {
      throw new Error('Some stock expires within ' + setting_('NEAR_EXPIRY_MONTHS', 3) + ' months. Inform the client, then tick the confirmation box.');
    }
  }
  setOrder_(ctx.order, {
    Status: 'STOCK_CHECKED',
    NearExpiryNote: nearNote,
    ClientInformedExpiry: av.anyNear ? 'Yes — ' + u.name + (ctx.data.notes ? ' (' + ctx.data.notes + ')' : '') : 'N/A',
  }, 'Stock checked', u, nearNote ? 'Near expiry: ' + nearNote : 'All items available');
}

// 3a. Order Confirmation — quotation
function actSendQuote_(ctx) {
  const u = require_('order.process');
  expectStatus_(ctx.order, 'STOCK_CHECKED');
  requireDamagedPriceApproved_(ctx);
  const quoteNo = ctx.order.QuoteNo || nextDocNo_('QUOTE_NEXT_NO', 'QT');
  if (ctx.order.QuoteUrl) trashByUrl_(ctx.order.QuoteUrl);
  const doc = generateDoc_('QUOTATION', ctx, { docNo: quoteNo, preparedBy: u.name });
  let emailed = false;
  if (ctx.data.sendEmail) {
    if (!str_(ctx.client.Email)) throw new Error('This client has no email address. Untick "Email to client" or add an email in Clients.');
    sendClientEmail_(ctx.client, 'Quotation ' + quoteNo + ' — ' + setting_('COMPANY_NAME', 'Alimentari'),
      '<p>Dear ' + esc_(ctx.client.ContactPerson || ctx.client.Name) + ',</p>' +
      '<p>Please find attached our quotation <b>' + esc_(quoteNo) + '</b> for your order. ' +
      'Kindly review and reply with your approval so we can process your order.</p>' +
      (ctx.order.NearExpiryNote ? '<p><b>Please note:</b> some items are near expiry: ' + esc_(ctx.order.NearExpiryNote) + '</p>' : '') +
      '<p>Thank you,<br>' + esc_(u.name) + '<br>' + esc_(setting_('COMPANY_NAME', 'Alimentari')) + '</p>',
      [doc.blob]);
    emailed = true;
  }
  setOrder_(ctx.order, { Status: 'QUOTED', QuoteNo: quoteNo, QuoteUrl: doc.url, QuoteSentAt: new Date() },
    'Quotation sent', u, quoteNo + (emailed ? ' (emailed to ' + ctx.client.Email + ')' : ' (send manually)'));
  return { url: doc.url };
}

// 3b. Order Confirmation — client approval
function actClientApproved_(ctx) {
  const u = require_('order.process');
  expectStatus_(ctx.order, 'QUOTED');
  if (!str_(ctx.data.reference)) throw new Error('Note how the client approved (e.g., signed quotation, email, Viber).');
  setOrder_(ctx.order, { Status: 'CONFIRMED', ClientApprovedAt: new Date(), ClientApprovalRef: str_(ctx.data.reference) },
    'Client approved quotation', u, ctx.data.reference);
}

// 4. Order Payment — COD needs full payment; clients with terms go through credit check
function actPayment_(ctx) {
  const u = require_('order.payment');
  expectStatus_(ctx.order, 'CONFIRMED');
  const total = num_(ctx.order.Total);
  const termsDays = num_(ctx.client.TermsDays);
  if (termsDays <= 0) {
    const amount = num_(ctx.data.amount);
    if (!str_(ctx.data.reference)) throw new Error('Enter the payment reference (OR no., bank / GCash ref).');
    if (amount + 0.005 < total) throw new Error('Client has no terms: full payment of ' + money_(total) + ' is required before the warehouse prepares the items.');
    setOrder_(ctx.order, Object.assign({
      Status: 'PAYMENT_CLEARED', PaymentStatus: 'Paid', PaidAmount: amount, PaymentRef: str_(ctx.data.reference), PaidAt: new Date(),
    }, paymentVerification_(u)), 'Payment received', u, money_(amount) + ' — ' + ctx.data.reference + verifyNote_(u));
    return {};
  }
  const outstanding = clientBalance_(ctx.order.ClientID, ctx.order.OrderID);
  const limit = num_(ctx.client.CreditLimit);
  const exposure = outstanding + total;
  let note = 'Terms ' + (ctx.client.PaymentTerms || termsDays + ' days') + '. Outstanding ' + money_(outstanding) +
    ' + this order ' + money_(total) + ' = ' + money_(exposure) + (limit ? ' vs limit ' + money_(limit) : ' (no credit limit set)');
  if (limit > 0 && exposure > limit) {
    if (!(ctx.data.override && can_(u, 'order.credit.override'))) {
      throw new Error('Credit limit exceeded. ' + note + '. Collect payment first, or ask OM / GM to approve an override.');
    }
    requirePin_(u);   // credit override is a PIN step
    note += '. OVERRIDE approved by ' + u.name;
  }
  setOrder_(ctx.order, Object.assign({
    Status: 'PAYMENT_CLEARED', PaymentStatus: 'Unpaid (Terms)', CreditCheckedBy: u.name + ' — ' + fmtDateTime_(new Date()),
  }, paymentVerification_(u)), 'Credit check passed', u, note + (ctx.data.notes ? '. ' + ctx.data.notes : '') + verifyNote_(u));
}

// 5. Stock Out — Admin updates inventory (FEFO), Order Form generated for WM
function actStockOut_(ctx) {
  const u = require_('order.stockout');
  expectStatus_(ctx.order, 'PAYMENT_CLEARED');
  requireDamagedPriceApproved_(ctx);
  const lots = readAll_('Lots');
  const av = availability_(ctx.lines, lots);
  if (av.anyShort) {
    throw new Error('Not enough stock now: ' + av.lines.filter(l => l.shortage > 0).map(l => l.name + ' (short ' + l.shortage + ')').join(', '));
  }
  const byId = {};
  lots.forEach(l => { byId[l.LotID] = l; });
  const deltas = {}, dmgDeltas = {};
  const moves = [];
  const lineUpdates = [];
  av.lines.forEach((al, i) => {
    const line = ctx.lines[i];
    al.plan.forEach(pl => {
      if (pl.damaged) {   // sold as-is from the damaged (set-aside) stock
        dmgDeltas[pl.lotId] = (dmgDeltas[pl.lotId] || 0) + pl.qty;
        moves.push(movement_('DAMAGED_SALE', byId[pl.lotId], 0, -pl.qty, 'Order', ctx.order.OrderID, u,
          ctx.order.ClientName + ' · sold as-is: ' + str_(line.DamageNote)));
      } else {
        deltas[pl.lotId] = (deltas[pl.lotId] || 0) + pl.qty;
        moves.push(movement_('STOCK_OUT', byId[pl.lotId], -pl.qty, 0, 'Order', ctx.order.OrderID, u, ctx.order.ClientName));
      }
    });
    lineUpdates.push({ row: line._row, patch: { Allocation: JSON.stringify(al.plan.map(x => ({ lotId: x.lotId, lotNo: x.lotNo, bbDate: x.bbDate, qty: x.qty, damaged: x.damaged || undefined }))) } });
  });
  const now = new Date();
  updateRows_('Lots', Object.keys(Object.assign({}, deltas, dmgDeltas)).map(id => ({
    row: byId[id]._row, patch: Object.assign({ UpdatedAt: now },
      deltas[id] ? { QtyOnHand: num_(byId[id].QtyOnHand) - deltas[id] } : {},
      dmgDeltas[id] ? { QtySetAside: num_(byId[id].QtySetAside) - dmgDeltas[id] } : {}),
  })));
  appendRows_('Movements', moves);
  updateRows_('OrderLines', lineUpdates);

  // refresh lines with allocation for the order form
  ctx.lines = readAll_('OrderLines').filter(l => l.OrderID === ctx.order.OrderID).sort((a, b) => num_(a.LineNo) - num_(b.LineNo));
  const doc = generateDoc_('ORDER_FORM', ctx, { docNo: ctx.order.OrderID, preparedBy: u.name });
  setOrder_(ctx.order, { Status: 'STOCKED_OUT', StockOutBy: u.email, StockOutAt: now, OrderFormUrl: doc.url },
    'Stocked out', u, 'Inventory updated; Order Form sent to warehouse');
  return { url: doc.url };
}

// 6. Delivery Schedule (also used to reschedule before release)
function actSchedule_(ctx) {
  const u = require_('dispatch.schedule');
  const idx = flowIndex_(ctx.order.Status);
  if (idx < flowIndex_('STOCKED_OUT') || idx > flowIndex_('CLIENT_NOTIFIED')) {
    throw new Error('Delivery can be scheduled after the warehouse prepares the items, and before release.');
  }
  const date = parseDate_(ctx.data.date);
  if (!date) throw new Error('Choose a delivery date.');
  if (date < today_()) throw new Error('Delivery date cannot be in the past.');
  // Standard lead time (Settings > ORDER_LEAD_DAYS, 3 days): sooner is a rush delivery and needs a reason
  const leadDays = num_(setting_('ORDER_LEAD_DAYS', 3));
  const ordered = ctx.order.OrderDate instanceof Date ? ctx.order.OrderDate : today_();
  const earliest = addDays_(new Date(ordered.getFullYear(), ordered.getMonth(), ordered.getDate()), leadDays);
  const rush = leadDays > 0 && date < earliest;
  if (rush && !isTrue_(ctx.data.rush)) {
    throw new Error('Standard lead time is ' + leadDays + ' days: the earliest delivery for this order is ' + fmtNice_(earliest) +
      '. To deliver sooner, tick "Rush delivery" and give the reason.');
  }
  if (rush && !str_(ctx.data.rushReason)) throw new Error('Give the reason for the rush delivery.');
  if (!str_(ctx.data.dispatcher)) throw new Error('Enter the dispatcher / courier.');
  const cap = num_(setting_('MAX_DELIVERIES_PER_DAY', 10));
  const load = readAll_('Orders').filter(o => o.OrderID !== ctx.order.OrderID && o.Status !== 'CANCELLED' && sameDay_(o.DeliveryDate, date)).length;
  if (cap > 0 && load >= cap && !ctx.data.force) {
    throw new Error(fmtNice_(date) + ' already has ' + load + ' deliveries (capacity ' + cap + '). Pick another date or tick "Schedule anyway".');
  }
  const patch = {
    DeliveryDate: date, DeliverySlot: str_(ctx.data.slot), DispatcherName: str_(ctx.data.dispatcher), Vehicle: str_(ctx.data.vehicle),
  };
  ensureColumn_('Orders', 'RushReason');
  patch.RushReason = rush ? 'Rush (' + fmtNice_(date) + ', standard ' + leadDays + ' days): ' + str_(ctx.data.rushReason) + ' — ' + u.email : '';
  const first = ctx.order.Status === 'STOCKED_OUT';
  if (first) patch.Status = 'SCHEDULED';
  setOrder_(ctx.order, patch, first ? 'Delivery scheduled' : 'Delivery rescheduled', u,
    fmtNice_(date) + ' ' + patch.DeliverySlot + ' — ' + patch.DispatcherName + (patch.Vehicle ? ' / ' + patch.Vehicle : '') +
    (!first && ctx.order.Status === 'CLIENT_NOTIFIED' ? '. Re-notify the client of the new schedule.' : ''));
}

// 7a. DR & SI prepared by Admin
function actPrepareDocs_(ctx) {   // older screens: makes whichever documents this person may make
  const u = currentUser_();
  if (can_(u, 'docs.dr') && !str_(ctx.order.DRPreparedBy)) actPrepareDR_(ctx);
  if (ctx.order.Status === 'SCHEDULED' && can_(u, 'docs.si') && !str_(ctx.order.SIPreparedBy)) actPrepareSI_(ctx);
}

// 7a. Delivery Receipt: Admin / Sales
function actPrepareDR_(ctx) {
  const u = require_('docs.dr');
  expectStatus_(ctx.order, 'SCHEDULED');
  ['DRPreparedBy', 'SIPreparedBy'].forEach(c => ensureColumn_('Orders', c));
  const drNo = ctx.order.DRNo || nextDocNo_('DR_NEXT_NO', 'DR');
  ctx.order.DRNo = drNo;
  trashByUrl_(ctx.order.DRUrl);
  const dr = generateDoc_('DR', ctx, { docNo: drNo, preparedBy: u.name });
  docsMaybeReady_(ctx, u, { DRNo: drNo, DRUrl: dr.url, DRPreparedBy: u.name }, 'DR ' + drNo + ' generated');
}

// 7b. Sales Invoice: Accounting
function actPrepareSI_(ctx) {
  const u = require_('docs.si');
  expectStatus_(ctx.order, 'SCHEDULED');
  ['DRPreparedBy', 'SIPreparedBy'].forEach(c => ensureColumn_('Orders', c));
  const siNo = ctx.order.SINo || nextDocNo_('SI_NEXT_NO', 'SI');
  ctx.order.SINo = siNo;
  trashByUrl_(ctx.order.SIUrl);
  const si = generateDoc_('SI', ctx, { docNo: siNo, preparedBy: u.name });
  docsMaybeReady_(ctx, u, { SINo: siNo, SIUrl: si.url, SIPreparedBy: u.name }, 'SI ' + siNo + ' generated');
}

/** Saves one document; when both DR and SI are ready the order goes to OM / GM for approval. */
function docsMaybeReady_(ctx, u, patch, action) {
  const dr = str_(patch.DRPreparedBy || ctx.order.DRPreparedBy), si = str_(patch.SIPreparedBy || ctx.order.SIPreparedBy);
  if (dr && si) Object.assign(patch, { Status: 'DOCS_PREPARED', DocsPreparedBy: 'DR: ' + dr + ' · SI: ' + si });
  setOrder_(ctx.order, patch, action, u, dr && si ? 'DR & SI ready, waiting for OM / GM approval' : (dr ? 'Waiting for the SI (Accounting)' : 'Waiting for the DR (Admin / Sales)'));
}

// 7b. DR & SI approved (signed) by OM / GM
function actApproveDocs_(ctx) {
  const u = require_('docs.approve');
  expectStatus_(ctx.order, 'DOCS_PREPARED');
  const now = new Date();
  const approval = { approvedBy: u.name + ' (' + ROLES[u.role] + ')', approvedAt: fmtDateTime_(now), preparedBy: ctx.order.DocsPreparedBy };
  trashByUrl_(ctx.order.DRUrl); trashByUrl_(ctx.order.SIUrl);
  const dr = generateDoc_('DR', ctx, Object.assign({ docNo: ctx.order.DRNo }, approval));
  const si = generateDoc_('SI', ctx, Object.assign({ docNo: ctx.order.SINo }, approval));
  setOrder_(ctx.order, {
    Status: 'DOCS_APPROVED', DRUrl: dr.url, SIUrl: si.url, DocsApprovedBy: approval.approvedBy, DocsApprovedAt: now,
  }, 'DR & SI approved', u, str_(ctx.data.notes));
  return { drUrl: dr.url, siUrl: si.url };
}

function actReturnDocs_(ctx) {
  const u = require_('docs.approve');
  expectStatus_(ctx.order, 'DOCS_PREPARED');
  if (!str_(ctx.data.notes)) throw new Error('Explain what needs to be corrected.');
  const which = ['DR', 'SI'].indexOf(str_(ctx.data.which).toUpperCase()) !== -1 ? str_(ctx.data.which).toUpperCase() : 'BOTH';
  const patch = { Status: 'SCHEDULED' };
  if (which !== 'SI') patch.DRPreparedBy = '';   // DR goes back to Admin / Sales
  if (which !== 'DR') patch.SIPreparedBy = '';   // SI goes back to Accounting
  setOrder_(ctx.order, patch, (which === 'BOTH' ? 'DR & SI' : which) + ' returned for correction', u, ctx.data.notes);
}

// 8. Notify Client of the expected delivery schedule
function actNotifyClient_(ctx) {
  const u = require_('order.process');
  expectStatus_(ctx.order, 'DOCS_APPROVED');
  const method = str_(ctx.data.method) || 'Email';
  if (method === 'Email') {
    if (!str_(ctx.client.Email)) throw new Error('This client has no email. Choose another method (Phone, SMS, Viber) and notify them manually.');
    sendClientEmail_(ctx.client, 'Delivery schedule for your order ' + ctx.order.OrderID,
      '<p>Dear ' + esc_(ctx.client.ContactPerson || ctx.client.Name) + ',</p>' +
      '<p>Your order <b>' + esc_(ctx.order.OrderID) + '</b>' + (ctx.order.ClientPO ? ' (PO ' + esc_(ctx.order.ClientPO) + ')' : '') +
      ' is scheduled for delivery on <b>' + esc_(fmtNice_(ctx.order.DeliveryDate)) + '</b>' +
      (ctx.order.DeliverySlot ? ' (' + esc_(ctx.order.DeliverySlot) + ')' : '') + '.</p>' +
      '<p>Delivery Receipt: ' + esc_(ctx.order.DRNo) + '<br>Sales Invoice: ' + esc_(ctx.order.SINo) + '</p>' +
      '<p>Please have an authorized person receive and sign the DR and SI. Thank you!</p>' +
      '<p>' + esc_(u.name) + '<br>' + esc_(setting_('COMPANY_NAME', 'Alimentari')) + '</p>', []);
  }
  setOrder_(ctx.order, { Status: 'CLIENT_NOTIFIED', ClientNotifiedAt: new Date(), NotifyMethod: method },
    'Client notified', u, method + (ctx.data.notes ? ' — ' + ctx.data.notes : ''));
}

// 9. Releasing of Items — WM prepares goods, confirms tally, hands to dispatcher
function actRelease_(ctx) {
  const u = require_('wm.release');
  expectStatus_(ctx.order, 'CLIENT_NOTIFIED');
  if (!ctx.data.tally) throw new Error('Confirm that the goods match the Order Form and the system (tally).');
  setOrder_(ctx.order, { Status: 'RELEASED', ReleasedBy: u.name, ReleasedAt: new Date(), TallyConfirmed: 'Yes' },
    'Released to dispatcher', u, (ctx.order.DispatcherName ? 'To ' + ctx.order.DispatcherName + '. ' : '') + str_(ctx.data.notes));
}

// 10. Delivery — signed DR/SI photo required; 3rd-party courier must give name + ID photo
function actDeliver_(ctx) {
  const u = require_('dispatch.deliver');
  expectStatus_(ctx.order, 'RELEASED');
  const proofs = parseJson_(ctx.order.ProofUrls, []);
  const type = ctx.data.deliveryType === '3rd Party' ? '3rd Party' : 'Internal';
  if (!str_(ctx.data.receivedBy)) throw new Error('Enter the name of the client representative who signed the DR and SI.');
  // Signed DR & SI photo: REQUIRED to complete the delivery
  const noDrProof = false;
  if (!proofs.some(x => x.kind === 'SIGNED_DOCS')) throw new Error('Upload a photo of the DR and SI signed by the client. It is required to complete the delivery.');
  if (type === '3rd Party') {
    if (!str_(ctx.data.courierName)) throw new Error('Enter the 3rd-party courier name.');
    if (!proofs.some(x => x.kind === 'COURIER_ID')) throw new Error('Upload a photo of the courier\'s ID.');
  }
  setOrder_(ctx.order, {
    Status: 'DELIVERED', DeliveryType: type, CourierName: str_(ctx.data.courierName), ReceivedBy: str_(ctx.data.receivedBy),
    DeliveredAt: new Date(), DeliveryNotes: str_(ctx.data.notes),
  }, 'Delivered', u, 'Received by ' + ctx.data.receivedBy + (type === '3rd Party' ? ' via ' + ctx.data.courierName : '') +
    (noDrProof ? ' (no DR photo yet: attach later)' : ''));
}

// Collection for orders on terms
function actCollect_(ctx) {
  const u = require_('order.payment');
  if (ctx.order.Status === 'CANCELLED') throw new Error('Order is cancelled.');
  if (!ctx.order.PaymentStatus || ctx.order.PaymentStatus === 'Paid') throw new Error('No balance to collect on this order.');
  const amount = num_(ctx.data.amount);
  if (amount <= 0) throw new Error('Enter the amount collected.');
  if (!str_(ctx.data.reference)) throw new Error('Enter the payment reference.');
  const paid = num_(ctx.order.PaidAmount) + amount;
  const status = paid + 0.005 >= num_(ctx.order.Total) ? 'Paid' : 'Partial (Terms)';
  setOrder_(ctx.order, { PaidAmount: paid, PaymentStatus: status, PaymentRef: [str_(ctx.order.PaymentRef), str_(ctx.data.reference)].filter(String).join(', '), PaidAt: new Date() },
    'Payment collected', u, money_(amount) + ' — ' + ctx.data.reference + ' (' + status + ')');
}

// Cancel — returns allocated stock if it was already stocked out
function actCancel_(ctx) {
  const u = require_('order.cancel');
  if (ctx.order.Status === 'DELIVERED' || ctx.order.Status === 'CANCELLED') throw new Error('This order can no longer be cancelled.');
  if (!str_(ctx.data.reason)) throw new Error('Enter the reason for cancelling.');
  let note = ctx.data.reason;
  if (flowIndex_(ctx.order.Status) >= flowIndex_('STOCKED_OUT')) {
    const lots = readAll_('Lots');
    const byId = {};
    lots.forEach(l => { byId[l.LotID] = l; });
    const deltas = {}, dmgDeltas = {};
    const moves = [];
    ctx.lines.forEach(line => {
      parseJson_(line.Allocation, []).forEach(a => {
        const lot = byId[a.lotId];
        if (!lot) return;
        if (a.damaged) {   // damaged items go back to the set-aside (damaged) stock
          dmgDeltas[a.lotId] = (dmgDeltas[a.lotId] || 0) + num_(a.qty);
          moves.push(movement_('DAMAGED_RETURN', lot, 0, num_(a.qty), 'Order cancelled', ctx.order.OrderID, u, ctx.data.reason));
          return;
        }
        deltas[a.lotId] = (deltas[a.lotId] || 0) + num_(a.qty);
        moves.push(movement_('RETURN', lot, num_(a.qty), 0, 'Order cancelled', ctx.order.OrderID, u, ctx.data.reason));
      });
    });
    const now = new Date();
    updateRows_('Lots', Object.keys(Object.assign({}, deltas, dmgDeltas)).map(id => ({ row: byId[id]._row, patch: Object.assign({ UpdatedAt: now },
      deltas[id] ? { QtyOnHand: num_(byId[id].QtyOnHand) + deltas[id] } : {},
      dmgDeltas[id] ? { QtySetAside: num_(byId[id].QtySetAside) + dmgDeltas[id] } : {}) })));
    appendRows_('Movements', moves);
    note += '. Stock returned to inventory.';
  }
  setOrder_(ctx.order, { Status: 'CANCELLED' }, 'Cancelled', u, note);
}

function sendClientEmail_(client, subject, htmlBody, attachments) {
  const opts = { to: str_(client.Email), subject: subject, htmlBody: htmlBody, name: setting_('COMPANY_NAME', 'Alimentari') };
  const cc = str_(setting_('NOTIFY_CC', ''));
  if (cc) opts.cc = cc;
  if (attachments && attachments.length) opts.attachments = attachments;
  MailApp.sendEmail(opts);
}

/* ---------- damaged items: discounted price set by sales, approved by the OM ---------- */

function requireDamagedPriceApproved_(ctx) {
  if (!ctx.lines.some(isDamagedLine_)) return;
  const st = str_(ctx.order.DamagedPriceStatus).toUpperCase();
  if (st === 'APPROVED') return;
  throw new Error(st === 'REJECTED'
    ? 'The damaged-item price was rejected (' + str_(ctx.order.DamagedPriceNote) + '). Sales must change the price and send it for approval again.'
    : 'The discounted price of the damaged items is waiting for approval (OM or Sales Manager, with PIN). The quotation and warehouse preparation are on hold until it is approved.');
}

/** Recomputes the order totals after a price change. */
function retotalOrder_(ctx) {
  const subtotal = ctx.lines.reduce((s, l) => s + num_(l.Amount), 0);
  const t = computeTotals_(subtotal);
  return { Subtotal: t.subtotal, VatAmount: Math.round(t.vat * 100) / 100, Total: Math.round(t.total * 100) / 100 };
}

// Sales sets / changes the discounted price of damaged items (before the quotation): goes back to the OM for approval
function actSetDamagedPrice_(ctx) {
  const u = require_('order.damaged.price');
  if (flowIndex_(ctx.order.Status) >= flowIndex_('QUOTED')) {
    throw new Error('The quotation was already sent. Cancel and re-enter the order to change prices.');
  }
  const dmg = ctx.lines.filter(isDamagedLine_);
  if (!dmg.length) throw new Error('This order has no damaged items.');
  const prices = {};
  (ctx.data.prices || []).forEach(p => { prices[String(p.lineNo)] = p.unitPrice; });
  const updates = [], changes = [];
  dmg.forEach(l => {
    const v = prices[String(l.LineNo)];
    if (v === undefined || v === '') return;
    const price = num_(v);
    if (price < 0) throw new Error(l.ProductName + ': the price cannot be negative.');
    const amount = Math.round(num_(l.Qty) * price * 100) / 100;
    if (price !== num_(l.UnitPrice)) changes.push(l.ProductName + ' ' + money_(l.UnitPrice) + ' → ' + money_(price));
    l.UnitPrice = price; l.Amount = amount;
    updates.push({ row: l._row, patch: { UnitPrice: price, Amount: amount } });
  });
  updateRows_('OrderLines', updates);
  setOrder_(ctx.order, Object.assign(retotalOrder_(ctx), {
    DamagedPriceStatus: 'PENDING', DamagedPriceBy: '', DamagedPriceAt: '', DamagedPriceNote: str_(ctx.data.note),
  }), 'Damaged-item price sent for approval', u, (changes.join('; ') || 'Prices unchanged') + (ctx.data.note ? ' · ' + ctx.data.note : ''));
}

function actApproveDamagedPrice_(ctx) {
  const u = require_('order.damaged.approve');
  if (!ctx.lines.some(isDamagedLine_)) throw new Error('This order has no damaged items.');
  if (str_(ctx.order.DamagedPriceStatus).toUpperCase() !== 'PENDING') throw new Error('Nothing waiting for approval on this order.');
  const summary = ctx.lines.filter(isDamagedLine_).map(l => l.ProductName + ' ' + money_(l.UnitPrice) +
    (num_(l.ListPrice) ? ' (regular ' + money_(l.ListPrice) + ', ' + Math.round((1 - num_(l.UnitPrice) / num_(l.ListPrice)) * 100) + '% off)' : '')).join('; ');
  setOrder_(ctx.order, { DamagedPriceStatus: 'APPROVED', DamagedPriceBy: u.name || u.email, DamagedPriceAt: new Date(), DamagedPriceNote: str_(ctx.data.note) },
    'Damaged-item price approved', u, summary + (ctx.data.note ? ' · ' + ctx.data.note : ''));
}

function actRejectDamagedPrice_(ctx) {
  const u = require_('order.damaged.approve');
  if (str_(ctx.order.DamagedPriceStatus).toUpperCase() !== 'PENDING') throw new Error('Nothing waiting for approval on this order.');
  if (!str_(ctx.data.reason)) throw new Error('Give the reason, so sales knows what price to propose.');
  setOrder_(ctx.order, { DamagedPriceStatus: 'REJECTED', DamagedPriceBy: u.name || u.email, DamagedPriceAt: new Date(), DamagedPriceNote: str_(ctx.data.reason) },
    'Damaged-item price rejected', u, ctx.data.reason);
}

/* ---------- payment confirmed by Sales: Accounting / Admin verify it ---------- */

function paymentVerification_(u) {
  ['PaymentVerified', 'PaymentVerifiedBy'].forEach(c => ensureColumn_('Orders', c));
  return can_(u, 'order.payment.verify')
    ? { PaymentVerified: 'Yes', PaymentVerifiedBy: u.name + ' — ' + fmtDateTime_(new Date()) }
    : { PaymentVerified: 'Pending', PaymentVerifiedBy: '' };   // confirmed by Sales
}
function verifyNote_(u) { return can_(u, 'order.payment.verify') ? '' : ' (confirmed by Sales, for Accounting to verify)'; }

function actVerifyPayment_(ctx) {
  const u = require_('order.payment.verify');
  if (str_(ctx.order.PaymentVerified) !== 'Pending') throw new Error('Nothing to verify on this order.');
  setOrder_(ctx.order, { PaymentVerified: 'Yes', PaymentVerifiedBy: u.name + ' — ' + fmtDateTime_(new Date()) },
    'Payment verified', u, str_(ctx.data.notes) || (str_(ctx.order.PaymentRef) ? 'Ref ' + ctx.order.PaymentRef : ''));
}
