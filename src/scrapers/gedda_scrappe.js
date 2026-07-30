// src/scrapers/gadaa_scrappe.js
//
// Source (verified Jul 2026): https://gadaabank.com.et/foreign-exchange-remittances/
//
// IMPORTANT: the rates are shown in a popup that visually requires clicking an "Exchange Rate" button
// (an Ultimate Floating Widgets popup, id="ufw_1"). Confirmed directly from the raw page HTML (not just
// a JS-rendered view) that this is ONLY a CSS/JS reveal — the wpDataTables table itself is fully
// server-rendered and present in the static HTML from the very first response, just sitting inside a
// `display:none`-until-clicked container. So despite the "click to see rates" UI, plain axios/cheerio
// is enough here — no Playwright needed.
//
// TABLE STRUCTURE: one single <table id="wpdtSimpleTable-1"> (a wpDataTables "simple table") contains
// BOTH the Cash/Transaction rates we want AND a second "WEIGHTED AVERAGE RATE" section stacked
// underneath it in the same table, separated by a row whose only content is literally "WEIGHTED AVERAGE
// RATE". That second section reuses ambiguous labels ("BUYING"/"SELLING") and has cells that ARE
// parseable as numbers (e.g. "165.0000"), so it's not safe to just "keep reading rows until they stop
// looking like data" — this scraper explicitly stops as soon as it sees a "WEIGHTED AVERAGE" row, and
// never reads anything after it.
//
// HEADER: three merged/spanned rows sit above the currency rows:
//   Row 0 (colspan=5): "EXCHANGE RATE"                        <- title, not real column info
//   Row 1: ""  | "FOR CASH" (colspan2) | "FOR TRANSACTION" (colspan2)
//   Row 2: ""  | "Buying" | "Selling"  | "Buying"              | "Selling"
// Rather than hardcode column positions, this builds a colspan/rowspan-aware header grid (same approach
// as bunna_scrappe.js) and reads composite per-column labels like "FOR CASH Buying" off of it, so it
// keeps working if the bank tweaks the exact header markup.
//
// PUBLISHED DATE: directly above the table, in the raw HTML, sits
//   <p class="wpdt-c" id="wdt-table-description-1">DATE July 30, 2026</p>
// We don't key off that specific id (wpDataTables assigns table numbers that could shift if another
// table gets added elsewhere on the site) — instead we look for the closest preceding element whose
// text starts with "DATE" followed by a parseable date, which is a precise, low-collision marker.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'GAD';
const BANK_NAME = 'Gadaa Bank';
const URL = 'https://gadaabank.com.et/foreign-exchange-remittances/';

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function formatDate(monthName, day, year) {
  const monthIndex = new Date(`${monthName} 1, 2000`).getMonth();
  if (Number.isNaN(monthIndex)) return null;
  return `${parseInt(day, 10)} ${MONTH_ABBR[monthIndex]} ${year}`;
}

// A row counts as a "data row" once it has at least one cell containing a parseable rate number — used
// to find where the (multi-row) header ends and the currency rows begin.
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

// Builds a colspan/rowspan-aware grid of header text: grid[rowIndex][colIndex] = cell text.
function buildHeaderGrid($, headerRows) {
  const grid = [];
  const occupied = {}; // colIndex -> { text, remainingRows } for cells carried down via rowspan

  headerRows.forEach((rowEl, rowIdx) => {
    grid[rowIdx] = [];
    let col = 0;

    $(rowEl)
      .find('th, td')
      .each((_, cellEl) => {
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

// Combines the per-row header grid into one composite label per column, e.g. column 1 -> "EXCHANGE RATE
// FOR CASH Buying".
function composeColumnLabels(grid) {
  const maxCols = grid.reduce((max, row) => Math.max(max, row.length), 0);
  const labels = [];
  for (let c = 0; c < maxCols; c += 1) {
    labels[c] = collapseWhitespace(grid.map((row) => row[c] || '').join(' '));
  }
  return labels;
}

// Walks backward from `anchorEl` looking for the closest preceding element whose text is exactly
// "DATE <Month> <Day>, <Year>" — see the note at the top of the file on why this specific pattern
// (rather than a generic date-shaped scan) is safe here.
function extractDateBeforeElement($, anchorEl) {
  const SHORT_TEXT_MAX = 60;
  const DATE_PATTERN = /^DATE\s+([A-Za-z]+)\s+(\d{1,2})\s*,?\s*(\d{4})$/i;

  const allEls = $('*').toArray();
  const targetIndex = allEls.indexOf(anchorEl);
  if (targetIndex === -1) return null;

  for (let i = targetIndex - 1; i >= 0; i -= 1) {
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

async function scrapeGadaa() {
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

    // Not the rate table — skip it.
    if (colMap.cashBuy === -1 && colMap.txnBuy === -1) return;

    date = extractDateBeforeElement($, tableEl);

    for (let r = 0; r < dataRows.length; r += 1) {
      const rowEl = dataRows[r];
      const rowText = collapseWhitespace($(rowEl).text());

      // Hard stop at the "WEIGHTED AVERAGE RATE" section — everything from here on is a DIFFERENT rate
      // type (with its own ambiguous BUYING/SELLING columns and parseable-looking numbers) and must not
      // be read as Cash/Transaction data. See the top-of-file comment for why this matters.
      if (/weighted\s+average/i.test(rowText)) break;

      const cells = $(rowEl).find('td, th').toArray();
      if (cells.length === 0) continue;

      let code = null;
      cells.forEach((cellEl) => {
        if (code) return;
        const candidate = extractCurrencyCode($(cellEl).text());
        if (candidate) code = candidate;
      });
      if (!code) continue;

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
    }
  });

  if (cash.length === 0 && transaction.length === 0) {
    throw new Error(`[${BANK_CODE}] No rate rows parsed from ${URL}. The page structure may have changed.`);
  }

  if (!date) {
    logger.warn(`[${BANK_CODE}] Could not find a published date on ${URL}; continuing without it.`);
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

module.exports = scrapeGadaa;

if (require.main === module) {
  scrapeGadaa()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}