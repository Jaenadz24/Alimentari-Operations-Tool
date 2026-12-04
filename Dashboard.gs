/**
 * Dashboard.gs — KPIs, alerts and "My tasks" for the signed-in user's role.
 */

function getDashboard_() {
  const u = currentUser_();
  const summary = getStockSummary_();
  const lots = readAll_('Lots').filter(l => num_(l.QtyOnHand) > 0).map(decorateLot_);
  const orders = readAll_('Orders');
  const receiving = readAll_('Receiving');
  const today = today_();

  const near = lots.filter(l => l.ExpiryStatus === 'NEAR_EXPIRY').sort((a, b) => bbTime_(a.BBDate) - bbTime_(b.BBDate));
  const expired = lots.filter(l => l.ExpiryStatus === 'EXPIRED');
  const low = summary.filter(s => s.Low)
    .sort((a, b) => (a.Available / (a.LowAt || 1)) - (b.Available / (b.LowAt || 1)));   // most urgent first
  const open = orders.filter(o => o.Status !== 'DELIVERED' && o.Status !== 'CANCELLED');

  const byStatus = {};
  ORDER_FLOW.forEach(s => { byStatus[s.key] = 0; });
  open.forEach(o => { if (byStatus[o.Status] !== undefined) byStatus[o.Status]++; });

  // How long the oldest order has been sitting at each step (days since it last moved)
  const oldestByStatus = {};
  open.forEach(o => {
    const since = [o.UpdatedAt, o.CreatedAt, o.OrderDate].filter(d => d instanceof Date)[0];
    if (!since || byStatus[o.Status] === undefined) return;
    const days = Math.max(0, Math.floor((today.getTime() - new Date(since.getFullYear(), since.getMonth(), since.getDate()).getTime()) / 86400000));
    if (oldestByStatus[o.Status] === undefined || days > oldestByStatus[o.Status]) oldestByStatus[o.Status] = days;
  });

  // My tasks
  const tasks = [];
  // Late deliveries (1+ day past the delivery date): first in My tasks for dispatch / scheduling roles, banner for everyone
  const lateDeliveries = lateDeliveries_();
  if (can_(u, 'dispatch.schedule') || can_(u, 'dispatch.deliver')) {
    lateDeliveries.forEach(l => tasks.push({ kind: 'order', id: l.OrderID, late: true,
      title: 'Late delivery · ' + l.DaysLate + ' day' + (l.DaysLate === 1 ? '' : 's') + ' late', subtitle: l.ClientName + ' · ' + l.StatusLabel, date: l.DeliveryDate }));
  }
  open.forEach(o => {
    if (o.Status === 'SCHEDULED') {   // DR (Admin / Sales) and SI (Accounting) are separate tasks
      if (!str_(o.DRPreparedBy) && can_(u, 'docs.dr')) tasks.push({ kind: 'order', id: o.OrderID, title: 'Generate DR', subtitle: o.ClientName, date: o.DeliveryDate || o.OrderDate });
      if (!str_(o.SIPreparedBy) && can_(u, 'docs.si')) tasks.push({ kind: 'order', id: o.OrderID, title: 'Generate SI', subtitle: o.ClientName, date: o.DeliveryDate || o.OrderDate });
      return;
    }
    const n = NEXT_ACTION[o.Status];
    if (n && can_(u, n.perm)) {
      tasks.push({ kind: 'order', id: o.OrderID, title: n.label, subtitle: o.ClientName, date: o.DeliveryDate || o.OrderDate });
    }
  });
  if (can_(u, 'order.payment.verify')) {
    orders.filter(o => o.Status !== 'CANCELLED' && str_(o.PaymentVerified) === 'Pending').forEach(o =>
      tasks.push({ kind: 'order', id: o.OrderID, title: 'Verify payment', subtitle: o.ClientName + ' · confirmed by Sales', date: o.PaidAt || o.OrderDate }));
  }
  if (can_(u, 'receiving.stockin')) {
    receiving.filter(r => r.Status === 'FOR CHECKING').forEach(r =>
      tasks.push({ kind: 'receiving', id: r.ReceivingID, title: 'Check & stock in', subtitle: r.Supplier, date: r.Date }));
  }
  if (can_(u, 'stock.damage') && expired.length) {
    tasks.push({ kind: 'expired', id: '', title: 'Set aside expired stock', subtitle: expired.length + ' lot(s) past BB date', date: today });
  }
  if (can_(u, 'product.code') || can_(u, 'master.edit')) {
    const noBarcode = readAll_('Products').filter(p => productKey_(p) && isTrue_(p.Active) && !str_(p.Barcode)).length;
    if (noBarcode) tasks.push({ kind: 'barcode', id: '', title: 'Tag barcodes', subtitle: noBarcode + ' active product' + (noBarcode === 1 ? '' : 's') + ' without a barcode', date: today });
  }
  if (can_(u, 'dispatch.deliver')) {
    const noProof = orders.filter(o => o.Status === 'DELIVERED' && !parseJson_(o.ProofUrls, []).some(x => x.kind === 'SIGNED_DOCS')).length;
    if (noProof) tasks.push({ kind: 'noproof', id: '', title: 'Attach DR photos', subtitle: noProof + ' delivered order' + (noProof === 1 ? '' : 's') + ' without the signed DR photo', date: today });
  }
  // Damaged items sold as-is: OM approves the discounted price; sales revises a rejected one
  open.filter(o => str_(o.DamagedPriceStatus)).forEach(o => {
    const st = str_(o.DamagedPriceStatus).toUpperCase();
    if (st === 'PENDING' && can_(u, 'order.damaged.approve')) {
      tasks.unshift({ kind: 'order', id: o.OrderID, title: 'Approve damaged-item price', subtitle: o.ClientName + ' · sold as-is, discounted', date: o.OrderDate });
    }
    if (st === 'REJECTED' && can_(u, 'order.damaged.price')) {
      tasks.unshift({ kind: 'order', id: o.OrderID, title: 'Revise damaged-item price', subtitle: o.ClientName + ' · OM: ' + str_(o.DamagedPriceNote), date: o.OrderDate });
    }
  });
  if (can_(u, 'count.edit')) {
    readAll_('Counts').filter(c => c.Status === 'OPEN').forEach(c =>
      tasks.push({ kind: 'count', id: c.CountID, title: 'Complete ' + str_(c.Type).toLowerCase() + ' count', subtitle: c.Period, date: c.CreatedAt }));
  }

  const receivables = orders.filter(o => o.Status !== 'CANCELLED' && o.PaymentStatus && o.PaymentStatus !== 'Paid')
    .reduce((s, o) => s + num_(o.Total) - num_(o.PaidAmount), 0);

  const todays = orders.filter(o => o.Status !== 'CANCELLED' && sameDay_(o.DeliveryDate, today))
    .map(o => ({ OrderID: o.OrderID, ClientName: o.ClientName, StatusLabel: statusLabel_(o.Status), DeliverySlot: o.DeliverySlot, DispatcherName: o.DispatcherName }));

  const warehouseQueue = orders.filter(o => ['STOCKED_OUT', 'SCHEDULED', 'DOCS_PREPARED', 'DOCS_APPROVED', 'CLIENT_NOTIFIED'].indexOf(o.Status) !== -1)
    .map(o => ({ OrderID: o.OrderID, ClientName: o.ClientName, StatusLabel: statusLabel_(o.Status), DeliveryDate: o.DeliveryDate, OrderFormUrl: o.OrderFormUrl }))
    .sort((a, b) => bbTime_(a.DeliveryDate) - bbTime_(b.DeliveryDate));

  // ---------- chart data ----------

  // Stock health: each active SKU in exactly one bucket (worst problem wins)
  const health = { expired: 0, nearExpiry: 0, low: 0, noStock: 0, healthy: 0 };
  summary.filter(s => s.Active).forEach(s => {
    if (s.Expired > 0) health.expired++;
    else if (s.Low) health.low++;
    else if (s.NearExpiry > 0) health.nearExpiry++;
    else if (s.Available <= 0) health.noStock++;
    else health.healthy++;
  });

  // Stock movements per month, last 6 months (units)
  const monthKeys = [];
  for (let i = 5; i >= 0; i--) {
    const d = addMonths_(new Date(today.getFullYear(), today.getMonth(), 1), -i);
    monthKeys.push(Utilities.formatDate(d, tz_(), 'yyyy-MM'));
  }
  const movesByMonth = {};
  monthKeys.forEach(k => { movesByMonth[k] = { in: 0, out: 0, kitchen: 0, loss: 0 }; });
  readAll_('Movements').forEach(m => {
    if (!(m.Timestamp instanceof Date)) return;
    const b = movesByMonth[Utilities.formatDate(m.Timestamp, tz_(), 'yyyy-MM')];
    if (!b) return;
    const q = num_(m.Qty), sa = num_(m.SetAsideQty);
    switch (m.Type) {
      case 'STOCK_IN': case 'RETURN': case 'KITCHEN_RETURN': b.in += Math.abs(q); break;
      case 'STOCK_OUT': b.out += Math.abs(q); break;          // delivered to clients
      case 'KITCHEN_OUT': b.kitchen += Math.abs(q); break;    // kitchen pull-outs
      case 'DAMAGED': case 'EXPIRED': b.loss += Math.abs(q); break;
      case 'RECEIVED_DAMAGED': b.loss += Math.abs(sa); break;
    }
  });
  const movements = monthKeys.map(k => ({
    month: k, label: Utilities.formatDate(parseDate_(k + '-01'), tz_(), 'MMM'),
    in: movesByMonth[k].in, out: movesByMonth[k].out, kitchen: movesByMonth[k].kitchen, loss: movesByMonth[k].loss,
  }));

  // Receivables aging: unpaid terms orders, due = delivered (or delivery / order) date + client TermsDays
  const termsById = {};
  readAll_('Clients').forEach(c => { termsById[str_(c.ClientID)] = num_(c.TermsDays); });
  const aging = [
    { label: 'Current', amount: 0 }, { label: '1–30', amount: 0 }, { label: '31–60', amount: 0 },
    { label: '61–90', amount: 0 }, { label: '90+', amount: 0 },
  ];
  orders.filter(o => o.Status !== 'CANCELLED' && o.PaymentStatus && o.PaymentStatus !== 'Paid').forEach(o => {
    const bal = num_(o.Total) - num_(o.PaidAmount);
    if (bal <= 0) return;
    const base = [o.DeliveredAt, o.DeliveryDate, o.OrderDate].filter(d => d instanceof Date)[0];
    let late = 0;
    if (base) {
      const due = addDays_(new Date(base.getFullYear(), base.getMonth(), base.getDate()), termsById[str_(o.ClientID)] || 0);
      late = Math.floor((today.getTime() - due.getTime()) / 86400000);
    }
    const i = late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4;
    aging[i].amount += bal;
  });
  const overdue = aging.slice(1).reduce((s, a) => s + a.amount, 0);

  // Expiry outlook: lots on hand that are expired, then lots expiring in each of the next 6 months
  const nearMonths = num_(setting_('NEAR_EXPIRY_MONTHS', 3));
  const expiry = [{ label: 'Expired', key: 'EXPIRED', lots: expired.length, units: expired.reduce((s, l) => s + l.QtyOnHand, 0), near: false }];
  for (let i = 0; i < 6; i++) {
    const start = new Date(today.getFullYear(), today.getMonth() + i, 1);
    const end = new Date(today.getFullYear(), today.getMonth() + i + 1, 1);
    const inMonth = lots.filter(l => l.ExpiryStatus !== 'EXPIRED' && l.BBDate instanceof Date && l.BBDate >= start && l.BBDate < end);
    expiry.push({
      label: Utilities.formatDate(start, tz_(), 'MMM'), key: Utilities.formatDate(start, tz_(), 'yyyy-MM'),
      lots: inMonth.length, units: inMonth.reduce((s, l) => s + l.QtyOnHand, 0),
      near: start <= addMonths_(today, nearMonths),
    });
  }

  const pendingToday = todays.filter(t => t.StatusLabel !== statusLabel_('DELIVERED')).length;

  return {
    charts: {
      health: health,
      movements: movements,
      aging: aging,
      expiry: expiry,
      nearMonths: nearMonths,
    },
    overdue: overdue,
    pendingToday: pendingToday,
    lateDeliveries: lateDeliveries.slice(0, 20),
    kpis: {
      activeSkus: summary.filter(s => s.Active).length,
      unitsAvailable: summary.reduce((s, x) => s + x.Available, 0),
      nearExpiryLots: near.length,
      expiredLots: expired.length,
      setAsideUnits: summary.reduce((s, x) => s + x.SetAside, 0),
      lowStock: low.length,
      noBarcode: readAll_('Products').filter(p => productKey_(p) && isTrue_(p.Active) && !str_(p.Barcode)).length,
      openOrders: open.length,
      pendingReceiving: receiving.filter(r => r.Status === 'FOR CHECKING').length,
      deliveriesToday: todays.length,
      receivables: receivables,
    },
    tasks: tasks.slice(0, 50),
    near: near.slice(0, 20),
    expired: expired.slice(0, 20),
    low: low.slice(0, 20),
    byStatus: byStatus,
    oldestByStatus: oldestByStatus,
    todays: todays,
    warehouseQueue: warehouseQueue.slice(0, 30),
  };
}
