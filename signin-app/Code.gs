/**
 * Alimentari Sign-in — tells the Alimentari Inventory app which Google account the visitor uses.
 *
 * Why it exists: the main app runs as the owner, so Google hides personal @gmail.com addresses from it.
 * This tiny app runs as the visitor instead (it only asks to "see your email address"), then sends them to
 * the main app with a signed pass that expires in 5 minutes and works once. The main app checks the pass
 * with the same SECRET and lets the person in only if their email is Active on the Users tab.
 *
 * Deploy > New deployment > Web app:  Execute as: User accessing the web app.  Who has access: Anyone with Google account.
 */

/** From the main app: run setupGoogleSignIn in its Apps Script editor and copy the secret from the log. Keep it private. */
const SECRET = 'PASTE_THE_SECRET_HERE';

/** The main Alimentari web app (/exec link). */
const MAIN_APP_URL = 'https://script.google.com/macros/s/AKfycbxWziIlPoex5BOnaAFCueugUmtMkA_O1rk3xBIr6XcbgjvlRqbAxezTJg9FOatR0xUZ/exec';

function doGet() {
  const email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  if (!SECRET || SECRET.indexOf('PASTE') === 0) {
    return page_('Sign-in is not set up yet', 'The Admin still needs to paste the secret into this Sign-in app.', '');
  }
  if (!email) {
    return page_('We could not read your Google account',
      'Open this page in a browser window where you are signed in to only one Google account (or use a private window), then try again.', '');
  }
  const payload = Utilities.base64EncodeWebSafe(JSON.stringify({ e: email, x: Date.now() + 5 * 60000, n: Utilities.getUuid() }));
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(payload, SECRET));
  return page_('Hello, ' + email, 'Continue to the Alimentari Inventory System with this Google account.',
    MAIN_APP_URL + '?id=' + encodeURIComponent(payload + '.' + sig));
}

function page_(title, text, url) {
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const html =
    '<!DOCTYPE html><html><head><base target="_top"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f7f5f5;' +
    'font-family:Inter,Arial,sans-serif;color:#111}.card{width:min(380px,92vw);background:#fff;border:1px solid #e6e0e0;border-radius:14px;' +
    'padding:28px 24px;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.08)}.mark{display:inline-block;background:#8E1F1F;color:#fff;' +
    'font-weight:700;letter-spacing:3px;padding:4px 14px;border-radius:4px;margin-bottom:16px}h1{font-size:18px;color:#8E1F1F;margin:0 0 8px}' +
    'p{font-size:14px;color:#444;line-height:1.5}a.btn{display:block;margin-top:18px;background:#8E1F1F;color:#fff;text-decoration:none;' +
    'padding:12px;border-radius:8px;font-weight:600}a.btn:hover{background:#6f1717}</style></head><body><div class="card">' +
    '<div class="mark">ALIMENTARI</div><h1>' + esc(title) + '</h1><p>' + esc(text) + '</p>' +
    (url ? '<a class="btn" href="' + esc(url) + '">Continue to Alimentari</a>' : '') + '</div></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle('Alimentari Sign-in')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
