/**
 * Admin.gs — Data Management page (Admin, OM, GM).
 * Record counts, safe single-record deletion, data reset, and a deletion log (AuditLog tab).
 * Deletions only allow records that have not touched stock yet, so inventory never goes out of balance.
 */

const DATA_TABS = ['Products', 'Clients', 'Lots', 'Receiving', 'ReceivingLines', 'Movements',
  'Orders', 'OrderLines', 'Counts', 'CountLines', 'Users'];

function auditSheet_() {
  const ss = ss_();
  let sh = ss.getSheetByName('AuditLog');
  if (!sh) {
    sh = ss.insertSheet('AuditLog');
    sh.getRange(1, 1, 1, SCHEMA.AuditLog.length).setValues([SCHEMA.AuditLog])
      .setFontWeight('bold').setBackground('#8E1F1F').setFontColor('#FBF3DF');
    sh.setFrozenRows(1);
  }
  return sh;
}

function audit_(u, action, recordType, recordId, details) {
  auditSheet_().appendRow([new Date(), u.email, action, recordType, recordId || '', cellValue_(str_(details))]);
  invalidate_('AuditLog');
}

/* ---------- order step history (kept in AuditLog, RecordType "order") ---------- */

function orderLog_(orderId, action, fromStatus, toStatus, user, notes) {
  auditSheet_();
  ['FromStatus', 'ToStatus'].forEach(c => ensureColumn_('AuditLog', c));   // older AuditLog tabs
  appendRow_('AuditLog', {
    Timestamp: new Date(), User: user, Action: action, RecordType: 'order', RecordID: orderId,
    Details: notes || '', FromStatus: fromStatus || '', ToStatus: toStatus || '',
  });
}

/** One order's history, newest first, in the shape the order screen expects. */
function orderHistory_(orderId) {
  if (!ss_().getSheetByName('AuditLog')) return [];
  return readAll_('AuditLog')
    .filter(l => l.RecordType === 'order' && str_(l.RecordID) === str_(orderId))
    .map(l => ({ Timestamp: l.Timestamp, OrderID: l.RecordID, Action: l.Action, FromStatus: l.FromStatus,
      ToStatus: l.ToStatus, User: l.User, Notes: l.Details }))
    .sort((a, b) => b.Timestamp - a.Timestamp);
}

/**
 * One-time move of the old OrderLog tab into AuditLog, then the OrderLog tab is deleted.
 * Run by setup; does nothing once OrderLog is gone.
 */
function migrateOrderLog_() {
  const ss = ss_();
  const old = ss.getSheetByName('OrderLog');
  if (!old) return 0;
  auditSheet_();
  ['FromStatus', 'ToStatus'].forEach(c => ensureColumn_('AuditLog', c));
  const rows = old.getLastRow() > 1 ? readAll_('OrderLog') : [];
  if (rows.length) {
    appendRows_('AuditLog', rows.map(r => ({
      Timestamp: r.Timestamp, User: r.User, Action: r.Action, RecordType: 'order', RecordID: r.OrderID,
      Details: r.Notes, FromStatus: r.FromStatus, ToStatus: r.ToStatus,
    })));
  }
  ss.deleteSheet(old);
  invalidate_('OrderLog');
  return rows.length;
}

function getDataSummary_() {
  const u = currentUser_();   // read-only: also works in Role View
  if (!can_(u, 'data.admin')) throw new Error('Only Admin, Operations Manager and General Manager can manage data.');
  requirePin_(u);   // PIN-locked page (Auth.gs)
  const counts = DATA_TABS.map(t => {
    let rows = 0;
    try { rows = readAll_(t).length; } catch (e) { rows = 0; }
    return { tab: t, rows: rows };
  });
  // Deletion / reset / code-change log: the last 50 entries, without the order step history
  let log = [];
  if (ss_().getSheetByName('AuditLog')) {
    log = readAll_('AuditLog').filter(r => r.RecordType !== 'order').slice(-50).reverse()
      .map(r => ({ Timestamp: r.Timestamp, User: r.User, Action: r.Action, RecordType: r.RecordType, RecordID: r.RecordID, Details: r.Details }));
  }
  return { counts: counts, log: log };
}

/** Moves Drive subfolder <name> (inside the folder in Settings > settingKey) to Trash. */
function trashRecordFolder_(settingKey, name) {
  const id = str_(setting_(settingKey, ''));
  if (!id) return 0;
  let n = 0;
  try {
    const it = DriveApp.getFolderById(id).getFoldersByName(name);
    while (it.hasNext()) {
      const f = it.next();
      n += trashContents_(f);
      f.setTrashed(true);
    }
  } catch (e) { /* folder missing: nothing to trash */ }
  return n;
}

/**
 * Deletes one record and everything that belongs only to it.
 * kind: order | receiving | client | count
 */
function deleteRecord_(p) {
  const u = require_('data.admin');
  const kind = str_(p.kind);
  const id = str_(p.id).toUpperCase();
  const reason = str_(p.reason);
  if (!id) throw new Error('Enter the record ID.');
  if (!reason) throw new Error('Enter a reason. It is saved in the deletion log.');

  return withLock_(() => {
    let summary, files = 0;

    if (kind === 'order') {
      const o = readAll_('Orders').find(x => str_(x.OrderID).toUpperCase() === id);
      if (!o) throw new Error('Order ' + id + ' was not found.');
      if (o.Status !== 'CANCELLED' && flowIndex_(o.Status) >= flowIndex_('STOCKED_OUT')) {
        throw new Error('Order ' + o.OrderID + ' is already at "' + statusLabel_(o.Status) + '", so stock has left inventory. ' +
          'Cancel the order first (this returns the stock), then delete it.');
      }
      deleteRows_('OrderLines', readAll_('OrderLines').filter(l => l.OrderID === o.OrderID).map(l => l._row));
      // its step history stays in AuditLog, next to this deletion entry
      deleteRows_('Orders', [o._row]);
      files = trashRecordFolder_('DOCS_FOLDER_ID', o.OrderID) + trashRecordFolder_('PROOF_FOLDER_ID', o.OrderID);
      summary = 'Order ' + o.OrderID + ' (' + o.ClientName + ', ' + money_(o.Total) + ', ' + statusLabel_(o.Status) + ') deleted';

    } else if (kind === 'receiving') {
      const r = readAll_('Receiving').find(x => str_(x.ReceivingID).toUpperCase() === id);
      if (!r) throw new Error('Incoming stock ' + id + ' was not found.');
      if (r.Status !== 'FOR CHECKING') {
        throw new Error(r.ReceivingID + ' is already stocked in, so its quantities are in inventory. ' +
          'Correct the stock with a Spot check, or declare damage, instead of deleting it.');
      }
      deleteRows_('ReceivingLines', readAll_('ReceivingLines').filter(l => l.ReceivingID === r.ReceivingID).map(l => l._row));
      deleteRows_('Receiving', [r._row]);
      files = trashRecordFolder_('DAMAGE_FOLDER_ID', r.ReceivingID);
      summary = 'Incoming stock ' + r.ReceivingID + ' (' + r.Supplier + ') deleted';

    } else if (kind === 'client') {
      const c = readAll_('Clients').find(x => str_(x.ClientID).toUpperCase() === id);
      if (!c) throw new Error('Client ' + id + ' was not found.');
      if (readAll_('Orders').some(o => o.ClientID === c.ClientID)) {
        throw new Error(c.Name + ' has orders on record. Edit the client and untick Active instead.');
      }
      deleteRows_('Clients', [c._row]);
      summary = 'Client ' + c.ClientID + ' (' + c.Name + ') deleted';

    } else if (kind === 'count') {
      const c = readAll_('Counts').find(x => str_(x.CountID).toUpperCase() === id);
      if (!c) throw new Error('Count ' + id + ' was not found.');
      if (c.Status !== 'OPEN') throw new Error('Count ' + c.CountID + ' is already posted and has adjusted stock, so it cannot be deleted.');
      deleteRows_('CountLines', readAll_('CountLines').filter(l => l.CountID === c.CountID).map(l => l._row));
      deleteRows_('Counts', [c._row]);
      summary = c.Type + ' count ' + c.CountID + ' (' + c.Period + ') deleted';

    } else {
      throw new Error('Choose what to delete.');
    }

    if (files) summary += '; ' + files + ' file(s) moved to Drive Trash';
    audit_(u, 'Deleted', kind, id, reason + ' | ' + summary);
    return { message: summary + '.' };
  });
}

/** Reset from the app. scope: 'transactions' (keep Products & Clients) or 'all'. */
function adminReset_(p) {
  const u = require_('data.admin');
  if (str_(p.confirm) !== 'RESET') throw new Error('Type RESET to confirm.');
  const all = p.scope === 'all';
  const msg = resetSystemData_(all);
  audit_(u, 'Reset', all ? 'All data incl. products & clients' : 'Transactions only', '', msg);
  return { message: msg };
}
