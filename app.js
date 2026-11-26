'use strict';

/* =============================================================
   Day Trade Journal - app.js (v1)
   Shared helpers (CSV, number/date parsing, formatting) live in
   common.js, which index.html loads first.

   Sections:
     1. Storage        <- the ONLY code that touches localStorage
     2. Validation
     3. Calculations
     4. CSV (export, parse, import)
     5. Rendering
     6. Event handlers + startup
   ============================================================= */


/* =============================================================
   1. STORAGE
   To move to Firebase later, replace the bodies of these two
   functions with Firestore calls. They are already async, so
   the rest of the app (which uses `await`) won't need changes.
   ============================================================= */

const STORAGE_KEY = 'tradeJournal.v1.trades';

async function loadTrades() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // localStorage can be edited from DevTools, so treat it as untrusted
    // input and re-validate every record on load.
    return parsed
      .map(validateTrade)
      .filter(result => result.ok)
      .map(result => result.trade);
  } catch (err) {
    console.error('Could not load trades:', err);
    return [];
  }
}

async function saveTrades(trades) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trades));
    return true;
  } catch (err) {
    console.error('Could not save trades:', err);
    alert('Could not save. Browser storage may be full or disabled.');
    return false;
  }
}

/* ===================== end of storage ======================== */


/* =============================================================
   2. VALIDATION
   One function validates every trade, whether it comes from the
   form, a CSV import, or storage. One gate = fewer gaps.
   ============================================================= */

const MAX_SETUP = 50;
const MAX_NOTES = 1000;

// Returns { ok: true, trade } or { ok: false, errors: [...] }
function validateTrade(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, errors: ['not a valid record'] };
  }

  const errors = [];
  const date = String(raw.date ?? '').trim();
  const ticker = String(raw.ticker ?? '').trim().toUpperCase();
  const side = String(raw.side ?? '').trim().toLowerCase();
  const entry = toNumber(raw.entry);
  const exit = toNumber(raw.exit);
  const shares = toNumber(raw.shares);
  const risk = isBlank(raw.risk) ? null : toNumber(raw.risk);
  const setup = String(raw.setup ?? '').trim();
  const notes = String(raw.notes ?? '').trim();

  if (!isValidDate(date)) errors.push('date must be a real date in YYYY-MM-DD format');
  if (!TICKER_RE.test(ticker)) errors.push('ticker must be 1-10 letters, numbers, "." or "-"');
  if (side !== 'long' && side !== 'short') errors.push('side must be "long" or "short"');
  if (!Number.isFinite(entry) || entry <= 0) errors.push('entry must be a number above 0');
  if (!Number.isFinite(exit) || exit <= 0) errors.push('exit must be a number above 0');
  if (!Number.isFinite(shares) || shares <= 0) errors.push('shares must be a number above 0');
  if (risk !== null && (!Number.isFinite(risk) || risk <= 0)) errors.push('risk must be blank or a number above 0');
  if (setup.length > MAX_SETUP) errors.push(`setup must be ${MAX_SETUP} characters or less`);
  if (notes.length > MAX_NOTES) errors.push(`notes must be ${MAX_NOTES} characters or less`);

  if (errors.length) return { ok: false, errors };

  // Build a brand-new object with only known fields, so nothing
  // unexpected from the input is carried along.
  return {
    ok: true,
    trade: {
      id: typeof raw.id === 'string' && raw.id ? raw.id : newId(),
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
      date, ticker, side, entry, exit, shares, risk, setup, notes,
    },
  };
}


/* =============================================================
   3. CALCULATIONS
   ============================================================= */

const round2 = n => Math.round(n * 100) / 100;

// Long: profit when price goes up. Short: profit when price goes down.
function calcPnl(t) {
  const direction = t.side === 'short' ? -1 : 1;
  return round2((t.exit - t.entry) * t.shares * direction);
}

// R-multiple: how many "units of planned risk" you made or lost.
// Pass pnl if you already have it, to avoid computing it twice.
function calcR(t, pnl = calcPnl(t)) {
  return t.risk ? pnl / t.risk : null;
}

// P&L and R for one trade, computed once and reused by both the
// table and the stats panel on each render.
function tradeMetrics(trade) {
  const pnl = calcPnl(trade);
  return { trade, pnl, r: calcR(trade, pnl) };
}

function calcStats(trades) {
  return statsFromMetrics(trades.map(tradeMetrics));
}

function statsFromMetrics(rows) {
  const sum = arr => arr.reduce((total, x) => total + x, 0);
  const pnls = rows.map(row => row.pnl);
  const wins = pnls.filter(p => p > 0);
  const losses = pnls.filter(p => p < 0);   // break-even trades are in neither
  const rs = rows.map(row => row.r).filter(r => r !== null);

  const n = rows.length;
  const total = sum(pnls);
  const grossWin = sum(wins);
  const grossLoss = sum(losses);            // negative number

  let profitFactor = null;
  if (grossLoss < 0) profitFactor = grossWin / Math.abs(grossLoss);
  else if (grossWin > 0) profitFactor = Infinity;  // wins but no losses yet

  return {
    count: n,
    totalPnl: n ? total : null,
    winRate: n ? wins.length / n : null,
    avgWin: wins.length ? grossWin / wins.length : null,
    avgLoss: losses.length ? grossLoss / losses.length : null,
    expectancy: n ? total / n : null,
    profitFactor,
    avgR: rs.length ? sum(rs) / rs.length : null,
  };
}


/* =============================================================
   4. CSV
   ============================================================= */

const CSV_COLUMNS = ['date', 'ticker', 'side', 'entry', 'exit', 'shares', 'risk', 'setup', 'notes'];
const REQUIRED_COLUMNS = ['date', 'ticker', 'side', 'entry', 'exit', 'shares'];
const TEXT_COLUMNS = new Set(['date', 'ticker', 'side', 'setup', 'notes']);
// Column specs for the shared CSV helpers in common.js (header = key here).
const TRADE_CSV_COLUMNS = CSV_COLUMNS.map(col => ({ header: col, key: col, text: TEXT_COLUMNS.has(col) }));

function tradesToCsv(trades) {
  return recordsToCsv(trades, TRADE_CSV_COLUMNS);
}

// Returns { trades: [...valid trades], errors: [...messages] }
function csvToTrades(text) {
  const { rows, error } = csvToRawRecords(text, TRADE_CSV_COLUMNS, REQUIRED_COLUMNS);
  if (error) return { trades: [], errors: [error] };

  const trades = [];
  const errors = [];
  for (const { line, raw } of rows) {
    const result = validateTrade(raw);
    if (result.ok) trades.push(result.trade);
    else errors.push(`Row ${line}: ${result.errors.join('; ')}`);
  }
  return { trades, errors };
}


/* =============================================================
   5. RENDERING
   Security rule: user data is ONLY ever placed with textContent,
   never innerHTML (see makeCell in common.js), so text like
   <img onerror=...> shows up as plain text (prevents XSS).
   ============================================================= */

const fmtR = r => (r === null ? '—' : r.toFixed(2) + 'R');

function compareNewestFirst(a, b) {
  return b.date.localeCompare(a.date) || b.createdAt - a.createdAt;
}

function sortNewestFirst(list) {
  return [...list].sort(compareNewestFirst);
}

// rows: output of tradeMetrics(), so P&L and R are not recomputed here.
function renderTable(rows) {
  const tbody = document.getElementById('trades-body');
  tbody.replaceChildren();

  if (rows.length === 0) {
    const tr = document.createElement('tr');
    const td = makeCell('No trades yet. Add one above or import a CSV.', 'empty');
    td.colSpan = 11;
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  // Build all rows off-screen, then attach once (one reflow, not one per row).
  const fragment = document.createDocumentFragment();
  const sorted = [...rows].sort((a, b) => compareNewestFirst(a.trade, b.trade));
  for (const { trade: t, pnl, r } of sorted) {
    const tr = document.createElement('tr');

    tr.appendChild(makeCell(t.date));
    tr.appendChild(makeCell(t.ticker));
    tr.appendChild(makeCell(t.side === 'long' ? 'Long' : 'Short'));
    tr.appendChild(makeCell(fmtNum(t.shares), 'num'));
    tr.appendChild(makeCell(fmtNum(t.entry), 'num'));
    tr.appendChild(makeCell(fmtNum(t.exit), 'num'));
    tr.appendChild(makeCell(fmtMoney(pnl), `num ${signClass(pnl)}`));
    tr.appendChild(makeCell(fmtR(r), `num ${r === null ? '' : signClass(r)}`));
    tr.appendChild(makeCell(t.setup));

    const notesCell = makeCell(t.notes, 'notes');
    notesCell.title = t.notes;  // full text on hover; .title is also safe (plain text)
    tr.appendChild(notesCell);

    const actionCell = document.createElement('td');
    actionCell.appendChild(makeRowButton('Delete', 'delete-btn', t.id));
    tr.appendChild(actionCell);

    fragment.appendChild(tr);
  }
  tbody.appendChild(fragment);
}

function setStat(id, text, className = '') {
  const el = document.getElementById(id);
  el.textContent = text;
  el.className = className;
}

function renderStats(rows) {
  const s = statsFromMetrics(rows);
  setStat('stat-count', String(s.count));
  setStat('stat-total', fmtMoney(s.totalPnl), signClass(s.totalPnl));
  setStat('stat-winrate', s.winRate === null ? '—' : (s.winRate * 100).toFixed(1) + '%');
  setStat('stat-avgwin', fmtMoney(s.avgWin), signClass(s.avgWin));
  setStat('stat-avgloss', fmtMoney(s.avgLoss), signClass(s.avgLoss));
  setStat('stat-expectancy', fmtMoney(s.expectancy), signClass(s.expectancy));
  setStat('stat-pf',
    s.profitFactor === null ? '—' : s.profitFactor === Infinity ? '∞' : s.profitFactor.toFixed(2),
    s.profitFactor === null ? '' : s.profitFactor >= 1 ? 'pos' : 'neg');
  setStat('stat-avgr', fmtR(s.avgR), s.avgR === null ? '' : signClass(s.avgR));
}

function render() {
  const rows = trades.map(tradeMetrics);
  renderTable(rows);
  renderStats(rows);
}


/* =============================================================
   6. EVENT HANDLERS + STARTUP
   ============================================================= */

let trades = [];

async function onSubmit(event) {
  event.preventDefault();
  const form = event.target;
  const errorEl = document.getElementById('form-error');

  const result = validateTrade(Object.fromEntries(new FormData(form)));
  if (!result.ok) {
    errorEl.textContent = 'Please fix: ' + result.errors.join('; ');
    return;
  }

  trades.push(result.trade);
  await saveTrades(trades);
  errorEl.textContent = '';

  // Keep the date (you usually log several trades from the same day)
  const keptDate = form.elements.date.value;
  form.reset();
  form.elements.date.value = keptDate;
  form.elements.ticker.focus();
  render();
}

async function onTableClick(event) {
  const btn = event.target.closest('.delete-btn');
  if (!btn) return;
  const trade = trades.find(t => t.id === btn.dataset.id);
  if (!trade) return;
  if (!confirm(`Delete ${trade.ticker} ${trade.side} trade from ${trade.date}?`)) return;

  trades = trades.filter(t => t.id !== trade.id);
  await saveTrades(trades);
  render();
}

function onExport() {
  if (trades.length === 0) {
    alert('No trades to export yet.');
    return;
  }
  downloadCsv(`trades-${todayLocal()}.csv`, tradesToCsv(sortNewestFirst(trades)));
}

async function onImportFile(event) {
  const input = event.target;
  const file = input.files[0];
  input.value = '';  // lets you pick the same file again later
  if (!file) return;

  let text;
  try {
    text = await readCsvFile(file);  // enforces the size limit
  } catch (err) {
    alert(err.message);
    return;
  }

  const { trades: imported, errors } = csvToTrades(text);
  if (imported.length === 0) {
    alert('No valid trades found.\n\n' + errors.slice(0, 5).join('\n'));
    return;
  }

  let message = `Add ${imported.length} trade(s) to your existing ${trades.length}?`;
  if (errors.length) {
    message += `\n\n${errors.length} row(s) will be skipped:\n` + errors.slice(0, 5).join('\n');
    if (errors.length > 5) message += `\n...and ${errors.length - 5} more`;
  }
  if (!confirm(message)) return;

  trades = trades.concat(imported);
  await saveTrades(trades);
  render();
}

async function init() {
  const form = document.getElementById('trade-form');
  form.elements.date.value = todayLocal();
  form.addEventListener('submit', onSubmit);

  document.getElementById('trades-body').addEventListener('click', onTableClick);
  document.getElementById('export-btn').addEventListener('click', onExport);

  const fileInput = document.getElementById('import-file');
  document.getElementById('import-btn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', onImportFile);

  trades = await loadTrades();
  render();
}

document.addEventListener('DOMContentLoaded', init);
