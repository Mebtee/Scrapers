// src/scrapers/bunna_scrappe.js
//
// Source (verified Jul 2026): https://bunnabanksc.com/foreign-exchange/
//
// Bunna Bank's page has a genuine HTML <table> with a TWO-ROW header (confirmed by fetching the page
// without executing JavaScript — the table content is present in the static HTML, no Playwright
// needed):
//
//   |                   |      | CASH     |          | TRANSACTION |          | AVERAGE |         |
//   | Currency          | Code | Buying   | Selling  | Buying      | Selling  | Buying  | Selling |
//   | US Dollar         | USD  | 162.8792 | 166.1368 | 159.697     | 162.8909 | ...     | ...     |
//   | ...
//
// The top header row almost certainly uses colspan (e.g. "CASH" spanning 2 columns) and the
// Currency/Code header cells almost certainly use rowspan (spanning both header rows), based on how the
// table renders. Rather than hardcode column positions — which breaks the moment the bank adds/removes
// a column (they already have an "AVERAGE" pair we don't want) or changes header markup — this scraper
// builds a full colspan/rowspan-aware header grid and reads composite column labels ("CASH Buying",
// "TRANSACTION Selling", etc.) off of it, the same spirit as the column-detection in amhara_scrappe.js
// but generalized to a multi-row header.
//
// The "AVERAGE Buying"/"AVERAGE Selling" columns are intentionally NOT extracted — this scraper only
// pulls Cash and Transaction rates, matching what the other bank scrapers store.
//
// Currency codes are read from the "Code" column's cell content (e.g. "USD") via extractCurrencyCode,
// same helper the other scrapers use, rather than assuming a fixed column index — this also means it
// keeps working even if the header-grid logic above ever mis-detects the Code column itself.
//
// PUBLISHED DATE: as of this writing, the page does NOT show an explicit "as of <date>" label anywhere
// near the "DAILY EXCHANGE RATE" heading or the table — unlike Ahadu/Amhara, there's no visible date
// text in the static HTML to scrape. The extraction below is best-effort (in case the bank adds one
// later, or it's present but wasn't visible in the fetch used to write this file) and will safely
// return null rather than throw if no date-shaped text is found nearby.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'BUN';
const BANK_NAME = 'Bunna Bank';
const URL = 'https://bunnabanksc.com/foreign-exchange/';

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function formatDate(monthName, day, year) {
  const monthIndex = new Date(`${monthName} 1, 2000`).getMonth();
  if (Number.isNaN(monthIndex)) return null;
  return `${parseInt(day, 10)} ${MONTH_ABBR[monthIndex]} ${year}`;
}

// A row counts as a "data row" once it has at least one cell containing a parseable rate number — this
// is what separates the (possibly multi-row) header from the actual rate rows, without needing to know
// in advance how many header rows there are or whether the page uses <thead>/<tbody> at all.
function isDataRow($, rowEl) {
  let found = false;
  $(rowEl)
    .find('td, th')
    .each((_, cellEl) => {
      if (found) return;
      if (parseRate($(cellEl).text()) !== null) found = true;
    });
  return found;
}

// Builds a colspan/rowspan-aware grid of header text: grid[rowIndex][colIndex] = cell text. This lets
// us correctly read a multi-row header like Bunna's (group row: "CASH"/"TRANSACTION"/"AVERAGE" spanning
// 2 columns each; label row: "Buying"/"Selling" underneath each) into per-column composite labels,
// without hardcoding exact colspan/rowspan values that might change.
function buildHeaderGrid($, headerRows) {
  const grid = [];
  const occupied = {}; // colIndex -> { text, remainingRows } for cells carried down via rowspan

  headerRows.forEach((rowEl, rowIdx) => {
    grid[rowIdx] = [];
    let col = 0;

    $(rowEl)
      .find('th, td')
      .each((_, cellEl) => {
        // Skip past any columns still occupied by a rowspan from an earlier header row before
        // placing this row's next real cell.
        while (occupied[col] && occupied[col].remainingRows > 0) {
          grid[rowIdx][col] = occupied[col].text;
          occupied[col].remainingRows -= 1;
          col += 1;
        }

        const text = collapseWhitespace($(cellEl).text());
        const colspan = parseInt($(cellEl).attr('colspan'), 10) || 1;
        const rowspan = parseInt($(cellEl).attr('rowspan'), 10) || 1;

        for (let c = col; c < col + colspan; c += 1) {
          grid[rowIdx][c] = text;
          if (rowspan > 1) {
            occupied[c] = { text, remainingRows: rowspan - 1 };
          }
        }
        col += colspan;
      });
  });

  return grid;
}

// Combines the per-row header grid into one composite label per column, e.g. column 2 -> "CASH Buying".
function composeColumnLabels(grid) {
  const maxCols = grid.reduce((max, row) => Math.max(max, row.length), 0);
  const labels = [];
  for (let c = 0; c < maxCols; c += 1) {
    labels[c] = collapseWhitespace(
      grid.map((row) => row[c] || '').join(' ')
    );
  }
  return labels;
}

// Best-effort published-date lookup — see the comment at the top of the file. Walks the elements
// immediately around the table (not the whole page, to avoid picking up an unrelated date elsewhere,
// e.g. a "© 2024 Bunna Bank" footer or a news/blog date) looking for short, date-shaped text.
function extractDateNearTable($, tableEl) {
  const SHORT_TEXT_MAX = 40;
  const DATE_PATTERN = /([A-Za-z]+)\s+(\d{1,2})\s*,?\s*(\d{4})/;

  const allEls = $('*').toArray();
  const targetIndex = allEls.indexOf(tableEl);
  if (targetIndex === -1) return null;

  // Check a small window of elements immediately before the table (the date, if present at all, is
  // almost certainly right above it near the "DAILY EXCHANGE RATE" heading).
  const WINDOW = 15;
  for (let i = targetIndex - 1; i >= 0 && i >= targetIndex - WINDOW; i -= 1) {
    const text = collapseWhitespace($(allEls[i]).text());
    if (!text || text.length > SHORT_TEXT_MAX) continue;

    const match = text.match(DATE_PATTERN);
    if (match) {
      const [, monthName, day, year] = match;
      const formatted = formatDate(monthName, day, year);
      if (formatted) return formatted;
    }
  }
  return null;
}

async function scrapeBunna() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  const cash = [];
  const transaction = [];
  let date = null;

  $('table').each((_, tableEl) => {
    if (cash.length > 0 || transaction.length > 0) return; // already found the rate table

    const rows = $(tableEl).find('tr').toArray();
    if (rows.length < 2) return;

    let splitIdx = 0;
    while (splitIdx < rows.length && !isDataRow($, rows[splitIdx])) splitIdx += 1;
    if (splitIdx === 0 || splitIdx === rows.length) return; // no header, or no data rows — not our table

    const headerRows = rows.slice(0, splitIdx);
    const dataRows = rows.slice(splitIdx);

    const grid = buildHeaderGrid($, headerRows);
    const labels = composeColumnLabels(grid);

    const colMap = { cashBuy: -1, cashSell: -1, txnBuy: -1, txnSell: -1 };
    labels.forEach((label, i) => {
      if (colMap.cashBuy === -1 && /cash.*buy/i.test(label)) colMap.cashBuy = i;
      else if (colMap.cashSell === -1 && /cash.*sell/i.test(label)) colMap.cashSell = i;
      else if (colMap.txnBuy === -1 && /trans.*buy/i.test(label)) colMap.txnBuy = i;
      else if (colMap.txnSell === -1 && /trans.*sell/i.test(label)) colMap.txnSell = i;
    });

    // Not the rate table (e.g. some unrelated table elsewhere on the page) — skip it.
    if (colMap.cashBuy === -1 && colMap.txnBuy === -1) return;

    date = extractDateNearTable($, tableEl);

    dataRows.forEach((rowEl) => {
      const cells = $(rowEl).find('td, th').toArray();
      if (cells.length === 0) return;

      let code = null;
      cells.forEach((cellEl) => {
        if (code) return;
        const candidate = extractCurrencyCode($(cellEl).text());
        if (candidate) code = candidate;
      });
      if (!code) return;

      const getCellVal = (idx) =>
        idx >= 0 && idx < cells.length ? parseRate($(cells[idx]).text()) : null;

      const cashBuying = getCellVal(colMap.cashBuy);
      const cashSelling = getCellVal(colMap.cashSell);
      const txnBuying = getCellVal(colMap.txnBuy);
      const txnSelling = getCellVal(colMap.txnSell);

      if (cashBuying !== null && cashSelling !== null) {
        cash.push({ currency: code, buying: cashBuying, selling: cashSelling });
      }
      if (txnBuying !== null && txnSelling !== null) {
        transaction.push({ currency: code, buying: txnBuying, selling: txnSelling });
      }
    });
  });

  if (cash.length === 0 && transaction.length === 0) {
    throw new Error(`[${BANK_CODE}] No rate rows parsed from ${URL}. The page structure may have changed.`);
  }

  if (!date) {
    logger.warn(`[${BANK_CODE}] No published date found on ${URL} (may not be shown on this page); continuing without it.`);
  }

  return {
    bankCode: BANK_CODE,
    bankName: BANK_NAME,
    sourceUrl: URL,
    scrapedAt: new Date().toISOString(),
    date,
    cash,
    transaction,
  };
}

module.exports = scrapeBunna;

if (require.main === module) {
  scrapeBunna()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}