/**
 * Documents.gs — PDF generation for Quotation, Order Form (pick list), Delivery Receipt and Sales Invoice.
 * PDFs are saved in Drive: Alimentari Inventory Files / Documents / <Order ID>.
 */

const DOC_TITLES = {
  QUOTATION: 'QUOTATION',
  ORDER_FORM: 'ORDER FORM / PICK LIST',
  DR: 'DELIVERY RECEIPT',
  SI: 'SALES INVOICE',
};

function generateDoc_(type, ctx, opts) {
  opts = opts || {};
  const html = buildDocHtml_(type, ctx, opts);
  const short = { QUOTATION: 'Quotation', ORDER_FORM: 'Order Form', DR: 'DR', SI: 'SI' }[type];
  const name = short + ' ' + opts.docNo + ' - ' + ctx.order.ClientName + (opts.approvedBy ? '' : (type === 'DR' || type === 'SI' ? ' (for approval)' : '')) + '.pdf';
  const blob = HtmlService.createHtmlOutput(html).getAs('application/pdf').setName(name);
  const folder = subFolder_(folder_('DOCS_FOLDER_ID'), ctx.order.OrderID);
  const file = folder.createFile(blob);
  shareFile_(file);
  return { url: file.getUrl(), fileId: file.getId(), blob: blob };
}

function buildDocHtml_(type, ctx, opts) {
  const o = ctx.order, c = ctx.client || {};
  const company = setting_('COMPANY_NAME', 'Alimentari');
  const logo = logoDataUri_();
  const withPrices = type === 'QUOTATION' || type === 'SI';
  const withLots = type === 'DR' || type === 'ORDER_FORM';
  const approved = !!opts.approvedBy;
  const needsApproval = type === 'DR' || type === 'SI';

  // ---- header
  let h = '<html><head><meta charset="utf-8"><style>' + DOC_CSS_ + '</style></head><body>';
  if (needsApproval && !approved) h += '<div class="stamp">FOR APPROVAL — NOT VALID UNTIL SIGNED BY OM / GM</div>';
  h += '<table class="head"><tr><td class="brand">' +
    (logo ? '<img src="' + logo + '" class="logo">' : '<div class="wordmark">' + esc_(company.toUpperCase()) + '</div>') +
    '<div class="co">' + esc_(setting_('COMPANY_ADDRESS', '')) + '</div>' +
    '<div class="co">' + esc_(setting_('COMPANY_CONTACT', '')) + '</div>' +
    (setting_('COMPANY_TIN', '') ? '<div class="co">TIN: ' + esc_(setting_('COMPANY_TIN', '')) + '</div>' : '') +
    '</td><td class="title"><div class="doctitle">' + DOC_TITLES[type] + '</div>' +
    '<div class="docno">No. <b>' + esc_(opts.docNo) + '</b></div>' +
    '<div class="docno">Date: ' + esc_(fmtNice_(new Date())) + '</div></td></tr></table>';

  // ---- parties / order info
  const info = [
    ['Order ID', o.OrderID], ['Client PO', o.ClientPO], ['Terms', o.PaymentTerms],
  ];
  if (type !== 'QUOTATION') info.push(['Delivery date', fmtNice_(o.DeliveryDate) + (o.DeliverySlot ? ' (' + o.DeliverySlot + ')' : '')]);
  if (type === 'ORDER_FORM' || type === 'DR') info.push(['Dispatcher', [o.DispatcherName, o.Vehicle].filter(String).join(' / ')]);
  if (type === 'SI') info.push(['DR No.', o.DRNo]);
  if (type === 'DR') info.push(['SI No.', o.SINo]);

  h += '<table class="parties"><tr><td class="box"><div class="lbl">' + (type === 'ORDER_FORM' ? 'Deliver to' : 'Sold / Delivered to') + '</div>' +
    '<div class="big">' + esc_(c.Name || o.ClientName) + '</div>' +
    '<div>' + esc_(c.Address) + '</div>' +
    '<div>' + esc_([c.ContactPerson, c.Phone].filter(String).join(' · ')) + '</div>' +
    (c.TIN && type === 'SI' ? '<div>TIN: ' + esc_(c.TIN) + '</div>' : '') +
    '</td><td class="box"><table class="kv">' +
    info.filter(r => str_(r[1])).map(r => '<tr><td class="lbl">' + r[0] + '</td><td>' + esc_(r[1]) + '</td></tr>').join('') +
    '</table></td></tr></table>';

  // ---- lines
  let cols = '<th class="n">#</th><th>Item</th>';
  if (withLots) cols += '<th>LOT No.</th><th>BB Date</th>';
  cols += '<th class="r">Qty</th><th>Unit</th>';
  if (withPrices) cols += '<th class="r">Unit Price</th><th class="r">Amount</th>';
  if (type === 'ORDER_FORM') cols += '<th class="c">Picked</th>';
  let rows = '';
  let n = 0;
  ctx.lines.forEach(l => {
    const alloc = parseJson_(l.Allocation, []);
    const parts = withLots && alloc.length ? alloc : [{ lotNo: '', bbDate: '', qty: num_(l.Qty) }];
    parts.forEach((a, i) => {
      n++;
      const dmg = isDamagedLine_(l) ? '<div class="dmg">DAMAGED · SOLD AS-IS' + (str_(l.DamageNote) ? ': ' + esc_(l.DamageNote) : '') + '</div>' : '';
      rows += '<tr><td class="n">' + n + '</td><td>' + (i === 0 ? '<b>' + esc_(l.ProductName) + '</b><div class="sku">' + esc_(skuLabel_(l.SKU)) + '</div>' + dmg : '<span class="sku">(same item, next lot)</span>') + '</td>';
      if (withLots) rows += '<td>' + esc_(a.lotNo) + '</td><td>' + esc_(a.bbDate) + '</td>';
      rows += '<td class="r">' + num_(a.qty) + '</td><td>' + esc_(l.Unit) + '</td>';
      if (withPrices) rows += '<td class="r">' + money_(l.UnitPrice) + '</td><td class="r">' + money_(l.Amount) + '</td>';
      if (type === 'ORDER_FORM') rows += '<td class="c"><span class="tick"></span></td>';
      rows += '</tr>';
    });
  });
  h += '<table class="lines"><thead><tr>' + cols + '</tr></thead><tbody>' + rows + '</tbody></table>';

  // ---- totals
  if (withPrices) {
    const t = computeTotals_(num_(o.Subtotal));
    const rate = num_(setting_('VAT_RATE', 12));
    h += '<table class="totals">';
    if (rate) {
      h += '<tr><td>VATable Sales</td><td class="r">' + money_(t.vatable) + '</td></tr>' +
        '<tr><td>VAT (' + rate + '%)</td><td class="r">' + money_(t.vat) + '</td></tr>';
    }
    h += '<tr class="grand"><td>TOTAL AMOUNT DUE</td><td class="r">' + money_(o.Total) + '</td></tr></table>';
  }

  // ---- notes
  const notes = [];
  if (type === 'QUOTATION') {
    notes.push('This quotation is valid for ' + num_(setting_('QUOTE_VALIDITY_DAYS', 15)) + ' days. Please sign below or reply by email to approve.');
    if (o.NearExpiryNote) notes.push('Near-expiry stock: ' + o.NearExpiryNote);
  }
  if (type === 'ORDER_FORM') notes.push('Pick by LOT number exactly as listed (first expiry, first out). Report any damage to Admin before release.');
  if (type === 'DR') notes.push('Received the above goods in good order and condition' + (ctx.lines.some(isDamagedLine_) ? ', except the items marked DAMAGED, received as-is (see disclaimer)' : '') +
    '. For 3rd-party couriers: courier must sign and present a valid ID.');
  if (o.Notes) notes.push('Order notes: ' + o.Notes);
  if (notes.length) h += '<div class="notes">' + notes.map(x => '<div>• ' + esc_(x) + '</div>').join('') + '</div>';
  // damaged items sold as-is: disclaimer on every document of the order
  if (ctx.lines.some(isDamagedLine_)) {
    const disc = str_(o.DamagedDisclaimer) || damagedDisclaimer_();
    h += '<div class="disclaimer"><b>DISCLAIMER: DAMAGED ITEMS SOLD AS-IS.</b> ' + esc_(disc) +
      (type === 'ORDER_FORM' ? ' <b>Pick the damaged items from the set-aside (damaged) area, LOT as listed.</b>' : '') + '</div>';
  }

  // ---- signatures
  const prepared = opts.preparedBy || '';
  const appr = approved ? esc_(opts.approvedBy) + '<div class="small">Approved electronically ' + esc_(opts.approvedAt) + '</div>' : '';
  let sigs;
  if (type === 'QUOTATION') sigs = [['Prepared by', prepared], ['Conforme (Client signature over printed name / date)', '']];
  else if (type === 'ORDER_FORM') sigs = [['Stocked out by (Admin)', prepared], ['Picked & prepared by (WM)', ''], ['Checked / tally by', '']];
  else if (type === 'DR') sigs = [['Prepared by', prepared], ['Approved by (OM / GM)', appr], ['Released by (WM)', ''], ['Delivered by (Dispatcher / Courier)', ''], ['Received by (Client signature over printed name / date)', '']];
  else sigs = [['Prepared by', prepared], ['Approved by (OM / GM)', appr], ['Received by (Client signature over printed name / date)', '']];
  h += '<table class="sigs"><tr>' + sigs.map(s =>
    '<td><div class="sigval">' + (s[1].indexOf('<div') !== -1 ? s[1] : esc_(s[1])) + '</div><div class="sigline">' + esc_(s[0]) + '</div></td>'
  ).join('') + '</tr></table>';

  h += '<div class="foot">' + esc_(company) + ' · ' + esc_(DOC_TITLES[type]) + ' ' + esc_(opts.docNo) + ' · Generated ' + esc_(fmtDateTime_(new Date())) + '</div>';
  return h + '</body></html>';
}

const DOC_CSS_ = [
  '@page{size:A4;margin:14mm}',
  'body{font-family:Arial,Helvetica,sans-serif;font-size:10.5pt;color:#2b2420}',
  '.stamp{border:2px solid #b42318;color:#b42318;text-align:center;font-weight:bold;padding:4px;margin-bottom:8px;font-size:9pt}',
  'table{border-collapse:collapse;width:100%}',
  '.head td{vertical-align:top}',
  '.brand .logo{height:52px}',
  '.wordmark{display:inline-block;border:3px double #8e1f1f;background:#fbf3df;color:#8e1f1f;font-size:24pt;letter-spacing:3px;padding:2px 14px;font-weight:bold}',
  '.co{font-size:9pt;color:#6b5f57;margin-top:2px}',
  '.title{text-align:right}',
  '.doctitle{font-size:17pt;font-weight:bold;color:#8e1f1f;letter-spacing:1px}',
  '.docno{font-size:10pt;margin-top:3px}',
  '.parties{margin:14px 0}',
  '.parties .box{border:1px solid #d9cdb3;padding:8px;vertical-align:top;width:50%}',
  '.big{font-size:12pt;font-weight:bold;margin:2px 0}',
  '.lbl{font-size:8pt;color:#7a6e66;text-transform:uppercase;letter-spacing:.5px}',
  '.kv td{padding:2px 4px;font-size:10pt}',
  '.lines th{background:#8e1f1f;color:#fbf3df;font-size:9pt;text-align:left;padding:6px}',
  '.lines td{border-bottom:1px solid #e7dcc4;padding:6px;vertical-align:top}',
  '.r{text-align:right}.c{text-align:center}.n{width:22px;text-align:center}',
  '.sku{font-size:8pt;color:#7a6e66}',
  '.dmg{font-size:8pt;font-weight:bold;color:#8E1F1F;margin-top:2px}',
  '.disclaimer{border:1.5px solid #8E1F1F;padding:8px 10px;margin:10px 0;font-size:8.5pt;color:#111}',
  '.tick{display:inline-block;width:12px;height:12px;border:1px solid #2b2420}',
  '.totals{width:45%;margin-left:55%;margin-top:8px}',
  '.totals td{padding:4px 6px}',
  '.totals .grand td{border-top:2px solid #8e1f1f;font-weight:bold;font-size:12pt}',
  '.notes{margin-top:14px;font-size:9pt;color:#4a403a;background:#fbf3df;padding:8px;border-left:3px solid #8e1f1f}',
  '.sigs{margin-top:34px}',
  '.sigs td{vertical-align:bottom;padding:0 8px;text-align:center}',
  '.sigval{min-height:30px;font-weight:bold;font-size:10pt}',
  '.small{font-weight:normal;font-size:7.5pt;color:#2f7d4f}',
  '.sigline{border-top:1px solid #2b2420;font-size:8pt;padding-top:3px;color:#4a403a}',
  '.foot{margin-top:24px;font-size:7.5pt;color:#9a8f86;text-align:center}',
].join('');
