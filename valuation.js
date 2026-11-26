'use strict';

/* =============================================================
   Valuation - valuation.js (v1)
   Educational intrinsic-value estimates from user-entered data.
   Shared helpers (CSV, number/date parsing, formatting) live in
   common.js, which valuation.html loads first.

   Units: every rate is STORED in percent, exactly as typed
   (riskFreePct: 4.3 means 4.3%), so the form, CSV, and storage all
   match. The model functions take DECIMALS (0.043); runValuation()
   is the single place that converts.

   Sections:
     1. Storage        <- the ONLY code that touches localStorage
     2. Validation (macro, industries, companies)
     3. Models         <- pure math, no DOM, testable in Node
     4. CSV (companies)
     5. Rendering
     6. Event handlers + startup
   ============================================================= */


/* =============================================================
   1. STORAGE
   To move to Firebase later, replace the bodies of these
   functions with Firestore calls. They are already async.
   Everything loaded is re-validated, since localStorage can be
   edited from DevTools.
   ============================================================= */

const VAL_KEYS = {
  macro: 'valuation.v1.macro',
  industries: 'valuation.v1.industries',
  companies: 'valuation.v1.companies',
};

function readJson(key) {
  const raw = localStorage.getItem(key);
  return raw ? JSON.parse(raw) : null;
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.error('Could not save', key, err);
    alert('Could not save. Browser storage may be full or disabled.');
    return false;
  }
}

// Keeps only the records that pass validation.
function validList(parsed, validate, max) {
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, max).map(validate).filter(r => r.ok).map(r => r.value);
}

async function loadMacro() {
  try {
    const result = validateMacro(readJson(VAL_KEYS.macro) || {});
    return result.ok ? result.value : emptyMacro();
  } catch (err) {
    console.error('Could not load macro inputs:', err);
    return emptyMacro();
  }
}

async function saveMacro(macro) {
  return writeJson(VAL_KEYS.macro, macro);
}

// Returns null if industries were never saved, so the page can seed
// example rows on first visit (an empty saved list stays empty).
async function loadIndustries() {
  try {
    const parsed = readJson(VAL_KEYS.industries);
    return parsed === null ? null : validList(parsed, validateIndustry, MAX_INDUSTRIES);
  } catch (err) {
    console.error('Could not load industries:', err);
    return [];
  }
}

async function saveIndustries(list) {
  return writeJson(VAL_KEYS.industries, list);
}

async function loadCompanies() {
  try {
    return validList(readJson(VAL_KEYS.companies), validateCompany, MAX_IMPORT_ROWS);
  } catch (err) {
    console.error('Could not load companies:', err);
    return [];
  }
}

async function saveCompanies(list) {
  return writeJson(VAL_KEYS.companies, list);
}

/* ===================== end of storage ======================== */


/* =============================================================
   2. VALIDATION
   Each record type has one validator used by the form, CSV
   import, and storage. Each builds a brand-new object from the
   known fields only. Field specs below drive validation, the
   form, and the CSV columns, so they can't drift apart.
   ============================================================= */

const MAX_INDUSTRIES = 200;
const MAX_NAME = 100;
const MAX_INDUSTRY_NAME = 60;
const MAX_ID = 64;
const MAX_DOLLARS = 1e15;   // ~ $1 quadrillion: far above any real company

// A number field spec: { key, label, min, max, exclusiveMin, required }
function readNumberField(raw, spec, errors) {
  const input = raw[spec.key];
  if (isBlank(input)) {
    if (spec.required) errors.push(`${spec.label} is required`);
    return null;
  }
  const n = toNumber(input);
  const tooLow = spec.exclusiveMin ? n <= spec.min : n < spec.min;
  if (!Number.isFinite(n) || tooLow || n > spec.max) {
    const low = spec.exclusiveMin ? `above ${spec.min}` : `at least ${spec.min}`;
    errors.push(`${spec.label} must be a number ${low} and at most ${spec.max}`);
    return null;
  }
  return n;
}

function readNumberFields(raw, specs, errors) {
  const out = {};
  for (const spec of specs) out[spec.key] = readNumberField(raw, spec, errors);
  return out;
}

function readId(raw) {
  return typeof raw.id === 'string' && raw.id && raw.id.length <= MAX_ID ? raw.id : newId();
}

// ---------- Macro ----------
// Ranges are wide sanity bounds, not opinions about "normal" values.
const MACRO_FIELDS = [
  { key: 'riskFreePct', label: 'Risk-free rate (%)', min: -5, max: 25 },
  { key: 'erpPct', label: 'Equity risk premium (%)', min: 0, max: 20 },
  { key: 'growthCapPct', label: 'Long-run growth cap (%)', min: -5, max: 10 },
  { key: 'aaaYieldPct', label: 'AAA bond yield (%)', min: 0, max: 30 },
];

function emptyMacro() {
  return { asOf: '', riskFreePct: null, erpPct: null, growthCapPct: null, aaaYieldPct: null };
}

// Returns { ok: true, value } or { ok: false, errors }
function validateMacro(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['not a valid record'] };
  const errors = [];
  const asOf = String(raw.asOf ?? '').trim();
  if (asOf !== '' && !isValidDate(asOf)) errors.push('as-of date must be a real date (YYYY-MM-DD)');
  const numbers = readNumberFields(raw, MACRO_FIELDS, errors);
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { asOf, ...numbers } };
}

// ---------- Industry profiles ----------
const INDUSTRY_NUMBER_FIELDS = [
  { key: 'pe', label: 'Median P/E', min: 0, exclusiveMin: true, max: 1000 },
  { key: 'evEbitda', label: 'Median EV/EBITDA', min: 0, exclusiveMin: true, max: 1000 },
];

// Placeholder rows so the page works on first visit. These are NOT
// current market data; the UI labels them and the user should replace
// them (e.g. from Damodaran's industry datasets).
const EXAMPLE_INDUSTRIES = [
  { name: 'Software (example)', pe: 30, evEbitda: 20 },
  { name: 'Semiconductors (example)', pe: 25, evEbitda: 18 },
  { name: 'Retail (example)', pe: 18, evEbitda: 10 },
  { name: 'Utilities (example)', pe: 17, evEbitda: 11 },
];

function seedIndustries() {
  return EXAMPLE_INDUSTRIES.map(row => validateIndustry({ ...row, isExample: true }).value);
}

function validateIndustry(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['not a valid record'] };
  const errors = [];
  const name = String(raw.name ?? '').trim();
  if (!name) errors.push('industry name is required');
  if (name.length > MAX_INDUSTRY_NAME) errors.push(`industry name must be ${MAX_INDUSTRY_NAME} characters or less`);
  const numbers = readNumberFields(raw, INDUSTRY_NUMBER_FIELDS, errors);
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: { id: readId(raw), name, ...numbers, isExample: raw.isExample === true },
  };
}

// ---------- Companies ----------
// `header` is the CSV column name. Dollar amounts are plain dollars
// (not millions). Only ticker, price, and shares are required; a blank
// optional field just means models that need it show a reason instead.
const COMPANY_TEXT_FIELDS = [
  { key: 'ticker', header: 'ticker' },
  { key: 'name', header: 'name' },
  { key: 'industry', header: 'industry' },
];
const COMPANY_NUMBER_FIELDS = [
  { key: 'price', header: 'price', label: 'Share price', min: 0, exclusiveMin: true, max: 1e7, required: true },
  { key: 'shares', header: 'shares', label: 'Diluted shares', min: 0, exclusiveMin: true, max: 1e13, required: true },
  { key: 'eps', header: 'eps', label: 'EPS', min: -1e6, max: 1e6 },
  { key: 'bvps', header: 'bvps', label: 'Book value per share', min: -1e7, max: 1e7 },
  { key: 'fcff', header: 'fcff', label: 'FCFF', min: -MAX_DOLLARS, max: MAX_DOLLARS },
  { key: 'ebitda', header: 'ebitda', label: 'EBITDA', min: -MAX_DOLLARS, max: MAX_DOLLARS },
  { key: 'debt', header: 'debt', label: 'Total debt', min: 0, max: MAX_DOLLARS },
  { key: 'cash', header: 'cash', label: 'Cash', min: 0, max: MAX_DOLLARS },
  { key: 'dps', header: 'dps', label: 'Dividends per share', min: 0, max: 1e6 },
  { key: 'beta', header: 'beta', label: 'Beta', min: -3, max: 10 },
  { key: 'growthPct', header: 'growth_pct', label: 'Growth years 1-5 (%)', min: -50, max: 100 },
  { key: 'terminalGrowthPct', header: 'terminal_growth_pct', label: 'Terminal growth (%)', min: -5, max: 10 },
  { key: 'costOfDebtPct', header: 'cost_of_debt_pct', label: 'Pre-tax cost of debt (%)', min: 0, max: 50 },
  { key: 'taxRatePct', header: 'tax_rate_pct', label: 'Tax rate (%)', min: 0, max: 100 },
];

function validateCompany(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['not a valid record'] };
  const errors = [];
  const ticker = String(raw.ticker ?? '').trim().toUpperCase();
  const name = String(raw.name ?? '').trim();
  const industry = String(raw.industry ?? '').trim();

  if (!TICKER_RE.test(ticker)) errors.push('ticker must be 1-10 letters, numbers, "." or "-"');
  if (name.length > MAX_NAME) errors.push(`name must be ${MAX_NAME} characters or less`);
  if (industry.length > MAX_INDUSTRY_NAME) errors.push(`industry must be ${MAX_INDUSTRY_NAME} characters or less`);
  const numbers = readNumberFields(raw, COMPANY_NUMBER_FIELDS, errors);

  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { id: readId(raw), ticker, name, industry, ...numbers } };
}


/* =============================================================
   3. MODELS (pure calculations)
   No DOM or storage here. Inputs are plain numbers with rates as
   DECIMALS (0.08 = 8%); null means "not entered".
   Every model returns { value, formula, note } on success or
   { value: null, reason } when it does not apply.
   ============================================================= */

const DCF_YEARS = 5;

const has = v => typeof v === 'number' && Number.isFinite(v);
const pctText = x => (x * 100).toFixed(2) + '%';
const numText = x => x.toLocaleString('en-US', { maximumFractionDigits: 2 });
const result = (value, formula, note = '') => ({ value, formula, note });
const noResult = reason => ({ value: null, reason });

// CAPM: investors demand the risk-free rate plus a premium scaled by
// how much the stock moves with the market (beta).
function costOfEquity({ rf, beta, erp }) {
  if (!has(rf)) return noResult('Risk-free rate is missing (macro inputs).');
  if (!has(erp)) return noResult('Equity risk premium is missing (macro inputs).');
  if (!has(beta)) return noResult('Beta is missing.');
  const re = rf + beta * erp;
  return result(re, `re = ${pctText(rf)} + ${beta} × ${pctText(erp)} = ${pctText(re)}`);
}

// WACC weights each funding source by its market size. Debt is cheaper
// after tax because interest is tax deductible, hence rd × (1 - tax).
// Book debt stands in for market value of debt (a common simplification).
function wacc({ price, shares, debt, re, rd, tax }) {
  if (!has(re)) return noResult('Cost of equity is unavailable.');
  if (!has(price) || !has(shares) || price <= 0 || shares <= 0) return noResult('Price and shares are required.');
  if (!has(debt)) return noResult('Total debt is missing (enter 0 if none).');
  const E = price * shares;
  const D = debt;
  if (D === 0) {
    return result(re, `No debt, so WACC = cost of equity = ${pctText(re)}`);
  }
  if (!has(rd)) return noResult('Pre-tax cost of debt is missing.');
  if (!has(tax)) return noResult('Tax rate is missing.');
  const w = (E / (D + E)) * re + (D / (D + E)) * rd * (1 - tax);
  const wE = pctText(E / (D + E));
  const wD = pctText(D / (D + E));
  return result(w, `WACC = ${wE} × ${pctText(re)} + ${wD} × ${pctText(rd)} × (1 - ${pctText(tax)}) = ${pctText(w)}`);
}

// No company can outgrow the economy forever, so terminal growth is
// capped at the long-run nominal growth rate from the macro inputs.
function cappedTerminalGrowth({ gT, cap }) {
  if (!has(gT)) return noResult('Terminal growth is missing.');
  if (!has(cap)) return result(gT, `gT = ${pctText(gT)}`, 'No growth cap set in macro inputs, so it is uncapped.');
  const g = Math.min(gT, cap);
  const note = gT > cap ? `Your ${pctText(gT)} was capped at the macro limit.` : '';
  return result(g, `gT = min(${pctText(gT)}, ${pctText(cap)}) = ${pctText(g)}`, note);
}

// Core two-stage FCFF DCF math, per share. Returns a number (can be
// negative if net debt exceeds enterprise value) or null when the
// discount rate does not exceed terminal growth (the perpetuity formula
// only converges when r > g).
function dcfPerShare({ fcff, g1, wacc, gT, debt, cash, shares }) {
  if (wacc <= gT || 1 + wacc <= 0) return null;
  let pvStage1 = 0;
  let fcf = fcff;
  for (let t = 1; t <= DCF_YEARS; t++) {
    fcf *= 1 + g1;                               // FCF in year t
    pvStage1 += fcf / Math.pow(1 + wacc, t);     // discounted back to today
  }
  const terminalValue = (fcf * (1 + gT)) / (wacc - gT);   // value at end of year 5
  const pvTerminal = terminalValue / Math.pow(1 + wacc, DCF_YEARS);
  const enterpriseValue = pvStage1 + pvTerminal;
  const equityValue = enterpriseValue - (debt - cash);    // subtract net debt
  return equityValue / shares;
}

// Shared input checks for the DCF family. Returns a reason string or null.
function dcfInputProblem({ fcff, g1, wacc, gT, debt, cash, shares }) {
  if (!has(fcff)) return 'FCFF is missing.';
  if (fcff <= 0) return 'FCFF is zero or negative, so a cash-flow DCF does not apply.';
  if (!has(g1)) return 'Growth rate (years 1-5) is missing.';
  if (!has(wacc)) return 'WACC is unavailable (see derived inputs).';
  if (!has(gT)) return 'Terminal growth is unavailable.';
  if (!has(debt) || !has(cash)) return 'Total debt and cash are required (enter 0 if none).';
  if (!has(shares) || shares <= 0) return 'Shares are required.';
  if (wacc <= gT) return `WACC (${pctText(wacc)}) must be above terminal growth (${pctText(gT)}).`;
  return null;
}

function dcfModel(inputs) {
  const problem = dcfInputProblem(inputs);
  if (problem) return noResult(problem);
  const value = dcfPerShare(inputs);
  if (value <= 0) return noResult('Net debt exceeds the estimated enterprise value.');
  const { g1, wacc, gT } = inputs;
  return result(value,
    `5 yrs of FCFF growing ${pctText(g1)}, terminal growth ${pctText(gT)}, discounted at ${pctText(wacc)}; minus net debt, ÷ shares`,
    'Very sensitive to WACC and growth; see the sensitivity table.');
}

// 3x3 grid: WACC -1/0/+1 pp (rows) by terminal growth -0.5/0/+0.5 pp
// (columns). Cells where WACC <= g are null.
function dcfSensitivity(inputs) {
  const problem = dcfInputProblem(inputs);
  if (problem) return noResult(problem);
  const waccs = [-0.01, 0, 0.01].map(d => inputs.wacc + d);
  const growths = [-0.005, 0, 0.005].map(d => inputs.gT + d);
  const values = waccs.map(w => growths.map(g =>
    w <= g ? null : dcfPerShare({ ...inputs, wacc: w, gT: g })));
  return { value: values, waccs, growths };
}

// Reverse DCF: what 5-year growth rate makes the DCF equal today's
// price? Uses bisection, which works because (with positive FCFF) the
// DCF value rises steadily as growth rises.
const REVERSE_LOW = -0.5;
const REVERSE_HIGH = 1.0;

function reverseDcf(inputs) {
  const problem = dcfInputProblem({ ...inputs, g1: 0 });
  if (problem) return noResult(problem);
  if (!has(inputs.price) || inputs.price <= 0) return noResult('Share price is required.');
  const gap = g => dcfPerShare({ ...inputs, g1: g }) - inputs.price;

  let lo = REVERSE_LOW;
  let hi = REVERSE_HIGH;
  if (gap(lo) > 0) return noResult('Price implies growth below -50% per year (outside the search range).');
  if (gap(hi) < 0) return noResult('Price implies growth above 100% per year (outside the search range).');
  for (let i = 0; i < 200 && hi - lo > 1e-12; i++) {
    const mid = (lo + hi) / 2;
    if (gap(mid) < 0) lo = mid; else hi = mid;
  }
  const g = (lo + hi) / 2;
  return result(g, `Growth that makes the DCF equal ${numText(inputs.price)} = ${pctText(g)} per year`);
}

// Graham number: Benjamin Graham's ceiling for a defensive investor,
// P/E of 15 x P/B of 1.5 = 22.5.
function grahamNumber({ eps, bvps }) {
  if (!has(eps) || !has(bvps)) return noResult('EPS and book value per share are required.');
  if (eps <= 0 || bvps <= 0) return noResult('Needs positive EPS and positive book value.');
  const value = Math.sqrt(22.5 * eps * bvps);
  return result(value, `sqrt(22.5 × ${numText(eps)} × ${numText(bvps)})`,
    'Best suited to stable, asset-heavy companies.');
}

// Graham's revised formula (1974): 8.5 = P/E for a no-growth company,
// 4.4 = AAA yield when he wrote it, so dividing by today's yield Y
// adjusts for current rates. g and Y are in PERCENT units here.
function grahamRevised({ eps, growthPct, aaaYieldPct }) {
  if (!has(eps)) return noResult('EPS is missing.');
  if (eps <= 0) return noResult('Needs positive EPS.');
  if (!has(growthPct)) return noResult('Growth rate is missing.');
  if (!has(aaaYieldPct) || aaaYieldPct <= 0) return noResult('AAA bond yield is missing or zero (macro inputs).');
  const multiplier = 8.5 + 2 * growthPct;
  if (multiplier <= 0) return noResult('Growth is too negative for this formula.');
  const value = (eps * multiplier * 4.4) / aaaYieldPct;
  return result(value, `${numText(eps)} × (8.5 + 2 × ${numText(growthPct)}) × 4.4 ÷ ${numText(aaaYieldPct)}`,
    'Graham meant g as a 7-10 year growth estimate; high g inflates this quickly.');
}

function relativePe({ eps, industryPe }) {
  if (!has(eps)) return noResult('EPS is missing.');
  if (eps <= 0) return noResult('Needs positive EPS.');
  if (!has(industryPe)) return noResult('Industry median P/E is missing (pick an industry).');
  const value = eps * industryPe;
  return result(value, `${numText(eps)} × ${numText(industryPe)} industry P/E`,
    'Assumes the company deserves the industry median multiple.');
}

// EV/EBITDA prices the whole firm, so net debt is removed to get to
// the equity holders' share.
function relativeEvEbitda({ ebitda, multiple, debt, cash, shares }) {
  if (!has(ebitda)) return noResult('EBITDA is missing.');
  if (ebitda <= 0) return noResult('Needs positive EBITDA.');
  if (!has(multiple)) return noResult('Industry median EV/EBITDA is missing (pick an industry).');
  if (!has(debt) || !has(cash)) return noResult('Total debt and cash are required (enter 0 if none).');
  if (!has(shares) || shares <= 0) return noResult('Shares are required.');
  const value = (ebitda * multiple - (debt - cash)) / shares;
  if (value <= 0) return noResult('Net debt exceeds the implied enterprise value.');
  return result(value, `(EBITDA × ${numText(multiple)} - net debt) ÷ shares`,
    'Assumes the company deserves the industry median multiple.');
}

// Gordon growth DDM: next year's dividend divided by (required return
// minus growth). Only meaningful for steady dividend payers.
function gordonDdm({ dps, re, gT }) {
  if (!has(dps) || dps <= 0) return noResult('Needs a dividend above 0.');
  if (!has(re)) return noResult('Cost of equity is unavailable.');
  if (!has(gT)) return noResult('Terminal growth is unavailable.');
  if (re <= gT) return noResult(`Cost of equity (${pctText(re)}) must be above growth (${pctText(gT)}).`);
  const value = (dps * (1 + gT)) / (re - gT);
  return result(value, `${numText(dps)} × (1 + ${pctText(gT)}) ÷ (${pctText(re)} - ${pctText(gT)})`,
    'Uses terminal growth as the forever dividend growth rate.');
}

function median(sorted) {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Median is the composite because one wild model (e.g. a DCF with
// aggressive growth) moves an average a lot but a median very little.
function summarize(values, price) {
  const list = values.filter(has).sort((a, b) => a - b);
  if (list.length === 0) return noResult('No model produced a value yet. Fill in more inputs.');
  const mid = median(list);
  const low = list[0];
  const high = list[list.length - 1];
  let label = 'Price is within the estimated range';
  if (price < low) label = 'Price is below the estimated range';
  else if (price > high) label = 'Price is above the estimated range';
  return {
    value: mid,
    count: list.length,
    low,
    high,
    marginOfSafety: (mid - price) / mid,   // share of value you'd keep as a cushion
    label,
  };
}

// Glue: converts stored percent fields to decimals once, then runs
// every model. `industry` may be null.
function runValuation(company, macro, industry) {
  const pct = v => (has(v) ? v / 100 : null);
  const c = company;
  const re = costOfEquity({ rf: pct(macro.riskFreePct), beta: c.beta, erp: pct(macro.erpPct) });
  const w = wacc({ price: c.price, shares: c.shares, debt: c.debt, re: re.value,
    rd: pct(c.costOfDebtPct), tax: pct(c.taxRatePct) });
  const gT = cappedTerminalGrowth({ gT: pct(c.terminalGrowthPct), cap: pct(macro.growthCapPct) });

  const dcfInputs = { fcff: c.fcff, g1: pct(c.growthPct), wacc: w.value, gT: gT.value,
    debt: c.debt, cash: c.cash, shares: c.shares, price: c.price };
  const missingIndustry = c.industry && !industry ? `Industry "${c.industry}" not found in profiles.` : null;

  const models = [
    { name: 'Two-stage DCF (FCFF)', ...dcfModel(dcfInputs) },
    { name: 'Graham number', ...grahamNumber(c) },
    { name: 'Graham revised formula', ...grahamRevised({ eps: c.eps, growthPct: c.growthPct, aaaYieldPct: macro.aaaYieldPct }) },
    { name: 'Relative P/E', ...(missingIndustry ? noResult(missingIndustry)
      : relativePe({ eps: c.eps, industryPe: industry ? industry.pe : null })) },
    { name: 'Relative EV/EBITDA', ...(missingIndustry ? noResult(missingIndustry)
      : relativeEvEbitda({ ebitda: c.ebitda, multiple: industry ? industry.evEbitda : null,
        debt: c.debt, cash: c.cash, shares: c.shares })) },
    { name: 'Gordon dividend discount', ...gordonDdm({ dps: c.dps, re: re.value, gT: gT.value }) },
  ];

  // Seeded example multiples are placeholders, so say so next to any
  // value that depends on them.
  if (industry && industry.isExample) {
    for (const m of models.slice(3, 5)) {
      if (m.value !== null) m.note += ' Uses EXAMPLE industry values, not current data.';
    }
  }

  return {
    derived: { re, wacc: w, gT, reverse: reverseDcf(dcfInputs) },
    models,
    sensitivity: dcfSensitivity(dcfInputs),
    summary: summarize(models.map(m => m.value), c.price),
  };
}


/* =============================================================
   4. CSV (companies)
   Header (column order doesn't matter; ticker, price, shares
   are required):
   ticker,name,industry,price,shares,eps,bvps,fcff,ebitda,debt,
   cash,dps,beta,growth_pct,terminal_growth_pct,cost_of_debt_pct,
   tax_rate_pct
   ============================================================= */

const COMPANY_CSV_COLUMNS = [
  ...COMPANY_TEXT_FIELDS.map(f => ({ header: f.header, key: f.key, text: true })),
  ...COMPANY_NUMBER_FIELDS.map(f => ({ header: f.header, key: f.key, text: false })),
];
const COMPANY_REQUIRED_HEADERS = ['ticker', 'price', 'shares'];

function companiesToCsv(list) {
  return recordsToCsv(list, COMPANY_CSV_COLUMNS);
}

// Returns { companies: [...valid], errors: [...messages] }
function csvToCompanies(text) {
  const { rows, error } = csvToRawRecords(text, COMPANY_CSV_COLUMNS, COMPANY_REQUIRED_HEADERS);
  if (error) return { companies: [], errors: [error] };
  const companies = [];
  const errors = [];
  for (const { line, raw } of rows) {
    const checked = validateCompany(raw);
    if (checked.ok) companies.push(checked.value);
    else errors.push(`Row ${line}: ${checked.errors.join('; ')}`);
  }
  return { companies, errors };
}


/* =============================================================
   5. RENDERING
   User data is only placed with textContent (makeCell in
   common.js) or form .value, never innerHTML.
   ============================================================= */

let macro = emptyMacro();
let industries = [];
let companies = [];
let selectedId = '';

const fmtPct = x => (has(x) ? pctText(x) : '—');
const fmtOptional = x => (has(x) ? fmtNum(x) : '—');

function findIndustry(name) {
  const key = String(name).toLowerCase();
  return industries.find(i => i.name.toLowerCase() === key) || null;
}

function emptyRow(tbody, colSpan, text) {
  const tr = document.createElement('tr');
  const td = makeCell(text, 'empty');
  td.colSpan = colSpan;
  tr.appendChild(td);
  tbody.appendChild(tr);
}

function renderMacro() {
  const form = document.getElementById('macro-form');
  form.elements.asOf.value = macro.asOf;
  for (const f of MACRO_FIELDS) form.elements[f.key].value = has(macro[f.key]) ? macro[f.key] : '';
}

function renderIndustries() {
  const tbody = document.getElementById('industries-body');
  tbody.replaceChildren();
  if (industries.length === 0) emptyRow(tbody, 5, 'No industry profiles yet.');
  const fragment = document.createDocumentFragment();
  for (const ind of industries) {
    const tr = document.createElement('tr');
    tr.appendChild(makeCell(ind.name));
    tr.appendChild(makeCell(fmtOptional(ind.pe), 'num'));
    tr.appendChild(makeCell(fmtOptional(ind.evEbitda), 'num'));
    tr.appendChild(makeCell(ind.isExample ? 'Example values, replace with current data' : 'User data',
      ind.isExample ? 'example-tag' : 'muted'));
    const actions = document.createElement('td');
    actions.appendChild(makeRowButton('Edit', 'edit-btn', ind.id));
    actions.appendChild(makeRowButton('Delete', 'delete-btn', ind.id));
    tr.appendChild(actions);
    fragment.appendChild(tr);
  }
  tbody.appendChild(fragment);

  // Industry dropdown in the company form (option text via textContent).
  const select = document.getElementById('company-form').elements.industry;
  const current = select.value;
  select.replaceChildren(new Option('(none)', ''));
  for (const ind of industries) {
    const opt = document.createElement('option');
    opt.value = ind.name;
    opt.textContent = ind.name;
    select.appendChild(opt);
  }
  const match = findIndustry(current);
  select.value = match ? match.name : '';
}

function renderCompanies() {
  const tbody = document.getElementById('companies-body');
  tbody.replaceChildren();
  const sorted = [...companies].sort((a, b) => a.ticker.localeCompare(b.ticker));
  if (sorted.length === 0) emptyRow(tbody, 5, 'No companies yet. Add one above or import a CSV.');
  const fragment = document.createDocumentFragment();
  for (const c of sorted) {
    const tr = document.createElement('tr');
    tr.appendChild(makeCell(c.ticker));
    tr.appendChild(makeCell(c.name));
    tr.appendChild(makeCell(c.industry || '—'));
    tr.appendChild(makeCell(fmtMoney(c.price), 'num'));
    const actions = document.createElement('td');
    actions.appendChild(makeRowButton('Edit', 'edit-btn', c.id));
    actions.appendChild(makeRowButton('Delete', 'delete-btn', c.id));
    tr.appendChild(actions);
    fragment.appendChild(tr);
  }
  tbody.appendChild(fragment);

  const select = document.getElementById('company-select');
  select.replaceChildren(new Option('Select a company', ''));
  for (const c of sorted) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = c.name ? `${c.ticker} - ${c.name}` : c.ticker;
    select.appendChild(opt);
  }
  if (!companies.some(c => c.id === selectedId)) selectedId = sorted.length ? sorted[0].id : '';
  select.value = selectedId;
}

function setText(id, text, className = '') {
  const el = document.getElementById(id);
  el.textContent = text;
  el.className = className;
}

// Shows a derived value, or its reason when it could not be computed.
function setDerived(id, res, format) {
  if (res.value === null) setText(id, 'n/a: ' + res.reason, 'muted');
  else setText(id, format(res.value) + (res.note ? ` (${res.note})` : ''));
}

function renderResults() {
  const company = companies.find(c => c.id === selectedId);
  document.getElementById('results-body-wrap').hidden = !company;
  document.getElementById('results-empty').hidden = Boolean(company);
  if (!company) return;

  const v = runValuation(company, macro, findIndustry(company.industry || ''));
  const price = company.price;

  setText('derived-price', fmtMoney(price));
  setDerived('derived-re', v.derived.re, pctText);
  setDerived('derived-wacc', v.derived.wacc, pctText);
  setDerived('derived-gt', v.derived.gT, pctText);
  setDerived('derived-reverse', v.derived.reverse, g =>
    `${pctText(g)} per year (you entered ${fmtPct(has(company.growthPct) ? company.growthPct / 100 : null)})`);

  const tbody = document.getElementById('models-body');
  tbody.replaceChildren();
  const fragment = document.createDocumentFragment();
  for (const m of v.models) {
    const tr = document.createElement('tr');
    tr.appendChild(makeCell(m.name));
    if (m.value === null) {
      tr.appendChild(makeCell('—', 'num'));
      tr.appendChild(makeCell('—', 'num'));
      tr.appendChild(makeCell(m.reason, 'muted wrap'));
    } else {
      const upside = (m.value - price) / price;
      tr.appendChild(makeCell(fmtMoney(m.value), 'num'));
      tr.appendChild(makeCell(pctText(upside), `num ${signClass(upside)}`));
      tr.appendChild(makeCell(m.note ? `${m.formula}. ${m.note}` : m.formula, 'wrap'));
    }
    fragment.appendChild(tr);
  }
  tbody.appendChild(fragment);

  const s = v.summary;
  if (s.value === null) {
    setText('sum-count', '0 of 6');
    ['sum-low', 'sum-median', 'sum-high', 'sum-mos'].forEach(id => setText(id, '—'));
    setText('sum-label', s.reason, 'muted');
  } else {
    setText('sum-count', `${s.count} of ${v.models.length}`);
    setText('sum-low', fmtMoney(s.low));
    setText('sum-median', fmtMoney(s.value));
    setText('sum-high', fmtMoney(s.high));
    setText('sum-mos', pctText(s.marginOfSafety), signClass(s.marginOfSafety));
    setText('sum-label', s.label);
  }

  renderSensitivity(v.sensitivity);
}

function renderSensitivity(sens) {
  const table = document.getElementById('sensitivity-table');
  const note = document.getElementById('sensitivity-note');
  table.replaceChildren();
  if (sens.value === null) {
    note.textContent = 'Not available: ' + sens.reason;
    return;
  }
  note.textContent = 'DCF value per share. Rows: WACC. Columns: terminal growth. Center cell = base case.';
  const makeTh = text => {
    const th = document.createElement('th');
    th.textContent = text;
    return th;
  };
  const head = document.createElement('tr');
  head.appendChild(makeTh('WACC / gT'));
  for (const g of sens.growths) head.appendChild(makeTh(pctText(g)));
  table.appendChild(head);
  sens.waccs.forEach((w, row) => {
    const tr = document.createElement('tr');
    tr.appendChild(makeTh(pctText(w)));
    sens.value[row].forEach((cell, col) => {
      const base = row === 1 && col === 1 ? ' base' : '';
      tr.appendChild(makeCell(cell === null ? 'n/a' : fmtMoney(cell), `num${base} ${cell === null ? '' : signClass(cell)}`));
    });
    table.appendChild(tr);
  });
}

function renderAll() {
  renderMacro();
  renderIndustries();
  renderCompanies();
  renderResults();
}


/* =============================================================
   6. EVENT HANDLERS + STARTUP
   ============================================================= */

function showErrors(id, errors) {
  document.getElementById(id).textContent = errors.length ? 'Please fix: ' + errors.join('; ') : '';
}

async function onMacroSubmit(event) {
  event.preventDefault();
  const checked = validateMacro(Object.fromEntries(new FormData(event.target)));
  if (!checked.ok) return showErrors('macro-error', checked.errors);
  showErrors('macro-error', []);
  macro = checked.value;
  await saveMacro(macro);
  renderResults();
}

function resetIndustryForm() {
  const form = document.getElementById('industry-form');
  form.reset();
  form.elements.id.value = '';
  showErrors('industry-error', []);
}

async function onIndustrySubmit(event) {
  event.preventDefault();
  const form = event.target;
  const raw = Object.fromEntries(new FormData(form));
  const existing = industries.find(i => i.id === raw.id);
  const checked = validateIndustry(raw);   // isExample is dropped: user-entered data now
  const errors = checked.ok ? [] : checked.errors;
  const clash = checked.ok && industries.find(i =>
    i.id !== raw.id && i.name.toLowerCase() === checked.value.name.toLowerCase());
  if (clash) errors.push(`an industry named "${clash.name}" already exists`);
  if (!existing && industries.length >= MAX_INDUSTRIES) errors.push(`max ${MAX_INDUSTRIES} industries`);
  if (errors.length) return showErrors('industry-error', errors);

  const industry = checked.value;
  if (existing) {
    industries = industries.map(i => (i.id === existing.id ? industry : i));
    // Keep companies linked if the industry was renamed.
    if (existing.name !== industry.name) {
      companies = companies.map(c => (c.industry === existing.name ? { ...c, industry: industry.name } : c));
      await saveCompanies(companies);
    }
  } else {
    industries.push(industry);
  }
  await saveIndustries(industries);
  resetIndustryForm();
  renderAll();
}

async function onIndustryTableClick(event) {
  const btn = event.target.closest('button');
  if (!btn) return;
  const ind = industries.find(i => i.id === btn.dataset.id);
  if (!ind) return;
  if (btn.classList.contains('edit-btn')) {
    const form = document.getElementById('industry-form');
    form.elements.id.value = ind.id;
    form.elements.name.value = ind.name;
    form.elements.pe.value = has(ind.pe) ? ind.pe : '';
    form.elements.evEbitda.value = has(ind.evEbitda) ? ind.evEbitda : '';
    form.elements.name.focus();
  } else if (btn.classList.contains('delete-btn')) {
    if (!confirm(`Delete industry "${ind.name}"? Companies using it will lose their relative valuations.`)) return;
    industries = industries.filter(i => i.id !== ind.id);
    await saveIndustries(industries);
    renderAll();
  }
}

function resetCompanyForm() {
  const form = document.getElementById('company-form');
  form.reset();
  form.elements.id.value = '';
  document.getElementById('company-submit').textContent = 'Add company';
  showErrors('company-error', []);
}

async function onCompanySubmit(event) {
  event.preventDefault();
  const raw = Object.fromEntries(new FormData(event.target));
  const checked = validateCompany(raw);
  const errors = checked.ok ? [] : checked.errors;
  const clash = checked.ok && companies.find(c => c.id !== raw.id && c.ticker === checked.value.ticker);
  if (clash) errors.push(`${clash.ticker} already exists; use Edit to change it`);
  const editing = companies.some(c => c.id === raw.id);
  if (!editing && companies.length >= MAX_IMPORT_ROWS) errors.push(`max ${MAX_IMPORT_ROWS} companies`);
  if (errors.length) return showErrors('company-error', errors);

  const company = checked.value;
  companies = editing ? companies.map(c => (c.id === company.id ? company : c)) : companies.concat(company);
  selectedId = company.id;
  await saveCompanies(companies);
  resetCompanyForm();
  renderCompanies();
  renderResults();
}

async function onCompanyTableClick(event) {
  const btn = event.target.closest('button');
  if (!btn) return;
  const company = companies.find(c => c.id === btn.dataset.id);
  if (!company) return;
  if (btn.classList.contains('edit-btn')) {
    const form = document.getElementById('company-form');
    form.elements.id.value = company.id;
    for (const f of COMPANY_TEXT_FIELDS) form.elements[f.key].value = company[f.key];
    for (const f of COMPANY_NUMBER_FIELDS) form.elements[f.key].value = has(company[f.key]) ? company[f.key] : '';
    document.getElementById('company-submit').textContent = 'Save changes';
    form.elements.ticker.focus();
  } else if (btn.classList.contains('delete-btn')) {
    if (!confirm(`Delete ${company.ticker}?`)) return;
    companies = companies.filter(c => c.id !== company.id);
    await saveCompanies(companies);
    renderCompanies();
    renderResults();
  }
}

function onExport() {
  if (companies.length === 0) {
    alert('No companies to export yet.');
    return;
  }
  const sorted = [...companies].sort((a, b) => a.ticker.localeCompare(b.ticker));
  downloadCsv(`companies-${todayLocal()}.csv`, companiesToCsv(sorted));
}

// Imported rows replace an existing company with the same ticker
// (keeping its id) and are added otherwise.
async function onImportFile(event) {
  const input = event.target;
  const file = input.files[0];
  input.value = '';
  if (!file) return;

  let text;
  try {
    text = await readCsvFile(file);
  } catch (err) {
    alert(err.message);
    return;
  }

  const { companies: imported, errors } = csvToCompanies(text);
  if (imported.length === 0) {
    alert('No valid companies found.\n\n' + errors.slice(0, 5).join('\n'));
    return;
  }

  // Last row wins if a ticker repeats inside the file.
  const byTicker = new Map(companies.map(c => [c.ticker, c]));
  let updated = 0;
  const incoming = new Map(imported.map(c => [c.ticker, c]));
  for (const [ticker, c] of incoming) {
    const old = byTicker.get(ticker);
    if (old) updated++;
    byTicker.set(ticker, old ? { ...c, id: old.id } : c);
  }
  if (byTicker.size > MAX_IMPORT_ROWS) {
    alert(`That would exceed ${MAX_IMPORT_ROWS} companies.`);
    return;
  }

  let message = `Import ${incoming.size} company(ies): ${incoming.size - updated} new, ${updated} replacing existing tickers?`;
  if (errors.length) {
    message += `\n\n${errors.length} row(s) will be skipped:\n` + errors.slice(0, 5).join('\n');
    if (errors.length > 5) message += `\n...and ${errors.length - 5} more`;
  }
  if (!confirm(message)) return;

  companies = [...byTicker.values()];
  await saveCompanies(companies);
  renderCompanies();
  renderResults();
}

async function initValuation() {
  document.getElementById('macro-form').addEventListener('submit', onMacroSubmit);
  document.getElementById('industry-form').addEventListener('submit', onIndustrySubmit);
  document.getElementById('industry-cancel').addEventListener('click', resetIndustryForm);
  document.getElementById('industries-body').addEventListener('click', onIndustryTableClick);
  document.getElementById('company-form').addEventListener('submit', onCompanySubmit);
  document.getElementById('company-cancel').addEventListener('click', resetCompanyForm);
  document.getElementById('companies-body').addEventListener('click', onCompanyTableClick);
  document.getElementById('company-select').addEventListener('change', event => {
    selectedId = event.target.value;
    renderResults();
  });
  document.getElementById('export-btn').addEventListener('click', onExport);
  const fileInput = document.getElementById('import-file');
  document.getElementById('import-btn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', onImportFile);

  macro = await loadMacro();
  const savedIndustries = await loadIndustries();
  if (savedIndustries === null) {
    industries = seedIndustries();
    await saveIndustries(industries);
  } else {
    industries = savedIndustries;
  }
  companies = await loadCompanies();
  renderAll();
}

document.addEventListener('DOMContentLoaded', initValuation);
