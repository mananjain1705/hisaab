/* Hisaab: household cash drawer.
 * Anyone can view. Adding, reverting and major edits need the passcode.
 * Data lives in a Google Sheet (via Apps Script, see SETUP.md). Without
 * an API_URL in config.js it runs in demo mode (data kept in this browser). */
(() => {
  'use strict';

  // ---------- Constants ----------
  const CFG = window.HISAAB_CONFIG || {};
  const API = String(CFG.API_URL || '').trim();
  const MODE = API ? 'sheet' : 'local';
  const PEOPLE = ['MJ', 'YJ', 'NJ', 'RJ'];
  const ACCOUNTS = ['DRAWER', 'SCHOOL', ...PEOPLE];
  const LABEL = { DRAWER: 'Drawer', SCHOOL: 'School', MJ: 'MJ', YJ: 'YJ', NJ: 'NJ', RJ: 'RJ' };
  const COLOR = { DRAWER: 'var(--c-drawer)', SCHOOL: 'var(--c-school)', MJ: 'var(--c-mj)', YJ: 'var(--c-yj)', NJ: 'var(--c-nj)', RJ: 'var(--c-rj)' };
  const CACHE_KEY = 'hisaab.cache.v1';
  const LOCAL_KEY = 'hisaab.local.v1';
  const PASS_KEY = 'hisaab.pass';
  const URL_KEY = 'hisaab.sheetUrl';
  const LOCAL_PASS_HASH = 'uxp69gmkmo'; // demo mode only; the real check happens in Apps Script
  const PAGE = 60;

  // ---------- State ----------
  const state = {
    txns: [],
    loaded: false,
    lastSync: null,
    syncing: false,
    offline: false,
    pass: sessionStorage.getItem(PASS_KEY) || '',
    sheetUrl: sessionStorage.getItem(URL_KEY) || '',
    filter: { acct: 'ALL', month: 'ALL', q: '', showRemoved: false },
    limit: PAGE,
    busy: false,
  };

  // ---------- Helpers ----------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inrFmt = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2, minimumFractionDigits: 0 });
  const inr = (n) => inrFmt.format(Math.round((Number(n) || 0) * 100) / 100);
  const compact = (n) => {
    const a = Math.abs(n), s = n < 0 ? '-' : '';
    if (a >= 1e7) return s + '₹' + trim(a / 1e7) + 'Cr';
    if (a >= 1e5) return s + '₹' + trim(a / 1e5) + 'L';
    if (a >= 1e3) return s + '₹' + trim(a / 1e3) + 'k';
    return s + '₹' + Math.round(a);
  };
  const trim = (x) => (Math.round(x * 10) / 10).toString();
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => ymd(new Date());
  const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const fmtDate = (s, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => parseYmd(s).toLocaleDateString('en-IN', opts);
  const monthKey = (s) => s.slice(0, 7);
  const monthLabel = (k, long = true) => new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, 1).toLocaleDateString('en-IN', { month: long ? 'long' : 'short', year: long ? 'numeric' : undefined });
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
  const acctTag = (a) => `<span class="acct"><span class="dot" style="--c:${COLOR[a] || 'var(--ink-3)'}"></span>${esc(LABEL[a] || a)}</span>`;
  const flowHtml = (t) => `<div class="r-flow">${acctTag(t.from)}<span class="arrow">→</span>${acctTag(t.to)}</div>`;

  function normTxn(t) {
    if (!t) return null;
    const from = String(t.from || '').trim().toUpperCase();
    const to = String(t.to || '').trim().toUpperCase();
    const amount = Number(t.amount) || 0;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(t.date) ? t.date : '';
    if (!from || !to || !date) return null;
    return {
      id: String(t.id || newId()), date, from, to, amount,
      note: String(t.note || ''), addedAt: t.addedAt || '', row: Number(t.row) || 0,
      status: t.status === 'removed' ? 'removed' : 'active', removedAt: t.removedAt || '',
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
    localStorage.setItem(MODE === 'local' ? LOCAL_KEY : CACHE_KEY, JSON.stringify({ txns: state.txns, at: new Date().toISOString() }));
  }
  function applyTxns(list) {
    state.txns = (list || []).map(normTxn).filter(Boolean);
    state.loaded = true;
    state.lastSync = new Date();
    state.offline = false;
    writeCache();
    render();
  }

  async function load({ silent = false } = {}) {
    if (MODE === 'local') {
      const c = readCache();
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
      applyTxns(data.txns);
    } catch (e) {
      state.syncing = false; state.offline = true;
      renderSync();
      if (!silent) toast('Could not reach the Google Sheet. Showing the last saved copy.', { error: true });
    }
  }

  async function post(action, payload = {}) {
    if (MODE === 'local') return localPost(action, payload);
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, pass: payload.pass || state.pass, ...payload }),
      redirect: 'follow',
    });
    const data = await res.json();
    if (!data.ok) {
      if (data.code === 'BAD_PASS') lock(true);
      throw new Error(data.error || 'Something went wrong');
    }
    if (Array.isArray(data.txns)) applyTxns(data.txns);
    return data;
  }

  function localPost(action, p) {
    const pass = p.pass || state.pass;
    if (hash('hisaab:' + pass) !== LOCAL_PASS_HASH) { lock(true); throw new Error('Wrong passcode'); }
    if (action === 'verify') return { ok: true };
    const list = state.txns.slice();
    if (action === 'add') {
      list.push(normTxn({ ...p.txn, addedAt: new Date().toISOString(), row: list.length + 2, status: 'active' }));
    } else if (action === 'remove' || action === 'restore') {
      const t = list.find((x) => x.id === p.id);
      if (!t) throw new Error('Entry not found');
      t.status = action === 'remove' ? 'removed' : 'active';
      t.removedAt = action === 'remove' ? new Date().toISOString() : '';
    }
    applyTxns(list);
    return { ok: true };
  }

  // ---------- Calculations ----------
  function compute() {
    const T = today();
    const curM = monthKey(T);
    const active = state.txns.filter((t) => t.status !== 'removed').sort(chrono);
    const past = active.filter((t) => t.date <= T);
    const future = active.filter((t) => t.date > T);

    const running = {};
    let bal = 0;
    for (const t of active) {
      if (t.to === 'DRAWER') bal += t.amount;
      if (t.from === 'DRAWER') bal -= t.amount;
      running[t.id] = bal;
    }
    let drawer = 0, inM = 0, outM = 0;
    for (const t of past) {
      const m = monthKey(t.date) === curM;
      if (t.to === 'DRAWER') { drawer += t.amount; if (m) inM += t.amount; }
      if (t.from === 'DRAWER') { drawer -= t.amount; if (m) outM += t.amount; }
    }
    let futureNet = 0;
    for (const t of future) {
      if (t.to === 'DRAWER') futureNet += t.amount;
      if (t.from === 'DRAWER') futureNet -= t.amount;
    }

    const people = {};
    for (const p of PEOPLE) {
      const recv = past.filter((t) => t.to === p);
      const gave = past.filter((t) => t.from === p);
      const fromDrawer = recv.filter((t) => t.from === 'DRAWER');
      const sum = (a) => a.reduce((s, t) => s + t.amount, 0);
      const inMonth = (a) => a.filter((t) => monthKey(t.date) === curM);
      const dates = [...new Set(fromDrawer.map((t) => t.date))].sort();
      const gaps = [];
      for (let i = Math.max(1, dates.length - 6); i < dates.length; i++) gaps.push(dayDiff(dates[i], dates[i - 1]));
      people[p] = {
        month: sum(inMonth(recv)),
        monthCount: inMonth(recv).length,
        received: sum(recv),
        given: sum(gave),
        net: sum(recv) - sum(gave),
        last: recv[recv.length - 1] || null,
        every: gaps.length >= 2 ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null,
      };
    }

    const school = { in: 0, out: 0, inM: 0, outM: 0, recent: [] };
    for (const t of past) {
      const m = monthKey(t.date) === curM;
      if (t.from === 'SCHOOL') { school.in += t.amount; if (m) school.inM += t.amount; }
      if (t.to === 'SCHOOL') { school.out += t.amount; if (m) school.outM += t.amount; }
    }
    school.recent = past.filter((t) => t.from === 'SCHOOL' || t.to === 'SCHOOL').slice(-4).reverse();

    // last 6 months of cash taken from the drawer, per person
    const months = [];
    const now = parseYmd(T);
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({ key: ymd(d).slice(0, 7), vals: Object.fromEntries(PEOPLE.map((p) => [p, 0])), total: 0 });
    }
    const mIdx = Object.fromEntries(months.map((m, i) => [m.key, i]));
    for (const t of past) {
      if (t.from !== 'DRAWER' || !PEOPLE.includes(t.to)) continue;
      const i = mIdx[monthKey(t.date)];
      if (i === undefined) continue;
      months[i].vals[t.to] += t.amount;
      months[i].total += t.amount;
    }

    const lastAdded = state.txns.slice().sort(byEntry)[0] || null;
    return { T, drawer, inM, outM, futureNet, future, running, people, school, months, lastAdded };
  }

  // ---------- Rendering ----------
  let C = null;
  function render() {
    C = compute();
    renderSync();
    renderBanner();
    renderHero();
    renderPeople();
    renderChart();
    renderSide();
    renderLedger();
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
    } else b.hidden = true;
  }

  function renderHero() {
    const el = $('#drawerBal');
    el.textContent = state.loaded ? inr(C.drawer) : '—';
    el.classList.toggle('short', C.drawer < 0);
    let sub = C.drawer < 0 ? 'Drawer is short. More cash has gone out than came in.' : `As of ${fmtDate(C.T)}`;
    if (C.future.length) sub += ` · ${inr(C.drawer + C.futureNet)} after ${C.future.length} scheduled`;
    $('#drawerSub').textContent = sub;
    $('#inMonth').textContent = inr(C.inM);
    $('#outMonth').textContent = inr(C.outM);
    $('#lastEntry').textContent = C.lastAdded ? `${LABEL[C.lastAdded.from]} → ${LABEL[C.lastAdded.to]} ${compact(C.lastAdded.amount)}` : 'No entries yet';
  }

  function renderPeople() {
    $('#people').innerHTML = PEOPLE.map((p) => {
      const d = C.people[p];
      const last = d.last
        ? `<div>Last got <b>${inr(d.last.amount)}</b> · ${esc(ago(d.last.date))}</div>`
        : '<div>Nothing taken yet</div>';
      const every = d.every ? `<div>Usually tops up every <b>~${d.every} days</b></div>` : '';
      const gave = d.given ? `<div>Returned or passed on <b>${inr(d.given)}</b></div>` : '';
      return `<button class="person ${state.filter.acct === p ? 'active' : ''}" data-acct="${p}" style="--c:${COLOR[p]}">
        <div class="p-top"><span class="avatar">${p}</span><span class="p-label">This month</span></div>
        <div class="p-amt">${inr(d.month)}</div>
        <div class="p-sub">${d.monthCount ? `${d.monthCount} time${d.monthCount > 1 ? 's' : ''} this month` : 'None this month'} · all time ${compact(d.net)}</div>
        <div class="p-meta">${last}${every}${gave}</div>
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
    if (!months.some((m) => m.total > 0)) {
      el.innerHTML = '<div class="chart-empty">No cash taken from the Drawer in the last 6 months.<br>Entries will show up here as bars.</div>';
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
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let x = evt.clientX + 14, yy = evt.clientY - r.height / 2;
    if (x + r.width > innerWidth - 8) x = evt.clientX - r.width - 14;
    yy = Math.max(8, Math.min(innerHeight - r.height - 8, yy));
    tip.style.left = x + 'px'; tip.style.top = yy + 'px';
  }

  function renderSide() {
    const s = C.school;
    $('#schoolCard').innerHTML = `
      <div class="mini-title"><span class="avatar" style="background:var(--c-school)">S</span><div><h2>School</h2><span class="muted">Money in from / out to School</span></div></div>
      <div class="kv">
        <div><span>From School · this month</span><b>${inr(s.inM)}</b></div>
        <div><span>To School · this month</span><b>${inr(s.outM)}</b></div>
        <div><span>From School · all time</span><b>${inr(s.in)}</b></div>
        <div><span>To School · all time</span><b>${inr(s.out)}</b></div>
      </div>
      ${s.recent.length ? `<ul class="mini-list">${s.recent.map((t) => `<li><span>${fmtDate(t.date, { day: 'numeric', month: 'short' })} · ${esc(LABEL[t.from])} → ${esc(LABEL[t.to])}${t.note ? ' · ' + esc(t.note) : ''}</span><b>${inr(t.amount)}</b></li>`).join('')}</ul>` : ''}`;
    const up = $('#upcomingCard');
    if (C.future.length) {
      up.hidden = false;
      up.innerHTML = `<div class="mini-title"><div><h2>Scheduled</h2><span class="muted">Future-dated entries, not yet counted in the balance</span></div></div>
        <ul class="mini-list">${C.future.slice(0, 6).map((t) => `<li><span>${fmtDate(t.date, { day: 'numeric', month: 'short' })} · ${esc(LABEL[t.from])} → ${esc(LABEL[t.to])}</span><b>${inr(t.amount)}</b></li>`).join('')}</ul>`;
    } else up.hidden = true;
  }

  function filtered() {
    const f = state.filter, q = f.q.trim().toLowerCase();
    return state.txns.filter((t) => {
      if (!f.showRemoved && t.status === 'removed') return false;
      if (f.acct !== 'ALL' && t.from !== f.acct && t.to !== f.acct) return false;
      if (f.month !== 'ALL' && monthKey(t.date) !== f.month) return false;
      if (q && !(`${t.note} ${LABEL[t.from]} ${LABEL[t.to]} ${t.amount}`.toLowerCase().includes(q))) return false;
      return true;
    }).sort((a, b) => -chrono(a, b));
  }

  function renderLedger() {
    // account chips
    $('#acctChips').innerHTML = ['ALL', ...ACCOUNTS].map((a) =>
      `<button class="chip ${state.filter.acct === a ? 'on' : ''}" data-acct="${a}">${a === 'ALL' ? 'All' : `<i class="dot" style="--c:${COLOR[a]}"></i>${LABEL[a]}`}</button>`).join('');
    // months
    const ms = [...new Set(state.txns.map((t) => monthKey(t.date)))].sort().reverse();
    const sel = $('#monthSel');
    if (state.filter.month !== 'ALL' && !ms.includes(state.filter.month)) state.filter.month = 'ALL';
    sel.innerHTML = `<option value="ALL">All months</option>` + ms.map((m) => `<option value="${m}">${monthLabel(m)}</option>`).join('');
    sel.value = state.filter.month;

    const list = filtered();
    const activeCount = state.txns.filter((t) => t.status !== 'removed').length;
    $('#ledgerCount').textContent = `${activeCount} entr${activeCount === 1 ? 'y' : 'ies'}` + (list.length !== activeCount ? ` · ${list.length} shown` : '');
    const box = $('#ledgerList');
    if (!state.loaded) { box.innerHTML = '<div class="empty">Loading…</div>'; return; }
    if (!list.length) {
      box.innerHTML = `<div class="empty">${state.txns.length ? 'No entries match these filters.' : 'No entries yet. Tap <b>Edit</b> at the bottom right to add the first one.'}</div>`;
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
      const into = t.to === 'DRAWER', outof = t.from === 'DRAWER';
      const sign = into ? '+' : outof ? '−' : '';
      const removed = t.status === 'removed';
      const balLine = (into || outof) && !removed && C.running[t.id] !== undefined ? `<span class="r-bal">Drawer ${inr(C.running[t.id])}</span>` : '';
      const badges = (removed ? ' <span class="badge">Reverted</span>' : '') + (t.date > C.T && !removed ? ' <span class="badge sched">Scheduled</span>' : '');
      html += `<div class="row ${removed ? 'removed' : ''}">
        <div class="r-date"><b>${parseYmd(t.date).getDate()}</b>${parseYmd(t.date).toLocaleDateString('en-IN', { month: 'short' })}</div>
        <div>${flowHtml(t).replace('</div>', badges + '</div>')}${t.note ? `<div class="r-note">${esc(t.note)}</div>` : ''}</div>
        <div class="r-amt ${into ? 'in' : 'out'}">${sign}${inr(t.amount)}${balLine}</div>
      </div>`;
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
  let onModalClose = null;
  function openModal(html, { wide = false, onClose } = {}) {
    const m = $('#modal');
    m.className = 'modal' + (wide ? ' wide' : '');
    m.innerHTML = html;
    $('#modalRoot').hidden = false;
    document.body.style.overflow = 'hidden';
    onModalClose = onClose || null;
    return m;
  }
  function closeModal() {
    $('#modalRoot').hidden = true;
    document.body.style.overflow = '';
    $('#modal').innerHTML = '';
    if (onModalClose) { const f = onModalClose; onModalClose = null; f(); }
  }
  const head = (title, back) => `<div class="m-head">${back ? `<button class="m-back" data-back>‹ Back</button>` : ''}<h3>${title}</h3><button class="m-close" data-close aria-label="Close">×</button></div>`;

  function setBusy(btn, on, label) {
    state.busy = on;
    if (!btn) return;
    btn.disabled = on;
    if (on) { btn.dataset.label = btn.innerHTML; btn.innerHTML = `<span class="spinner"></span>${label || 'Saving…'}`; }
    else if (btn.dataset.label) btn.innerHTML = btn.dataset.label;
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
    const m = openModal(`${head('What do you want to do?')}
      <div class="actions">
        <button class="action" data-act="add">${ic('linear-gradient(140deg,#1d5446,#0f3029)', '<path d="M12 5v14M5 12h14"/>')}
          <div><b>Add Txn</b><small>Record cash moving from one place to another</small></div></button>
        <button class="action" data-act="remove">${ic('#b4382f', '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>')}
          <div><b>Remove Txn</b><small>See the latest entries and revert one</small></div></button>
        <button class="action" data-act="major">${ic('#2370cd', '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>')}
          <div><b>Major Edit</b><small>${MODE === 'sheet' ? 'Open the full Google Sheet to change anything' : 'Download everything as a spreadsheet (CSV)'}</small></div></button>
      </div>
      <div class="lock-link"><button data-lock>Lock editing on this device</button></div>`);
    m.addEventListener('click', (e) => {
      const a = e.target.closest('[data-act]');
      if (a) {
        if (a.dataset.act === 'add') showAdd();
        if (a.dataset.act === 'remove') showRemove();
        if (a.dataset.act === 'major') majorEdit();
      }
      if (e.target.closest('[data-lock]')) { closeModal(); lock(); }
    });
  }

  // ---------- Add ----------
  function showAdd(prefill = {}) {
    const f = { from: prefill.from || 'DRAWER', to: prefill.to || '', amount: prefill.amount || '', date: prefill.date || today(), note: prefill.note || '' };
    const picker = (name) => `<div class="pick" data-pick="${name}">${ACCOUNTS.map((a) => `<button type="button" data-v="${a}" style="--c:${COLOR[a]}"><i class="dot" style="--c:${COLOR[a]}"></i>${LABEL[a]}</button>`).join('')}</div>`;
    const yest = ymd(new Date(Date.now() - 864e5));
    const m = openModal(`${head('Add transaction', true)}
      <form id="addForm" autocomplete="off">
        <div class="field"><span class="lbl">From</span>${picker('from')}</div>
        <div class="field"><span class="lbl">To</span>${picker('to')}</div>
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
          <label for="fNote">Note <span style="text-transform:none;letter-spacing:0;font-weight:400">(optional)</span></label>
          <input class="input" id="fNote" maxlength="140" placeholder="e.g. groceries, fees, petrol" value="${esc(f.note)}">
        </div>
        <div class="preview" id="fPrev"></div>
        <button class="btn primary block" id="fSave" type="submit">Save transaction</button>
        <div class="err" id="fErr"></div>
      </form>`, { wide: true });

    const amtEl = $('#fAmt', m), dateEl = $('#fDate', m), noteEl = $('#fNote', m);
    const amount = () => { const v = parseFloat(String(amtEl.value).replace(/[,₹\s]/g, '')); return isFinite(v) ? v : 0; };
    const sync = () => {
      $$('[data-pick="from"] button', m).forEach((b) => { b.classList.toggle('on', b.dataset.v === f.from); });
      $$('[data-pick="to"] button', m).forEach((b) => { b.classList.toggle('on', b.dataset.v === f.to); b.disabled = b.dataset.v === f.from; });
      const a = amount();
      const ok = f.from && f.to && f.from !== f.to && a > 0 && /^\d{4}-\d{2}-\d{2}$/.test(dateEl.value);
      $('#fSave', m).disabled = !ok || state.busy;
      const prev = $('#fPrev', m);
      if (f.from && f.to && a > 0) {
        const when = dateEl.value ? fmtDate(dateEl.value) : '';
        const tag = dateEl.value > today() ? ' <span class="badge sched">Scheduled</span>' : dateEl.value < today() ? ' <span class="badge">Backdated</span>' : '';
        let after = '';
        if (f.from === 'DRAWER') after = `<br>Drawer will have <b>${inr(C.drawer - a)}</b> left.`;
        if (f.to === 'DRAWER') after = `<br>Drawer will have <b>${inr(C.drawer + a)}</b>.`;
        prev.innerHTML = `<b>${inr(a)}</b> from <b>${LABEL[f.from]}</b> to <b>${LABEL[f.to]}</b> on <b>${when}</b>${tag}${after}`;
      } else prev.textContent = 'Pick From, To and an amount.';
    };
    sync();
    m.addEventListener('click', (e) => {
      const pb = e.target.closest('[data-pick] button');
      if (pb && !pb.disabled) {
        const which = pb.parentElement.dataset.pick;
        f[which] = pb.dataset.v;
        if (which === 'from' && f.to === f.from) f.to = '';
        sync();
      }
      const ab = e.target.closest('[data-add]');
      if (ab) { amtEl.value = ab.dataset.add === 'clear' ? '' : String(amount() + Number(ab.dataset.add)); sync(); }
      const db = e.target.closest('[data-date]');
      if (db) { dateEl.value = db.dataset.date; sync(); }
      if (e.target.closest('[data-back]')) showActions();
    });
    amtEl.addEventListener('input', sync);
    dateEl.addEventListener('input', sync);
    $('#addForm', m).addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.busy) return;
      const txn = { id: newId(), date: dateEl.value, from: f.from, to: f.to, amount: Math.round(amount() * 100) / 100, note: noteEl.value.trim() };
      const btn = $('#fSave', m);
      setBusy(btn, true);
      $('#fErr', m).textContent = '';
      try {
        await post('add', { txn });
        setBusy(btn, false);
        closeModal();
        toast(`Saved: ${LABEL[txn.from]} → ${LABEL[txn.to]} ${inr(txn.amount)}`, { action: 'Add another', onAction: () => showAdd({ from: txn.from, date: txn.date }) });
      } catch (err) {
        setBusy(btn, false); sync();
        $('#fErr', m).textContent = err.message;
        if (!state.pass) askPasscode(() => showAdd({ ...f, amount: amtEl.value, date: dateEl.value, note: noteEl.value }));
      }
    });
  }

  // ---------- Remove ----------
  function showRemove() {
    const recent = state.txns.filter((t) => t.status !== 'removed').sort(byEntry).slice(0, 15);
    const reverted = state.txns.filter((t) => t.status === 'removed').sort((a, b) => String(b.removedAt).localeCompare(String(a.removedAt))).slice(0, 5);
    const item = (t, kind) => `<div class="rm-item">
        <div class="info">${flowHtml(t)}<small>${fmtDate(t.date)}${t.addedAt ? ' · added ' + esc(agoTime(t.addedAt)) : ''}${t.note ? ' · ' + esc(t.note) : ''}</small></div>
        <div class="amt">${inr(t.amount)}</div>
        <button class="btn small ${kind === 'remove' ? 'ghost' : 'ghost'}" data-${kind}="${esc(t.id)}">${kind === 'remove' ? 'Revert' : 'Restore'}</button>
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
      setBusy(rb, true, '');
      try {
        await post(isRemove ? 'remove' : 'restore', { id });
        showRemove();
        if (isRemove) toast(`Reverted ${LABEL[t.from]} → ${LABEL[t.to]} ${inr(t.amount)}`, { action: 'Undo', onAction: () => post('restore', { id }).then(() => toast('Restored')).catch((er) => toast(er.message, { error: true })) });
        else toast('Restored');
      } catch (err) {
        setBusy(rb, false);
        toast(err.message, { error: true });
      }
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
    const rows = [['Date', 'From', 'To', 'Amount', 'Note', 'Status', 'Added At']];
    state.txns.slice().sort(chrono).forEach((t) => rows.push([t.date, LABEL[t.from] || t.from, LABEL[t.to] || t.to, t.amount, t.note, t.status === 'removed' ? 'Removed' : 'Active', t.addedAt]));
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

    $('#people').addEventListener('click', (e) => {
      const b = e.target.closest('[data-acct]');
      if (!b) return;
      state.filter.acct = state.filter.acct === b.dataset.acct ? 'ALL' : b.dataset.acct;
      state.limit = PAGE;
      renderPeople(); renderLedger();
      if (state.filter.acct !== 'ALL') $('#ledger').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('#acctChips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-acct]');
      if (!b) return;
      state.filter.acct = b.dataset.acct; state.limit = PAGE;
      renderPeople(); renderLedger();
    });
    $('#monthSel').addEventListener('change', (e) => { state.filter.month = e.target.value; state.limit = PAGE; renderLedger(); });
    let qT;
    $('#searchBox').addEventListener('input', (e) => { clearTimeout(qT); qT = setTimeout(() => { state.filter.q = e.target.value; state.limit = PAGE; renderLedger(); }, 150); });
    $('#showRemoved').addEventListener('change', (e) => { state.filter.showRemoved = e.target.checked; renderLedger(); });
    $('#moreBtn').addEventListener('click', () => { state.limit += PAGE; renderLedger(); });

    const chart = $('#chart'), tip = $('#tooltip');
    chart.addEventListener('mousemove', (e) => {
      const h = e.target.closest('.col-hit');
      $$('.col-hit.on', chart).forEach((x) => x !== h && x.classList.remove('on'));
      if (!h) { tip.hidden = true; return; }
      h.classList.add('on');
      showChartTip(+h.dataset.i, e);
    });
    chart.addEventListener('mouseleave', () => { tip.hidden = true; $$('.col-hit.on', chart).forEach((x) => x.classList.remove('on')); });
    chart.addEventListener('click', (e) => {
      const h = e.target.closest('.col-hit');
      if (!h) return;
      showChartTip(+h.dataset.i, e);
      setTimeout(() => document.addEventListener('click', () => { tip.hidden = true; }, { once: true }), 0);
    });

    let rT;
    window.addEventListener('resize', () => { clearTimeout(rT); rT = setTimeout(() => C && renderChart(), 120); });
    // refresh when coming back to the tab
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && MODE === 'sheet' && (!state.lastSync || Date.now() - state.lastSync > 60000)) load({ silent: true });
    });
    setInterval(renderSync, 30000);
  }

  // ---------- Boot ----------
  function boot() {
    bind();
    updateFab();
    const c = readCache();
    if (c) {
      state.txns = c.txns.map(normTxn).filter(Boolean);
      state.loaded = true;
      state.lastSync = c.at ? new Date(c.at) : null;
    }
    render();
    load({ silent: !!c });
  }
  boot();
})();
