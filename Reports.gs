/**
 * Reports.gs — printable / Excel reports from the app's history pages (Dispatch History, Stock Movements,
 * Incoming Stocks…). The page sends the rows it shows; this builds a formatted Google Sheet in
 * Documents / Reports and returns three links: Excel (.xlsx) download, Print (landscape A4 PDF, header row
 * repeated on every page) and the Google Sheet itself.
 */

const REPORT_MAX_ROWS = 5000;

/**
 * p = { title, subtitle, sheets: [{ name, head: [..], rows: [[..]], numeric: [col indexes], totals: [..] }] }
 */
function exportReport_(p) {
  const u = currentUser_();
  p = p || {};
  const ss = writeReport_(p, u.name || u.email);
  const file = DriveApp.getFileById(ss.getId());
  try { file.moveTo(subFolder_(folder_('DOCS_FOLDER_ID'), 'Reports')); } catch (e) { /* stays in My Drive */ }
  shareFile_(file);
  return Object.assign({ name: str_(p.title) || 'Report' }, reportLinks_(ss.getId()));
}

/** Builds the formatted spreadsheet (one tab per sheet definition). Returns the Spreadsheet. */
function writeReport_(p, byName) {
  const title = str_(p.title).slice(0, 90) || 'Report';
  const sheets = (p.sheets || []).filter(s => s && s.head && s.head.length);
  if (!sheets.length) throw new Error('Nothing to export.');
  const tz = tz_();
  const stamp = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm');
  const company = setting_('COMPANY_NAME', 'Alimentari');
  const ss = SpreadsheetApp.create(company + ' · ' + title + ' · ' + stamp);
  const safe = v => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    const s = String(v);
    return /^[=+\-@]/.test(s) ? "'" + s : s;   // never run a formula from report text
  };
  sheets.forEach((def, i) => {
    const sh = i === 0 ? ss.getSheets()[0] : ss.insertSheet();
    sh.setName((str_(def.name) || 'Sheet ' + (i + 1)).replace(/[\[\]\*\?\/\\:]/g, ' ').slice(0, 90));
    const cols = def.head.length;
    const rows = (def.rows || []).slice(0, REPORT_MAX_ROWS).map(r => {
      const out = [];
      for (let c = 0; c < cols; c++) out.push(safe(r[c]));
      return out;
    });
    sh.getRange(1, 1).setValue(company.toUpperCase() + ' · ' + title + (sheets.length > 1 ? ' · ' + def.name : ''))
      .setFontSize(13).setFontWeight('bold').setFontColor('#8E1F1F');
    sh.getRange(2, 1).setValue([str_(p.subtitle), 'Generated ' + stamp + ' by ' + byName,
      rows.length + ' row' + (rows.length === 1 ? '' : 's') + ((def.rows || []).length > REPORT_MAX_ROWS ? ' (first ' + REPORT_MAX_ROWS + ')' : '')]
      .filter(String).join(' · ')).setFontSize(9).setFontColor('#555555');
    sh.getRange(4, 1, 1, cols).setValues([def.head.map(h => str_(h))])
      .setFontWeight('bold').setBackground('#8E1F1F').setFontColor('#FFFFFF').setVerticalAlignment('middle').setWrap(true);
    if (rows.length) {
      const body = sh.getRange(5, 1, rows.length, cols);
      body.setValues(rows).setVerticalAlignment('top').setWrap(true).setFontSize(10);
      body.setBorder(null, null, true, null, null, true, '#DDDDDD', SpreadsheetApp.BorderStyle.SOLID);
      (def.numeric || []).forEach(c => { if (c < cols) sh.getRange(5, c + 1, rows.length, 1).setHorizontalAlignment('right'); });
    } else {
      sh.getRange(5, 1).setValue('No records.').setFontColor('#777777');
    }
    if (def.totals && def.totals.length) {
      const tr = 5 + Math.max(rows.length, 1);
      const t = [];
      for (let c = 0; c < cols; c++) t.push(safe(def.totals[c]));
      sh.getRange(tr, 1, 1, cols).setValues([t]).setFontWeight('bold')
        .setBorder(true, null, true, null, null, null, '#111111', SpreadsheetApp.BorderStyle.SOLID);
    }
    sh.setFrozenRows(4);                                       // header repeats on every printed page
    for (let c = 1; c <= cols; c++) {
      const longest = Math.max(str_(def.head[c - 1]).length, ...rows.slice(0, 300).map(r => String(r[c - 1]).length));
      sh.setColumnWidth(c, Math.max(70, Math.min(320, longest * 7 + 16)));
    }
    sh.setRowHeight(4, 30);
  });
  SpreadsheetApp.flush();
  return ss;
}

/** Excel download, printable PDF (landscape A4, fit to width, header row on every page) and the Google Sheet. */
function reportLinks_(id) {
  const base = 'https://docs.google.com/spreadsheets/d/' + id;
  return {
    url: base + '/edit',
    xlsx: base + '/export?format=xlsx',
    pdf: base + '/export?format=pdf&size=A4&portrait=false&fitw=true&gridlines=false&printtitle=false&sheetnames=true' +
      '&pagenum=CENTER&fzr=true&top_margin=0.4&bottom_margin=0.4&left_margin=0.3&right_margin=0.3',
  };
}

/* =====================================================================
   AUTOMATIC END-OF-MONTH REPORT
   On the 1st of every month (~1 AM) the report for the month that just ended is made automatically.
   The file is PRIVATE: shared only with the active Admin accounts on Users & Roles (and the owner),
   and only Admins see it in the app (Month-End page). Access is re-checked every time the list opens,
   so a removed Admin loses access.
   ===================================================================== */

/** Timer entry point (installMonthEndReports). Makes last month's report if it doesn't exist yet. */
function autoMonthEndReport() {
  const d = new Date();
  const last = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  const period = Utilities.formatDate(last, tz_(), 'yyyy-MM');
  if (listTab_('MonthReports').some(r => str_(r.Period) === period)) return { skipped: period };
  return buildMonthEndReport_(period, 'Automatic (end of month)');
}

/** The end-of-month workbook: Summary, Stock per product, Deliveries, Incoming stocks, Damaged / expired / disposed. */
function buildMonthEndReport_(period, byName) {
  if (!/^\d{4}-\d{2}$/.test(period)) throw new Error('Choose a month (YYYY-MM).');
  const start = parseDate_(period + '-01');
  const end = addMonths_(start, 1);
  const lastDay = addDays_(end, -1);
  const label = Utilities.formatDate(start, tz_(), 'MMMM yyyy');
  const stock = monthReportData_({ period: period });
  const disp = dispatchHistoryData_({ from: fmtDate_(start), to: fmtDate_(lastDay) });
  const inMonth = d => d instanceof Date && d >= start && d < end;
  const nice = d => d instanceof Date ? fmtNice_(d) : str_(d);

  // incoming stocks received this month
  const lineQty = {}, lineDmg = {};
  readAll_('ReceivingLines').forEach(l => { lineQty[l.ReceivingID] = (lineQty[l.ReceivingID] || 0) + num_(l.QtyReceived); lineDmg[l.ReceivingID] = (lineDmg[l.ReceivingID] || 0) + num_(l.QtyDamaged); });
  const rcv = readAll_('Receiving').filter(r => inMonth(r.Date)).sort((a, b) => a.Date - b.Date);
  // damaged / expired / disposed / sold as-is this month
  const lossTypes = { DAMAGED: 'Damaged', EXPIRED: 'Expired', RECEIVED_DAMAGED: 'Damaged on arrival', DISPOSED: 'Disposed', DAMAGED_SALE: 'Damaged sold as-is' };
  const losses = readAll_('Movements').filter(m => inMonth(m.Timestamp) && lossTypes[m.Type]).sort((a, b) => a.Timestamp - b.Timestamp);
  const t = stock.totals;
  const lateNow = disp.pending.filter(x => x.Overdue).length;
  const onTime = disp.delivered.filter(x => x.OnTime === true).length, timed = disp.delivered.filter(x => x.OnTime !== null).length;
  const sales = disp.delivered.reduce((s, x) => s + num_(x.Total), 0);

  const summary = [
    ['Stock at start of month (units)', t.Beginning], ['Stocked in', t.In], ['Returns (cancelled orders, kitchen)', t.Returns],
    ['Delivered to clients', t.Dispatched], ['Kitchen Pull-outs', t.Kitchen], ['Damaged / expired', t.Loss], ['Count adjustments', t.Adjust],
    ['Stock at end of month (units)', t.Ending], ['', ''],
    ['Incoming deliveries received', rcv.length], ['Units received', rcv.reduce((s, r) => s + (lineQty[r.ReceivingID] || 0), 0)],
    ['Units damaged on arrival', rcv.reduce((s, r) => s + (lineDmg[r.ReceivingID] || 0), 0)], ['', ''],
    ['Orders delivered', disp.delivered.length], ['Value delivered', money_(sales)],
    ['Delivered on time', timed ? Math.round(onTime / timed * 100) + '% (' + onTime + ' of ' + timed + ')' : '—'],
    ['Delivered late', disp.delivered.filter(x => x.OnTime === false).length],
    ['Delivered without DR photo', disp.delivered.filter(x => !x.HasDrProof).length],
    ['Still pending dispatch (at report time)', disp.pending.length + (lateNow ? ' (' + lateNow + ' late)' : '')], ['', ''],
    ['Damaged items sold as-is (units)', losses.filter(m => m.Type === 'DAMAGED_SALE').reduce((s, m) => s + Math.abs(num_(m.SetAsideQty)), 0)],
    ['Disposed from set-aside (units)', losses.filter(m => m.Type === 'DISPOSED').reduce((s, m) => s + Math.abs(num_(m.SetAsideQty)), 0)],
  ];
  const spec = {
    title: 'End-of-Month Report ' + label,
    subtitle: label + ' (' + nice(start) + ' to ' + nice(lastDay) + ') · For Admin review and reference',
    sheets: [
      { name: 'Summary', head: ['Item', label], numeric: [1], rows: summary },
      { name: 'Stock by product', head: ['SKU', 'Product', 'Unit', 'Beginning', 'Stocked in', 'Returns', 'Delivered', 'Kitchen Pull-outs', 'Damaged / expired', 'Adjustments', 'Ending'],
        numeric: [3, 4, 5, 6, 7, 8, 9, 10],
        totals: ['', 'TOTAL', '', t.Beginning, t.In, t.Returns, t.Dispatched, t.Kitchen, t.Loss, t.Adjust, t.Ending],
        rows: stock.rows.map(o => [o.Code, o.ProductName, o.Unit, o.Beginning, o.In, o.Returns, o.Dispatched, o.Kitchen, o.Loss, o.Adjust, o.Ending]) },
      { name: 'Deliveries', head: ['Order', 'DR No.', 'SI No.', 'Client', 'Scheduled', 'Delivered', 'On time', 'Delivered by', 'Received by', 'DR photo', 'Total'],
        numeric: [10], totals: ['TOTAL', '', '', disp.delivered.length + ' deliveries', '', '', '', '', '', '', sales],
        rows: disp.delivered.slice().reverse().map(r => [r.OrderID, r.DRNo, r.SINo, r.ClientName, nice(r.DeliveryDate), nice(r.DeliveredAt),
          r.OnTime === null ? '' : r.OnTime ? 'On time' : r.DaysLate + ' day(s) late',
          r.DeliveryType === '3rd Party' ? (r.CourierName || '3rd-party courier') : (r.DispatcherName || 'Our dispatcher'), r.ReceivedBy, r.HasDrProof ? 'Attached' : 'MISSING', num_(r.Total)]) },
      { name: 'Incoming stocks', head: ['Receiving', 'Date', 'Supplier', 'Supplier ref.', 'Qty received', 'Damaged', 'Status', 'Checked by'],
        numeric: [4, 5], rows: rcv.map(r => [r.ReceivingID, nice(r.Date), str_(r.Supplier), str_(r.SupplierRef), lineQty[r.ReceivingID] || 0, lineDmg[r.ReceivingID] || 0, str_(r.Status), str_(r.CheckedBy)]) },
      { name: 'Damaged & disposed', head: ['Date', 'Type', 'SKU', 'Product', 'LOT', 'Qty', 'Reference', 'By', 'Notes'],
        numeric: [5], rows: losses.map(m => [Utilities.formatDate(m.Timestamp, tz_(), 'yyyy-MM-dd HH:mm'), lossTypes[m.Type], skuLabel_(str_(m.SKU)), str_(m.ProductName),
          str_(m.LotNo), Math.abs(num_(m.Qty)) || Math.abs(num_(m.SetAsideQty)), [str_(m.RefType), str_(m.RefID)].filter(String).join(' '), str_(m.User), str_(m.Notes)]) },
    ],
  };
  const ss = writeReport_(spec, byName);
  const file = DriveApp.getFileById(ss.getId());
  try { file.moveTo(subFolder_(folder_('DOCS_FOLDER_ID'), 'Month-End Reports')); } catch (e) { /* stays in My Drive */ }
  try { file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (e) { /* already private */ }
  syncReportAccess_(file);
  const tab = listTab_('MonthReports');
  const old = tab.find(r => str_(r.Period) === period);
  const rec = { Period: period, FileId: ss.getId(), Title: spec.title, CreatedAt: new Date(), CreatedBy: byName, Notes: '' };
  if (old) {   // remade: the older file goes to Drive Trash
    try { DriveApp.getFileById(str_(old.FileId)).setTrashed(true); } catch (e) { /* gone already */ }
    updateRow_('MonthReports', old._row, rec);
  } else appendRow_('MonthReports', rec);
  return { period: period, fileId: ss.getId() };
}

/** Active Admin accounts' emails. */
function adminEmails_() {
  return readAll_('Users').filter(r => isTrue_(r.Active) && str_(r.Role).toUpperCase() === 'ADMIN')
    .map(r => str_(r.Email).toLowerCase()).filter(e => /@/.test(e));
}

/** Only Admins (and the owner) can open the file: adds current Admins, removes anyone else. */
function syncReportAccess_(file) {
  const admins = adminEmails_();
  const owner = str_((file.getOwner() || {}).getEmail ? file.getOwner().getEmail() : '').toLowerCase();
  const have = file.getViewers().concat(file.getEditors()).map(x => str_(x.getEmail()).toLowerCase());
  have.filter(e => e && e !== owner && admins.indexOf(e) === -1).forEach(e => {
    try { file.removeViewer(e); } catch (x) { /* ignore */ }
    try { file.removeEditor(e); } catch (x) { /* ignore */ }
  });
  admins.filter(e => e !== owner && have.indexOf(e) === -1).forEach(e => { try { file.addViewer(e); } catch (x) { console.warn('Could not share with ' + e + ': ' + x.message); } });
}

/** App (Admin only): list of end-of-month reports with Excel / Print / Sheet links. */
function listMonthEndReports_() {
  require_('reports.monthend');
  return listTab_('MonthReports').filter(r => str_(r.FileId)).map(r => {
    let ok = true;
    try { syncReportAccess_(DriveApp.getFileById(str_(r.FileId))); } catch (e) { ok = false; }
    return Object.assign({ Period: str_(r.Period), Title: str_(r.Title), CreatedAt: r.CreatedAt, CreatedBy: str_(r.CreatedBy), Missing: !ok }, ok ? reportLinks_(str_(r.FileId)) : {});
  }).sort((a, b) => b.Period.localeCompare(a.Period));
}

/** App (Admin only): make (or remake) the report for a month now. */
function generateMonthEndReport_(p) {
  const u = require_('reports.monthend');
  const period = str_(p && p.period);
  const now = Utilities.formatDate(new Date(), tz_(), 'yyyy-MM');
  if (period > now) throw new Error('That month has not started yet.');
  return withLock_(() => buildMonthEndReport_(period, (u.name || u.email) + (period === now ? ' (month in progress)' : '')));
}

/** Sheet menu: turn on the automatic report (1st of every month, around 1 AM). Safe to run again. */
function installMonthEndReports() {
  ownerOnly_();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'autoMonthEndReport').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('autoMonthEndReport').timeBased().onMonthDay(1).atHour(1).create();
  alertOrLog_('End-of-month report on', 'On the 1st of every month (around 1 AM) the report for the month that just ended is made automatically. ' +
    'Only Admin accounts can open it: Alimentari app > Month-End & Spot Checks > Month-end reports.');
}

/** Sheet menu: make last month's report now. */
function makeLastMonthReportNow() {
  ownerOnly_();
  const d = new Date();
  const period = Utilities.formatDate(new Date(d.getFullYear(), d.getMonth() - 1, 1), tz_(), 'yyyy-MM');
  buildMonthEndReport_(period, 'Owner (sheet menu)');
  alertOrLog_('End-of-month report', 'The ' + period + ' report is ready. Admins can download it in the app: Month-End & Spot Checks > Month-end reports.');
}
