/**
 * Hisaab backend: Google Apps Script bound to your Google Sheet.
 * Paste this whole file into Extensions → Apps Script (see SETUP.md).
 *
 * - GET  → returns all transactions as JSON (public, read-only)
 * - POST → add / edit / remove / restore / complete / reopen / verify; requires the passcode
 *
 * Reasons: the 5 standard ones are built in. A new reason typed on the website is
 * saved in the "Reasons" tab, and offered from then on (delete its row there to stop).
 * Entries to or from REAL ESTATE use their own reason list: rows in the Reasons tab
 * with For = "Real Estate".
 *
 * Kind column: blank = normal entry, 'Pending' = money the Drawer owes someone
 * (a reminder only, never counted in totals), 'Completed' = that reminder settled.
 *
 * Columns are found by their header name, so you can reorder columns in the
 * sheet. Missing columns (e.g. "Reason" after an upgrade) are added automatically.
 */

// The passcode is NOT in this file. It lives in a second script file named
// Secret.gs containing one line:   const PASSCODE = '1234';
// Secret.gs is never committed to the public GitHub repo.
function passcode_() {
  try { return String(PASSCODE); } catch (e) { return ''; }
}

const API_VERSION = 5;
const SCHEMA = 2; // bump when ACCOUNTS change: re-applies sheet formatting and Summary once
const SHEET_NAME = 'Transactions';
const HEADERS = ['ID', 'Date', 'From', 'To', 'Amount', 'Reason', 'Note', 'Added At', 'Status', 'Removed At', 'Edited At', 'Kind', 'Completed At'];
const ESTATE = 'REAL ESTATE';
const ACCOUNTS = ['DRAWER', 'SCHOOL', 'MJ', 'YJ', 'NJ', 'RJ', ESTATE];
const ESTATE_TAG = 'Real Estate';
const REASONS = ['Household expenses', 'Unspecified', 'School', 'Transfer payment', 'Property'];
const REASONS_SHEET = 'Reasons';
const MAX_REASON = 40;
const INR_FORMAT = '[>=10000000]"₹"##\\,##\\,##\\,##0;[>=100000]"₹"##\\,##\\,##0;"₹"##,##0';

/** Run once from the editor to create/upgrade the sheets and grant access. */
function setup() {
  const s = getSheet_();
  formatSheet_(s.sh, s.col);
  buildSummary_(s.col);
}

function doGet() {
  try {
    return json_(payload_());
  } catch (err) {
    return json_({ ok: false, v: API_VERSION, error: String(err.message || err) });
  }
}

function payload_() {
  return { ok: true, v: API_VERSION, txns: readAll_(), reasons: reasons_(), estateReasons: estateReasons_() };
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Bad request' });
  }
  const pc = passcode_();
  if (!pc || pc === 'CHANGE_ME' || String(body.pass || '') !== pc) {
    return json_({ ok: false, code: 'BAD_PASS', error: 'Wrong passcode' });
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    switch (body.action) {
      case 'verify':
        return json_({ ok: true, v: API_VERSION, sheetUrl: ss.getUrl() + '#gid=' + getSheet_().sh.getSheetId() });
      case 'add':
        addTxn_(body.txn || {});
        break;
      case 'edit':
        editTxn_(body.txn || {});
        break;
      case 'remove':
        setStatus_(body.id, 'Removed');
        break;
      case 'restore':
        setStatus_(body.id, 'Active');
        break;
      case 'complete':
        setKind_(body.id, 'Completed');
        break;
      case 'reopen':
        setKind_(body.id, 'Pending');
        break;
      case 'purgeTests':
        purgeTests_();
        break;
      default:
        return json_({ ok: false, error: 'Unknown action' });
    }
    return json_(payload_());
  } catch (err) {
    return json_({ ok: false, v: API_VERSION, error: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

// ---------- sheet structure ----------

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SHEET_NAME, 0);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sh.setFrozenRows(1);
    const col = colMap_(HEADERS);
    formatSheet_(sh, col);
    return { sh: sh, col: col };
  }
  const col = ensureColumns_(sh);
  const props = PropertiesService.getScriptProperties();
  if (Number(props.getProperty('schema') || 0) < SCHEMA) { // e.g. a new account: refresh dropdowns + Summary once
    formatSheet_(sh, col);
    buildSummary_(col);
    props.setProperty('schema', String(SCHEMA));
  }
  return { sh: sh, col: col };
}

function headRow_(sh) {
  return sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].map(function (h) { return String(h).trim(); });
}

function colMap_(head) {
  const m = {};
  head.forEach(function (h, i) { if (h && !m[h]) m[h] = i + 1; });
  return m;
}

/** Adds any missing standard column right after its neighbour (e.g. Reason after Amount). */
function ensureColumns_(sh) {
  const head = headRow_(sh);
  let changed = false;
  HEADERS.forEach(function (h, i) {
    if (head.indexOf(h) >= 0) return;
    let after = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = head.indexOf(HEADERS[j]);
      if (k >= 0) { after = k + 1; break; }
    }
    if (after === 0) sh.insertColumnBefore(1); else sh.insertColumnAfter(after);
    sh.getRange(1, after + 1).setValue(h);
    head.splice(after, 0, h);
    changed = true;
  });
  const col = colMap_(head);
  if (changed) {
    formatSheet_(sh, col);
    buildSummary_(col);
  }
  return col;
}

function letter_(n) {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function formatSheet_(sh, col) {
  const L = function (name) { return letter_(col[name]); };
  const last = sh.getLastColumn();
  sh.getRange(1, 1, 1, last).setFontWeight('bold').setBackground('#123a30').setFontColor('#ffffff');
  sh.setFrozenRows(1);
  sh.getRange(L('Date') + '2:' + L('Date')).setNumberFormat('dd mmm yyyy');
  sh.getRange(L('Amount') + '2:' + L('Amount')).setNumberFormat(INR_FORMAT);
  sh.getRange(L('Reason') + '2:' + L('Reason')).setNumberFormat('@');
  ['Added At', 'Removed At', 'Edited At', 'Completed At'].forEach(function (h) {
    sh.getRange(L(h) + '2:' + L(h)).setNumberFormat('dd mmm yyyy, hh:mm');
  });
  const acc = SpreadsheetApp.newDataValidation().requireValueInList(ACCOUNTS, true).setAllowInvalid(false).build();
  sh.getRange(L('From') + '2:' + L('From')).setDataValidation(acc);
  sh.getRange(L('To') + '2:' + L('To')).setDataValidation(acc);
  reasonValidation_(sh, col);
  sh.getRange(L('Status') + '2:' + L('Status')).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['Active', 'Removed'], true).build());
  sh.getRange(L('Kind') + '2:' + L('Kind')).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['Pending', 'Completed'], true).build());
  sh.setColumnWidth(col['ID'], 120);
  sh.setColumnWidth(col['Reason'], 150);
  sh.setColumnWidth(col['Note'], 260);
}

/** Reason column dropdown in the sheet = standard reasons + custom ones. */
function reasonValidation_(sh, col) {
  const l = letter_(col['Reason']);
  sh.getRange(l + '2:' + l).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(uniq_(reasons_().concat(estateReasons_())), true).setAllowInvalid(false).build());
}

// ---------- reasons ----------

function reasonKey_(r) { return cleanReason_(r).toLowerCase(); }
function cleanReason_(r) { return String(r || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim(); }

/** Custom reasons from the "Reasons" tab, in the order added. Column C ("For") blank = everyday list, "Real Estate" = Real Estate list. */
function customReasons_(estate) {
  const s = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(REASONS_SHEET);
  if (!s || s.getLastRow() < 2) return [];
  return s.getRange(2, 1, s.getLastRow() - 1, 3).getValues()
    .filter(function (r) { return /real\s*estate/i.test(String(r[2])) === !!estate; })
    .map(function (r) { return cleanReason_(r[0]); })
    .filter(function (r) { return r; });
}

function uniq_(list) {
  const out = [], seen = {};
  list.forEach(function (r) {
    const k = reasonKey_(r);
    if (k && !seen[k]) { seen[k] = true; out.push(r); }
  });
  return out;
}

/** Standard reasons first, then custom ones, without duplicates. */
function reasons_() { return uniq_(REASONS.concat(customReasons_(false))); }

/** Reasons for entries to or from Real Estate: only ones typed on the website. */
function estateReasons_() { return uniq_(customReasons_(true)); }

function reasonSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let s = ss.getSheetByName(REASONS_SHEET);
  if (!s) {
    s = ss.insertSheet(REASONS_SHEET);
    s.getRange(1, 1, 1, 2).setValues([['Custom reason', 'Added At']])
      .setFontWeight('bold').setBackground('#123a30').setFontColor('#ffffff');
    s.setFrozenRows(1);
    s.setColumnWidth(1, 240);
    s.setColumnWidth(2, 160);
  }
  if (String(s.getRange(1, 3).getValue()) !== 'For') {
    s.getRange(1, 3).setValue('For').setFontWeight('bold').setBackground('#123a30').setFontColor('#ffffff');
    s.setColumnWidth(3, 120);
    s.getRange(1, 4).setValue('Reasons typed as "New" on the website. The 5 standard reasons are built in. For = "Real Estate" means the reason is offered only for entries to or from Real Estate. Delete a row here to stop offering that reason.');
  }
  return s;
}

function addReason_(r, estate) {
  const s = reasonSheet_();
  s.appendRow([r, new Date(), estate ? ESTATE_TAG : '']);
  s.getRange(s.getLastRow(), 1).setNumberFormat('@');
  s.getRange(s.getLastRow(), 2).setNumberFormat('dd mmm yyyy, hh:mm');
  const g = getSheet_();
  reasonValidation_(g.sh, g.col);
}

function buildSummary_(col) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let s = ss.getSheetByName('Summary');
  if (!s) s = ss.insertSheet('Summary');
  s.clear();
  const T = SHEET_NAME + '!';
  const c = function (name) { const l = letter_(col[name]); return T + l + ':' + l; };
  // only real money movements: not removed, not future, not pending/completed reminders
  const ok = c('Status') + ',"<>Removed",' + c('Date') + ',"<="&TODAY(),' + c('Kind') + ',"="';
  const rows = [['Account', 'Received', 'Given out', 'Balance']];
  ACCOUNTS.forEach(function (a, i) {
    const r = i + 2;
    rows.push([a,
      '=SUMIFS(' + c('Amount') + ',' + c('To') + ',A' + r + ',' + ok + ')',
      '=SUMIFS(' + c('Amount') + ',' + c('From') + ',A' + r + ',' + ok + ')',
      '=B' + r + '-C' + r]);
  });
  s.getRange(1, 1, rows.length, 4).setValues(rows);
  s.getRange(1, 1, 1, 4).setFontWeight('bold').setBackground('#123a30').setFontColor('#ffffff');
  s.getRange(2, 2, ACCOUNTS.length, 3).setNumberFormat(INR_FORMAT);
  s.getRange(ACCOUNTS.length + 3, 1).setValue('Counts only Active entries dated today or earlier, and not Pending/Completed reminders. "Balance" for Drawer = cash in drawer.');
  s.autoResizeColumns(1, 4);
}

// ---------- read / write ----------

function readAll_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const g = getSheet_(), sh = g.sh, col = g.col;
  const last = sh.getLastRow();
  if (last < 2) return [];
  const tz = ss.getSpreadsheetTimeZone();
  const vals = sh.getRange(2, 1, last - 1, sh.getLastColumn()).getValues();
  const v = function (r, name) { return col[name] ? r[col[name] - 1] : ''; };
  const out = [];
  vals.forEach(function (r, i) {
    const from = norm_(v(r, 'From'));
    const to = norm_(v(r, 'To'));
    const amount = num_(v(r, 'Amount'));
    if (!from && !to && !amount) return; // empty row
    let id = String(v(r, 'ID') || '').trim();
    if (!id) { // row typed by hand in the sheet: give it an ID
      id = newId_();
      sh.getRange(i + 2, col['ID']).setValue(id);
    }
    const iso = function (x) { return x instanceof Date ? x.toISOString() : ''; };
    out.push({
      id: id,
      date: dateStr_(v(r, 'Date'), tz),
      from: from,
      to: to,
      amount: amount,
      reason: String(v(r, 'Reason') || '').trim(),
      note: String(v(r, 'Note') || ''),
      addedAt: iso(v(r, 'Added At')),
      editedAt: iso(v(r, 'Edited At')),
      status: /^removed$/i.test(String(v(r, 'Status') || '').trim()) ? 'removed' : 'active',
      removedAt: iso(v(r, 'Removed At')),
      kind: String(v(r, 'Kind') || '').trim().toLowerCase(),
      completedAt: iso(v(r, 'Completed At')),
      row: i + 2,
    });
  });
  return out;
}

function clean_(t, pending) {
  const from = norm_(t.from);
  const to = norm_(t.to);
  const amount = num_(t.amount);
  const date = String(t.date || '');
  const estate = from === ESTATE || to === ESTATE; // Real Estate has its own reason list
  const typed = cleanReason_(t.reason);
  let reason = typed ? (estate ? estateReasons_() : reasons_()).filter(function (r) { return reasonKey_(r) === typed.toLowerCase(); })[0] : '';
  let isNew = false;
  if (typed && !reason && !pending) {
    if (typed.length > MAX_REASON) throw new Error('Keep the new reason under ' + MAX_REASON + ' letters');
    reason = typed;
    isNew = true;
  }
  if (ACCOUNTS.indexOf(from) < 0 || ACCOUNTS.indexOf(to) < 0) throw new Error('Pick valid From and To');
  if (from === to) throw new Error('From and To must be different');
  if (!(amount > 0)) throw new Error('Amount must be more than 0');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid date');
  if (!reason && !pending) throw new Error('Pick a reason');
  const tz = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
  const parsed = Utilities.parseDate(date, tz, 'yyyy-MM-dd');
  if (isNew) addReason_(reason, estate); // remembered for next time
  return {
    from: from, to: to, amount: amount, reason: reason || '',
    date: parsed,
    note: String(t.note || '').slice(0, 300),
  };
}

function findRow_(sh, col, id) {
  const last = sh.getLastRow();
  if (!id || last < 2) return 0;
  const ids = sh.getRange(2, col['ID'], last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 2;
  return 0;
}

function addTxn_(t) {
  const pending = t.kind === 'pending';
  const c = clean_(t, pending);
  const g = getSheet_(), sh = g.sh, col = g.col;
  const id = String(t.id || newId_()).slice(0, 40);
  if (findRow_(sh, col, id)) return; // ignore accidental double-submits
  const row = new Array(sh.getLastColumn()).fill('');
  const set = function (name, val) { if (col[name]) row[col[name] - 1] = val; };
  set('ID', id); set('Date', c.date); set('From', c.from); set('To', c.to); set('Amount', c.amount);
  set('Reason', c.reason); set('Note', c.note); set('Added At', new Date()); set('Status', 'Active');
  if (pending) set('Kind', 'Pending');
  sh.appendRow(row);
}

function editTxn_(t) {
  const g = getSheet_(), sh = g.sh, col = g.col;
  const r = findRow_(sh, col, t.id);
  if (!r) throw new Error('Entry not found');
  const kind = String(sh.getRange(r, col['Kind']).getValue() || '').trim();
  const c = clean_(t, kind !== '');
  const set = function (name, val) { if (col[name]) sh.getRange(r, col[name]).setValue(val); };
  set('Date', c.date); set('From', c.from); set('To', c.to); set('Amount', c.amount);
  set('Reason', c.reason); set('Note', c.note); set('Edited At', new Date());
}

function setKind_(id, kind) {
  const g = getSheet_(), sh = g.sh, col = g.col;
  const r = findRow_(sh, col, id);
  if (!r) throw new Error('Entry not found');
  if (!String(sh.getRange(r, col['Kind']).getValue() || '').trim()) throw new Error('Not a pending entry');
  sh.getRange(r, col['Kind']).setValue(kind);
  sh.getRange(r, col['Completed At']).setValue(kind === 'Completed' ? new Date() : '');
}

/** Deletes rows created by automated checks (remark starts with "[autotest]" or "AUTO TEST") and their test reasons. */
function purgeTests_() {
  const g = getSheet_(), sh = g.sh, col = g.col;
  const last = sh.getLastRow();
  if (last < 2) return;
  const notes = sh.getRange(2, col['Note'], last - 1, 1).getValues();
  for (let i = notes.length - 1; i >= 0; i--) {
    if (/^(\[autotest\]|AUTO TEST)/.test(String(notes[i][0]))) sh.deleteRow(i + 2);
  }
  const rs = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(REASONS_SHEET);
  if (rs && rs.getLastRow() >= 2) {
    const rv = rs.getRange(2, 1, rs.getLastRow() - 1, 1).getValues();
    let gone = false;
    for (let i = rv.length - 1; i >= 0; i--) {
      if (/^\[?autotest/i.test(String(rv[i][0]))) { rs.deleteRow(i + 2); gone = true; }
    }
    if (gone) reasonValidation_(sh, col);
  }
}

function setStatus_(id, status) {
  const g = getSheet_(), sh = g.sh, col = g.col;
  const r = findRow_(sh, col, id);
  if (!r) throw new Error('Entry not found');
  sh.getRange(r, col['Status']).setValue(status);
  sh.getRange(r, col['Removed At']).setValue(status === 'Removed' ? new Date() : '');
}

// ---------- helpers ----------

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
