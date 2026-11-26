# Day Trade Journal

A lightweight web app for logging day trades and tracking performance stats, plus a valuation page for estimating what a company might be worth. Built with plain HTML, CSS, and JavaScript, with no frameworks and no build step.

This is v1. The plan is to grow it in small commits (see the roadmap).

## Features

- **Add trades**: date (defaults to today), ticker, long/short, entry, exit, shares, planned risk, setup, and notes
- **Trades table**: newest first, P&L colored green/red, delete with confirmation
- **Per-trade calculations**
  - P&L = (exit − entry) × shares, flipped for shorts
  - R-multiple = P&L ÷ planned risk (shows "—" if no risk entered)
- **Stats panel**: trade count, total P&L, win rate, average win, average loss, expectancy, profit factor, average R
- **CSV export** for backups and **CSV import** to restore (adds to existing trades after a confirmation)
- **Valuation page** (`valuation.html`): several intrinsic value estimates per share from data you enter (see below)

## How to run

1. Clone or download this repo.
2. Open `index.html` in any modern browser. Use the nav links to switch between **Trade Journal** and **Valuation**.

That's it. Data is saved in your browser's localStorage, so it stays on your machine and persists between visits. Use **Export CSV** to back it up.

### CSV format

```
date,ticker,side,entry,exit,shares,risk,setup,notes
2026-11-25,AAPL,long,190.10,191.50,100,50,ORB,"Clean breakout, held to target"
```

`risk`, `setup`, and `notes` are optional. Column order does not matter, but header names do.

## Valuation

> Educational estimates from user-entered data. Not investment advice.

The valuation page has three inputs (macro, industry profiles, companies) and a results panel for the selected company. Rates are typed in percent (`4.3` means 4.3%). Every model returns either a value or a plain-English reason it doesn't apply, so nothing silently shows a misleading number.

### Derived inputs

| Input | Formula |
|---|---|
| Cost of equity (CAPM) | re = rf + beta × ERP |
| WACC | E = price × shares, D = total debt; WACC = E/(D+E) × re + D/(D+E) × rd × (1 - tax). With no debt, WACC = re. |
| Terminal growth | gT = min(your terminal growth, macro long-run growth cap), since no company can outgrow the economy forever |

### Models

| Model | Formula | Doesn't apply when |
|---|---|---|
| Two-stage DCF (FCFF) | Grow FCFF at g1 for 5 years, discount at WACC. Terminal value = FCF5 × (1+gT) / (WACC - gT), discounted from year 5. Equity = EV - (debt - cash); ÷ shares. | FCFF ≤ 0, WACC ≤ gT, or net debt exceeds EV |
| DCF sensitivity | 3×3 grid of the DCF with WACC ±1 pp and gT ±0.5 pp | Same as DCF; cells where WACC ≤ g show n/a |
| Reverse DCF | Bisection for the 5-year growth rate (between -50% and +100%) that makes the DCF equal today's price | DCF inputs missing, or no solution in that range |
| Graham number | √(22.5 × EPS × BVPS) | EPS ≤ 0 or book value ≤ 0 |
| Graham revised formula | EPS × (8.5 + 2g) × 4.4 / Y, with g = growth % and Y = AAA yield % | EPS ≤ 0, Y ≤ 0, or 8.5 + 2g ≤ 0 |
| Relative P/E | EPS × industry median P/E | EPS ≤ 0 or no industry P/E |
| Relative EV/EBITDA | (EBITDA × industry median EV/EBITDA - net debt) / shares | EBITDA ≤ 0, no industry multiple, or result ≤ 0 |
| Gordon dividend discount | D0 × (1 + gT) / (re - gT) | No dividend, or re ≤ gT |

**Summary**: how many models produced a value, the low / median / high, and margin of safety = (median - price) / median. The median is the composite because one extreme model barely moves it. The label says whether the price is below, within, or above the estimated range. Reverse DCF is shown with the derived inputs (it is a growth rate, not a per-share value) so it is not part of the summary.

**Assumptions worth knowing**: book debt stands in for market value of debt; the DCF uses year-end discounting; Graham intended g as a 7-10 year growth estimate, so high near-term growth inflates his formula; relative models assume the company deserves its industry's median multiple.

### Manual data workflow

| Input | Where to get it |
|---|---|
| EPS, book value, FCFF (cash from operations + after-tax interest expense - capex), EBITDA, debt, cash, diluted shares, dividends, tax rate | Company 10-K / 10-Q filings on [SEC EDGAR](https://www.sec.gov/edgar/search/) |
| Risk-free rate (10-year Treasury yield) | [Treasury.gov daily yield curve rates](https://home.treasury.gov/) |
| AAA corporate bond yield | [FRED, Moody's Seasoned Aaa Corporate Bond Yield (series AAA)](https://fred.stlouisfed.org/series/AAA) |
| Equity risk premium, industry median P/E and EV/EBITDA, betas | [Aswath Damodaran's data pages](https://pages.stern.nyu.edu/~adamodar/) |
| Long-run growth cap | Your estimate of long-run nominal GDP growth |

The industry rows seeded on first visit are **example values, not current data**. They are labeled that way in the UI, and any estimate that uses them says so. Replace them with current medians from Damodaran's industry datasets.

### Company CSV format

```
ticker,name,industry,price,shares,eps,bvps,fcff,ebitda,debt,cash,dps,beta,growth_pct,terminal_growth_pct,cost_of_debt_pct,tax_rate_pct
ACME,Acme Corp,Software,50,1000000000,3,20,4000000000,7000000000,10000000000,2000000000,1.2,1.1,8,3,5,21
```

Only `ticker`, `price`, and `shares` are required. Dollar amounts are plain dollars (not millions), rates are percent. The `industry` value must match an industry profile name for the relative models to run. Importing a ticker that already exists replaces it.

## Tech stack

- HTML5, CSS3, vanilla JavaScript (ES2020+)
- Browser localStorage for persistence
- No dependencies, no network calls
- Classic `<script defer>` tags (not ES modules, which don't load over `file://`). `common.js` holds the shared helpers (CSV, parsing, formatting) and loads before each page's script.

## Tests

```
node tests/trades.test.js app.js
node tests/valuation.test.js valuation.js
```

The valuation tests check every formula against numbers computed independently in Python, plus the edge cases (WACC ≤ g, negative EPS, zero debt, reverse DCF recovering a known growth rate) and a CSV round trip with quotes, commas, newlines, and formula-injection text.

## Security design

Even a personal app handles untrusted input (form fields, imported files, browser storage), so v1 treats all of it as untrusted.

- **XSS prevention**: user data is only ever written to the page with `textContent`, never `innerHTML`. Text like `<script>` or `<img onerror=...>` in a note is displayed as plain text instead of running.
- **CSV / formula injection guard**: on export, any text field starting with `=`, `+`, `-`, `@`, tab, or carriage return gets a leading apostrophe so Excel or Google Sheets treats it as text, not a formula (blocks things like `=HYPERLINK(...)` payloads). On import, only that added apostrophe is stripped.
- **Single validation gate per record type**: every trade goes through `validateTrade()`, and every macro input, industry profile, and company goes through its own validator on the valuation page, whether it comes from a form, a CSV import, or localStorage. They check required fields, real dates, ticker format, finite numbers within sane ranges, and text length limits, and build a fresh object with only known fields.
- **Shared CSV code**: both pages use the same parser, formula guard, and import limits from `common.js`, so a fix in one place covers both.
- **Import limits**: files over 2 MB or 10,000 rows are rejected, and invalid rows are skipped and reported instead of breaking the app.
- **Storage is untrusted too**: data loaded from localStorage is re-validated, since anyone with DevTools can edit it.
- **No secrets in the repo**: `.gitignore` excludes real trade CSVs, `.env` files, and Firebase service account keys.
- **Swappable storage layer**: each page keeps all persistence in one labeled section of async functions (`loadTrades()` / `saveTrades()`, and `loadMacro()`, `loadIndustries()`, `loadCompanies()` with matching saves), so moving to Firebase with proper auth won't touch the rest of the code.
- **No network**: the app makes no external requests and loads no CDNs or libraries.

**Known limits of v1**: localStorage is not encrypted and is readable by any script running on the same origin. That's acceptable for a local, single-user tool, and is the main reason for the Firebase Auth step on the roadmap. A Content Security Policy will be added once the app is hosted, since browsers handle CSP inconsistently for local `file://` pages.

## Roadmap

- [ ] Firebase Auth + Firestore, with security rules so only my user can read/write my trades
- [ ] Demo mode with fake trades for recruiters
- [ ] Equity curve chart
- [ ] Stats broken down by setup
- [ ] Import my broker's CSV format directly
- [ ] Duplicate detection on import
- [ ] Edit existing trades
- [ ] Host on Firebase Hosting or GitHub Pages
- [ ] Valuation: Yahoo Finance (or similar) data subscription for automated pulls instead of manual entry
- [ ] Valuation: news sentiment
- [ ] Valuation: social media sentiment
- [ ] Valuation: stats-by-industry screening
