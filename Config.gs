/**
 * ALIMENTARI INVENTORY SYSTEM
 * Config.gs — sheet schema, roles, permissions and the order workflow.
 *
 * The Google Sheet is the database. Each key in SCHEMA is a tab, and the
 * array is its header row. Run "Alimentari > Run / repair setup" after
 * changing anything here and missing tabs/columns will be added.
 */

const APP = { name: 'Alimentari Inventory System', version: '1.0.0' };

const SCHEMA = {
  Settings: ['Key', 'Value', 'Description'],
  // App accounts: the Google account email signs in. PinHash / PinSalt = personal PIN of Admin / OM / GM (Auth.gs).
  Users: ['Email', 'Name', 'Role', 'Active', 'CreatedAt', 'PinHash', 'PinSalt', 'LastLoginAt', 'CreatedBy'],
  // Product master. Loaded from the ALI Pricelist with Alimentari > Import pricelist into Products (Import.gs).
  // Grouping: Category > Subcategory, Storage (Dry / Chilled / Frozen) and Tags (comma separated, several per product).
  Products: ['SKU', 'Name', 'Category', 'Unit', 'UnitPrice', 'ReorderLevel', 'Active', 'CreatedAt',
    'Brand', 'PackSize', 'Barcode', 'SRP', 'UpdatedAt', 'Subcategory', 'Storage', 'Tags',
    'SupplierCode', 'PiecesPerCase', 'Dosage',
    // System reference for products with no item code yet (SKU left blank): NC-0001, NC-0002… Don't edit.
    'InternalID',
    // Content of ONE unit for the measurement library (e.g. 750 + ml for a bottle). Blank = read from Pack size / name (Units.gs).
    'ContentQty', 'ContentUnit'],
  // Supplier list for Incoming Stocks (dropdown). New names typed there are added automatically.
  MonthReports: ['Period', 'FileId', 'Title', 'CreatedAt', 'CreatedBy', 'Notes'],   // automatic end-of-month reports
  Suppliers: ['SupplierID', 'Name', 'ContactPerson', 'Phone', 'Email', 'Address', 'TIN', 'Active', 'CreatedAt',
    'PaymentTerms', 'Products', 'Notes', 'UpdatedAt'],
  // Storage locations for Incoming Stocks / Stock In (dropdown). New ones typed there are added automatically.
  Locations: ['Location', 'StorageType', 'Active', 'CreatedAt'],
  Clients: ['ClientID', 'Name', 'ContactPerson', 'Phone', 'Email', 'Address', 'TIN',
    'PaymentTerms', 'TermsDays', 'CreditLimit', 'Active', 'CreatedAt'],

  // One row per product + LOT + BB date. QtyOnHand = sellable; QtySetAside = damaged/expired, kept apart.
  // OpenedQty = leftovers returned from the kitchen, in the product's base unit (g / ml / pc), kept apart from sealed stock.
  Lots: ['LotID', 'SKU', 'ProductName', 'LotNo', 'BBDate', 'QtyOnHand', 'QtySetAside',
    'Location', 'ReceivingID', 'ReceivedAt', 'UpdatedAt', 'OpenedQty'],

  // Incoming stocks (recorded) -> Stock In (checked by warehouse)
  Receiving: ['ReceivingID', 'Date', 'Supplier', 'SupplierRef', 'Status', 'RecordedBy', 'RecordedAt',
    'CheckedBy', 'CheckedAt', 'Location', 'Notes'],
  ReceivingLines: ['ReceivingID', 'LineNo', 'SKU', 'ProductName', 'LotNo', 'BBDate', 'QtyReceived',
    'QtyGood', 'QtyDamaged', 'Condition', 'Remarks', 'LotID', 'PhotoUrls', 'DamagePhotos'],

  // Stock ledger. Qty = change in sellable stock; SetAsideQty = change in set-aside stock.
  Movements: ['MoveID', 'Timestamp', 'Type', 'SKU', 'ProductName', 'LotID', 'LotNo', 'BBDate',
    'Qty', 'SetAsideQty', 'RefType', 'RefID', 'User', 'Notes', 'PhotoUrls', 'DamagePhotos',
    'OpenedQty'],   // change in opened (leftover) stock, base unit g / ml / pc

  Orders: ['OrderID', 'OrderDate', 'ClientID', 'ClientName', 'ClientPO', 'PaymentTerms', 'Status',
    'Subtotal', 'VatAmount', 'Total', 'OutstandingAtOrder', 'BalanceNote', 'NearExpiryNote',
    'ClientInformedExpiry', 'QuoteNo', 'QuoteUrl', 'QuoteSentAt', 'ClientApprovedAt', 'ClientApprovalRef',
    'PaymentStatus', 'PaymentRef', 'PaidAmount', 'PaidAt', 'CreditCheckedBy',
    'StockOutBy', 'StockOutAt', 'OrderFormUrl',
    'DeliveryDate', 'DeliverySlot', 'DispatcherName', 'Vehicle',
    'DRNo', 'SINo', 'DRUrl', 'SIUrl', 'DocsPreparedBy', 'DocsApprovedBy', 'DocsApprovedAt',
    'ClientNotifiedAt', 'NotifyMethod', 'ReleasedBy', 'ReleasedAt', 'TallyConfirmed',
    'DeliveryType', 'CourierName', 'ReceivedBy', 'DeliveredAt', 'DeliveryNotes', 'ProofUrls',
    'CreatedBy', 'CreatedAt', 'UpdatedAt', 'Notes'],
  // Kitchen pull-outs (Kitchen.gs): one row per pull-out, several products in PullOutLines.
  // Status: OUT -> RETURNED (something came back) or USED (everything used).
  PullOuts: ['PullOutID', 'Date', 'Status', 'Purpose', 'PulledBy', 'Notes', 'ReturnedBy', 'ReturnedAt', 'ReturnNotes', 'Lines'],
  // One row per product: whole units taken from the warehouse, and the leftovers report (ReturnedUnits = still sealed,
  // LeftoverBase = opened leftover; both STAY in the kitchen). *Base amounts are in BaseUnit (g / ml / pc).
  PullOutLines: ['PullOutID', 'LineNo', 'SKU', 'ProductName', 'Unit', 'Units', 'OpenedTakenBase', 'ContentBase', 'BaseUnit',
    'TotalBase', 'Allocation', 'ReturnedUnits', 'LeftoverBase', 'UsedBase',
    'ToWarehouse'],   // sealed units sent back to the warehouse (unopened & undamaged)
  // Kitchen inventory: what the kitchen holds, per product + batch. Never sellable, never goes back to the warehouse.
  KitchenStock: ['SKU', 'ProductName', 'Unit', 'LotID', 'LotNo', 'BBDate', 'Sealed', 'OpenedBase', 'BaseUnit', 'ContentBase', 'UpdatedAt'],
  // Every change to kitchen inventory. Type: RECEIVED (pull-out), LEFTOVER (leftovers report), USED, DISCARDED,
  // RETURNED (unopened & undamaged sealed units back to the warehouse), MOVED (old opened stock).
  KitchenLog: ['LogID', 'Timestamp', 'Type', 'SKU', 'ProductName', 'LotID', 'LotNo', 'SealedChange', 'OpenedChange', 'UsedBase',
    'BaseUnit', 'RefID', 'User', 'Notes'],
  OrderLines: ['OrderID', 'LineNo', 'SKU', 'ProductName', 'Unit', 'Qty', 'UnitPrice', 'Amount', 'Allocation'],

  // Month-end inventory and spot checks
  Counts: ['CountID', 'Type', 'Period', 'Status', 'CreatedBy', 'CreatedAt', 'PostedBy', 'PostedAt', 'Notes'],

  // Every deletion / reset made from the Data Management page (never cleared by a reset)
  // Also holds each order's step history (RecordType "order", RecordID = order no.); it replaced the old OrderLog tab.
  AuditLog: ['Timestamp', 'User', 'Action', 'RecordType', 'RecordID', 'Details', 'FromStatus', 'ToStatus'],
  CountLines: ['CountID', 'LotID', 'SKU', 'ProductName', 'LotNo', 'BBDate', 'SystemQty',
    'PhysicalQty', 'Variance', 'CountedBy', 'Remarks'],
};

/**
 * Tabs only the app writes to: hidden by setup so staff see just the main ones (the app still uses them).
 * Show them again with Alimentari > Show hidden tabs, or View > Hidden sheets.
 */
const HIDDEN_TABS = ['Lots', 'ReceivingLines', 'Movements', 'OrderLines', 'CountLines', 'AuditLog', 'MonthReports'];

/** Role codes used in the Users tab (column "Role"). */
const ROLES = {
  ADMIN: 'Admin',
  SA: 'Sales Associate',
  SM: 'Sales Manager',
  OM: 'Operations Manager',
  GM: 'General Manager',
  WM: 'Warehouse Manager / Personnel',
  DISPATCHER: 'Dispatcher',
  ACCOUNTING: 'Accounting',
};

/** OM and GM can do everything, except the permissions listed in NO_SUPER_PERMS. */
const SUPER_ROLES = ['OM', 'GM'];

/** Permissions OM / GM do NOT get automatically: only the roles listed in PERMISSIONS have them. */
const NO_SUPER_PERMS = ['reports.monthend'];   // Admin only, even for OM / GM

/**
 * PIN-locked steps: only these roles can do them, and only after entering their own PIN
 * (asked once per PIN_UNLOCK_MINUTES, see Settings). Users & Roles and Data Management pages are PIN-locked too.
 */
const PIN_ROLES = ['ADMIN', 'OM', 'GM', 'SM'];   // SM: approves damaged-item prices with their PIN
const PIN_PERMS = ['users.edit', 'data.admin', 'docs.approve', 'order.cancel', 'order.credit.override', 'stock.dispose', 'count.post', 'order.damaged.approve'];

/**
 * Who may do what.
 * Sales (SA, SM) have no permissions here on purpose: they only see the Dashboard, check stock on
 * Stock on Hand and view the Dispatch Tracker (see VIEW_ONLY_ROLES below). Admin does the order steps.
 * Dispatcher and Warehouse Manager / Personnel are the same job, so they always have the same access.
 */
const PERMISSIONS = {
  'master.edit': ['ADMIN'],
  // Add a missing SKU or correct one (inventory personnel), with a suggested code they confirm
  'product.code': ['ADMIN', 'WM', 'DISPATCHER'],
  'users.edit': ['ADMIN'],               // Users & Roles page: Admin + OM / GM, with PIN
  // See inventory records (Incoming Stocks, Damaged / Expired, counts, movements): everyone.
  'inventory.view': Object.keys(ROLES),
  'receiving.record': ['ADMIN', 'WM', 'DISPATCHER'],
  'supplier.edit': ['ADMIN', 'WM'],      // Suppliers page: register and edit suppliers
  'receiving.stockin': ['WM', 'DISPATCHER', 'ADMIN'],
  'stock.damage': ['WM', 'DISPATCHER', 'ADMIN'],
  'stock.dispose': ['ADMIN'],
  'count.edit': ['ADMIN', 'WM', 'DISPATCHER'],
  'count.post': ['ADMIN'],
  // Flow: Sales (order, stock check, quotation, client approval, notify client) -> Warehouse (prepare items, schedule,
  // release) -> Dispatch (delivery). Accounting / Admin confirm payments; Accounting makes the SI; OM / GM approve DR & SI.
  'order.create': ['ADMIN', 'SA', 'SM'],
  'order.process': ['ADMIN', 'SA', 'SM'],
  'order.payment': ['ADMIN', 'ACCOUNTING', 'SA', 'SM'],     // Sales may confirm; Accounting / Admin verify it
  'order.payment.verify': ['ADMIN', 'ACCOUNTING'],
  'order.credit.override': [],          // OM / GM only (super roles)
  'order.stockout': ['WM', 'ADMIN'],                         // warehouse prepares the items (stock deducted, FEFO)
  'dispatch.schedule': ['WM', 'ADMIN'],                      // warehouse sets the delivery schedule
  'docs.dr': ['ADMIN', 'SA', 'SM'],                          // Delivery Receipt: Admin / Sales
  'docs.si': ['ACCOUNTING', 'ADMIN'],                        // Sales Invoice: Accounting
  'docs.approve': [],                    // OM / GM only (super roles)
  'wm.release': ['WM', 'DISPATCHER'],
  'dispatch.deliver': ['DISPATCHER', 'WM', 'ADMIN'],
  'order.cancel': ['ADMIN'],
  // Damaged items sold as-is: the price is a discount at the sales team's discretion, approved by the OM (OM / GM = super roles)
  'order.damaged.price': ['ADMIN', 'SA', 'SM'],
  'order.damaged.approve': ['SM'],       // Sales Manager (and OM / GM as super roles), always with their own PIN
  'kitchen.pullout': ['ADMIN', 'WM', 'DISPATCHER'],   // Kitchen Pull-outs: pull out, return leftovers, discard opened stock
  'data.admin': ['ADMIN'],
  'reports.monthend': ['ADMIN'],         // automatic end-of-month reports: Admin only (files are shared with Admin accounts only)               // Data Management page (delete records, reset data): Admin + OM / GM
};

/**
 * View-only roles: the only pages they can open (page ids from the NAV list in App.html).
 * Every other page and menu item is hidden, and the server refuses any call outside VIEW_ONLY_API.
 */
const VIEW_ONLY_ROLES = {};   // none: everyone can view every page; actions still follow PERMISSIONS

/** The only server calls a view-only role may make (all read-only). getOrder = order details opened from the Dashboard / Dispatch Tracker. */
const VIEW_ONLY_API = ['bootstrap', 'dashboard', 'stockSummary', 'listLots', 'dispatchTracker', 'dispatchHistory', 'getOrder'];

/** Plain-English names for each permission, in the order shown on the Users & Roles access matrix. */
const PERMISSION_LABELS = {
  'order.create': 'Create orders',
  'order.process': 'Stock check, quotation, client approval, notify client',
  'order.payment': 'Confirm payment / credit check, collections',
  'order.payment.verify': 'Verify payments confirmed by Sales',
  'order.credit.override': 'Override credit limit',
  'order.stockout': 'Prepare items for dispatch (deduct inventory)',
  'dispatch.schedule': 'Set delivery schedules',
  'docs.dr': 'Generate Delivery Receipt (DR)',
  'docs.si': 'Generate Sales Invoice (SI)',
  'docs.approve': 'Approve DR & SI',
  'reports.monthend': 'Download end-of-month reports (Admin only)',
  'supplier.edit': 'Register / edit suppliers',
  'order.damaged.price': 'Set the discounted price of damaged items',
  'order.damaged.approve': 'Approve damaged-item prices (OM / Sales Manager, with PIN)',
  'wm.release': 'Release orders to dispatcher',
  'dispatch.deliver': 'Confirm delivery, upload proof',
  'order.cancel': 'Cancel orders',
  'inventory.view': 'View inventory records (incoming, damage, counts, movements)',
  'receiving.record': 'Record incoming stock',
  'receiving.stockin': 'Check incoming stock, report damage, confirm stock in',
  'stock.damage': 'Declare damaged / expired',
  'stock.dispose': 'Dispose set-aside stock',
  'count.edit': 'Enter month-end / spot counts',
  'count.post': 'Post counts (adjust system)',
  'master.edit': 'Edit products & clients',
  'product.code': 'Add / change product SKUs',
  'users.edit': 'Manage users & roles',
  'kitchen.pullout': 'Kitchen pull-outs & leftovers',
  'data.admin': 'Delete records / reset data',
};

/**
 * System developer(s): the only accounts that see the Role View tools
 * ("View as" role preview + the access matrix). Matches an account's Email.
 * Edit here in code only, so nobody can grant it from the sheet.
 */
const DEVELOPER_EMAILS = ['it.amgroup.asia@gmail.com'];

/** Order Processing & Releasing flow, in order. */
const ORDER_FLOW = [
  { key: 'RECEIVED', label: 'Order Received' },
  { key: 'STOCK_CHECKED', label: 'Stock Checked' },
  { key: 'QUOTED', label: 'Quotation Sent' },
  { key: 'CONFIRMED', label: 'Client Approved' },
  { key: 'PAYMENT_CLEARED', label: 'Payment Confirmed' },
  { key: 'STOCKED_OUT', label: 'Prepared by Warehouse' },
  { key: 'SCHEDULED', label: 'Delivery Scheduled' },
  { key: 'DOCS_PREPARED', label: 'DR & SI Generated' },
  { key: 'DOCS_APPROVED', label: 'DR & SI Approved' },
  { key: 'CLIENT_NOTIFIED', label: 'Client Notified' },
  { key: 'RELEASED', label: 'Released to Dispatcher' },
  { key: 'DELIVERED', label: 'Delivered' },
];

/** The next step for each status and the permission needed to do it. */
const NEXT_ACTION = {
  RECEIVED: { action: 'checkStock', label: 'Check stock', perm: 'order.process' },
  STOCK_CHECKED: { action: 'sendQuote', label: 'Send quotation', perm: 'order.process' },
  QUOTED: { action: 'clientApproved', label: 'Record client approval', perm: 'order.process' },
  CONFIRMED: { action: 'payment', label: 'Confirm payment', perm: 'order.payment' },
  PAYMENT_CLEARED: { action: 'stockOut', label: 'Prepare items (warehouse)', perm: 'order.stockout' },
  STOCKED_OUT: { action: 'schedule', label: 'Set delivery schedule', perm: 'dispatch.schedule' },
  SCHEDULED: { action: 'prepareDR', label: 'Generate DR & SI', perm: 'docs.dr' },   // DR (Admin / Sales) and SI (Accounting), see Orders.gs
  DOCS_PREPARED: { action: 'approveDocs', label: 'Approve DR & SI', perm: 'docs.approve' },
  DOCS_APPROVED: { action: 'notifyClient', label: 'Notify client', perm: 'order.process' },
  CLIENT_NOTIFIED: { action: 'release', label: 'Release to dispatcher', perm: 'wm.release' },
  RELEASED: { action: 'deliver', label: 'Confirm delivery', perm: 'dispatch.deliver' },
};

/** Default settings written to the Settings tab on setup. Edit values in the sheet. */
const DEFAULT_SETTINGS = [
  ['COMPANY_NAME', 'Alimentari', 'Shown on documents'],
  ['COMPANY_ADDRESS', '', 'Shown on DR / SI / Quotation'],
  ['COMPANY_TIN', '', 'Shown on Sales Invoice'],
  ['COMPANY_CONTACT', '', 'Phone / email shown on documents'],
  ['CURRENCY_SYMBOL', '₱', 'Currency symbol'],
  ['VAT_RATE', 12, 'VAT % (0 = no VAT breakdown)'],
  ['PRICES_VAT_INCLUSIVE', true, 'TRUE if product prices already include VAT'],
  ['NEAR_EXPIRY_MONTHS', 3, 'Flag stock expiring within this many months'],
  ['LOW_STOCK_QTY', 30, 'Low-stock warning at or below this available quantity (a product\'s own Reorder level overrides it)'],
  ['DAMAGED_SALE_DISCLAIMER', 'Item(s) marked DAMAGED are sold as-is, in their current condition, at the agreed price. The client was informed of the damage and accepted it before purchase. Not returnable or exchangeable for the declared damage.', 'Disclaimer printed on quotations, DR and SI when an order includes damaged items'],
  ['LATE_ALERT_EMAILS', '', 'Who gets the daily late-delivery email (commas). Blank = active Admin, OM, GM and Dispatchers'],
  ['ORDER_LEAD_DAYS', 3, 'Standard lead time: earliest delivery = order date + this many days (sooner = rush, needs a reason)'],
  ['MAX_DELIVERIES_PER_DAY', 10, 'Dispatch Tracker capacity per day'],
  ['QUOTE_VALIDITY_DAYS', 15, 'Validity shown on quotations'],
  ['QUOTE_NEXT_NO', 1, 'Next quotation number'],
  ['DR_NEXT_NO', 1, 'Next Delivery Receipt number (match your booklet)'],
  ['SI_NEXT_NO', 1, 'Next Sales Invoice number (match your booklet)'],
  ['LOGO_FILE_ID', '', 'Google Drive file ID of the logo image (PNG/JPG)'],
  ['FILE_SHARING', 'DOMAIN', 'Who can open generated PDFs/photos: DOMAIN, ANYONE, or PRIVATE'],
  ['NOTIFY_CC', '', 'Optional email(s) CC\'d on client emails'],
  ['SESSION_HOURS', 12, 'Sign people out after this many hours without using the app'],
  ['SIGNIN_URL', '', 'Web app URL of the Alimentari Sign-in app (signin-app folder), for Gmail accounts'],
  ['PIN_UNLOCK_MINUTES', 15, 'Admin / OM / GM: how long a PIN stays entered'],
  ['ROOT_FOLDER_ID', '', 'Set by setup'],
  ['DOCS_FOLDER_ID', '', 'Set by setup'],
  ['PROOF_FOLDER_ID', '', 'Set by setup'],
  ['DAMAGE_FOLDER_ID', '', 'Damage photo folder (created automatically on first upload)'],
  ['LEDGER_SPREADSHEET_ID', '', 'Horizontal stock ledger spreadsheet (created automatically; paste another file\'s ID to use it instead)'],
  ['LEDGER_FOLDER_ID', '', 'Drive folder for the ledger file (blank = the Alimentari Inventory Files folder)'],
];
