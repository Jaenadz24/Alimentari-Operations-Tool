/**
 * Dispatch.gs — Dispatch Tracker and delivery proof uploads.
 */

function getDispatchTracker_(p) {
  currentUser_();
  p = p || {};
  const start = p.from ? parseDate_(p.from) : today_();
  const days = Math.min(60, Math.max(1, num_(p.days) || 14));
  const end = addDays_(start, days);
  const cap = num_(setting_('MAX_DELIVERIES_PER_DAY', 10));
  const orders = readAll_('Orders').filter(o => o.Status !== 'CANCELLED');

  const byDate = {};
  for (let i = 0; i < days; i++) {
    const d = addDays_(start, i);
    byDate[fmtDate_(d)] = { date: fmtDate_(d), label: Utilities.formatDate(d, tz_(), 'EEE, MMM d'), capacity: cap, orders: [] };
  }
  orders.forEach(o => {
    if (!(o.DeliveryDate instanceof Date) || o.DeliveryDate < start || o.DeliveryDate >= end) return;
    const day = byDate[fmtDate_(o.DeliveryDate)];
    if (!day) return;
    day.orders.push({
      OrderID: o.OrderID, ClientName: o.ClientName, Status: o.Status, StatusLabel: statusLabel_(o.Status),
      DeliverySlot: o.DeliverySlot, DispatcherName: o.DispatcherName, Vehicle: o.Vehicle, DRNo: o.DRNo,
    });
  });
  const overdue = orders.filter(o => o.DeliveryDate instanceof Date && o.DeliveryDate < today_() && o.Status !== 'DELIVERED')
    .map(o => ({ OrderID: o.OrderID, ClientName: o.ClientName, DeliveryDate: o.DeliveryDate, StatusLabel: statusLabel_(o.Status) }));
  const awaiting = orders.filter(o => o.Status === 'STOCKED_OUT')
    .map(o => ({ OrderID: o.OrderID, ClientName: o.ClientName, Total: num_(o.Total), StockOutAt: o.StockOutAt }));
  return { days: Object.keys(byDate).map(k => byDate[k]), awaiting: awaiting, overdue: overdue, capacity: cap };
}

/** Photo / PDF upload from the dispatcher's phone. kind: SIGNED_DOCS | COURIER_ID | OTHER */
function uploadProof_(p) {
  const u = require_('dispatch.deliver');
  const kinds = { SIGNED_DOCS: 'Signed DR & SI', COURIER_ID: 'Courier ID', OTHER: 'Other' };
  if (!kinds[p.kind]) throw new Error('Unknown upload type.');
  if (!p.data) throw new Error('No file received.');
  const mime = str_(p.mimeType) || 'image/jpeg';
  if (!/^image\/|^application\/pdf$/.test(mime)) throw new Error('Upload a photo or PDF only.');
  const bytes = Utilities.base64Decode(p.data);
  if (bytes.length > 10 * 1024 * 1024) throw new Error('File is too large (max 10 MB).');

  return withLock_(() => {
    const order = readAll_('Orders').find(o => o.OrderID === p.orderId);
    if (!order) throw new Error('Order not found.');
    if (order.Status !== 'RELEASED' && order.Status !== 'DELIVERED') throw new Error('Proofs can be uploaded once the order is released to the dispatcher.');
    const ext = mime === 'application/pdf' ? '.pdf' : (mime === 'image/png' ? '.png' : '.jpg');
    const name = order.OrderID + ' - ' + kinds[p.kind] + ' - ' + Utilities.formatDate(new Date(), tz_(), 'yyyyMMdd-HHmmss') + ext;
    const folder = subFolder_(folder_('PROOF_FOLDER_ID'), order.OrderID);
    const file = folder.createFile(Utilities.newBlob(bytes, mime, name));
    shareFile_(file);
    const proofs = parseJson_(order.ProofUrls, []);
    proofs.push({ kind: p.kind, label: kinds[p.kind], url: file.getUrl(), name: name, by: u.email, at: fmtDateTime_(new Date()) });
    updateRow_('Orders', order._row, { ProofUrls: JSON.stringify(proofs), UpdatedAt: new Date() });
    orderLog_(order.OrderID, 'Proof uploaded', order.Status, order.Status, u.email, kinds[p.kind]);
    return { proofs: proofs };
  });
}

/**
 * Dispatch History: pending dispatches (stocked out, not yet delivered) and deliveries in a date range.
 * p.from / p.to = delivered-on range (default: 1st of this month to today).
 */
function dispatchHistory_(p) {
  currentUser_();
  return dispatchHistoryData_(p);
}

/** Dispatch history data (no sign-in check: also used by the automatic end-of-month report, Reports.gs). */
function dispatchHistoryData_(p) {
  p = p || {};
  const today = today_();
  const from = p.from ? parseDate_(p.from) : new Date(today.getFullYear(), today.getMonth(), 1);
  const to = p.to ? parseDate_(p.to) : today;
  const toEnd = addDays_(to, 1);
  const dayOf = d => d instanceof Date ? new Date(d.getFullYear(), d.getMonth(), d.getDate()) : null;
  const daysBetween = (a, b) => Math.round((dayOf(b).getTime() - dayOf(a).getTime()) / 86400000);
  const stockedOut = flowIndex_('STOCKED_OUT'), delivered = flowIndex_('DELIVERED');
  const hasDrProof = o => parseJson_(o.ProofUrls, []).some(x => x.kind === 'SIGNED_DOCS');
  const orders = readAll_('Orders').filter(o => o.Status !== 'CANCELLED');

  const pending = orders.filter(o => { const i = flowIndex_(o.Status); return i >= stockedOut && i < delivered; }).map(o => {
    const sched = o.DeliveryDate instanceof Date ? dayOf(o.DeliveryDate) : null;
    return {
      OrderID: o.OrderID, ClientName: o.ClientName, Status: o.Status, StatusLabel: statusLabel_(o.Status),
      DeliveryDate: o.DeliveryDate || '', DeliverySlot: str_(o.DeliverySlot), DispatcherName: str_(o.DispatcherName), Vehicle: str_(o.Vehicle),
      DRNo: str_(o.DRNo), Total: num_(o.Total), StockOutAt: o.StockOutAt || '',
      DaysWaiting: o.StockOutAt instanceof Date ? Math.max(0, daysBetween(o.StockOutAt, today)) : null,
      Overdue: !!sched && sched < today, DueToday: !!sched && sched.getTime() === today.getTime(), Unscheduled: !sched,
      DaysLate: sched && sched < today ? daysBetween(sched, today) : 0,
      Rush: !!str_(o.RushReason), RushReason: str_(o.RushReason),
    };
  }).sort((a, b) => (b.Overdue - a.Overdue) || (bbTime_(a.DeliveryDate || '9999') - bbTime_(b.DeliveryDate || '9999')));

  const done = orders.filter(o => o.Status === 'DELIVERED' && o.DeliveredAt instanceof Date && o.DeliveredAt >= from && o.DeliveredAt < toEnd).map(o => {
    const sched = o.DeliveryDate instanceof Date ? dayOf(o.DeliveryDate) : null;
    const late = sched ? daysBetween(sched, o.DeliveredAt) : null;
    return {
      OrderID: o.OrderID, ClientName: o.ClientName, DRNo: str_(o.DRNo), SINo: str_(o.SINo), Total: num_(o.Total),
      DeliveryDate: o.DeliveryDate || '', DeliveredAt: o.DeliveredAt, DaysLate: late, OnTime: late === null ? null : late <= 0,
      DeliveryType: str_(o.DeliveryType) || 'Internal', DispatcherName: str_(o.DispatcherName), CourierName: str_(o.CourierName),
      ReceivedBy: str_(o.ReceivedBy), HasDrProof: hasDrProof(o), Proofs: parseJson_(o.ProofUrls, []).length,
      Rush: !!str_(o.RushReason), RushReason: str_(o.RushReason), DeliveryNotes: str_(o.DeliveryNotes),
    };
  }).sort((a, b) => b.DeliveredAt - a.DeliveredAt);

  // every delivered order still missing its DR photo (any date), so none are forgotten
  const noProof = orders.filter(o => o.Status === 'DELIVERED' && !hasDrProof(o)).map(o => ({
    OrderID: o.OrderID, ClientName: o.ClientName, DRNo: str_(o.DRNo), DeliveredAt: o.DeliveredAt || '',
    DispatcherName: str_(o.DispatcherName), CourierName: str_(o.CourierName), ReceivedBy: str_(o.ReceivedBy),
  })).sort((a, b) => (b.DeliveredAt || 0) - (a.DeliveredAt || 0));

  const timed = done.filter(d => d.OnTime !== null);
  return {
    from: from, to: to,
    pending: pending, delivered: done, noProof: noProof,
    kpis: {
      pending: pending.length, overdue: pending.filter(x => x.Overdue).length, dueToday: pending.filter(x => x.DueToday).length,
      unscheduled: pending.filter(x => x.Unscheduled).length, delivered: done.length,
      onTimePct: timed.length ? Math.round(timed.filter(d => d.OnTime).length / timed.length * 100) : null,
      noProof: noProof.length,
    },
  };
}

/* ---------- late deliveries: notify from 1 day late ---------- */

/** Orders past their delivery date and not delivered (1+ days late), most late first. */
function lateDeliveries_() {
  const today = today_();
  const delivered = flowIndex_('DELIVERED');
  return readAll_('Orders').filter(o => o.Status !== 'CANCELLED' && flowIndex_(o.Status) < delivered && o.DeliveryDate instanceof Date)
    .map(o => {
      const due = new Date(o.DeliveryDate.getFullYear(), o.DeliveryDate.getMonth(), o.DeliveryDate.getDate());
      return { OrderID: o.OrderID, ClientName: o.ClientName, DeliveryDate: o.DeliveryDate, DeliverySlot: str_(o.DeliverySlot),
        DaysLate: Math.round((today.getTime() - due.getTime()) / 86400000), Status: o.Status, StatusLabel: statusLabel_(o.Status),
        DispatcherName: str_(o.DispatcherName), DRNo: str_(o.DRNo) };
    })
    .filter(x => x.DaysLate >= 1)
    .sort((a, b) => b.DaysLate - a.DaysLate);
}

/** Deliveries completed after their scheduled date, delivered yesterday (for the morning email). */
function deliveredLateYesterday_() {
  const today = today_(), y = addDays_(today, -1);
  return readAll_('Orders').filter(o => o.Status === 'DELIVERED' && o.DeliveredAt instanceof Date && o.DeliveryDate instanceof Date &&
    o.DeliveredAt >= y && o.DeliveredAt < today).map(o => {
    const due = new Date(o.DeliveryDate.getFullYear(), o.DeliveryDate.getMonth(), o.DeliveryDate.getDate());
    const on = new Date(o.DeliveredAt.getFullYear(), o.DeliveredAt.getMonth(), o.DeliveredAt.getDate());
    return { OrderID: o.OrderID, ClientName: o.ClientName, DeliveryDate: o.DeliveryDate, DaysLate: Math.round((on - due) / 86400000) };
  }).filter(x => x.DaysLate >= 1);
}

/**
 * Daily email (time trigger, see installLateDeliveryAlerts): late deliveries to Settings > LATE_ALERT_EMAILS,
 * or, when blank, to every active Admin, Operations Manager, General Manager and Dispatcher. Sends nothing if none are late.
 */
function notifyLateDeliveries() {
  const late = lateDeliveries_();
  const lateDone = deliveredLateYesterday_();
  if (!late.length && !lateDone.length) return { sent: 0 };
  let to = str_(setting_('LATE_ALERT_EMAILS', ''));
  if (!to) {
    to = readAll_('Users').filter(r => isTrue_(r.Active) && ['ADMIN', 'OM', 'GM', 'DISPATCHER'].indexOf(str_(r.Role).toUpperCase()) !== -1)
      .map(r => str_(r.Email)).filter(e => /@/.test(e)).join(',');
  }
  if (!to) return { sent: 0 };
  const company = setting_('COMPANY_NAME', 'Alimentari');
  const cell = 'style="padding:6px 10px;border-bottom:1px solid #eee;text-align:left"';
  const table = (rows, cols) => '<table style="border-collapse:collapse;font:14px Arial,sans-serif;width:100%"><tr>' +
    cols.map(c => '<th style="padding:6px 10px;background:#8E1F1F;color:#fff;text-align:left">' + c[0] + '</th>').join('') + '</tr>' +
    rows.map(r => '<tr>' + cols.map(c => '<td ' + cell + '>' + c[1](r) + '</td>').join('') + '</tr>').join('') + '</table>';
  const days = n => '<b style="color:#8E1F1F">' + n + ' day' + (n === 1 ? '' : 's') + ' late</b>';
  let link = '';
  try { link = ScriptApp.getService().getUrl() || ''; } catch (e) { /* no web app yet */ }
  const html = '<div style="font:14px Arial,sans-serif;color:#111">' +
    '<div style="background:#8E1F1F;color:#fff;padding:12px 16px;font-size:16px;font-weight:bold">' + esc_(company) + ' · Late deliveries</div>' +
    (late.length ? '<p><b>' + late.length + ' order' + (late.length === 1 ? ' is' : 's are') + ' past the delivery date and not delivered yet:</b></p>' +
      table(late, [['Order', r => esc_(r.OrderID)], ['Client', r => esc_(r.ClientName)], ['Was due', r => esc_(fmtNice_(r.DeliveryDate)) + ' ' + esc_(r.DeliverySlot)],
        ['Late', r => days(r.DaysLate)], ['Stage', r => esc_(r.StatusLabel)], ['Dispatcher', r => esc_(r.DispatcherName || '—')]]) : '') +
    (lateDone.length ? '<p><b>Delivered late yesterday:</b></p>' +
      table(lateDone, [['Order', r => esc_(r.OrderID)], ['Client', r => esc_(r.ClientName)], ['Was due', r => esc_(fmtNice_(r.DeliveryDate))], ['Late', r => days(r.DaysLate)]]) : '') +
    (link ? '<p><a href="' + link + '" style="color:#8E1F1F">Open the Alimentari app</a> · Dispatch History shows every pending dispatch.</p>' : '') +
    '<p style="color:#666;font-size:12px">Sent automatically every morning while deliveries are late. Change who receives it in Settings > LATE_ALERT_EMAILS.</p></div>';
  MailApp.sendEmail({ to: to, subject: '⚠ ' + (late.length ? late.length + ' late deliver' + (late.length === 1 ? 'y' : 'ies') : 'Deliveries completed late') + ' · ' + company,
    htmlBody: html, name: company });
  return { sent: late.length + lateDone.length, to: to };
}

/** Sheet menu: turns on the daily late-delivery email (every morning around 8 AM). Safe to run again. */
function installLateDeliveryAlerts() {
  ownerOnly_();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'notifyLateDeliveries').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('notifyLateDeliveries').timeBased().everyDays(1).atHour(8).create();
  alertOrLog_('Late-delivery alerts on', 'Every morning around 8 AM, an email lists deliveries that are 1 day or more late (nothing is sent when none are late). ' +
    'It goes to Settings > LATE_ALERT_EMAILS, or, when that is blank, to every active Admin, Operations Manager, General Manager and Dispatcher.');
}

/** Sheet menu: send the late-delivery email now (to test it). */
function sendLateDeliveryAlertNow() {
  ownerOnly_();
  const r = notifyLateDeliveries();
  alertOrLog_('Late-delivery alert', r.sent ? 'Sent to ' + r.to + '.' : 'Nothing to send: no late deliveries (or no recipients).');
}
