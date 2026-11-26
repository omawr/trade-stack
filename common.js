'use strict';

/* =============================================================
   common.js - shared helpers for every page (v1)

   Loaded with a classic <script defer> BEFORE each page script.
   Classic scripts share one global scope, so nothing declared at
   the top level here may be declared again in app.js or
   valuation.js (the browser would throw a SyntaxError).

   Sections:
     1. Input helpers (numbers, dates, ids)
     2. CSV (formula guard, escape, parse, build, file read, download)
     3. Rendering helpers (formatting, safe table cells)
   ============================================================= */


/* =============================================================
   1. INPUT HELPERS
   ============================================================= */

// Letters, digits, "." and "-" only (e.g. BRK.B, RDS-A).
const TICKER_RE = /^[A-Z0-9.\-]{1,10}$/;

function newId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

// "2026-11-25" -> true; "2026-02-31" -> false (checks the date really exists)
function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

// Strict number parsing: blank or non-numeric text becomes NaN, so it
// fails the Number.isFinite() checks instead of silently becoming 0.
function toNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || value.trim() === '') return NaN;
  return Number(value.trim());
}

function isBlank(value) {
  return value === null || value === undefined || String(value).trim() === '';
}

function todayLocal() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}


/* =============================================================
   2. CSV
   ============================================================= */

const MAX_IMPORT_BYTES = 2 * 1024 * 1024;  // 2 MB
const MAX_IMPORT_ROWS = 10000;

// CSV/formula injection guard. Excel and Sheets run cells starting with
// these characters as formulas, e.g. a note of =HYPERLINK("evil.com").
// Prefixing an apostrophe forces the cell to be plain text.
const FORMULA_START = /^[=+\-@\t\r]/;

function guardFormula(s) {
  return FORMULA_START.test(s) ? "'" + s : s;
}

// Only strip an apostrophe WE added (one followed by a trigger char),
// so a note that genuinely starts with ' is left alone.
function unguardFormula(s) {
  return /^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s;
}

function csvEscape(value) {
  const s = String(value);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// columns: [{ header, key, text }]. Text columns get the formula guard;
// numeric columns are written as-is (null/undefined become empty cells).
function recordsToCsv(records, columns) {
  const lines = [columns.map(c => c.header).join(',')];
  for (const record of records) {
    const cells = columns.map(col => {
      let value = record[col.key] ?? '';
      if (col.text) value = guardFormula(String(value));
      return csvEscape(value);
    });
    lines.push(cells.join(','));
  }
  return lines.join('\r\n');
}

// Small CSV parser: handles quoted fields, escaped quotes (""),
// commas and newlines inside quotes, and \n or \r\n line endings.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = text.charCodeAt(0) === 0xFEFF ? 1 : 0;  // skip Excel's BOM

  for (; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  // Drop fully blank lines
  return rows.filter(r => !(r.length === 1 && r[0].trim() === ''));
}

// Turns CSV text into raw objects keyed by column `key`, picking ONLY the
// known columns by header name (anything else in the file is ignored) and
// undoing the formula guard on text columns. The caller still validates
// every row. Returns { rows: [{ line, raw }], error } where error is a
// message for a file-level problem (or null).
function csvToRawRecords(text, columns, requiredHeaders) {
  const table = parseCsv(text);
  if (table.length < 2) return { rows: [], error: 'File has no data rows.' };
  if (table.length - 1 > MAX_IMPORT_ROWS) {
    return { rows: [], error: `Too many rows (max ${MAX_IMPORT_ROWS}).` };
  }

  const header = table[0].map(h => h.trim().toLowerCase());
  const missing = requiredHeaders.filter(h => !header.includes(h));
  if (missing.length) return { rows: [], error: `Missing columns: ${missing.join(', ')}` };

  const positions = columns.map(col => header.indexOf(col.header.toLowerCase()));
  const rows = table.slice(1).map((cells, index) => {
    const raw = {};
    columns.forEach((col, c) => {
      let value = positions[c] >= 0 ? (cells[positions[c]] ?? '') : '';
      if (col.text) value = unguardFormula(value);
      raw[col.key] = value;
    });
    return { line: index + 2, raw };  // +2: 1-based and skip the header
  });
  return { rows, error: null };
}

// Reads a picked file as text, refusing oversized files before reading
// them so a huge file can't freeze the tab.
async function readCsvFile(file) {
  if (file.size > MAX_IMPORT_BYTES) {
    throw new Error(`File is too large (max ${MAX_IMPORT_BYTES / 1024 / 1024} MB).`);
  }
  try {
    return await file.text();
  } catch (err) {
    throw new Error('Could not read that file.');
  }
}

function downloadCsv(filename, csvText) {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}


/* =============================================================
   3. RENDERING HELPERS
   Security rule: user data is ONLY ever placed with textContent,
   never innerHTML, so text like <img onerror=...> shows up as
   plain text instead of running as code (prevents XSS).
   ============================================================= */

const moneyFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const fmtMoney = n => (n === null ? '—' : moneyFmt.format(n));
const fmtNum = n => n.toLocaleString('en-US', { maximumFractionDigits: 4 });
const signClass = n => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');

function makeCell(text, className) {
  const td = document.createElement('td');
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

// Small button for table rows; the record id travels in a data attribute
// (set via dataset, which stores plain text) so one click handler on the
// table can find it.
function makeRowButton(label, className, id) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  btn.dataset.id = id;
  return btn;
}
