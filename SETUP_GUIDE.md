# Alimentari Inventory System — Setup Guide

A Google Apps Script web app. The data is stored in a Google Sheet. Generated PDFs (Quotation, Order Form, DR, SI) and delivery photos are saved in Google Drive.

You need about 20 minutes and the company Google account that will **own** the system. Use a shared admin account, such as an ops@ address, rather than a personal one.

---

## 1. Create the Google Sheet

1. Go to **sheets.google.com** and create a blank spreadsheet.
2. Name it **Alimentari Inventory System**.

## 2. Add the code

1. In the sheet, open **Extensions → Apps Script**.
2. Rename the project (top left) to **Alimentari Inventory System**.
3. Delete everything in the default `Code.gs`, then rename `Code.gs` to `Config` (click ⋮ next to the file → Rename).
4. Create the remaining files with the **+** button next to "Files". Copy each file's full contents from this folder:

| Click + → | Name it (no extension) | Copy contents of |
|---|---|---|
| (existing) | `Config` | Config.gs |
| Script | `Db` | Db.gs |
| Script | `Main` | Main.gs |
| Script | `Setup` | Setup.gs |
| Script | `Masters` | Masters.gs |
| Script | `Inventory` | Inventory.gs |
| Script | `Orders` | Orders.gs |
| Script | `Documents` | Documents.gs |
| Script | `Dispatch` | Dispatch.gs |
| Script | `MonthEnd` | MonthEnd.gs |
| Script | `Dashboard` | Dashboard.gs |
| HTML | `Index` | Index.html |
| HTML | `Styles` | Styles.html |
| HTML | `App` | App.html |
| HTML | `AppInventory` | AppInventory.html |

5. Open **Project Settings** (gear icon) and set **Time zone** to **(GMT+08:00) Manila**. Expiry dates and delivery dates depend on this setting.
6. Click **Save** (disk icon).

## 3. Run setup (one time)

1. At the top of the editor, choose the function **`setupSystem`** in the dropdown and click **Run**.
2. Google asks for permission. Click **Review permissions**, choose the owner account, then **Advanced → Go to Alimentari Inventory System (unsafe) → Allow**. "Unsafe" only means Google hasn't reviewed your own script.
3. Go back to the sheet and reload it. You will now see:
   - Tabs: Settings, Users, Products, Clients, Receiving, Orders, Counts (visible) and Lots, ReceivingLines, Movements, OrderLines, CountLines, AuditLog (hidden; the app writes them). Order step history is kept in AuditLog. **Alimentari → Show hidden tabs** shows them all again.
   - A new **Alimentari** menu
   - A Drive folder **Alimentari Inventory Files** next to the sheet, with subfolders for Documents and Delivery Proofs
   - An **ADMIN** account in **Users** with your Google email
4. Set up Google sign-in (section 5b) so people with personal Gmail accounts can get in. The owner Google account is always recognised directly.

## 4. Fill in Settings (Settings tab)

| Key | What to enter |
|---|---|
| COMPANY_ADDRESS, COMPANY_TIN, COMPANY_CONTACT | Printed on Quotation, DR and SI |
| VAT_RATE / PRICES_VAT_INCLUSIVE | Default is 12% with VAT-inclusive prices. Set VAT_RATE to 0 to hide the VAT breakdown |
| DR_NEXT_NO / SI_NEXT_NO | The next number in your DR and SI booklets |
| NEAR_EXPIRY_MONTHS | 3, which follows your rule of "at least 3 months before expiry" |
| MAX_DELIVERIES_PER_DAY | Dispatch Tracker capacity |
| LOGO_FILE_ID | See the next section |
| FILE_SHARING | `DOMAIN` means anyone in your company can open the PDFs and photos. Use `ANYONE` only if staff use personal Gmail accounts |

**Logo:** upload the ALIMENTARI logo (PNG) to the *Alimentari Inventory Files* folder. Open it, then copy the ID from the link (`https://drive.google.com/file/d/`**`THIS_PART`**`/view`) and paste it into `LOGO_FILE_ID`. Until then, a built-in text wordmark is used.

If the ₱ sign shows as a box on the PDFs, change `CURRENCY_SYMBOL` to `PHP `.

## 5. Deploy the web app

1. In the Apps Script editor, open **Deploy → New deployment**.
2. Click the gear icon and choose **Web app**.
3. Use these settings:
   - **Execute as: Me** (the owner account). Staff never touch the sheet directly.
   - **Who has access: Anyone**. People still have to sign in with a Google account that is listed (and Active) on the Users tab. Without signing in, nobody can see or change any data.
4. Click **Deploy** and copy the **Web app URL**. Bookmark it or add it to phone home screens. This is the link everyone uses.

> **After code changes:** use **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy**. The URL stays the same.

> **Keep the spreadsheet private.** The Users tab holds PIN hashes (hidden columns). Share the sheet only with people who manage the system.

## 5b. Google sign-in (one time)

Everyone signs in with their **Google account**; there are no usernames or passwords. Google tells the main app who the visitor is only for the owner account and for accounts in the same Google Workspace domain. For **personal Gmail** it hides the email, so a second, tiny Apps Script project (**Alimentari Sign-in**, folder `signin-app/`) confirms who the person is and sends them back with a one-time pass.

1. Main app: in the Apps Script editor choose **`setupGoogleSignIn`** and click **Run** (or in the sheet: **Alimentari → Set up Google sign-in**). Copy the **secret** it shows in the log. This also adds `SIGNIN_URL` and `PIN_UNLOCK_MINUTES` to Settings, and signs out everyone still using the old username/password sign-in.
2. Go to [script.google.com](https://script.google.com) → **New project**, name it **Alimentari Sign-in**.
   - Paste `signin-app/Code.gs` into `Code.gs`, and replace `PASTE_THE_SECRET_HERE` with the secret. Check that `MAIN_APP_URL` is the main web app's `/exec` link.
   - **Project Settings → Show "appsscript.json"**, then paste `signin-app/appsscript.json` into it. It asks only for "see your email address".
   - Save, then **Deploy → New deployment → Web app**: **Execute as: User accessing the web app**, **Who has access: Anyone with Google account** → **Deploy**. Authorise it once yourself.
3. Copy the Sign-in app's **Web app URL** into the main sheet's **Settings → `SIGNIN_URL`**.
4. Deploy a new version of the main app (step 5 note).

The sign-in screen now shows **Sign in with Google**. The first time, each person approves "see your email address". A person with several Google accounts signed in should use a private window, or sign out of the others, if Google picks the wrong one.

**If nobody can get in:** in the main Apps Script editor, add the emails to `ACCOUNTS_TO_ADD` (end of `Auth.gs`), choose **`addAccountsFromEditor`** and click **Run**.

## 6. Add users and master data

In the web app (as ADMIN):

1. **Users & Roles → Add Google account** (Admin / OM / GM, with PIN): enter the person's **Google email**, name and **role in this app**. Only Active emails on this list can sign in; untick **Active** to stop someone. People are signed out after `SESSION_HOURS` (Settings, default 12) without using the app.

   **Everyone can view every page.** The role decides which steps a person can do.

   **PIN-locked steps** (Admin, OM and GM only, each with a personal 4–6 digit PIN): the *Users & Roles* and *Data Management* pages, DR & SI approval, cancelling orders, credit-limit overrides, disposing set-aside stock and posting counts. Each person creates their PIN the first time a locked step asks for it (or from **My account → Create PIN**). After entering it, locked steps stay open for `PIN_UNLOCK_MINUTES` (default 15). 5 wrong PINs lock it for 15 minutes; the Admin can **Unlock PIN** or **Reset PIN** on Users & Roles. Roles:

| Role | Does |
|---|---|
| ADMIN | Records incoming stock, creates orders, stock check, quotation, client approval, payment, stock out, delivery schedule, DR/SI preparation, notifies client, cancels orders, month-end posting, master data |
| SA (Sales Associate) | **View only:** can open every page but cannot do any step |
| SM (Sales Manager) | Same as SA (view only) |
| OM / GM | Can do every step, including **DR/SI approval**, credit-limit overrides, **Users & Roles** and **Data Management** (PIN steps need their PIN) |
| WM (Warehouse) / DISPATCHER | Same job, same access: Stock In (checking goods), declares damage/expiry, month-end counting, **releases orders**, uploads signed DR/SI and courier ID photos, confirms delivery |
| ACCOUNTING | Payment / credit check, records collections |

2. **Products:** load them from the ALI Pricelist:
   1. In the Google Sheet: **File → Import → Upload** the pricelist .xlsx → **Insert new sheet(s)**.
   2. **Alimentari → Import pricelist into Products…** → OK (imports every tab that isn't a system tab, or type the tab names).
   3. Read the preview (columns it recognised, new vs. updated products, rows skipped). **YES** = replace: products not on the pricelist are deleted if never used, or set Inactive if they have stock/order history. **NO** = keep them.
   4. Check the **ImportReport** tab, then set **Reorder level** for each product on the Products page and fill in any marked **No price**.
   **Grouping products:** each product has a **Category** (with an optional **Subcategory**), a **Storage** (Dry / Chilled / Frozen) and any number of **Tags** (e.g. Bestseller, HORECA). Set them in the app's product form, where they're pick-lists; new values can be typed. To control the choices and their order, add a tab named **Lists** with the headers `Category`, `Subcategory`, `Storage`, `Tags` and one value per row. Products and Stock on Hand can be filtered by all three, and the product pickers on orders and receiving are grouped by category.
   Run it again whenever the pricelist changes: prices update in place, and stock history is never touched. Items without a code keep a **blank SKU** and the tag **Missing code**; the system tracks them by a hidden **InternalID** (`NC-0001`…, don't edit it). When the code arrives, Admin or warehouse staff (WM / Dispatcher, permission "Add / change product SKUs") press **Add SKU** on Products or Stock on Hand, type it or press **Suggest** (category + brand + number, e.g. `WIN-MAR-001`) and confirm. **Products → "Without SKU: review & add"** lists every missing one with a suggestion, to tick and save in one go. Stock and order history stay with the product, and the tag clears itself.
3. **Clients:** set **Terms (days)** to 0 for COD (payment is required before stock out). For clients with terms, enter the number of days and a **credit limit**.

## 6b. Stock ledger (horizontal, one tab per month)

Every stock in, stock out, return, damage / expiry, count adjustment and disposal is saved as one row in **Movements** (the real record). From it, the app builds a separate Google Spreadsheet, **Alimentari Stock Ledger** (created automatically in the **Alimentari Inventory Files** folder next to the main spreadsheet, or in Settings → `LEDGER_FOLDER_ID` if filled in; its ID is saved in Settings → `LEDGER_SPREADSHEET_ID`).

- One tab per month (`Ledger 2026-11`, newest first). Rows = products; left = opening, month totals, **closing**.
- Across: each **day**, and under it **one column per movement**, showing type (STOCK IN / STOCK OUT / RETURN / DAMAGED / EXPIRED / COUNT ADJ. / DISPOSED), **supplier or client**, and reference (RCV / SO / count no.). Stock ins come first, then stock outs.
- It is written **live**: the moment the app saves a movement, its quantities go into that day's column for the delivery / order (a new column is added if needed), and the totals and Closing (formulas) update by themselves. No rebuild needed.
- Backup: if a live write ever fails, a background timer (installed by **Run / repair setup**) redraws that month within 5 minutes. To force it: **Stock Movements → Rebuild ledger** in the app, or **Alimentari → Rebuild stock ledger** in the sheet (also for a past month).
- Don't edit the ledger by hand: rebuilding overwrites it. Correct stock through the app (counts, damage, cancellations).
- After pushing this code, open the Apps Script editor once and run **rebuildLedgerThisMonth** (or use the menu) to approve the new permission (timers + creating the ledger file).

## 7. How your flowcharts map to the app

**Inventory System**

| Flowchart step | In the app |
|---|---|
| Incoming Stocks | *Incoming Stocks → Record incoming stock*: one line per LOT + BB date with the quantity received. Damage is **not** reported here |
| Stock In | The checker (WM / Dispatcher / Admin) opens the record, checks condition, **reports any damage** (damaged qty, remarks, photos) and **Confirms stock in**. Goods become sellable; damaged items go to *Damaged / Expired* |
| Stock check for orders | Order step **Check stock** (first-expiry-first-out by lot) |
| Order releasing / Stock out | Order steps **Stock out** (Admin updates inventory) and **Release** (WM confirms the goods tally with the system) |
| Stock Check | *Stock on Hand*: declare damaged / expired. *Set aside expired* moves all expired stock out of sellable stock. Dashboard alerts flag near-expiry and expired lots |
| Month-end inventory | *Month-End & Spot Checks*: start count, enter physical quantities, add remarks for variances, then Admin posts and the system adjusts to the physical count |

**Order Processing & Releasing** (each order moves through these steps; *My tasks* on the Dashboard shows each person what is waiting on their role)

1. **Order Received:** client, items and PO. The app shows the client's unpaid balance so Admin / Accounting can follow up on receivables.
2. **Check stock:** confirms availability. If any lot expires within 3 months, Admin must confirm the client was informed.
3. **Send quotation:** generates the Quotation PDF and can email it to the client.
4. **Record client approval:** the order is confirmed.
5. **Payment / credit check:** COD clients need full payment with a reference. Clients with terms go through a credit-limit check; OM/GM can override.
6. **Stock out:** inventory is deducted by lot and the Order Form (pick list) PDF is created for the WM.
7. **Schedule delivery:** date, slot, dispatcher and vehicle, checked against the Dispatch Tracker capacity.
8. **Prepare DR & SI:** numbered PDFs, marked *FOR APPROVAL*.
9. **Approve DR & SI:** by OM / GM. The approver's name is printed. Documents can be returned for correction.
10. **Notify client:** by email from the system, or by phone / SMS / Viber (logged).
11. **Release:** the WM confirms the goods match the Order Form and tally with the system.
12. **Confirm delivery:** the dispatcher uploads a photo of the client-signed DR & SI. For 3rd-party couriers, the courier name and an ID photo are required.

Collections for clients with terms are recorded with **Record collection** on the order.

## 8. Day-to-day tips

- Everything is logged: see *Stock Movements* (stock card per product) and the History section of each order.
- Treat the sheet as the database. Avoid editing Lots, Movements or Orders by hand. If you must correct stock, use a **Spot check** count so the change is logged.
- Back up the data with **File → Make a copy** of the sheet monthly (after month-end posting).
- The app can handle thousands of orders. If it slows down after a few years, archive old Movements / AuditLog rows to another sheet.

## 9. Edit in VS Code (auto-sync to Apps Script)

The folder is connected to the Apps Script project via **clasp** (Google's command-line tool): `.clasp.json` holds the Script ID, `.claspignore` sends only `.gs`, `.html` and `appsscript.json`.

**One-time setup**

1. Install **Node.js LTS** from nodejs.org (restart VS Code after).
2. Turn on the **Google Apps Script API**: script.google.com/home/usersettings → *Google Apps Script API* → **On** (signed in as it.amgroup.asia@gmail.com).
3. In VS Code: **File → Open Folder** → this folder. Open **Terminal → New Terminal** and run:
   - `npm install` (installs clasp for this project)
   - `npm run login` → a browser opens → choose **it.amgroup.asia@gmail.com** → Allow
   - `npm run pull` → downloads the current code from Apps Script (makes both sides identical)

**Daily use**

- `npm run watch` → leave it running: every time you **save** a file, it is pushed to Apps Script. The **/dev** link shows changes immediately.
- `npm run push` → push once without watching.
- Publish to staff (**/exec**): `npm run deployments` once to see the deployment ID (the long `AKfy…` one), then `npm run deploy -- <deployment ID>`.
- In VS Code's Explorer, the **NPM SCRIPTS** panel lists these as one-click buttons.

**Rule:** edit in **one place only**. Pushing replaces the Apps Script code with the VS Code files. If someone edits in the browser editor, run `npm run pull` first, before editing in VS Code.

## Troubleshooting

| Message | Fix |
|---|---|
| "… does not have access to Alimentari" | Admin: Users & Roles → **Add Google account** with that exact email (or tick **Active**) |
| Sign-in screen says Google sign-in is not set up | Finish section 5b and fill **Settings → SIGNIN_URL** |
| "This sign-in link is not valid" | The secret in the Sign-in app doesn't match: run `setupGoogleSignIn` again and re-paste the secret |
| "Too many wrong PINs" / forgot PIN | Another Admin / OM / GM: Users & Roles → the account → **Unlock PIN** or **Reset PIN** |
| Nobody can sign in | Apps Script editor: fill `ACCOUNTS_TO_ADD` in Auth.gs → run **`addAccountsFromEditor`** |
| Nobody else can open the link | Deployment access must be **Anyone** (step 5) |
| "Missing tab …" / "Unknown column …" | Run **Alimentari → Run / repair setup** (it never deletes data) |
| Changes don't appear in the app | Deploy a **New version** (step 5 note) |
| PDF links won't open for staff | Set FILE_SHARING to DOMAIN (or ANYONE) |
