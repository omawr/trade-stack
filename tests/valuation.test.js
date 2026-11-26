// Node tests for valuation.js (+ common.js).
// Run from the repo root: node tests/valuation.test.js valuation.js
// Expected numbers were computed independently in Python (see the
// comments by each value), not copied from the JS output.
const fs = require('fs'), vm = require('vm'), path = require('path');

const appPath = process.argv[2] || path.join(__dirname, '../trade-journal/valuation.js');
const store = { s: {}, getItem(k) { return this.s[k] ?? null; }, setItem(k, v) { this.s[k] = String(v); } };
// console.error is silenced: some tests feed corrupt storage on purpose
const ctx = { window: {}, console: { ...console, error() {} }, localStorage: store, alert() {}, document: { addEventListener() {} } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(path.dirname(appPath), 'common.js'), 'utf8'), ctx, { filename: 'common.js' });
vm.runInContext(fs.readFileSync(appPath, 'utf8') + `;this.api={costOfEquity,wacc,cappedTerminalGrowth,dcfPerShare,
  dcfModel,dcfSensitivity,reverseDcf,grahamNumber,grahamRevised,relativePe,relativeEvEbitda,gordonDdm,
  summarize,runValuation,validateCompany,validateMacro,validateIndustry,companiesToCsv,csvToCompanies,
  loadCompanies,saveCompanies,loadIndustries,saveIndustries,loadMacro,saveMacro,seedIndustries,VAL_KEYS};`,
  ctx, { filename: 'valuation.js' });
const a = ctx.api;

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) pass++; else fail++;
  console.log((cond ? 'PASS ' : 'FAIL ') + msg);
}
const near = (x, y, tol = 1e-9) => typeof x === 'number' && Math.abs(x - y) <= tol * Math.max(1, Math.abs(y));
const isNull = r => r && r.value === null && typeof r.reason === 'string' && r.reason.length > 0;

// ---------- Base case (same numbers as the Python script) ----------
const company = a.validateCompany({
  ticker: 'test', name: 'Test Co', industry: 'Widgets', price: '50', shares: '1000000000',
  eps: '3', bvps: '20', fcff: '4000000000', ebitda: '7000000000', debt: '10000000000',
  cash: '2000000000', dps: '1.2', beta: '1.1', growthPct: '8', terminalGrowthPct: '3',
  costOfDebtPct: '5', taxRatePct: '21',
}).value;
const macro = a.validateMacro({ asOf: '2026-11-26', riskFreePct: '4.3', erpPct: '4.6', growthCapPct: '4', aaaYieldPct: '5.3' }).value;
const industry = { name: 'Widgets', pe: 18, evEbitda: 12 };

// CAPM: 0.043 + 1.1 * 0.046 = 0.0936
const re = a.costOfEquity({ rf: 0.043, beta: 1.1, erp: 0.046 });
ok(near(re.value, 0.0936), 'CAPM cost of equity');
ok(isNull(a.costOfEquity({ rf: 0.043, beta: null, erp: 0.046 })), 'CAPM null when beta missing');

// WACC: 50/60*0.0936 + 10/60*0.05*0.79 = 0.08458333333333333
const w = a.wacc({ price: 50, shares: 1e9, debt: 10e9, re: 0.0936, rd: 0.05, tax: 0.21 });
ok(near(w.value, 0.08458333333333333), 'WACC');
ok(a.wacc({ price: 50, shares: 1e9, debt: 0, re: 0.0936, rd: null, tax: null }).value === 0.0936, 'WACC zero debt = re (rd/tax not needed)');
ok(isNull(a.wacc({ price: 50, shares: 1e9, debt: 10e9, re: 0.0936, rd: null, tax: 0.21 })), 'WACC null when debt > 0 but no cost of debt');
ok(isNull(a.wacc({ price: 50, shares: 1e9, debt: null, re: 0.0936, rd: 0.05, tax: 0.21 })), 'WACC null when debt missing');

// Terminal growth cap
ok(near(a.cappedTerminalGrowth({ gT: 0.03, cap: 0.04 }).value, 0.03), 'gT below cap kept');
ok(near(a.cappedTerminalGrowth({ gT: 0.06, cap: 0.04 }).value, 0.04), 'gT above cap capped');
ok(near(a.cappedTerminalGrowth({ gT: 0.03, cap: null }).value, 0.03), 'gT uncapped when no cap');

// DCF: Python = 85.64733779316198
const dcfIn = { fcff: 4e9, g1: 0.08, wacc: 0.08458333333333333, gT: 0.03, debt: 10e9, cash: 2e9, shares: 1e9, price: 50 };
ok(near(a.dcfModel(dcfIn).value, 85.64733779316198), 'two-stage DCF per share');
ok(near(a.dcfModel({ ...dcfIn, wacc: 0.0936, debt: 0, cash: 0 }).value, 80.11690891228501), 'DCF with zero debt/cash');
ok(isNull(a.dcfModel({ ...dcfIn, wacc: 0.03 })), 'DCF null when WACC = g');
ok(isNull(a.dcfModel({ ...dcfIn, wacc: 0.02 })), 'DCF null when WACC < g');
ok(isNull(a.dcfModel({ ...dcfIn, fcff: -1 })), 'DCF null when FCF negative');
ok(isNull(a.dcfModel({ ...dcfIn, fcff: 0 })), 'DCF null when FCF zero');
ok(isNull(a.dcfModel({ ...dcfIn, debt: 1e13 })), 'DCF null when net debt exceeds EV');
ok(a.dcfPerShare({ ...dcfIn, wacc: 0.03 }) === null, 'dcfPerShare null when WACC <= g');

// Sensitivity: Python grid
const grid = [
  [97.09873499102449, 107.06838966807067, 119.55669394773898],
  [79.11735227968279, 85.64733779316198, 93.49429517490586],
  [66.3148778943133, 70.8702909580664, 76.19024887168018],
];
const sens = a.dcfSensitivity(dcfIn);
ok(sens.value.every((row, i) => row.every((v, j) => near(v, grid[i][j]))), 'DCF sensitivity 3x3');
ok(near(sens.waccs[0], 0.07458333333333333) && near(sens.growths[2], 0.035), 'sensitivity axes');
const tight = a.dcfSensitivity({ ...dcfIn, wacc: 0.04, gT: 0.03 });
// rows 3%,4%,5% vs cols 2.5%,3%,3.5%: 3%<=3% and 3%<=3.5% skipped
ok(tight.value[0][0] !== null && tight.value[0][1] === null && tight.value[0][2] === null && tight.value[1][2] !== null,
  'sensitivity skips cells where WACC <= g');

// Reverse DCF: price built with g = 12% (Python 102.68320954219986)
const rev = a.reverseDcf({ ...dcfIn, price: 102.68320954219986 });
ok(near(rev.value, 0.12, 1e-8), 'reverse DCF recovers 12% growth: ' + rev.value);
ok(near(a.reverseDcf({ ...dcfIn, price: a.dcfPerShare({ ...dcfIn, g1: -0.2 }) }).value, -0.2, 1e-8), 'reverse DCF recovers -20%');
ok(isNull(a.reverseDcf({ ...dcfIn, price: 1e6 })), 'reverse DCF null when price needs > 100% growth');
// $100/share of net cash alone exceeds the $50 price, so no growth >= -50% can match it
ok(isNull(a.reverseDcf({ ...dcfIn, debt: 0, cash: 100e9, price: 50 })), 'reverse DCF null when price needs < -50% growth');
ok(isNull(a.reverseDcf({ ...dcfIn, wacc: 0.02 })), 'reverse DCF null when WACC <= g');

// Graham number: sqrt(22.5*3*20) = 36.742346141747674
ok(near(a.grahamNumber({ eps: 3, bvps: 20 }).value, 36.742346141747674), 'Graham number');
ok(isNull(a.grahamNumber({ eps: -3, bvps: 20 })), 'Graham number null on negative EPS');
ok(isNull(a.grahamNumber({ eps: 3, bvps: -1 })), 'Graham number null on negative book value');

// Graham revised: 3*(8.5+16)*4.4/5.3 = 61.01886792452831
ok(near(a.grahamRevised({ eps: 3, growthPct: 8, aaaYieldPct: 5.3 }).value, 61.01886792452831), 'Graham revised formula');
ok(isNull(a.grahamRevised({ eps: -1, growthPct: 8, aaaYieldPct: 5.3 })), 'Graham revised null on negative EPS');
ok(isNull(a.grahamRevised({ eps: 3, growthPct: 8, aaaYieldPct: 0 })), 'Graham revised null when Y = 0');
ok(isNull(a.grahamRevised({ eps: 3, growthPct: -10, aaaYieldPct: 5.3 })), 'Graham revised null when 8.5 + 2g <= 0');

// Relative
ok(a.relativePe({ eps: 3, industryPe: 18 }).value === 54, 'relative P/E');
ok(isNull(a.relativePe({ eps: -3, industryPe: 18 })), 'relative P/E null on negative EPS');
ok(isNull(a.relativePe({ eps: 3, industryPe: null })), 'relative P/E null without industry');
ok(near(a.relativeEvEbitda({ ebitda: 7e9, multiple: 12, debt: 10e9, cash: 2e9, shares: 1e9 }).value, 76), 'relative EV/EBITDA');
ok(near(a.relativeEvEbitda({ ebitda: 7e9, multiple: 12, debt: 0, cash: 0, shares: 1e9 }).value, 84), 'relative EV/EBITDA zero debt');
ok(isNull(a.relativeEvEbitda({ ebitda: -1, multiple: 12, debt: 0, cash: 0, shares: 1e9 })), 'EV/EBITDA null on negative EBITDA');

// Gordon DDM: 1.2*1.03/(0.0936-0.03) = 19.433962264150942
ok(near(a.gordonDdm({ dps: 1.2, re: 0.0936, gT: 0.03 }).value, 19.433962264150942), 'Gordon DDM');
ok(isNull(a.gordonDdm({ dps: 0, re: 0.0936, gT: 0.03 })), 'DDM null with no dividend');
ok(isNull(a.gordonDdm({ dps: 1.2, re: 0.03, gT: 0.03 })), 'DDM null when re <= g');

// Summary: Python median 57.509433962264154, MoS 0.13057742782152235
const s = a.summarize([19.433962264150942, 36.742346141747674, 54, 61.01886792452831, 76, 85.64733779316198, null], 50);
ok(s.count === 6 && near(s.value, 57.509433962264154) && near(s.marginOfSafety, 0.13057742782152235), 'summary median + MoS');
ok(near(s.low, 19.433962264150942) && near(s.high, 85.64733779316198) && /within/.test(s.label), 'summary range + label within');
ok(/below/.test(a.summarize([60, 70, 80], 50).label) && /above/.test(a.summarize([20, 30], 50).label), 'summary labels below/above');
ok(a.summarize([10, 20, 1000], 15).value === 20, 'median ignores one outlier');
ok(isNull(a.summarize([null, null], 50)), 'summary null with no values');

// End to end through runValuation (percent -> decimal conversion)
const v = a.runValuation(company, macro, industry);
ok(near(v.derived.re.value, 0.0936) && near(v.derived.wacc.value, 0.08458333333333333) && near(v.derived.gT.value, 0.03), 'runValuation derived inputs');
const byName = Object.fromEntries(v.models.map(m => [m.name, m.value]));
ok(near(byName['Two-stage DCF (FCFF)'], 85.64733779316198) && near(byName['Graham revised formula'], 61.01886792452831)
  && near(byName['Gordon dividend discount'], 19.433962264150942) && near(byName['Relative EV/EBITDA'], 76), 'runValuation models');
ok(v.summary.count === 6 && near(v.summary.value, 57.509433962264154), 'runValuation summary');
ok(a.runValuation(company, macro, { ...industry, isExample: true }).models[3].note.includes('EXAMPLE'), 'example industry flagged in note');
const vNoInd = a.runValuation(company, macro, null);
ok(vNoInd.models.find(m => m.name === 'Relative P/E').reason.includes('not found'), 'missing industry gives reason');
const vEmpty = a.runValuation(a.validateCompany({ ticker: 'X', price: '10', shares: '5' }).value, a.validateMacro({}).value, null);
ok(vEmpty.models.every(m => isNull(m)) && isNull(vEmpty.summary) && isNull(vEmpty.derived.reverse), 'all-blank company gives reasons, no crash');

// ---------- Validation ----------
ok(!a.validateCompany({ ...company, price: '0' }).ok && !a.validateCompany({ ...company, shares: 'abc' }).ok, 'reject bad price/shares');
ok(!a.validateCompany({ ...company, beta: 'Infinity' }).ok && !a.validateCompany({ ...company, taxRatePct: '150' }).ok, 'reject non-finite / out of range');
ok(!a.validateCompany({ ...company, ticker: '<script>' }).ok && !a.validateCompany({ ...company, name: 'x'.repeat(101) }).ok, 'reject bad ticker / long name');
ok(a.validateCompany({ ...company, eps: '' }).value.eps === null, 'blank optional -> null');
ok(a.validateCompany({ ...company, evil: 'x', __proto__: { polluted: 1 } }).value.evil === undefined, 'unknown fields dropped');
ok(!a.validateMacro({ asOf: '2026-02-31' }).ok && !a.validateMacro({ erpPct: '-1' }).ok, 'macro validation');
ok(!a.validateIndustry({ name: '', pe: 10 }).ok && !a.validateIndustry({ name: 'X', pe: 0 }).ok, 'industry validation');
ok(a.seedIndustries().every(i => i.isExample && /example/i.test(i.name)), 'seeded industries flagged as examples');

// ---------- CSV round trip ----------
const tricky = a.validateCompany({ ...company, ticker: 'BRK.B', name: 'Smith, "Jones"\nand Co', industry: '=HYPERLINK("http://x")' }).value;
const plus = a.validateCompany({ ...company, ticker: 'ZZ', name: '+cmd|calc', industry: "'Quoted" }).value;
const csv = a.companiesToCsv([tricky, plus]);
ok(csv.split('\r\n')[0] === 'ticker,name,industry,price,shares,eps,bvps,fcff,ebitda,debt,cash,dps,beta,growth_pct,terminal_growth_pct,cost_of_debt_pct,tax_rate_pct', 'CSV header');
ok(csv.includes(`"'=HYPERLINK(""http://x"")"`) && csv.includes("'+cmd|calc"), 'formula injection guarded on export');
const back = a.csvToCompanies(csv);
ok(back.companies.length === 2 && back.errors.length === 0, 'CSV round trip count');
const b0 = back.companies[0], b1 = back.companies[1];
ok(b0.name === tricky.name && b0.industry === tricky.industry && b1.name === '+cmd|calc' && b1.industry === "'Quoted", 'CSV round trip text (quotes, commas, newline, guard, real apostrophe)');
const numKeys = ['price', 'shares', 'eps', 'bvps', 'fcff', 'ebitda', 'debt', 'cash', 'dps', 'beta', 'growthPct', 'terminalGrowthPct', 'costOfDebtPct', 'taxRatePct'];
ok(numKeys.every(k => b0[k] === tricky[k]), 'CSV round trip numbers exact');
const blankCsv = a.companiesToCsv([a.validateCompany({ ticker: 'B', price: '1', shares: '1' }).value]);
ok(a.csvToCompanies(blankCsv).companies[0].eps === null, 'blank numeric cells survive round trip as null');
const bad = a.csvToCompanies(csv + '\r\nBAD!,x,,50,1\r\nOK,,,-5,1\r\n');
ok(bad.companies.length === 2 && bad.errors.length === 2 && /Row 4/.test(bad.errors[0]), 'invalid rows rejected with row numbers');
ok(/Missing columns/.test(a.csvToCompanies('ticker,name\r\nA,b').errors[0]), 'missing required header');
ok(a.csvToCompanies('PRICE,Ticker,shares,extra\r\n5,abc,10,zzz').companies[0].ticker === 'ABC', 'header order/case free, extra columns ignored');

// ---------- Storage ----------
(async () => {
  await a.saveCompanies([company]);
  store.s[a.VAL_KEYS.companies] = JSON.stringify([company, { ticker: 'X', price: -1 }, 'junk']);
  const loaded = await a.loadCompanies();
  ok(loaded.length === 1 && loaded[0].ticker === 'TEST', 'stored companies re-validated');
  ok((await a.loadIndustries()) === null, 'industries null before first save (seed trigger)');
  await a.saveIndustries([]);
  ok((await a.loadIndustries()).length === 0, 'saved empty industry list stays empty');
  store.s[a.VAL_KEYS.macro] = '{not json';
  ok((await a.loadMacro()).riskFreePct === null, 'corrupt macro JSON falls back to empty');
  await a.saveMacro(macro);
  ok((await a.loadMacro()).erpPct === 4.6, 'macro save/load');

  console.log(`\nvaluation tests: ${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
})();
