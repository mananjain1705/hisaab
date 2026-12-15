/* Hisaab: household cash drawer.
 * Anyone can view. Adding, editing, reverting and major edits need the passcode.
 * Data lives in a Google Sheet (via Apps Script, see SETUP.md). Without
 * an API_URL in config.js it runs in demo mode (data kept in this browser). */
(() => {
  'use strict';

  // ---------- Constants ----------
  const CFG = window.HISAAB_CONFIG || {};
  const API = String(CFG.API_URL || '').trim();
  const MODE = API ? 'sheet' : 'local';
  const PEOPLE = ['MJ', 'YJ', 'NJ', 'RJ'];
  const ESTATE = 'REAL ESTATE'; // has its own list of reasons
  const ACCOUNTS = ['DRAWER', 'SCHOOL', ...PEOPLE, ESTATE];
  const REASONS = ['Household expenses', 'Unspecified', 'School', 'Transfer payment', 'Property'];
  const LABEL = { DRAWER: 'Drawer', SCHOOL: 'School', MJ: 'MJ', YJ: 'YJ', NJ: 'NJ', RJ: 'RJ', [ESTATE]: 'Real Estate' };
  const COLOR = { DRAWER: 'var(--c-drawer)', SCHOOL: 'var(--c-school)', MJ: 'var(--c-mj)', YJ: 'var(--c-yj)', NJ: 'var(--c-nj)', RJ: 'var(--c-rj)', [ESTATE]: 'var(--c-estate)' };
  const CACHE_KEY = 'hisaab.cache.v1';
  const LOCAL_KEY = 'hisaab.local.v1';
  const PASS_KEY = 'hisaab.pass';
  const URL_KEY = 'hisaab.sheetUrl';
  const LOCAL_PASS_HASH = 'uxp69gmkmo'; // demo mode only; the real check happens in Apps Script
  const NEED_API = 2; // Apps Script version that supports reasons + edits
  const NEED_PENDING = 3; // Apps Script version that supports pending entries
  const NEED_NEW_REASON = 4; // Apps Script version that remembers new reasons
  const NEED_ESTATE = 5; // Apps Script version that knows Real Estate
  const MAX_REASON = 40;
  const DATA_START = '2026-11'; // records start Nov 2026: never show months before this
  const TO_ACCOUNTS = ACCOUNTS.filter((a) => a !== 'SCHOOL'); // School never takes money directly
  const PAGE = 60;
  const BUILD = '20261215082603'; // stamped by tools/bump_version.py on every release

  // ---------- State ----------
  const state = {
    txns: [],
    loaded: false,
    lastSync: null,
    syncing: false,
    offline: false,
    apiV: MODE === 'local' ? NEED_ESTATE : 0,
    reasons: [], // custom reasons saved in the sheet's "Reasons" tab
    estateReasons: [], // reasons for entries to or from Real Estate (same tab, For = Real Estate)
    pass: sessionStorage.getItem(PASS_KEY) || '',
    sheetUrl: sessionStorage.getItem(URL_KEY) || '',
    filter: { acct: 'ALL', month: 'ALL', reason: 'ALL', q: '', showRemoved: false },
    limit: PAGE,
    busy: false,
  };

  // ---------- Helpers ----------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inrFmt = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2, minimumFractionDigits: 0 });
  const inr = (n) => inrFmt.format(Math.round((Number(n) || 0) * 100) / 100);
  const trim = (x) => (Math.round(x * 10) / 10).toString();
  const compact = (n) => {
    const a = Math.abs(n), s = n < 0 ? '-' : '';
    if (a >= 1e7) return s + '₹' + trim(a / 1e7) + 'Cr';
    if (a >= 1e5) return s + '₹' + trim(a / 1e5) + 'L';
    if (a >= 1e3) return s + '₹' + trim(a / 1e3) + 'k';
    return s + '₹' + Math.round(a);
  };
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => ymd(new Date());
  const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const fmtDate = (s, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => parseYmd(s).toLocaleDateString('en-IN', opts);
  const monthKey = (s) => s.slice(0, 7);
  const monthLabel = (k, long = true) => new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, 1).toLocaleDateString('en-IN', { month: long ? 'long' : 'short', year: long ? 'numeric' : undefined });
  const addMonths = (k, n) => { const d = new Date(+k.slice(0, 4), +k.slice(5, 7) - 1 + n, 1); return ymd(d).slice(0, 7); };
  const dayDiff = (a, b) => Math.round((parseYmd(a) - parseYmd(b)) / 864e5);
  const ago = (s) => {
    const d = dayDiff(today(), s);
    if (d === 0) return 'today';
    if (d === 1) return 'yesterday';
    if (d === -1) return 'tomorrow';
    if (d < 0) return `in ${-d} days`;
    if (d < 45) return `${d} days ago`;
    const m = Math.round(d / 30.4);
    return m < 12 ? `${m} months ago` : `${trim(d / 365)} years ago`;
  };
  const agoTime = (iso) => {
    if (!iso) return '';
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (isNaN(s)) return '';
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  };
  const newId = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const hash = (s) => {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) { const ch = s.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507); h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507); h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  };
  // Reads amounts the way people type them: 50,000 · 50000/- · ₹ 2,500.50 · 50k · 1.5L · 2 lakh · 1cr
  const parseAmount = (raw) => {
    let t = String(raw || '').toLowerCase().replace(/rs\.?|inr|₹|,|\s|\/-$/g, '');
    let mult = 1;
    const m = t.match(/^(-?[\d.]+)(k|thousand|l|lac|lakh|lakhs|cr|crore|crores)?$/);
    if (!m) return 0;
    if (m[2]) mult = m[2].startsWith('k') || m[2] === 'thousand' ? 1e3 : m[2].startsWith('c') ? 1e7 : 1e5;
    const v = parseFloat(m[1]) * mult;
    return isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : 0;
  };
  const cleanReason = (r) => String(r || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim();
  const reasonKey = (r) => cleanReason(r).toLowerCase();
  const isEstate = (t) => t.from === ESTATE || t.to === ESTATE;
  // standard reasons keep their spelling; a custom reason is kept as typed; blank = Unspecified
  const normReason = (r, estate = false) => {
    const k = reasonKey(r);
    if (!k) return 'Unspecified';
    if (estate) return state.estateReasons.find((x) => reasonKey(x) === k) || cleanReason(r);
    return REASONS.find((x) => x.toLowerCase() === k) || state.reasons.find((x) => reasonKey(x) === k) || cleanReason(r);
  };
  const sum = (a) => a.reduce((s, t) => s + t.amount, 0);
  const drawerEffect = (t) => (t.to === 'DRAWER' ? t.amount : 0) - (t.from === 'DRAWER' ? t.amount : 0);
  const acctTag = (a) => `<span class="acct"><span class="dot" style="--c:${COLOR[a] || 'var(--ink-3)'}"></span>${esc(LABEL[a] || a)}</span>`;
  // School → Drawer is income: it has no reason of its own
  const isSchoolIncome = (t) => t.from === 'SCHOOL' && t.to === 'DRAWER';
  // money taken out for School = someone took cash with reason "School" (or legacy rows sent straight to School)
  const isForSchool = (t) => t.from !== 'SCHOOL' && ((t.reason === 'School' && PEOPLE.includes(t.to)) || t.to === 'SCHOOL');
  // every reason to offer: standard ones, then custom ones saved in the sheet or already used
  const reasonList = (base, saved, estate) => {
    const out = [...base];
    const add = (r) => { r = cleanReason(r); if (r && !out.some((x) => reasonKey(x) === r.toLowerCase())) out.push(r); };
    saved.forEach(add);
    state.txns.forEach((t) => { if (!t.kind && !isSchoolIncome(t) && isEstate(t) === estate) add(t.reason); });
    return out;
  };
  const allReasons = () => reasonList(REASONS, state.reasons, false);
  // Real Estate has its own list: only reasons typed for it (e.g. "Sector 23 house 2nd Floor")
  const estateReasons = () => reasonList([], state.estateReasons, true);
  const everyReason = () => { const a = allReasons(); return [...a, ...estateReasons().filter((r) => !a.includes(r))]; };
  const reasonLabel = (t) => (t.kind ? 'Pending repayment' : isSchoolIncome(t) ? 'School income' : t.reason);
  // pending/completed entries are reminders that the Drawer owes someone: never counted in totals
  const isReal = (t) => t.status !== 'removed' && !t.kind;
  const kindBadge = (t) => (t.kind === 'pending' ? ' <span class="badge pend">Pending</span>' : t.kind === 'completed' ? ' <span class="badge done">Completed</span>' : '');
  const reasonTag = (t) => `<span class="badge reason ${isSchoolIncome(t) ? 'income' : ''}">${esc(reasonLabel(t))}</span>`;
  // months to show: last `n` months, but never before DATA_START
  const monthWindow = (curM, n = 6) => {
    const out = [];
    for (let i = n - 1; i >= 0; i--) { const k = addMonths(curM, -i); if (k >= DATA_START) out.push(k); }
    return out;
  };
  const flowHtml = (t, extra = '') => `<div class="r-flow">${acctTag(t.from)}<span class="arrow">→</span>${acctTag(t.to)}${extra}</div>`;

  function normTxn(t) {
    if (!t) return null;
    const from = String(t.from || '').trim().toUpperCase();
    const to = String(t.to || '').trim().toUpperCase();
    const amount = Number(t.amount) || 0;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(t.date) ? t.date : '';
    if (!from || !to || !date) return null;
    return {
      id: String(t.id || newId()), date, from, to, amount,
      reason: normReason(t.reason, from === ESTATE || to === ESTATE), note: String(t.note || ''),
      addedAt: t.addedAt || '', editedAt: t.editedAt || '', row: Number(t.row) || 0,
      status: t.status === 'removed' ? 'removed' : 'active', removedAt: t.removedAt || '',
      kind: t.kind === 'pending' || t.kind === 'completed' ? t.kind : '', completedAt: t.completedAt || '',
    };
  }
  // chronological: by date, then time added, then sheet row
  const chrono = (a, b) => a.date.localeCompare(b.date) || String(a.addedAt).localeCompare(String(b.addedAt)) || a.row - b.row;
  // most recently entered first
  const byEntry = (a, b) => String(b.addedAt).localeCompare(String(a.addedAt)) || b.row - a.row || b.date.localeCompare(a.date);

  // ---------- Data I/O ----------
  function readCache() {
    try {
      const c = JSON.parse(localStorage.getItem(MODE === 'local' ? LOCAL_KEY : CACHE_KEY) || 'null');
      if (c && Array.isArray(c.txns)) return c;
    } catch (e) { /* ignore */ }
    return null;
  }
  function writeCache() {
    localStorage.setItem(MODE === 'local' ? LOCAL_KEY : CACHE_KEY, JSON.stringify({ txns: state.txns, reasons: state.reasons, estateReasons: state.estateReasons, at: new Date().toISOString(), v: state.apiV }));
  }
  function applyData(data) {
    if (MODE === 'sheet' && data.v !== undefined) state.apiV = Number(data.v) || 1;
    else if (MODE === 'sheet' && !state.apiV) state.apiV = 1;
    if (Array.isArray(data.reasons)) state.reasons = data.reasons.map(cleanReason).filter(Boolean);
    if (Array.isArray(data.estateReasons)) state.estateReasons = data.estateReasons.map(cleanReason).filter(Boolean);
    state.txns = (data.txns || []).map(normTxn).filter(Boolean);
    state.loaded = true;
    state.lastSync = new Date();
    state.offline = false;
    writeCache();
    render();
  }

  async function load({ silent = false } = {}) {
    if (MODE === 'local') {
      const c = readCache();
      state.reasons = c && Array.isArray(c.reasons) ? c.reasons : [];
      state.estateReasons = c && Array.isArray(c.estateReasons) ? c.estateReasons : [];
      state.txns = c ? c.txns.map(normTxn).filter(Boolean) : [];
      state.loaded = true; state.lastSync = new Date();
      render();
      return;
    }
    if (state.syncing) return;
    state.syncing = true; renderSync();
    try {
      const res = await fetch(API + (API.includes('?') ? '&' : '?') + '_=' + Date.now(), { redirect: 'follow' });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Could not load');
      state.syncing = false;
      if (data.v === undefined) data.v = 1;
      applyData(data);
    } catch (e) {
      state.syncing = false; state.offline = true;
      renderSync();
      if (!silent) toast('Could not reach the Google Sheet. Showing the last saved copy.', { error: true });
    }
  }

  async function post(action, payload = {}) {
    if (MODE === 'local') return localPost(action, payload);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    let data;
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, pass: payload.pass || state.pass, ...payload }),
        redirect: 'follow',
        signal: ctrl.signal,
      });
      const text = await res.text();
      try { data = JSON.parse(text); } catch (e) { throw new Error('Google Sheets sent an unexpected reply. Nothing may have been saved. Please try again.'); }
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Google Sheets took too long to answer. Check your internet and tap Save again (it will not be saved twice).');
      if (e instanceof TypeError) throw new Error('Could not reach Google Sheets. Check your internet and tap Save again (it will not be saved twice).');
      throw e;
    } finally { clearTimeout(timer); }
    if (data.v === undefined) data.v = 1;
    state.apiV = Number(data.v) || 1;
    if (!data.ok) {
      if (data.code === 'BAD_PASS') lock(true);
      throw new Error(data.error || 'Something went wrong');
    }
    if (Array.isArray(data.txns)) applyData(data);
    return data;
  }

  function localPost(action, p) {
    const pass = p.pass || state.pass;
    if (hash('hisaab:' + pass) !== LOCAL_PASS_HASH) { lock(true); throw new Error('Wrong passcode'); }
    if (action === 'verify') return { ok: true };
    const list = state.txns.slice();
    const find = (id) => { const t = list.find((x) => x.id === id); if (!t) throw new Error('Entry not found'); return t; };
    const remember = (t) => {
      const r = cleanReason(t.reason), est = isEstate(t);
      if (r && !(est ? estateReasons() : allReasons()).some((x) => reasonKey(x) === r.toLowerCase())) (est ? state.estateReasons : state.reasons).push(r);
    };
    if ((action === 'add' || action === 'edit') && p.txn && !p.txn.kind) remember(p.txn);
    if (action === 'add') {
      list.push(normTxn({ ...p.txn, addedAt: new Date().toISOString(), row: list.length + 2, status: 'active' }));
    } else if (action === 'edit') {
      const t = find(p.txn.id);
      Object.assign(t, normTxn({ ...t, ...p.txn }), { editedAt: new Date().toISOString() });
    } else if (action === 'complete' || action === 'reopen') {
      const t = find(p.id);
      t.kind = action === 'complete' ? 'completed' : 'pending';
      t.completedAt = action === 'complete' ? new Date().toISOString() : '';
    } else if (action === 'remove' || action === 'restore') {
      const t = find(p.id);
      t.status = action === 'remove' ? 'removed' : 'active';
      t.removedAt = action === 'remove' ? new Date().toISOString() : '';
    }
    applyData({ txns: list });
    return { ok: true };
  }

  // ---------- Calculations ----------
  function compute() {
    const T = today();
    const curM = monthKey(T);
    const active = state.txns.filter(isReal).sort(chrono);
    const pending = state.txns.filter((t) => t.status !== 'removed' && t.kind === 'pending').sort(chrono);
    const completed = state.txns.filter((t) => t.status !== 'removed' && t.kind === 'completed')
      .sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)));
    const pendingBy = {};
    for (const t of pending) pendingBy[t.to] = (pendingBy[t.to] || 0) + t.amount;
    const past = active.filter((t) => t.date <= T);
    const future = active.filter((t) => t.date > T);

    const running = {};
    let bal = 0;
    for (const t of active) { bal += drawerEffect(t); running[t.id] = bal; }
    let drawer = 0, inM = 0, outM = 0;
    for (const t of past) {
      const m = monthKey(t.date) === curM;
      drawer += drawerEffect(t);
      if (t.to === 'DRAWER' && m) inM += t.amount;
      if (t.from === 'DRAWER' && m) outM += t.amount;
    }
    const futureNet = future.reduce((s, t) => s + drawerEffect(t), 0);

    const people = {};
    for (const p of PEOPLE) {
      const recv = past.filter((t) => t.to === p);
      const gave = past.filter((t) => t.from === p);
      const fromDrawer = recv.filter((t) => t.from === 'DRAWER');
      const inMonth = (a) => a.filter((t) => monthKey(t.date) === curM);
      const dates = [...new Set(fromDrawer.map((t) => t.date))].sort();
      const gaps = [];
      for (let i = Math.max(1, dates.length - 6); i < dates.length; i++) gaps.push(dayDiff(dates[i], dates[i - 1]));
      const byReason = {};
      for (const t of recv) byReason[t.reason] = (byReason[t.reason] || 0) + t.amount;
      const top = Object.entries(byReason).sort((a, b) => b[1] - a[1])[0];
      people[p] = {
        month: sum(inMonth(recv)),
        monthCount: inMonth(recv).length,
        received: sum(recv),
        given: sum(gave),
        net: sum(recv) - sum(gave),
        last: recv[recv.length - 1] || null,
        every: gaps.length >= 2 ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null,
        top: top ? top[0] : null,
      };
    }

    const school = { in: 0, out: 0, inM: 0, outM: 0, recent: [] };
    for (const t of past) {
      const m = monthKey(t.date) === curM;
      if (t.from === 'SCHOOL') { school.in += t.amount; if (m) school.inM += t.amount; }
      if (t.to === 'SCHOOL') { school.out += t.amount; if (m) school.outM += t.amount; }
    }
    // incoming from School vs money taken out for School, month by month (since DATA_START)
    const since = past.filter((t) => t.date >= DATA_START + '-01'); // nothing before records began
    const schoolIn = since.filter((t) => t.from === 'SCHOOL');
    const forSchool = since.filter(isForSchool);
    school.in = sum(schoolIn);
    school.out = sum(forSchool);
    school.outM = sum(forSchool.filter((t) => monthKey(t.date) === curM));
    school.months = monthWindow(curM).map((k) => {
      const ins = schoolIn.filter((t) => monthKey(t.date) === k);
      const outs = forSchool.filter((t) => monthKey(t.date) === k);
      return { key: k, in: sum(ins), count: ins.length, out: sum(outs), outCount: outs.length };
    });
    const prevK = addMonths(curM, -1);
    school.lastM = prevK >= DATA_START ? sum(schoolIn.filter((t) => monthKey(t.date) === prevK)) : null;
    const full = school.months.filter((m) => m.key < curM); // completed months only
    school.avg = full.length ? sum(full.map((m) => ({ amount: m.in }))) / full.length : null;
    school.countM = schoolIn.filter((t) => monthKey(t.date) === curM).length;
    school.lastIn = schoolIn[schoolIn.length - 1] || null;
    school.recentIn = schoolIn.slice(-6).reverse();
    school.recentOut = forSchool.slice(-6).reverse();
    school.outBy = PEOPLE.map((p) => ({ p, amt: sum(forSchool.filter((t) => t.to === p)) })).filter((x) => x.amt > 0);
    school.schedM = sum(future.filter((t) => t.from === 'SCHOOL' && monthKey(t.date) === curM));

    // last 6 months of cash taken from the drawer, per person
    const months = monthWindow(curM).map((key) => ({ key, vals: Object.fromEntries(PEOPLE.map((p) => [p, 0])), total: 0 }));
    const mIdx = Object.fromEntries(months.map((m, i) => [m.key, i]));
    for (const t of past) {
      if (t.from !== 'DRAWER' || !PEOPLE.includes(t.to)) continue;
      const i = mIdx[monthKey(t.date)];
      if (i === undefined) continue;
      months[i].vals[t.to] += t.amount;
      months[i].total += t.amount;
    }

    const lastAdded = state.txns.filter(isReal).sort(byEntry)[0] || null;
    return { T, curM, pending, completed, pendingBy, pendingTotal: sum(pending), drawer, inM, outM, futureNet, future, past, running, people, school, months, lastAdded };
  }

  // ---------- Rendering ----------
  let C = null;
  function render() {
    C = compute();
    renderSync();
    renderBanner();
    renderHero();
    renderSchoolBig();
    renderPeople();
    renderSchool();
    renderChart();
    renderSide();
    renderLedger();
    renderPending();
  }

  function renderSync() {
    const dot = $('#syncDot'), txt = $('#syncText'), btn = $('#refreshBtn');
    btn.classList.toggle('spin', state.syncing);
    dot.className = 'sync-dot';
    if (MODE === 'local') { dot.classList.add('err'); txt.textContent = 'Demo mode'; btn.hidden = true; return; }
    if (state.syncing) { dot.classList.add('busy'); txt.textContent = 'Syncing…'; return; }
    if (state.offline) { dot.classList.add('err'); txt.textContent = 'Offline · saved copy'; return; }
    if (state.lastSync) { dot.classList.add('ok'); txt.textContent = 'Live · ' + agoTime(state.lastSync.toISOString()); }
  }

  function renderBanner() {
    const b = $('#banner');
    if (MODE === 'local') {
      b.hidden = false;
      b.innerHTML = '<b>Demo mode:</b> not connected to Google Sheets yet, so entries are saved only in this browser. Follow <b>SETUP.md</b> to connect it.';
    } else if (state.apiV && state.apiV < NEED_API) {
      b.hidden = false;
      b.innerHTML = '<b>One step left:</b> update the Google Apps Script (SETUP.md → “Updating the script”) so reasons and edits can be saved.';
    } else b.hidden = true;
  }

  function renderHero() {
    const el = $('#drawerBal');
    el.textContent = state.loaded ? inr(C.drawer) : '—';
    el.classList.toggle('short', C.drawer < 0);
    let sub = C.drawer < 0 ? 'Drawer is short. More cash has gone out than came in.' : `As of ${fmtDate(C.T)}`;
    if (C.future.length) sub += ` · ${inr(C.drawer + C.futureNet)} after ${C.future.length} scheduled`;
    $('#drawerSub').textContent = sub;
    const pn = $('#pendingNote');
    if (C.pendingTotal > 0) {
      pn.hidden = false;
      const who = Object.entries(C.pendingBy).map(([p, a]) => `${LABEL[p] || p} ${compact(a)}`).join(', ');
      pn.innerHTML = `<b>${inr(C.pendingTotal)}</b> still to be paid back (${esc(who)}). Until then the Drawer physically holds <b>${inr(C.drawer + C.pendingTotal)}</b>. <a href="#pendingSec">See pending</a>`;
    } else pn.hidden = true;
    $('#inMonth').textContent = inr(C.inM);
    $('#outMonth').textContent = inr(C.outM);
    $('#lastEntry').textContent = C.lastAdded ? `${LABEL[C.lastAdded.from]} → ${LABEL[C.lastAdded.to]} ${compact(C.lastAdded.amount)}` : 'No entries yet';
  }

  function renderSchoolBig() {
    const s = C.school;
    const max = Math.max(s.inM, s.lastM || 0, s.avg || 0, 1);
    const bar = (label, v, cls = '') => `<div class="sb-row ${cls}"><span>${label}</span><div class="sb-track"><i style="width:${Math.max(v > 0 ? 2 : 0, (v / max) * 100)}%"></i></div><b>${compact(v)}</b></div>`;
    const foot = s.countM
      ? `${s.countM} entr${s.countM === 1 ? 'y' : 'ies'} this month`
      : s.lastIn ? `Nothing yet this month · last came ${ago(s.lastIn.date)}` : 'Nothing received from School yet';
    $('#schoolBig').innerHTML = `
      <span class="eyebrow">Incoming from School · ${monthLabel(C.curM, false)}</span>
      <div class="sb-amt">${inr(s.inM)}</div>
      <div class="sb-foot">${esc(foot)}${s.schedM ? ` · ${inr(s.schedM)} more scheduled` : ''}</div>
      <div class="sb-bars">
        ${bar('This month', s.inM, 'now')}
        ${s.lastM !== null ? bar('Last month', s.lastM) : ''}
        ${s.avg !== null && s.months.length > 2 ? bar('Avg / month', s.avg) : ''}
      </div>`;
  }

  function renderSchool() {
    const s = C.school;
    const startLbl = monthLabel(DATA_START);
    const kpi = (label, val, sub, cls = '') => `<div class="sc-kpi ${cls}"><span>${label}</span><b>${val}</b><small>${sub}</small></div>`;
    const lastInTxt = s.lastIn ? `last came ${ago(s.lastIn.date)}` : 'nothing received yet';
    const rowsDesc = s.months.slice().reverse();
    const li = (t, who) => `<li><span>${fmtDate(t.date, { day: 'numeric', month: 'short' })}${who ? ' · ' + esc(PEOPLE.includes(t.to) ? LABEL[t.to] : `${LABEL[t.from]} → ${LABEL[t.to]}`) : ''}${t.note ? ' · ' + esc(t.note) : ''}</span><b>${inr(t.amount)}</b></li>`;
    $('#schoolSec').innerHTML = `
      <div class="card-head">
        <div class="mini-title" style="margin:0"><span class="avatar" style="background:var(--c-school)">S</span>
          <div><h2>School</h2><span class="muted">Money coming in from School, month by month · records since ${startLbl}</span></div></div>
      </div>
      <div class="sc-kpis">
        ${kpi(`Received in ${monthLabel(C.curM, false)}`, inr(s.inM), `${s.countM} entr${s.countM === 1 ? 'y' : 'ies'} · ${lastInTxt}${s.schedM ? ` · ${inr(s.schedM)} scheduled` : ''}`, 'main')}
        ${s.lastM !== null ? kpi(`Received in ${monthLabel(addMonths(C.curM, -1), false)}`, inr(s.lastM), 'last month') : ''}
        ${kpi('Total received', inr(s.in), `since ${startLbl}${s.avg !== null ? ` · avg ${compact(s.avg)}/month` : ''}`)}
        ${kpi('Taken out for School', inr(s.out), `${inr(s.outM)} this month · by family, reason “School”`)}
      </div>
      <div class="sc-grid">
        <div>
          <div class="sc-sub">Incoming by month</div>
          <div class="chart" id="schoolChart"></div>
        </div>
        <div class="sc-table-wrap">
          <table class="sc-table">
            <thead><tr><th>Month</th><th>Received</th><th class="c-n">Entries</th><th>For School</th></tr></thead>
            <tbody>${rowsDesc.map((m) => `<tr class="${m.key === C.curM ? 'cur' : ''}"><td>${new Date(+m.key.slice(0, 4), +m.key.slice(5, 7) - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })}${m.key === C.curM ? ' <span class="badge">so far</span>' : ''}</td><td><b>${inr(m.in)}</b></td><td class="c-n">${m.count}</td><td>${inr(m.out)}</td></tr>`).join('')}</tbody>
            <tfoot><tr><td>Total</td><td><b>${inr(sum(s.months.map((m) => ({ amount: m.in }))))}</b></td><td class="c-n">${s.months.reduce((a, m) => a + m.count, 0)}</td><td>${inr(sum(s.months.map((m) => ({ amount: m.out }))))}</td></tr></tfoot>
          </table>
        </div>
      </div>
      <div class="sc-lists">
        <div>
          <div class="sc-sub">Recent incoming</div>
          ${s.recentIn.length ? `<ul class="mini-list">${s.recentIn.map((t) => li(t)).join('')}</ul>` : '<div class="empty small">Nothing received from School yet.</div>'}
        </div>
        <div>
          <div class="sc-sub">Taken out for School${s.outBy.length ? ' · ' + s.outBy.map((x) => `<span class="acct"><span class="dot" style="--c:${COLOR[x.p]}"></span>${x.p} ${compact(x.amt)}</span>`).join(' ') : ''}</div>
          ${s.recentOut.length ? `<ul class="mini-list">${s.recentOut.map((t) => li(t, true)).join('')}</ul>` : '<div class="empty small">No cash taken out for School yet.</div>'}
        </div>
      </div>`;
    renderSchoolChart();
  }

  function renderSchoolChart() {
    const el = $('#schoolChart');
    if (!el) return;
    const months = C.school.months;
    if (!months.some((m) => m.in > 0)) {
      el.innerHTML = '<div class="chart-empty">No money received from School yet.<br>Each month will show up here as a bar.</div>';
      return;
    }
    const W = Math.max(280, el.clientWidth || 520), H = 230;
    const P = { l: 46, r: 6, t: 26, b: 28 };
    const pw = W - P.l - P.r, ph = H - P.t - P.b;
    const max = niceMax(Math.max(...months.map((m) => m.in)));
    const y = (v) => P.t + ph - (v / max) * ph;
    const slot = pw / months.length;
    const bw = Math.min(64, slot * 0.56);
    let svg = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Money received from School each month">`;
    svg += '<g class="grid axis">';
    for (const f of [0, 0.5, 1]) {
      const yy = Math.round(y(max * f)) + 0.5;
      svg += `<line x1="${P.l}" x2="${W - P.r}" y1="${yy}" y2="${yy}"/><text x="${P.l - 8}" y="${yy + 4}" text-anchor="end">${compact(max * f)}</text>`;
    }
    svg += '</g>';
    months.forEach((m, i) => {
      const cx = P.l + slot * i + slot / 2, x = cx - bw / 2;
      if (m.in > 0) {
        const yt = y(m.in), h = Math.max(1, P.t + ph - yt), r = Math.min(4, h / 2);
        svg += `<path fill="var(--c-school)" ${m.key === C.curM ? '' : 'fill-opacity=".78"'} d="M${x},${yt + h} V${yt + r} Q${x},${yt} ${x + r},${yt} H${x + bw - r} Q${x + bw},${yt} ${x + bw},${yt + r} V${yt + h} Z"/>`;
        svg += `<text class="total" x="${cx}" y="${yt - 7}" text-anchor="middle">${compact(m.in)}</text>`;
      }
      svg += `<g class="axis"><text x="${cx}" y="${H - 8}" text-anchor="middle" ${m.key === C.curM ? 'font-weight="600"' : ''}>${monthLabel(m.key, false)}</text></g>`;
      svg += `<rect class="col-hit" data-si="${i}" x="${P.l + slot * i}" y="${P.t - 18}" width="${slot}" height="${ph + 18}" rx="8"/>`;
    });
    el.innerHTML = svg + '</svg>';
  }

  function showSchoolTip(i, evt) {
    const m = C.school.months[i];
    const tip = $('#tooltip');
    tip.innerHTML = `<div class="t-h">${monthLabel(m.key)}${m.key === C.curM ? ' (so far)' : ''}</div>
      <div class="t-r"><span><i class="dot" style="--c:var(--c-school)"></i>Received</span><b>${inr(m.in)}</b></div>
      <div class="t-r"><span>Entries</span><b>${m.count}</b></div>
      <div class="t-r t-tot"><span>Out for School</span><b>${inr(m.out)}</b></div>`;
    placeTip(tip, evt);
  }

  function placeTip(tip, evt) {
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let x = evt.clientX + 14, yy = evt.clientY - r.height / 2;
    if (x + r.width > innerWidth - 8) x = evt.clientX - r.width - 14;
    yy = Math.max(8, Math.min(innerHeight - r.height - 8, yy));
    tip.style.left = x + 'px'; tip.style.top = yy + 'px';
  }

  function renderPending() {
    const el = $('#pendingSec');
    const pend = C.pending.slice().reverse(), done = C.completed.slice(0, 5);
    const item = (t, isDone) => `<div class="pend-item ${isDone ? 'done' : ''}">
        <div class="info">
          <div class="r-flow">${acctTag(t.from)}<span class="arrow">owes</span>${acctTag(t.to)}</div>
          <small>Since ${fmtDate(t.date)}${!isDone ? ` · ${esc(ago(t.date))}` : t.completedAt ? ` · settled ${esc(agoTime(t.completedAt))}` : ''}${t.note ? ' · ' + esc(t.note) : ''}</small>
        </div>
        <b class="amt">${inr(t.amount)}</b>
        ${isDone ? `<button class="btn small ghost" data-reopen="${esc(t.id)}">Undo</button>` : `<button class="btn small primary" data-complete="${esc(t.id)}">Mark completed</button>`}
      </div>`;
    el.innerHTML = `
      <div class="card-head">
        <div><h2>Pending repayments</h2><span class="muted">When someone paid on the Drawer's behalf. Reminders only, not counted in any total.</span></div>
        ${C.pendingTotal ? `<div class="pend-total"><span>Still owed</span><b>${inr(C.pendingTotal)}</b></div>` : ''}
      </div>
      ${pend.length ? `<div class="pend-list">${pend.map((t) => item(t, false)).join('')}</div>` : '<div class="empty small">Nothing pending. Everyone has been paid back.</div>'}
      ${done.length ? `<div class="rm-sub">Recently completed</div><div class="pend-list">${done.map((t) => item(t, true)).join('')}</div>` : ''}`;
  }

  async function settle(btn, action, id) {
    const run = async () => {
      const t = state.txns.find((x) => x.id === id);
      if (MODE === 'sheet' && state.apiV && state.apiV < NEED_PENDING) return toast('The Google Apps Script needs updating first.', { error: true });
      try {
        if ((await withBusy(btn && btn.isConnected ? btn : null, '', () => post(action, { id }))) === BUSY) return;
        if (action === 'complete') toast(`Completed: ${LABEL[t.to]} paid back ${inr(t.amount)}`, { action: 'Undo', onAction: () => settle(null, 'reopen', id) });
        else toast('Moved back to pending');
      } catch (err) { toast(err.message, { error: true }); }
    };
    if (!state.pass) return askPasscode(() => { closeModal(); run(); });
    run();
  }

  function renderPeople() {
    $('#people').innerHTML = PEOPLE.map((p) => {
      const d = C.people[p];
      const last = d.last
        ? `<div>Last got <b>${inr(d.last.amount)}</b> · ${esc(ago(d.last.date))}</div>`
        : '<div>Nothing taken yet</div>';
      const top = d.top ? `<div>Mostly for <b>${esc(d.top)}</b></div>` : '';
      const every = d.every ? `<div>Usually tops up every <b>~${d.every} days</b></div>` : '';
      return `<button class="person" data-person="${p}" style="--c:${COLOR[p]}">
        <div class="p-top"><span class="avatar">${p}</span><span class="p-label">This month</span></div>
        <div class="p-amt">${inr(d.month)}</div>
        <div class="p-sub">${d.monthCount ? `${d.monthCount} time${d.monthCount > 1 ? 's' : ''} this month` : 'None this month'} · all time ${compact(d.net)}</div>
        <div class="p-meta">${last}${top}${every}</div>
        <span class="p-open">Details ›</span>
      </button>`;
    }).join('');
  }

  function niceMax(v) {
    if (v <= 0) return 1000;
    const p = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }

  function renderChart() {
    $('#legend').innerHTML = PEOPLE.map((p) => `<span><i class="dot" style="--c:${COLOR[p]}"></i>${p}</span>`).join('');
    const el = $('#chart');
    const months = C.months;
    $('#chartSub').textContent = months.length >= 6 ? 'Last 6 months, by person' : `Since ${monthLabel(DATA_START)}, by person`;
    if (!months.some((m) => m.total > 0)) {
      el.innerHTML = '<div class="chart-empty">No cash taken from the Drawer yet.<br>Entries will show up here as bars.</div>';
      return;
    }
    const W = Math.max(300, el.clientWidth || 600), H = 240;
    const P = { l: 46, r: 6, t: 24, b: 28 };
    const pw = W - P.l - P.r, ph = H - P.t - P.b;
    const max = niceMax(Math.max(...months.map((m) => m.total)));
    const y = (v) => P.t + ph - (v / max) * ph;
    const slot = pw / months.length;
    const bw = Math.min(46, slot * 0.56);
    const GAP = 2, R = 4;
    let svg = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Monthly cash taken from drawer by person">`;
    svg += '<g class="grid axis">';
    for (const f of [0, 0.5, 1]) {
      const yy = Math.round(y(max * f)) + 0.5;
      svg += `<line x1="${P.l}" x2="${W - P.r}" y1="${yy}" y2="${yy}"/><text x="${P.l - 8}" y="${yy + 4}" text-anchor="end">${compact(max * f)}</text>`;
    }
    svg += '</g>';
    months.forEach((m, i) => {
      const cx = P.l + slot * i + slot / 2;
      const x = cx - bw / 2;
      const segs = PEOPLE.filter((p) => m.vals[p] > 0);
      let acc = 0;
      segs.forEach((p, j) => {
        const v = m.vals[p];
        const yTop = y(acc + v), yBot = y(acc);
        acc += v;
        const top = j === segs.length - 1;
        let h = yBot - yTop - (top ? 0 : GAP);
        if (h < 1) h = 1;
        if (top) {
          const r = Math.min(R, h / 2, bw / 2);
          svg += `<path fill="${COLOR[p]}" d="M${x},${yTop + h} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + bw - r} Q${x + bw},${yTop} ${x + bw},${yTop + r} V${yTop + h} Z"/>`;
        } else {
          svg += `<rect fill="${COLOR[p]}" x="${x}" y="${yTop + GAP}" width="${bw}" height="${h}"/>`;
        }
      });
      if (m.total > 0) svg += `<text class="total" x="${cx}" y="${y(m.total) - 7}" text-anchor="middle">${compact(m.total)}</text>`;
      svg += `<g class="axis"><text x="${cx}" y="${H - 8}" text-anchor="middle">${monthLabel(m.key, false)}</text></g>`;
      svg += `<rect class="col-hit" data-i="${i}" x="${P.l + slot * i}" y="${P.t - 18}" width="${slot}" height="${ph + 18}" rx="8"/>`;
    });
    svg += '</svg>';
    el.innerHTML = svg;
  }

  function showChartTip(i, evt) {
    const m = C.months[i];
    const tip = $('#tooltip');
    tip.innerHTML = `<div class="t-h">${monthLabel(m.key)}</div>` +
      PEOPLE.map((p) => `<div class="t-r"><span><i class="dot" style="--c:${COLOR[p]}"></i>${p}</span><b>${inr(m.vals[p])}</b></div>`).join('') +
      `<div class="t-r t-tot"><span>Total</span><b>${inr(m.total)}</b></div>`;
    placeTip(tip, evt);
  }

  function renderSide() {
    const up = $('#upcomingCard');
    if (C.future.length) {
      up.hidden = false;
      $('#chartRow').classList.remove('solo');
      up.innerHTML = `<div class="mini-title"><div><h2>Scheduled</h2><span class="muted">Future-dated entries, not yet counted in the balance</span></div></div>
        <ul class="mini-list">${C.future.slice(0, 6).map((t) => `<li><span>${fmtDate(t.date, { day: 'numeric', month: 'short' })} · ${esc(LABEL[t.from])} → ${esc(LABEL[t.to])}</span><b>${inr(t.amount)}</b></li>`).join('')}</ul>`;
    } else { up.hidden = true; $('#chartRow').classList.add('solo'); }
  }

  function filtered() {
    const f = state.filter, q = f.q.trim().toLowerCase();
    return state.txns.filter((t) => {
      if (t.kind) return false; // pending reminders live in their own section
      if (!f.showRemoved && t.status === 'removed') return false;
      if (f.acct !== 'ALL' && t.from !== f.acct && t.to !== f.acct) return false;
      if (f.month !== 'ALL' && monthKey(t.date) !== f.month) return false;
      if (f.reason !== 'ALL' && reasonLabel(t) !== f.reason) return false;
      if (q && !(`${t.note} ${reasonLabel(t)} ${LABEL[t.from]} ${LABEL[t.to]} ${t.amount}`.toLowerCase().includes(q))) return false;
      return true;
    }).sort((a, b) => -chrono(a, b));
  }

  // `who`: show +/− from that person's side (person view); default is the Drawer's side
  function txnRow(t, { showBal = true, who = 'DRAWER' } = {}) {
    const into = t.to === who, outof = t.from === who;
    const sign = into ? '+' : outof ? '−' : '';
    const removed = t.status === 'removed';
    const balLine = showBal && (into || outof) && !removed && C.running[t.id] !== undefined ? `<span class="r-bal">Drawer ${inr(C.running[t.id])}</span>` : '';
    const badges = ' ' + reasonTag(t) + (removed ? ' <span class="badge">Reverted</span>' : '') + (t.date > C.T && !removed ? ' <span class="badge sched">Scheduled</span>' : '');
    const d = parseYmd(t.date);
    return `<div class="row ${removed ? 'removed' : ''}">
      <div class="r-date"><b>${d.getDate()}</b>${d.toLocaleDateString('en-IN', { month: 'short' })}${showBal ? '' : ` ’${String(d.getFullYear()).slice(2)}`}</div>
      <div>${flowHtml(t, badges)}${t.note ? `<div class="r-note">${esc(t.note)}</div>` : ''}</div>
      <div class="r-amt ${into ? 'in' : 'out'}">${sign}${inr(t.amount)}${balLine}</div>
    </div>`;
  }

  function renderLedger() {
    $('#acctChips').innerHTML = ['ALL', ...ACCOUNTS].map((a) =>
      `<button class="chip ${state.filter.acct === a ? 'on' : ''}" data-acct="${a}">${a === 'ALL' ? 'All' : `<i class="dot" style="--c:${COLOR[a]}"></i>${LABEL[a]}`}</button>`).join('');
    const ms = [...new Set(state.txns.filter((t) => !t.kind).map((t) => monthKey(t.date)))].sort().reverse();
    const sel = $('#monthSel');
    if (state.filter.month !== 'ALL' && !ms.includes(state.filter.month)) state.filter.month = 'ALL';
    sel.innerHTML = `<option value="ALL">All months</option>` + ms.map((m) => `<option value="${m}">${monthLabel(m)}</option>`).join('');
    sel.value = state.filter.month;
    const rs = $('#reasonSel');
    rs.innerHTML = `<option value="ALL">All reasons</option>` + [...everyReason(), 'School income'].map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('');
    rs.value = state.filter.reason;

    const list = filtered();
    const activeCount = state.txns.filter(isReal).length;
    $('#ledgerCount').textContent = `${activeCount} entr${activeCount === 1 ? 'y' : 'ies'}` + (list.length !== activeCount ? ` · ${list.length} shown` : '');
    const box = $('#ledgerList');
    if (!state.loaded) { box.innerHTML = '<div class="empty">Loading…</div>'; return; }
    if (!list.length) {
      box.innerHTML = `<div class="empty">${activeCount ? 'No entries match these filters.' : 'No entries yet. Tap <b>Edit</b> at the bottom right to add the first one.'}</div>`;
      $('#moreBtn').hidden = true;
      return;
    }
    const shown = list.slice(0, state.limit);
    let html = '', cur = '';
    for (const t of shown) {
      const mk = monthKey(t.date);
      if (mk !== cur) {
        cur = mk;
        const act = list.filter((x) => monthKey(x.date) === mk && x.status !== 'removed');
        const out = act.filter((x) => x.from === 'DRAWER').reduce((s, x) => s + x.amount, 0);
        const inn = act.filter((x) => x.to === 'DRAWER').reduce((s, x) => s + x.amount, 0);
        html += `<div class="month-head"><b>${monthLabel(mk)}</b><span>Into Drawer ${inr(inn)} · Out of Drawer ${inr(out)}</span></div>`;
      }
      html += txnRow(t);
    }
    box.innerHTML = html;
    $('#moreBtn').hidden = list.length <= state.limit;
  }

  // ---------- Toasts ----------
  function toast(msg, { error = false, action, onAction, ms = 4200 } = {}) {
    const el = document.createElement('div');
    el.className = 'toast' + (error ? ' error' : '');
    el.innerHTML = `<span>${esc(msg)}</span>` + (action ? `<button>${esc(action)}</button>` : '');
    if (action) el.querySelector('button').onclick = () => { el.remove(); onAction && onAction(); };
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), action ? ms + 2500 : ms);
  }

  // ---------- Modal ----------
  // Each open swaps in a fresh element, so old click handlers never pile up.
  function openModal(html, { wide = false } = {}) {
    const old = $('#modal');
    const m = old.cloneNode(false);
    old.replaceWith(m);
    m.className = 'modal' + (wide ? ' wide' : '');
    m.innerHTML = html;
    $('#modalRoot').hidden = false;
    document.body.style.overflow = 'hidden';
    return m;
  }
  function closeModal() {
    $('#modalRoot').hidden = true;
    document.body.style.overflow = '';
    $('#modal').innerHTML = '';
  }
  const head = (title, back) => `<div class="m-head">${back ? `<button class="m-back" data-back>‹ Back</button>` : ''}<h3>${title}</h3><button class="m-close" data-close aria-label="Close">×</button></div>`;

  // Runs an async save with a spinner on the button; always releases the busy flag.
  const BUSY = Symbol('busy');
  async function withBusy(btn, label, fn) {
    if (state.busy) { toast('Still saving the previous change… one moment.'); return BUSY; }
    state.busy = true;
    const prev = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>${label}`; }
    try { return await fn(); }
    finally {
      state.busy = false;
      if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = prev; }
    }
  }

  // ---------- Passcode ----------
  function lock(silent) {
    state.pass = ''; state.sheetUrl = '';
    sessionStorage.removeItem(PASS_KEY); sessionStorage.removeItem(URL_KEY);
    updateFab();
    if (!silent) toast('Locked');
  }
  function updateFab() {
    $('#fab').innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg><span>Edit</span>${state.pass ? '<i class="lock-dot" title="Unlocked"></i>' : ''}`;
  }

  function askPasscode(next) {
    const m = openModal(`${head('Enter passcode')}
      <div class="pass-wrap">
        <p>Viewing is open to everyone. Changes need the 4-digit passcode.</p>
        <div class="pin" id="pin"><i></i><i></i><i></i><i></i>
          <input id="pinInput" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" aria-label="Passcode">
        </div>
        <div class="err" id="pinErr"></div>
      </div>`);
    const input = $('#pinInput', m), boxes = $$('#pin i', m);
    const paint = () => {
      const v = input.value;
      boxes.forEach((b, i) => { b.classList.toggle('fill', i < v.length); b.classList.toggle('cur', i === v.length); });
    };
    paint();
    setTimeout(() => input.focus(), 60);
    input.addEventListener('input', async () => {
      input.value = input.value.replace(/\D/g, '').slice(0, 4);
      paint();
      $('#pinErr', m).textContent = '';
      if (input.value.length < 4) return;
      const code = input.value;
      input.disabled = true;
      $('#pinErr', m).textContent = 'Checking…';
      try {
        const res = await post('verify', { pass: code });
        state.pass = code; sessionStorage.setItem(PASS_KEY, code);
        if (res.sheetUrl) { state.sheetUrl = res.sheetUrl; sessionStorage.setItem(URL_KEY, res.sheetUrl); }
        updateFab();
        renderBanner();
        next();
      } catch (e) {
        input.disabled = false; input.value = ''; paint();
        $('#pinErr', m).textContent = /pass/i.test(e.message) ? 'Wrong passcode. Try again.' : e.message;
        const pin = $('#pin', m); pin.classList.remove('shake'); void pin.offsetWidth; pin.classList.add('shake');
        input.focus();
      }
    });
  }

  // ---------- Edit menu ----------
  function openEdit() {
    if (!state.pass) return askPasscode(showActions);
    showActions();
  }

  function showActions() {
    const ic = (bg, path) => `<span class="ic" style="background:${bg}"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${path}</svg></span>`;
    const outdated = MODE === 'sheet' && state.apiV && state.apiV < NEED_API;
    const m = openModal(`${head('What do you want to do?')}
      ${outdated ? '<div class="notice">The Google Apps Script is the old version. Add and Edit will work only after you update it (SETUP.md → “Updating the script”).</div>' : ''}
      <div class="actions">
        <button class="action" data-act="add">${ic('linear-gradient(140deg,#1d5446,#0f3029)', '<path d="M12 5v14M5 12h14"/>')}
          <div><b>Add Txn</b><small>Record cash moving from one place to another</small></div></button>
        <button class="action" data-act="edit">${ic('#b7791f', '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>')}
          <div><b>Edit Previous Txn</b><small>Fix the amount, date, people, reason or remark of an entry</small></div></button>
        <button class="action" data-act="remove">${ic('#b4382f', '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>')}
          <div><b>Remove Txn</b><small>See the latest entries and revert one</small></div></button>
        <button class="action" data-act="major">${ic('#2370cd', '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>')}
          <div><b>Major Edit</b><small>${MODE === 'sheet' ? 'Open the full Google Sheet to change anything' : 'Download everything as a spreadsheet (CSV)'}</small></div></button>
        <button class="action" data-act="pending">${ic('#7c5cd6', '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>')}
          <div><b>Add Pending Txn</b><small>Someone paid on the Drawer's behalf, so the Drawer owes them</small></div></button>
      </div>
      <div class="lock-link"><button data-lock>Lock editing on this device</button></div>`);
    m.addEventListener('click', (e) => {
      const a = e.target.closest('[data-act]');
      if (a) {
        if (a.dataset.act === 'add') showTxnForm();
        if (a.dataset.act === 'edit') showEditPicker();
        if (a.dataset.act === 'remove') showRemove();
        if (a.dataset.act === 'major') majorEdit();
        if (a.dataset.act === 'pending') showTxnForm({ pending: true });
      }
      if (e.target.closest('[data-lock]')) { closeModal(); lock(); }
    });
  }

  // ---------- Add / Edit form ----------
  function showTxnForm({ edit = null, prefill = {}, back = showActions, pending = false } = {}) {
    if (edit && edit.kind) pending = true;
    const src = edit || prefill;
    const f = { from: src.from || 'DRAWER', to: src.to || '', reason: src.reason || '', amount: src.amount || '', date: src.date || today(), note: src.note || '' };
    if (!edit && prefill.reason === undefined) f.reason = '';
    if (edit && isSchoolIncome(edit)) f.reason = '';
    const estate = () => f.from === ESTATE || f.to === ESTATE;
    const listFor = () => (estate() ? estateReasons() : allReasons()); // Real Estate has its own reasons
    const typedNew = f.reason && !listFor().includes(f.reason) ? f.reason : ''; // a new reason not saved yet
    let ack = false; // user accepted the "School money goes to Drawer first" warning
    const opts = { from: ACCOUNTS, to: f.to === 'SCHOOL' ? ACCOUNTS : TO_ACCOUNTS }; // legacy rows may still have To = School
    const picker = (name) => `<div class="pick" data-pick="${name}">${opts[name].map((a) => `<button type="button" data-v="${a}" style="--c:${COLOR[a]}"><i class="dot" style="--c:${COLOR[a]}"></i>${LABEL[a]}</button>`).join('')}</div>`;
    const yest = ymd(new Date(Date.now() - 864e5));
    const title = pending ? (edit ? 'Edit pending transaction' : 'Add pending transaction') : edit ? 'Edit transaction' : 'Add transaction';
    const m = openModal(`${head(title, true)}
      ${pending ? `<div class="pend-help"><b>For when someone paid on the Drawer's behalf.</b>
        Example: YJ needed cash, but MJ paid her from his own pocket. Add <b>Drawer → YJ</b> as a normal transaction, then add a pending <b>Drawer → MJ</b> here.
        Pending entries never change any total. Tap <b>Mark completed</b> once MJ has taken his money back.</div>` : ''}
      <form id="txForm" autocomplete="off" novalidate>
        <div class="field"><span class="lbl">${pending ? 'Who owes' : 'From'}</span>${picker('from')}</div>
        <div class="field"><span class="lbl">${pending ? 'Who is owed (gets paid back)' : 'To'}</span>${picker('to')}</div>
        <div class="school-warn" id="fWarn" hidden>
          <b>⚠ Money from School should go into the Drawer first.</b>
          <span>Record School → Drawer, then record the person taking it from the Drawer.</span>
          <div class="sw-btns"><button type="button" class="btn small primary" data-fix>Change To to Drawer</button><button type="button" class="btn small ghost" data-ack>Continue anyway</button></div>
        </div>
        <div class="income-note" id="fIncome" hidden>School → Drawer is School income, so no reason is needed.</div>
        <div class="field" id="fReasonField">
          <label for="fReason"><span id="fReasonLbl">Reason</span> <span class="req">required</span></label>
          <div class="estate-note" id="fEstateNote" hidden>Real Estate has its own list of reasons.</div>
          <select class="input" id="fReason"></select>
          <div class="new-reason" id="fNewWrap" hidden>
            <input class="input" id="fNewReason" maxlength="${MAX_REASON}" placeholder="Type the new reason, e.g. Car, Medical, Travel" value="${esc(typedNew)}">
            <small>Saved as an option for next time, for everyone.</small>
          </div>
        </div>
        <div class="field">
          <label for="fAmt">Amount</label>
          <div class="amt-wrap"><span>₹</span><input class="input amt" id="fAmt" inputmode="decimal" placeholder="0" value="${esc(f.amount)}"></div>
          <div class="quick">${[500, 1000, 2000, 5000, 10000].map((v) => `<button type="button" data-add="${v}">+${compact(v).replace('₹', '₹ ')}</button>`).join('')}<button type="button" data-add="clear">Clear</button></div>
        </div>
        <div class="field">
          <label for="fDate">Date</label>
          <input class="input" type="date" id="fDate" value="${f.date}">
          <div class="quick"><button type="button" data-date="${today()}">Today</button><button type="button" data-date="${yest}">Yesterday</button></div>
        </div>
        <div class="field">
          <label for="fNote">Remark <span style="text-transform:none;letter-spacing:0;font-weight:400">(optional)</span></label>
          <input class="input" id="fNote" maxlength="140" placeholder="e.g. groceries, fees, petrol" value="${esc(f.note)}">
        </div>
        <div class="preview" id="fPrev"></div>
        <div class="err" id="fErr" role="alert"></div>
        <button class="btn primary block" id="fSave" type="submit">${edit ? 'Save changes' : 'Save transaction'}</button>
      </form>`, { wide: true });

    const amtEl = $('#fAmt', m), dateEl = $('#fDate', m), noteEl = $('#fNote', m), reasonEl = $('#fReason', m), newEl = $('#fNewReason', m);
    const isNewReason = () => reasonEl.value === '__new';
    // (re)build the dropdown for the current list; keeps the choice if it is in the new list
    let listMode = null;
    const fillReasons = (initial) => {
      const list = listFor();
      let v = initial ? (list.includes(f.reason) ? f.reason : f.reason ? '__new' : '') : reasonEl.value;
      if (v && v !== '__new' && !list.includes(v)) v = '';
      if (!v && !list.length) v = '__new'; // empty list: go straight to typing a new one
      reasonEl.innerHTML = `<option value="" disabled>${estate() ? 'Choose a Real Estate reason…' : 'Choose a reason…'}</option>` +
        list.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('') +
        `<option value="__new">＋ New – type your own…</option>`;
      reasonEl.value = v;
      $('#fReasonLbl', m).textContent = estate() ? 'Real Estate reason' : 'Reason';
      $('#fEstateNote', m).hidden = !estate();
      newEl.placeholder = estate() ? 'Type the new reason, e.g. Sector 23 house 2nd Floor' : 'Type the new reason, e.g. Car, Medical, Travel';
    };
    const amount = () => parseAmount(amtEl.value);
    let tried = false; // after the first Save tap, show problems live as they get fixed
    const income = () => !pending && f.from === 'SCHOOL' && f.to === 'DRAWER';
    const noReason = () => pending || income();
    const sync = () => {
      if (estate() !== listMode) { fillReasons(listMode === null); listMode = estate(); }
      $('#fNewWrap', m).hidden = !isNewReason();
      if (isNewReason()) {
        const typed = cleanReason(newEl.value);
        f.reason = listFor().find((x) => reasonKey(x) === typed.toLowerCase()) || typed; // reuse an existing one if it matches
      } else f.reason = reasonEl.value;
      const warn = !pending && f.from === 'SCHOOL' && f.to && f.to !== 'DRAWER';
      $('#fWarn', m).hidden = !warn || ack;
      $('#fIncome', m).hidden = !income();
      $('#fReasonField', m).hidden = noReason();
      $$('[data-pick="from"] button', m).forEach((b) => { b.classList.toggle('on', b.dataset.v === f.from); });
      $$('[data-pick="to"] button', m).forEach((b) => { b.classList.toggle('on', b.dataset.v === f.to); b.disabled = b.dataset.v === f.from; });
      const a = amount(), d = dateEl.value;
      // every problem that blocks saving, with the field it belongs to
      const probs = [];
      if (!f.from) probs.push(['[data-pick="from"]', `Choose ${pending ? 'who owes' : 'where the money comes FROM'}.`]);
      if (!f.to) probs.push(['[data-pick="to"]', `Choose ${pending ? 'who is owed' : 'where the money goes TO'}.`]);
      else if (f.from === f.to) probs.push(['[data-pick="to"]', 'From and To must be different.']);
      if (warn && !ack) probs.push(['#fWarn', 'School money should go into the Drawer first: tap “Change To to Drawer” or “Continue anyway”.']);
      if (!noReason() && !f.reason) probs.push(['#fReasonField', isNewReason() ? 'Type the new reason.' : 'Choose a reason.']);
      else if (!noReason() && f.reason.length > MAX_REASON) probs.push(['#fReasonField', `Keep the reason under ${MAX_REASON} letters.`]);
      if (!(a > 0)) probs.push(['.amt-wrap', String(amtEl.value).trim() ? `Can’t read the amount “${amtEl.value.trim()}”. Type a number like 5000, 5,000 or 5k.` : 'Enter an amount.']);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) probs.push(['#fDate', 'Choose a date.']);
      $$('.invalid', m).forEach((x) => x.classList.remove('invalid'));
      if (tried) {
        probs.forEach(([sel]) => { const el = $(sel, m); if (el) el.classList.add('invalid'); });
        $('#fErr', m).innerHTML = probs.map(([, msg]) => `• ${esc(msg)}`).join('<br>');
      }
      $('#fSave', m).disabled = state.busy;
      const prev = $('#fPrev', m);
      if (f.from && f.to && a > 0) {
        const tag = d > today() ? ' <span class="badge sched">Scheduled</span>' : d < today() ? ' <span class="badge">Backdated</span>' : '';
        let base = C.drawer;
        if (edit && edit.status !== 'removed' && edit.date <= C.T) base -= drawerEffect(edit);
        const eff = !pending && d <= C.T ? drawerEffect({ from: f.from, to: f.to, amount: a }) : 0;
        const after = eff ? `<br>Drawer will have <b>${inr(base + eff)}</b>${eff < 0 ? ' left' : ''}.` : '';
        prev.innerHTML = `<b>${inr(a)}</b> from <b>${LABEL[f.from]}</b> to <b>${LABEL[f.to]}</b> on <b>${d ? fmtDate(d) : '?'}</b>${tag}` +
          (pending ? ' · <span class="badge pend">Pending</span> reminder only, no totals change' : income() ? ' · <b>School income</b>' : f.reason ? ` · for <b>${esc(f.reason)}</b>${isNewReason() && !listFor().some((x) => reasonKey(x) === f.reason.toLowerCase()) ? ' <span class="badge">new reason</span>' : ''}` : ' · <span class="warn">choose a reason</span>') + after;
      } else prev.textContent = 'Pick From, To, a reason and an amount.';
      return probs;
    };
    sync();
    m.addEventListener('click', (e) => {
      const pb = e.target.closest('[data-pick] button');
      if (pb && !pb.disabled) {
        const which = pb.parentElement.dataset.pick;
        f[which] = pb.dataset.v;
        if (which === 'from' && f.to === f.from) f.to = '';
        ack = false;
        sync();
      }
      if (e.target.closest('[data-fix]')) { f.to = 'DRAWER'; sync(); }
      if (e.target.closest('[data-ack]')) { ack = true; sync(); }
      const ab = e.target.closest('[data-add]');
      if (ab) { amtEl.value = ab.dataset.add === 'clear' ? '' : String(amount() + Number(ab.dataset.add)); sync(); }
      const db = e.target.closest('[data-date]');
      if (db) { dateEl.value = db.dataset.date; sync(); }
      if (e.target.closest('[data-back]')) back();
    });
    amtEl.addEventListener('input', sync);
    dateEl.addEventListener('input', sync);
    reasonEl.addEventListener('change', () => { sync(); if (isNewReason()) newEl.focus(); });
    reasonEl.addEventListener('input', sync);
    newEl.addEventListener('input', sync);
    $('#txForm', m).addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.busy) { toast('Still saving… one moment.'); return; }
      tried = true;
      const probs = sync();
      if (probs.length) {
        const first = $(probs[0][0], m);
        if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (MODE === 'sheet' && pending && state.apiV && state.apiV < NEED_PENDING) {
        $('#fErr', m).textContent = 'The Google Apps Script needs updating before pending entries can be saved.';
        return;
      }
      if (MODE === 'sheet' && estate() && state.apiV && state.apiV < NEED_ESTATE) {
        $('#fErr', m).textContent = 'The Google Apps Script needs updating before Real Estate entries can be saved.';
        return;
      }
      if (MODE === 'sheet' && !noReason() && !listFor().includes(f.reason) && state.apiV && state.apiV < NEED_NEW_REASON) {
        $('#fErr', m).textContent = 'The Google Apps Script needs updating before new reasons can be saved.';
        return;
      }
      if (MODE === 'sheet' && state.apiV && state.apiV < NEED_API) {
        $('#fErr', m).textContent = 'Update the Google Apps Script first (SETUP.md → “Updating the script”), otherwise the reason can’t be saved.';
        return;
      }
      // School income carries reason "School" in the sheet; the site shows it as "School income"
      const txn = { id: edit ? edit.id : newId(), date: dateEl.value, from: f.from, to: f.to, reason: pending ? '' : income() ? 'School' : f.reason, kind: pending && !edit ? 'pending' : undefined, amount: Math.round(amount() * 100) / 100, note: noteEl.value.trim() };
      $('#fErr', m).textContent = '';
      try {
        const r = await withBusy($('#fSave', m), 'Saving…', () => post(edit ? 'edit' : 'add', { txn }));
        if (r === BUSY) return;
        closeModal();
        if (pending && !edit) toast(`Pending: ${LABEL[txn.from]} owes ${LABEL[txn.to]} ${inr(txn.amount)}`);
        else if (edit) toast(`Updated: ${LABEL[txn.from]} → ${LABEL[txn.to]} ${inr(txn.amount)}`);
        else toast(`Saved: ${LABEL[txn.from]} → ${LABEL[txn.to]} ${inr(txn.amount)}`, { action: 'Add another', onAction: () => showTxnForm({ prefill: { from: txn.from, date: txn.date } }) });
      } catch (err) {
        if (!m.isConnected) return;
        tried = false;
        sync();
        $('#fErr', m).textContent = err.message;
        $('#fErr', m).scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (!state.pass) askPasscode(() => showTxnForm({ edit, pending, prefill: { ...f, amount: amtEl.value, date: dateEl.value, note: noteEl.value }, back }));
      }
    });
  }

  // ---------- Pick an entry to edit ----------
  function showEditPicker() {
    const all = state.txns.filter((t) => t.status !== 'removed').sort(byEntry);
    const m = openModal(`${head('Edit previous transaction', true)}
      <input class="input" id="edSearch" type="search" placeholder="Search by name, reason, remark or amount…" style="margin-bottom:12px">
      <div class="rm-list" id="edList"></div>`, { wide: true });
    const draw = () => {
      const q = $('#edSearch', m).value.trim().toLowerCase();
      const list = (q ? all.filter((t) => `${LABEL[t.from]} ${LABEL[t.to]} ${reasonLabel(t)} ${t.note} ${t.amount} ${fmtDate(t.date)}`.toLowerCase().includes(q)) : all).slice(0, 25);
      $('#edList', m).innerHTML = list.length ? list.map((t) => `<button class="rm-item pickable" data-edit="${esc(t.id)}">
          <div class="info">${flowHtml(t, kindBadge(t))}<small>${fmtDate(t.date)} · ${esc(reasonLabel(t))}${t.note ? ' · ' + esc(t.note) : ''}</small></div>
          <div class="amt">${inr(t.amount)}</div><span class="chev">›</span>
        </button>`).join('') : '<div class="empty">No entries found.</div>';
    };
    draw();
    $('#edSearch', m).addEventListener('input', draw);
    m.addEventListener('click', (e) => {
      if (e.target.closest('[data-back]')) return showActions();
      const b = e.target.closest('[data-edit]');
      if (b) {
        const t = state.txns.find((x) => x.id === b.dataset.edit);
        if (t) showTxnForm({ edit: t, back: showEditPicker });
      }
    });
  }

  // ---------- Remove ----------
  function showRemove() {
    const recent = state.txns.filter((t) => t.status !== 'removed').sort(byEntry).slice(0, 15);
    const reverted = state.txns.filter((t) => t.status === 'removed').sort((a, b) => String(b.removedAt).localeCompare(String(a.removedAt))).slice(0, 10);
    const item = (t, kind) => `<div class="rm-item">
        <div class="info">${flowHtml(t, kindBadge(t))}<small>${fmtDate(t.date)} · ${esc(reasonLabel(t))}${t.addedAt ? ' · added ' + esc(agoTime(t.addedAt)) : ''}${t.note ? ' · ' + esc(t.note) : ''}</small></div>
        <div class="amt">${inr(t.amount)}</div>
        <button class="btn small ghost" data-${kind}="${esc(t.id)}">${kind === 'remove' ? 'Revert' : 'Restore'}</button>
      </div>`;
    const m = openModal(`${head('Remove transaction', true)}
      <p class="muted" style="margin:-6px 0 14px">Latest entries first. Reverting takes the entry out of every total. It stays in the sheet marked “Removed”, so you can restore it later.</p>
      <div class="rm-list">${recent.length ? recent.map((t) => item(t, 'remove')).join('') : '<div class="empty">No entries to revert.</div>'}</div>
      ${reverted.length ? `<div class="rm-sub">Recently reverted</div><div class="rm-list">${reverted.map((t) => item(t, 'restore')).join('')}</div>` : ''}`, { wide: true });
    m.addEventListener('click', async (e) => {
      if (e.target.closest('[data-back]')) return showActions();
      const rb = e.target.closest('[data-remove],[data-restore]');
      if (!rb || state.busy) return;
      const isRemove = rb.hasAttribute('data-remove');
      const id = isRemove ? rb.dataset.remove : rb.dataset.restore;
      if (isRemove && !rb.classList.contains('danger')) {
        $$('.btn.danger[data-remove]', m).forEach((b) => { b.classList.remove('danger'); b.classList.add('ghost'); b.textContent = 'Revert'; });
        rb.classList.remove('ghost'); rb.classList.add('danger'); rb.textContent = 'Confirm';
        return;
      }
      const t = state.txns.find((x) => x.id === id);
      try {
        if ((await withBusy(rb, '', () => post(isRemove ? 'remove' : 'restore', { id }))) === BUSY) return;
        if (m.isConnected) showRemove();
        if (isRemove) toast(`Reverted ${LABEL[t.from]} → ${LABEL[t.to]} ${inr(t.amount)}`, { action: 'Undo', onAction: () => post('restore', { id }).then(() => toast('Restored')).catch((er) => toast(er.message, { error: true })) });
        else toast(`Restored ${LABEL[t.from]} → ${LABEL[t.to]} ${inr(t.amount)}`);
      } catch (err) {
        toast(err.message, { error: true });
      }
    });
  }

  // ---------- Person detail (public, no passcode) ----------
  const PERIODS = [['month', 'This month'], ['3m', 'Last 3 months'], ['fy', 'This FY'], ['all', 'All time']];
  function inPeriod(date, period) {
    const T = today();
    if (date > T) return false;
    if (period === 'month') return monthKey(date) === monthKey(T);
    if (period === '3m') return date >= addMonths(monthKey(T), -2) + '-01';
    if (period === 'fy') {
      const y = +T.slice(0, 4), m = +T.slice(5, 7);
      return date >= `${m >= 4 ? y : y - 1}-04-01`;
    }
    return true;
  }

  function showPerson(p, view = {}) {
    const v = { period: view.period || 'all', reason: view.reason || null };
    const active = state.txns.filter((t) => isReal(t) && inPeriod(t.date, v.period));
    const recv = active.filter((t) => t.to === p).sort((a, b) => -chrono(a, b));
    const gave = active.filter((t) => t.from === p).sort((a, b) => -chrono(a, b));
    const total = sum(recv);
    const periodChips = `<div class="chips period">${PERIODS.map(([k, l]) => `<button class="chip ${v.period === k ? 'on' : ''}" data-period="${k}">${l}</button>`).join('')}</div>`;
    const title = `<div class="m-head"><div class="mini-title" style="margin:0"><span class="avatar" style="background:${COLOR[p]}">${p}</span><div><h3>${p}</h3><span class="muted">What the cash was taken for</span></div></div><button class="m-close" data-close aria-label="Close">×</button></div>`;
    let body;
    if (!v.reason) {
      const rows = everyReason().filter((r) => REASONS.includes(r) || recv.some((t) => t.reason === r)).map((r) => {
        const list = recv.filter((t) => t.reason === r);
        const amt = sum(list);
        const pct = total ? (amt / total) * 100 : 0;
        return `<button class="reason-row ${amt ? '' : 'zero'}" data-reason="${esc(r)}" ${amt ? '' : 'disabled'}>
          <div class="rr-top"><span>${esc(r)}</span><b>${inr(amt)}</b></div>
          <div class="rr-bar"><i style="width:${pct}%;background:${COLOR[p]}"></i></div>
          <div class="rr-sub">${list.length} entr${list.length === 1 ? 'y' : 'ies'}${amt ? ` · ${Math.round(pct)}%` : ''}${amt ? '<span class="chev">›</span>' : ''}</div>
        </button>`;
      }).join('');
      body = `
        <div class="kv" style="margin-bottom:16px">
          <div><span>Taken</span><b>${inr(total)}</b><small class="muted">${recv.length} entr${recv.length === 1 ? 'y' : 'ies'}</small></div>
          <div><span>Returned / passed on</span><b>${inr(sum(gave))}</b><small class="muted">${gave.length} entr${gave.length === 1 ? 'y' : 'ies'}</small></div>
        </div>
        <div class="rm-sub" style="margin-top:0">For what · tap a reason for its history</div>
        <div class="reason-list">${rows}</div>
        ${gave.length ? `<button class="reason-row" data-reason="__gave"><div class="rr-top"><span>Returned / passed on</span><b>${inr(sum(gave))}</b></div><div class="rr-sub">${gave.length} entr${gave.length === 1 ? 'y' : 'ies'}<span class="chev">›</span></div></button>` : ''}
        <button class="btn ghost block" data-all style="margin-top:14px">See every entry for ${p}</button>`;
    } else {
      const list = v.reason === '__all' ? active.filter((t) => t.from === p || t.to === p).sort((a, b) => -chrono(a, b))
        : v.reason === '__gave' ? gave : recv.filter((t) => t.reason === v.reason);
      const name = v.reason === '__all' ? 'All entries' : v.reason === '__gave' ? 'Returned / passed on' : v.reason;
      body = `
        <button class="m-back" data-rback style="margin-bottom:10px">‹ All reasons</button>
        <div class="detail-head"><div><h3>${esc(name)}</h3><span class="muted">${list.length} entr${list.length === 1 ? 'y' : 'ies'}</span></div><b>${inr(sum(list))}</b></div>
        <div class="detail-list">${list.length ? list.map((t) => txnRow(t, { showBal: false, who: p })).join('') : '<div class="empty">No entries in this period.</div>'}</div>`;
    }
    const m = openModal(`${title}${periodChips}${body}`, { wide: true });
    m.addEventListener('click', (e) => {
      const pc = e.target.closest('[data-period]');
      if (pc) return showPerson(p, { ...v, period: pc.dataset.period });
      const rr = e.target.closest('[data-reason]');
      if (rr && !rr.disabled) return showPerson(p, { ...v, reason: rr.dataset.reason });
      if (e.target.closest('[data-all]')) return showPerson(p, { ...v, reason: '__all' });
      if (e.target.closest('[data-rback]')) return showPerson(p, { period: v.period });
    });
  }

  // ---------- Major edit ----------
  function majorEdit() {
    if (MODE === 'sheet') {
      if (!state.sheetUrl) { lock(true); return askPasscode(majorEdit); }
      window.open(state.sheetUrl, '_blank', 'noopener');
      closeModal();
      toast('Opened the Google Sheet. Refresh here after editing.', { action: 'Refresh', onAction: () => load() });
      return;
    }
    openModal(`${head('Major edit', true)}
      <p class="muted">This site isn't connected to a Google Sheet yet (see SETUP.md). Once connected, this button opens the sheet directly so you can edit anything like in Excel.</p>
      <p class="muted">For now you can download everything as a CSV file, which opens in Excel or Google Sheets.</p>
      <button class="btn primary block" data-csv>Download CSV</button>`)
      .addEventListener('click', (e) => {
        if (e.target.closest('[data-back]')) showActions();
        if (e.target.closest('[data-csv]')) downloadCsv();
      });
  }

  function downloadCsv() {
    const rows = [['Date', 'From', 'To', 'Amount', 'Reason', 'Remark', 'Status', 'Kind', 'Added At']];
    state.txns.slice().sort(chrono).forEach((t) => rows.push([t.date, LABEL[t.from] || t.from, LABEL[t.to] || t.to, t.amount, reasonLabel(t), t.note, t.status === 'removed' ? 'Removed' : 'Active', t.kind ? t.kind[0].toUpperCase() + t.kind.slice(1) : '', t.addedAt]));
    const csv = rows.map((r) => r.map((c) => { const s = String(c ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    a.download = `hisaab-${today()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------- Events ----------
  function bind() {
    $('#fab').addEventListener('click', openEdit);
    $('#refreshBtn').addEventListener('click', () => load());
    $('#csvBtn').addEventListener('click', downloadCsv);
    $('#modalRoot').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeModal(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modalRoot').hidden) closeModal(); });

    $('#pendingSec').addEventListener('click', (e) => {
      const c = e.target.closest('[data-complete]'), r = e.target.closest('[data-reopen]');
      if (c) settle(c, 'complete', c.dataset.complete);
      if (r) settle(r, 'reopen', r.dataset.reopen);
    });
    $('#people').addEventListener('click', (e) => {
      const b = e.target.closest('[data-person]');
      if (b) showPerson(b.dataset.person);
    });
    $('#acctChips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-acct]');
      if (!b) return;
      state.filter.acct = b.dataset.acct; state.limit = PAGE;
      renderLedger();
    });
    $('#monthSel').addEventListener('change', (e) => { state.filter.month = e.target.value; state.limit = PAGE; renderLedger(); });
    $('#reasonSel').addEventListener('change', (e) => { state.filter.reason = e.target.value; state.limit = PAGE; renderLedger(); });
    let qT;
    $('#searchBox').addEventListener('input', (e) => { clearTimeout(qT); qT = setTimeout(() => { state.filter.q = e.target.value; state.limit = PAGE; renderLedger(); }, 150); });
    $('#showRemoved').addEventListener('change', (e) => { state.filter.showRemoved = e.target.checked; renderLedger(); });
    $('#moreBtn').addEventListener('click', () => { state.limit += PAGE; renderLedger(); });

    const tip = $('#tooltip');
    const showTip = (h, e) => (h.dataset.si !== undefined ? showSchoolTip(+h.dataset.si, e) : showChartTip(+h.dataset.i, e));
    for (const chart of [$('#chart'), $('#schoolSec')]) {
      chart.addEventListener('mousemove', (e) => {
        const h = e.target.closest('.col-hit');
        $$('.col-hit.on', chart).forEach((x) => x !== h && x.classList.remove('on'));
        if (!h) { tip.hidden = true; return; }
        h.classList.add('on');
        showTip(h, e);
      });
      chart.addEventListener('mouseleave', () => { tip.hidden = true; $$('.col-hit.on', chart).forEach((x) => x.classList.remove('on')); });
      chart.addEventListener('click', (e) => {
        const h = e.target.closest('.col-hit');
        if (!h) return;
        showTip(h, e);
        setTimeout(() => document.addEventListener('click', () => { tip.hidden = true; }, { once: true }), 0);
      });
    }

    let rT;
    window.addEventListener('resize', () => { clearTimeout(rT); rT = setTimeout(() => { if (C) { renderChart(); renderSchoolChart(); } }, 120); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && MODE === 'sheet' && (!state.lastSync || Date.now() - state.lastSync > 60000)) load({ silent: true });
    });
    setInterval(renderSync, 30000);
  }

  // ---------- Auto-update ----------
  // Browsers keep old copies of the site for a while. On open (and when the tab comes back),
  // compare our BUILD with version.json on the server and reload once if a newer one is out.
  async function checkForUpdate() {
    if (BUILD === 'dev' || location.protocol === 'file:') return;
    try {
      const res = await fetch('version.json?_=' + Date.now(), { cache: 'no-store' });
      const { build } = await res.json();
      const key = 'hisaab.reloaded.' + build;
      if (build && build !== BUILD && !sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        location.reload();
      }
    } catch (e) { /* offline: keep going */ }
  }

  // ---------- Boot ----------
  function boot() {
    checkForUpdate();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
    bind();
    updateFab();
    const c = readCache();
    if (c) {
      state.txns = c.txns.map(normTxn).filter(Boolean);
      state.loaded = true;
      state.lastSync = c.at ? new Date(c.at) : null;
      if (MODE === 'sheet' && c.v) state.apiV = c.v;
    }
    render();
    load({ silent: !!c });
  }
  boot();
})();
