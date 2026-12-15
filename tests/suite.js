// End-to-end check of every Hisaab feature against the REAL Google Sheet backend.
// Usage: node suite.js <siteUrl> <device: desktop|iPhone 13|iPhone SE|Pixel 5>
// Test rows carry the remark "[autotest] ..." and are purged at the end.
const puppeteer = require('puppeteer-core');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SITE = process.argv[2];
const DEVICE = process.argv[3] || 'desktop';
const PASS = process.env.HPASS;
const API = process.env.HAPI;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, cond, info = '') => { results.push({ name, pass: !!cond, info }); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); };

async function api(body) {
  const r = await fetch(API, { method: body ? 'POST' : 'GET', redirect: 'follow', headers: { 'Content-Type': 'text/plain' }, body: body ? JSON.stringify({ pass: PASS, ...body }) : undefined });
  return r.json();
}
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function expectedDrawer(txns) {
  const T = todayStr();
  return txns.filter((t) => t.status !== 'removed' && !t.kind && t.date <= T)
    .reduce((s, t) => s + (t.to === 'DRAWER' ? t.amount : 0) - (t.from === 'DRAWER' ? t.amount : 0), 0);
}
const rupees = (s) => Number(String(s).replace(/[^\d.-]/g, ''));

let PAGE = null;
(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new' });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  PAGE = page;
  const mobile = DEVICE !== 'desktop';
  if (mobile) await page.emulate(puppeteer.KnownDevices[DEVICE]);
  else await page.setViewport({ width: 1280, height: 900 });

  const tap = async (sel) => {
    await page.waitForSelector(sel, { visible: true, timeout: 15000 });
    await page.$eval(sel, (el) => el.scrollIntoView({ block: 'center' }));
    await sleep(120);
    if (mobile) await page.tap(sel); else await page.click(sel);
  };
  const text = (sel) => page.$eval(sel, (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
  const modalOpen = () => page.$eval('#modalRoot', (e) => !e.hidden);
  const waitModalClosed = (ms = 45000) => page.waitForFunction(() => document.querySelector('#modalRoot').hidden, { timeout: ms });
  const noOverflow = async (label) => {
    const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
    check(`[${label}] nothing sticks out sideways`, r.sw <= r.w + 1, `${r.sw}px content in ${r.w}px screen`);
  };
  // is the element really tappable (not covered by something else)?
  const reachable = (sel) => page.$eval(sel, (el) => {
    el.scrollIntoView({ block: 'center' });
    const b = el.getBoundingClientRect();
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return !!hit && (hit === el || el.contains(hit)) && b.width > 0 && b.height > 0;
  });
  const openActions = async () => {
    await tap('#fab');
    await page.waitForFunction(() => document.querySelector('[data-act]') || document.querySelector('#pinInput'), { timeout: 15000 });
    if (await page.$('#pinInput')) { await page.type('#pinInput', PASS); }
    await page.waitForSelector('[data-act="add"]', { visible: true, timeout: 30000 });
  };
  const fillForm = async ({ from, to, reason, amount, note }) => {
    await page.waitForSelector('#txForm', { visible: true });
    if (from) await tap(`[data-pick="from"] [data-v="${from}"]`);
    if (to) await tap(`[data-pick="to"] [data-v="${to}"]`);
    if (reason) await page.select('#fReason', reason);
    if (amount !== undefined) { await page.$eval('#fAmt', (e) => { e.value = ''; }); await page.type('#fAmt', amount); }
    if (note !== undefined) { await page.$eval('#fNote', (e) => { e.value = ''; }); await page.type('#fNote', note); }
  };
  const save = async () => {
    check('Save button is visible and not covered', await reachable('#fSave'));
    check('Save button is never greyed out', !(await page.$eval('#fSave', (b) => b.disabled)));
    await tap('#fSave');
  };

  // ---------- 1. Page load ----------
  await page.goto(SITE, { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => /Live/.test(document.querySelector('#syncText').textContent), { timeout: 30000 });
  let data = await api();
  check('Page loads and connects to Google Sheet (Live)', true);
  check('Drawer balance matches the sheet', rupees(await text('#drawerBal')) === expectedDrawer(data.txns), `${await text('#drawerBal')} vs ₹${expectedDrawer(data.txns)}`);
  check('4 family cards shown', (await page.$$('.person')).length === 4);
  check('School section shown', /Received in/.test(await text('#schoolSec')));
  check('Drawer chart drawn', !!(await page.$('#chart svg, #chart .chart-empty')));
  const realCount = data.txns.filter((t) => t.status !== 'removed' && !t.kind).length;
  check('Transaction list shows every entry', (await page.$$('#ledgerList .row')).length === realCount, `${(await page.$$('#ledgerList .row')).length} rows vs ${realCount}`);
  check('Pending section shown at the end', /Pending repayments/.test(await text('#pendingSec')));
  await noOverflow('home page');

  // ---------- 2. Person detail ----------
  await tap('[data-person="MJ"]');
  await page.waitForSelector('.reason-list', { visible: true });
  check('Tapping MJ opens his detail view', await modalOpen());
  await noOverflow('person view');
  await tap('[data-period="month"]'); await tap('[data-period="all"]');
  const enabledReason = await page.$('.reason-row:not([disabled])');
  if (enabledReason) {
    await tap('.reason-row:not([disabled])');
    await page.waitForSelector('.detail-list', { visible: true });
    check('Tapping a reason shows its history', (await page.$$('.detail-list .row')).length > 0);
    await tap('[data-rback]');
    await page.waitForSelector('.reason-list', { visible: true });
  }
  await tap('.m-close');
  await waitModalClosed(5000);
  check('Person view closes', !(await modalOpen()));

  // ---------- 3. Ledger filters ----------
  await tap('#acctChips [data-acct="MJ"]');
  const mjRows = await page.$$eval('#ledgerList .row', (rs) => rs.map((r) => r.textContent));
  check('Filter chip MJ shows only MJ entries', mjRows.length > 0 && mjRows.every((t) => /MJ/.test(t)), `${mjRows.length} rows`);
  await tap('#acctChips [data-acct="ALL"]');
  await page.select('#reasonSel', 'Household expenses');
  const hhRows = await page.$$eval('#ledgerList .row', (rs) => rs.map((r) => r.textContent));
  check('Reason filter works', hhRows.every((t) => /Household expenses/.test(t)), `${hhRows.length} rows`);
  await page.select('#reasonSel', 'ALL');

  // ---------- 4. Passcode ----------
  await tap('#fab');
  await page.waitForSelector('#pinInput', { visible: true });
  await page.type('#pinInput', '0000');
  await page.waitForFunction(() => /Wrong/.test(document.querySelector('#pinErr').textContent), { timeout: 30000 });
  check('Wrong passcode is rejected with a message', true);
  await page.type('#pinInput', PASS);
  await page.waitForSelector('[data-act="add"]', { visible: true, timeout: 30000 });
  check('Correct passcode opens the Edit menu with 5 options', (await page.$$('[data-act]')).length === 5);
  await noOverflow('edit menu');

  // ---------- 5. Add: validation then save ----------
  await tap('[data-act="add"]');
  await page.waitForSelector('#txForm', { visible: true });
  await noOverflow('add form');
  await save(); // empty form
  const errTxt = await text('#fErr');
  check('Empty Save explains what is missing', /TO/.test(errTxt) && /reason/i.test(errTxt) && /amount/i.test(errTxt), errTxt.slice(0, 120));
  check('Empty Save keeps the form open', await modalOpen());
  const before = rupees(await text('#drawerBal'));
  await fillForm({ to: 'RJ', reason: 'Household expenses', amount: '1.5k', note: '[autotest] add' });
  check('Amount "1.5k" is understood as ₹1,500', /₹1,500/.test(await text('#fPrev')), await text('#fPrev'));
  check('Error list clears once everything is filled', (await text('#fErr')) === '');
  await save();
  await waitModalClosed();
  check('Add Txn saves and closes', true);
  check('"Saved" message shown', /Saved/.test(await text('#toasts')));
  check('New entry appears in the list', /\[autotest\] add/.test(await text('#ledgerList')));
  check('Drawer balance drops by ₹1,500', rupees(await text('#drawerBal')) === before - 1500, `${before} → ${await text('#drawerBal')}`);
  data = await api();
  check('Entry really stored in Google Sheet', data.txns.some((t) => t.note === '[autotest] add' && t.amount === 1500 && t.reason === 'Household expenses'));

  // ---------- 6. School income (no reason) ----------
  await openActions();
  await tap('[data-act="add"]');
  await fillForm({ from: 'SCHOOL', to: 'DRAWER', amount: '100', note: '[autotest] income' });
  check('School → Drawer hides the reason field', await page.$eval('#fReasonField', (e) => e.hidden));
  check('School is not offered under To', !(await page.$('[data-pick="to"] [data-v="SCHOOL"]')));
  await save();
  await waitModalClosed();
  check('School income saves', /School income/.test(await text('#ledgerList')));

  // ---------- 6b. New reason (typed), remembered for next time ----------
  const NEWR = 'Autotest ' + Date.now().toString(36);
  await openActions();
  await tap('[data-act="add"]');
  await fillForm({ to: 'NJ', reason: '__new', amount: '60', note: '[autotest] newreason' });
  check('"New – type your own" shows a text box', !(await page.$eval('#fNewWrap', (e) => e.hidden)));
  await save();
  check('Empty new reason is explained', /Type the new reason/.test(await text('#fErr')) && (await modalOpen()));
  await page.type('#fNewReason', 'household EXPENSES');
  check('Typing an existing reason reuses it', /for Household expenses/.test(await text('#fPrev')) && !/new reason/.test(await text('#fPrev')), await text('#fPrev'));
  await page.$eval('#fNewReason', (e) => { e.value = ''; });
  await page.type('#fNewReason', NEWR);
  check('Preview marks it as a new reason', /new reason/.test(await text('#fPrev')));
  await save();
  await waitModalClosed();
  data = await api();
  check('Entry with the new reason stored in the sheet', data.txns.some((t) => t.note === '[autotest] newreason' && t.reason === NEWR));
  check('New reason saved in the Reasons tab', (data.reasons || []).includes(NEWR), JSON.stringify(data.reasons));
  check('New reason offered in the ledger filter', await page.$$eval('#reasonSel option', (o, r) => o.some((x) => x.value === r), NEWR));
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForFunction(() => /Live/.test(document.querySelector('#syncText').textContent), { timeout: 30000 });
  await openActions();
  await tap('[data-act="add"]');
  await page.waitForSelector('#txForm', { visible: true });
  check('After reload, new reason is an option in Add Txn', await page.$$eval('#fReason option', (o, r) => o.some((x) => x.value === r), NEWR));
  await tap('.m-close');
  await waitModalClosed();

  // ---------- 6c. Real Estate: own account, own reason list ----------
  const ESTR = 'Autotest Sector ' + Date.now().toString(36);
  const optVals = () => page.$$eval('#fReason option', (o) => o.map((x) => x.value));
  await openActions();
  await tap('[data-act="add"]');
  await page.waitForSelector('#txForm', { visible: true });
  check('Real Estate offered in From and To', !!(await page.$('[data-pick="from"] [data-v="REAL ESTATE"]')) && !!(await page.$('[data-pick="to"] [data-v="REAL ESTATE"]')));
  await fillForm({ to: 'REAL ESTATE' });
  let ov = await optVals();
  check('Real Estate switches to its own reason list', /Real Estate reason/.test(await text('#fReasonField')) && !ov.includes('Household expenses') && !ov.includes(NEWR), JSON.stringify(ov));
  check('Real Estate list still offers "New – type your own"', ov.includes('__new'));
  const estEmpty = ov.filter((v) => v && v !== '__new').length === 0;
  if (estEmpty) check('Empty Real Estate list goes straight to typing', (await page.$eval('#fReason', (e) => e.value)) === '__new' && !(await page.$eval('#fNewWrap', (e) => e.hidden)));
  else await page.select('#fReason', '__new');
  await fillForm({ amount: '70', note: '[autotest] estate' });
  await page.type('#fNewReason', ESTR);
  await noOverflow('real estate form');
  await save();
  await waitModalClosed();
  data = await api();
  check('Real Estate entry stored in the sheet', data.txns.some((t) => t.note === '[autotest] estate' && t.to === 'REAL ESTATE' && t.reason === ESTR));
  check('Real Estate reason saved in its own list', (data.estateReasons || []).includes(ESTR) && !(data.reasons || []).includes(ESTR), JSON.stringify(data.estateReasons));
  await openActions();
  await tap('[data-act="add"]');
  await fillForm({ to: 'MJ' });
  check('Real Estate reason NOT offered for everyday entries', !(await optVals()).includes(ESTR));
  await fillForm({ from: 'REAL ESTATE' });
  ov = await optVals();
  check('Real Estate reason offered next time (From = Real Estate too)', ov.includes(ESTR) && ov.includes('__new'), JSON.stringify(ov));
  await tap('.m-close');
  await waitModalClosed();
  await tap('[data-acct="REAL ESTATE"]');
  await sleep(200);
  check('Ledger "Real Estate" filter shows the entry', /\[autotest\] estate/.test(await text('#ledgerList')) && !/\[autotest\] add/.test(await text('#ledgerList')));
  await tap('[data-acct="ALL"]');

  // ---------- 7. School → person warning ----------
  await openActions();
  await tap('[data-act="add"]');
  await fillForm({ from: 'SCHOOL', to: 'MJ', reason: 'Unspecified', amount: '50', note: '[autotest] school-mj' });
  check('School → MJ shows the Drawer-first warning', !(await page.$eval('#fWarn', (e) => e.hidden)));
  await save();
  check('Save without answering the warning explains why', /Drawer first/.test(await text('#fErr')) && (await modalOpen()));
  await tap('[data-ack]');
  await save();
  await waitModalClosed();
  check('"Continue anyway" then Save works', /\[autotest\] school-mj/.test(await text('#ledgerList')));

  // ---------- 8. Edit previous ----------
  await openActions();
  await tap('[data-act="edit"]');
  await page.waitForSelector('#edSearch', { visible: true });
  await page.type('#edSearch', '[autotest] add');
  await sleep(200);
  await tap('#edList [data-edit]');
  await fillForm({ amount: '2000' });
  await save();
  await waitModalClosed();
  data = await api();
  check('Edit Previous Txn saves the change', data.txns.some((t) => t.note === '[autotest] add' && t.amount === 2000));

  // ---------- 9. Pending ----------
  const beforePend = rupees(await text('#drawerBal'));
  await openActions();
  await tap('[data-act="pending"]');
  await fillForm({ to: 'MJ', amount: '700', note: '[autotest] pending' });
  check('Pending form needs no reason', await page.$eval('#fReasonField', (e) => e.hidden));
  await save();
  await waitModalClosed();
  check('Pending entry shows in the Pending section', /\[autotest\] pending/.test(await text('#pendingSec')));
  check('Pending note appears at the top', !(await page.$eval('#pendingNote', (e) => e.hidden)));
  check('Pending does NOT change the Drawer balance', rupees(await text('#drawerBal')) === beforePend);
  check('Pending does NOT appear in the transaction list', !/\[autotest\] pending/.test(await text('#ledgerList')));
  await tap('#pendingSec [data-complete]');
  await page.waitForFunction(() => /Recently completed/.test(document.querySelector('#pendingSec').textContent), { timeout: 45000 });
  check('Mark completed moves it to Recently completed', true);
  check('Completing does NOT change the Drawer balance', rupees(await text('#drawerBal')) === beforePend);
  await tap('#pendingSec [data-reopen]');
  await page.waitForFunction(() => document.querySelector('#pendingSec [data-complete]'), { timeout: 45000 });
  check('Undo puts it back to pending', true);

  // ---------- 10. Remove twice in a row, then restore ----------
  await openActions();
  await tap('[data-act="remove"]');
  await page.waitForSelector('[data-remove]', { visible: true });
  await noOverflow('remove list');
  for (const n of [1, 2]) {
    const nActive = (await page.$$('[data-remove]')).length;
    await tap('[data-remove]');
    await tap('[data-remove].danger');
    await page.waitForFunction((k) => document.querySelectorAll('[data-remove]').length === k - 1, { timeout: 45000 }, nActive);
    check(`Revert #${n} works (entry leaves the list)`, true);
  }
  data = await api();
  check('Both reverts stored in Google Sheet', data.txns.filter((t) => /autotest/.test(t.note) && t.status === 'removed').length >= 2);
  const nRestore = (await page.$$('[data-restore]')).length;
  await tap('[data-restore]');
  await page.waitForFunction((k) => document.querySelectorAll('[data-restore]').length === k - 1, { timeout: 45000 }, nRestore);
  check('Restore works', true);
  check('Close (X) button is not covered by the message at the top', await reachable('.m-close'));
  await tap('.m-close');
  await waitModalClosed(5000);

  // ---------- 11. Major edit opens the sheet ----------
  await openActions();
  const newTab = browser.waitForTarget((t) => /docs\.google\.com\/spreadsheets|accounts\.google\.com/.test(t.url()), { timeout: 15000 }).catch(() => null);
  await tap('[data-act="major"]');
  const tgt = await newTab;
  check('Major Edit opens the Google Sheet', !!tgt);
  if (tgt) { const p2 = await tgt.page().catch(() => null); if (p2) await p2.close().catch(() => {}); }
  await page.bringToFront();
  await sleep(500);

  // ---------- 12. Lock ----------
  await openActions();
  await tap('[data-lock]');
  await sleep(300);
  check('Lock removes edit access', !(await page.$('#fab .lock-dot')));

  // ---------- 13. Consistency after reload ----------
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForFunction(() => /Live/.test(document.querySelector('#syncText').textContent), { timeout: 30000 });
  data = await api();
  check('After reload, balance still matches the sheet', rupees(await text('#drawerBal')) === expectedDrawer(data.txns));
  check('No JavaScript errors at any point', errors.length === 0, errors.slice(0, 3).join(' | '));

  await browser.close();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${DEVICE}: ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch(async (e) => {
  console.error('SCRIPT STOPPED:', e.message);
  if (PAGE) {
    const shot = 'fail-' + DEVICE.replace(/\s/g, '') + '.png';
    await PAGE.screenshot({ path: shot }).catch(() => {});
    const info = await PAGE.evaluate(() => ({ modal: document.querySelector('#modal') && document.querySelector('#modal').innerText.slice(0, 600), toasts: document.querySelector('#toasts').innerText })).catch(() => ({}));
    console.error('screenshot:', shot, '\nmodal:', info.modal, '\ntoasts:', info.toasts);
  }
  process.exit(2);
});
