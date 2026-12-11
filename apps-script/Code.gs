/**
 * Hisaab backend: Google Apps Script bound to your Google Sheet.
 * Paste this whole file into Extensions → Apps Script (see SETUP.md).
 *
 * - GET  → returns all transactions as JSON (public, read-only)
 * - POST → add / remove / restore / verify; requires the passcode
 */

// ⚠️ Put your 4-digit passcode here AFTER pasting into Apps Script.
// Never commit the real passcode to the public GitHub repo.
const PASSCODE = 'CHANGE_ME';

const SHEET_NAME = 'Transactions';
const HEADERS = ['ID', 'Date', 'From', 'To', 'Amount', 'Note', 'Added At', 'Status', 'Removed At'];
const ACCOUNTS = ['DRAWER', 'SCHOOL', 'MJ', 'YJ', 'NJ', 'RJ'];
const INR_FORMAT = '[>=10000000]"₹"##\\,##\\,##\\,##0;[>=100000]"₹"##\\,##\\,##0;"₹"##,##0';

/** Run this once from the Apps Script editor to create the sheets and grant access. */
function setup() {
  getSheet_();
  buildSummary_();
}

function doGet() {
  try {
    return json_({ ok: true, txns: readAll_() });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Bad request' });
  }
  if (String(body.pass || '') !== PASSCODE || PASSCODE === 'CHANGE_ME') {
    return json_({ ok: false, code: 'BAD_PASS', error: 'Wrong passcode' });
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    switch (body.action) {
      case 'verify':
        return json_({ ok: true, sheetUrl: ss.getUrl() + '#gid=' + getSheet_().getSheetId() });
      case 'add':
        addTxn_(body.txn || {});
        break;
      case 'remove':
        setStatus_(body.id, 'Removed');
        break;
      case 'restore':
        setStatus_(body.id, 'Active');
        break;
      default:
        return json_({ ok: false, error: 'Unknown action' });
    }
    return json_({ ok: true, txns: readAll_() });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

// ---------- internals ----------

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SHEET_NAME, 0);
  if (sh.getLastRow() === 0) {
    sh.appendRow(HEADERS);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold').setBackground('#123a30').setFontColor('#ffffff');
    sh.getRange('B2:B').setNumberFormat('dd mmm yyyy');
    sh.getRange('E2:E').setNumberFormat(INR_FORMAT);
    sh.getRange('G2:G').setNumberFormat('dd mmm yyyy, hh:mm');
    sh.getRange('I2:I').setNumberFormat('dd mmm yyyy, hh:mm');
    sh.getRange('C2:D').setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(ACCOUNTS, true).setAllowInvalid(false).build());
    sh.getRange('H2:H').setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(['Active', 'Removed'], true).build());
    sh.setColumnWidth(1, 120);
    sh.setColumnWidth(6, 260);
  }
  return sh;
}

function buildSummary_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let s = ss.getSheetByName('Summary');
  if (!s) s = ss.insertSheet('Summary');
  s.clear();
  const T = SHEET_NAME;
  const notRemoved = `${T}!H:H,"<>Removed",${T}!B:B,"<="&TODAY()`;
  const rows = [['Account', 'Received', 'Given out', 'Balance']];
  ACCOUNTS.forEach((a, i) => {
    const r = i + 2;
    rows.push([
      a,
      `=SUMIFS(${T}!E:E,${T}!D:D,A${r},${notRemoved})`,
      `=SUMIFS(${T}!E:E,${T}!C:C,A${r},${notRemoved})`,
      `=B${r}-C${r}`,
    ]);
  });
  s.getRange(1, 1, rows.length, 4).setValues(rows);
  s.getRange(1, 1, 1, 4).setFontWeight('bold').setBackground('#123a30').setFontColor('#ffffff');
  s.getRange(2, 2, ACCOUNTS.length, 3).setNumberFormat(INR_FORMAT);
  s.getRange(ACCOUNTS.length + 3, 1).setValue('Counts only Active entries dated today or earlier. "Balance" for Drawer = cash in drawer.');
  s.autoResizeColumns(1, 4);
}

function readAll_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = getSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const tz = ss.getSpreadsheetTimeZone();
  const vals = sh.getRange(2, 1, last - 1, HEADERS.length).getValues();
  const out = [];
  vals.forEach((r, i) => {
    const from = norm_(r[2]);
    const to = norm_(r[3]);
    const amount = num_(r[4]);
    const date = dateStr_(r[1], tz);
    if (!from && !to && !amount) return; // empty row
    let id = String(r[0] || '').trim();
    if (!id) { // row typed by hand in the sheet: give it an ID
      id = newId_();
      sh.getRange(i + 2, 1).setValue(id);
    }
    out.push({
      id: id,
      date: date,
      from: from,
      to: to,
      amount: amount,
      note: String(r[5] || ''),
      addedAt: r[6] instanceof Date ? r[6].toISOString() : '',
      status: /^removed$/i.test(String(r[7] || '').trim()) ? 'removed' : 'active',
      removedAt: r[8] instanceof Date ? r[8].toISOString() : '',
      row: i + 2,
    });
  });
  return out;
}

function addTxn_(t) {
  const from = norm_(t.from);
  const to = norm_(t.to);
  const amount = num_(t.amount);
  const date = String(t.date || '');
  if (ACCOUNTS.indexOf(from) < 0 || ACCOUNTS.indexOf(to) < 0) throw new Error('Pick valid From and To');
  if (from === to) throw new Error('From and To must be different');
  if (!(amount > 0)) throw new Error('Amount must be more than 0');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid date');
  const sh = getSheet_();
  const id = String(t.id || newId_()).slice(0, 40);
  // ignore accidental double-submits of the same entry
  if (sh.getLastRow() > 1) {
    const ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().map(function (x) { return String(x[0]); });
    if (ids.indexOf(id) >= 0) return;
  }
  sh.appendRow([id, date, from, to, amount, String(t.note || '').slice(0, 300), new Date(), 'Active', '']);
}

function setStatus_(id, status) {
  const sh = getSheet_();
  const last = sh.getLastRow();
  if (!id || last < 2) throw new Error('Entry not found');
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) {
      sh.getRange(i + 2, 8, 1, 2).setValues([[status, status === 'Removed' ? new Date() : '']]);
      return;
    }
  }
  throw new Error('Entry not found');
}

function norm_(v) {
  return String(v || '').trim().toUpperCase();
}

function num_(v) {
  if (typeof v === 'number') return v;
  const n = parseFloat(String(v || '').replace(/[^0-9.\-]/g, ''));
  return isFinite(n) ? n : 0;
}

function dateStr_(v, tz) {
  if (v instanceof Date && !isNaN(v)) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return isNaN(d) ? '' : Utilities.formatDate(d, tz, 'yyyy-MM-dd');
}

function newId_() {
  return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
