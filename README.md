# Alimentari Inventory System

Google Apps Script web app for Alimentari (AM Group): orders, warehouse, dispatch, inventory and month-end reporting.
Built in VS Code and synced to Apps Script with [clasp](https://github.com/google/clasp).

**Flow:** Sales (order, stock check, quotation, client approval, notify client) → Warehouse (prepare items, delivery
schedule, release) → Dispatch (delivery with signed DR & SI). Accounting / Admin confirm payments, Accounting makes the SI,
OM / GM approve DR & SI.

## Main features
- Orders with quotation, payment / credit check, DR & SI PDFs and OM / GM approval (PIN)
- Incoming stocks and Stock In with barcode scanning (phone camera, photo, or handheld scanner)
- Stock on hand by LOT and BB date (first expiry, first out), damaged / expired set-aside, damaged items sold as-is (with approval)
- Kitchen pull-outs with near-expiry suggestions
- Dispatch Tracker and Dispatch History, late-delivery alerts (app + daily email)
- Month-end / spot counts, monthly stock breakdown, automatic end-of-month report (Admin only)
- Excel / printable reports, Google sign-in (Gmail via the Sign-in helper app), suppliers and clients

## Project layout
| Path | What it is |
|---|---|
| `*.gs`, `*.html`, `appsscript.json` | The Apps Script project (pushed with clasp) |
| `github-pages/` | Live camera scanner page, hosted separately on GitHub Pages (not pushed to Apps Script) |
| `signin-app/` | Small separate Apps Script project for Google sign-in with Gmail accounts |
| `SETUP_GUIDE.md` | Full setup and operating guide |

## Working on it
```bash
npm install          # first time: installs clasp
npx clasp login      # first time on a computer: sign in with the Google account that owns the script
npm run push         # upload the code to Apps Script
npm run deploy       # publish a new version of the web app (same link)
```
After deploying, settings and one-time menu actions are in the spreadsheet under **Alimentari** (see `SETUP_GUIDE.md`).

## Notes
- Keep this repository **private**: it contains account emails and the script ID.
- Never commit `.clasprc.json` (clasp login) or the Sign-in app secret.
